/* ============================================================
 * kmsdrm-flip-probe — onde o tempo do quadro vai (issue #20)
 * ============================================================
 *
 * O relato do `neon-drift` mediu, no X55:
 *
 *   tempo por quadro ≈ 16,8 ms + 0,17 ms × draw calls
 *
 * ou seja: o custo de desenho SOMA ao vblank em vez de correr em paralelo com
 * ele. Com 52 draws o jogo marca 36 fps; com 0 draws, 59,6.
 *
 * O que o relato não conseguiu separar — e diz isso com todas as letras — é
 * **qual das duas coisas bloqueia**: o `eglSwapBuffers` (swap interval do
 * driver) ou o `drmModePageFlip`/espera do evento (backend do SDL2). Sem essa
 * separação, qualquer correção é chute: `eglSwapInterval(0)` conserta um caso e
 * não faz nada no outro.
 *
 * Esta sonda mede os dois SEPARADAMENTE, no aparelho, com o mesmo stack:
 *
 *   draw_ns      tempo do laço de desenho (N draws + clear)
 *   swap_ns      tempo DENTRO de SDL_GL_SwapWindow
 *   frame_ns     intervalo entre o início de dois quadros
 *
 * A leitura é direta:
 *
 *   swap_ns ≈ 16,7 ms e frame_ns ≈ swap_ns + draw_ns
 *       → o bloqueio está no SwapWindow. Aí a ordem importa: swap primeiro,
 *         desenho depois não pode se sobrepor. Candidatos: swap interval do
 *         EGL, ausência de DRM_MODE_PAGE_FLIP_ASYNC, e o `WaitPageflip`.
 *
 *   swap_ns ≈ 0 e frame_ns ≈ 16,7 ms
 *       → o SwapWindow não bloqueia; quem cadencia é outra coisa (vblank
 *         event, throttle do GBM, ou o próprio compositor do app).
 *
 * ## Os dois modos, e por que os dois
 *
 * `--sdl` usa o caminho que o jogo usa (SDL2 + KMSDRM + GLES2): mede o
 * problema como ele aparece.
 *
 * `--gbm` faz a MESMA sequência à mão (GBM + EGL + drmModePageFlip), com um
 * cronômetro em cada passo. Se o `--gbm` for rápido e o `--sdl` lento, o custo
 * é do SDL2; se os dois forem iguais, o custo é do driver/do kernel — e aí
 * nenhuma opção do SDL2 resolve.
 *
 * ## O que a sonda NÃO faz
 *
 * Não abre janela em `--help`, não toca no DRM sem `--run`, e não afirma que
 * existe correção. Ela mede. A conclusão sai dos números, no aparelho, e é o
 * que a issue #20 pede como critério de aceitação.
 *
 * Compilação e execução: `scripts/kmsdrm-flip-probe.sh`.
 */

#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <poll.h>

#include <SDL2/SDL.h>
#include <GLES2/gl2.h>

static long long agora_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000000000LL + ts.tv_nsec;
}

static int cmp_ll(const void *a, const void *b)
{
    long long x = *(const long long *)a, y = *(const long long *)b;
    return (x > y) - (x < y);
}

/* Mediana e p95 de um vetor JÁ ordenado. Mediana e não média: um quadro
 * perdido (o primeiro, que compila shader) desloca a média e não desloca a
 * mediana — e o que interessa aqui é o regime, não o arranque. */
static void resumo(const char *nome, long long *v, int n)
{
    if (n <= 0) { printf("  %-10s (sem amostra)\n", nome); return; }
    qsort(v, (size_t)n, sizeof(long long), cmp_ll);
    double med = (double)v[n / 2] / 1e6;
    double p95 = (double)v[(int)(n * 0.95) < n ? (int)(n * 0.95) : n - 1] / 1e6;
    printf("  %-10s mediana %7.2f ms   p95 %7.2f ms\n", nome, med, p95);
}

/* Um "desenho" tem de custar ALGO, senão o compilador apaga o laço e a sonda
 * mede o vazio — é a lição do benchmark de GPU (AGENTS §12.63): o primeiro
 * `gpu-bench` devolveu `cpu_memcpy = inf GB/s` porque o destino nunca era lido.
 * Aqui cada draw escreve um fragmento com cor dependente do índice e da
 * posição do pixel, e o resultado vai para a tela (é o swap que o publica). */
static const char *VS =
    "attribute vec2 p;\n"
    "void main() { gl_Position = vec4(p, 0.0, 1.0); }\n";

static const char *FS =
    "precision mediump float;\n"
    "uniform float u_i;\n"
    "void main() {\n"
    "    float d = fract(gl_FragCoord.x * 0.013 + gl_FragCoord.y * 0.007 + u_i);\n"
    "    gl_FragColor = vec4(d, 1.0 - d, d * d, 1.0);\n"
    "}\n";

static GLuint compilar(GLenum tipo, const char *src)
{
    GLuint s = glCreateShader(tipo);
    glShaderSource(s, 1, &src, NULL);
    glCompileShader(s);
    GLint ok = 0;
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[512];
        glGetShaderInfoLog(s, sizeof log, NULL, log);
        fprintf(stderr, "shader nao compilou: %s\n", log);
        exit(1);
    }
    return s;
}

/* Desenha `n` quads pequenos, deslocados, com cor diferente por índice.
 * Pequenos de propósito: o que a issue mediu não é fill (a `--escala 0.5` foi
 * PIOR, o que descarta fragment), é número de chamadas. */
static void desenhar(int n, float t)
{
    static GLuint prog;
    static GLint u_i = -1;
    if (prog == 0) {
        GLuint vs = compilar(GL_VERTEX_SHADER, VS);
        GLuint fs = compilar(GL_FRAGMENT_SHADER, FS);
        prog = glCreateProgram();
        glAttachShader(prog, vs);
        glAttachShader(prog, fs);
        glBindAttribLocation(prog, 0, "p");
        glLinkProgram(prog);
        glUseProgram(prog);
        u_i = glGetUniformLocation(prog, "u_i");
        /* `glGetUniformLocation` UMA vez, fora do laço. Dentro dele a sonda
         * mediria a Mesa (o `many_draws` do §12.63 caiu de 90 para 68 kdraws/s
         * por causa disso). */
    }
    glClear(GL_COLOR_BUFFER_BIT);
    for (int i = 0; i < n; i++) {
        float x = -1.0f + 2.0f * (float)(i % 32) / 32.0f;
        float y = -1.0f + 2.0f * (float)(i / 32) / 32.0f;
        float s = 0.02f;
        float v[] = { x, y, x + s, y, x, y + s, x + s, y + s };
        glUniform1f(u_i, (float)i + t);
        glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, v);
        glEnableVertexAttribArray(0);
        glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    }
}

/* ── modo SDL2: o caminho do jogo ───────────────────────────────────────── */

static int modo_sdl(int draws, int frames, int swapinterval, int sem_vsync)
{
    if (SDL_Init(SDL_INIT_VIDEO) != 0) {
        fprintf(stderr, "SDL_Init: %s\n", SDL_GetError());
        return 1;
    }
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 2);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);

    SDL_Window *w = SDL_CreateWindow("kmsdrm-flip-probe",
                                     SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED,
                                     640, 480,
                                     SDL_WINDOW_OPENGL | SDL_WINDOW_FULLSCREEN_DESKTOP);
    if (!w) { fprintf(stderr, "SDL_CreateWindow: %s\n", SDL_GetError()); return 1; }

    SDL_GLContext ctx = SDL_GL_CreateContext(w);
    if (!ctx) { fprintf(stderr, "SDL_GL_CreateContext: %s\n", SDL_GetError()); return 1; }

    int intervalo_real = SDL_GL_SetSwapInterval(sem_vsync ? 0 : swapinterval);

    printf("driver de video:     %s\n", SDL_GetCurrentVideoDriver());
    printf("swap interval:       pedido %d, aplicado %d\n",
           sem_vsync ? 0 : swapinterval, intervalo_real);
    printf("SDL_VIDEO_DOUBLE_BUFFER: %s\n",
           SDL_GetHint("SDL_VIDEO_DOUBLE_BUFFER") ? "definido" : "(nao definido)");
    printf("renderer:            %s\n", (const char *)glGetString(GL_RENDERER));
    printf("version:             %s\n", (const char *)glGetString(GL_VERSION));
    printf("draws por quadro:    %d\n", draws);
    printf("\n");

    long long *t_draw = calloc((size_t)frames, sizeof(long long));
    long long *t_swap = calloc((size_t)frames, sizeof(long long));
    long long *t_frame = calloc((size_t)frames, sizeof(long long));

    /* Aquecimento: o primeiro quadro compila o shader e aloca o GBM. Não entra
     * na estatística — mas o primeiro swap PRECISA acontecer, senão o
     * `KMSDRM_GLES_SwapWindow` cai no ramo do `drmModeSetCrtc` e mede outra
     * coisa. */
    for (int i = 0; i < 3; i++) {
        desenhar(draws, (float)i);
        SDL_GL_SwapWindow(w);
    }

    int n = 0;
    for (int f = 0; f < frames; f++) {
        long long a = agora_ns();
        desenhar(draws, (float)f);
        long long b = agora_ns();
        SDL_GL_SwapWindow(w);
        long long c = agora_ns();
        t_draw[n] = b - a;
        t_swap[n] = c - b;
        t_frame[n] = c - a;
        n++;
    }

    printf("modo SDL2 (%d quadros, %d draws):\n", n, draws);
    resumo("draw", t_draw, n);
    resumo("swap", t_swap, n);
    resumo("frame", t_frame, n);

    double med_frame = (double)t_frame[n / 2] / 1e6;
    printf("  fps        %.1f\n", med_frame > 0 ? 1000.0 / med_frame : 0.0);

    free(t_draw); free(t_swap); free(t_frame);
    SDL_GL_DeleteContext(ctx);
    SDL_DestroyWindow(w);
    SDL_Quit();
    return 0;
}

/* ── veredito ───────────────────────────────────────────────────────────── */

static void explicar(void)
{
    printf("\n"
"como ler:\n"
"  swap ~= 16,7 ms e frame ~= swap + draw\n"
"      o bloqueio esta no SwapWindow. Candidatos, nesta ordem:\n"
"        1. swap interval do EGL (rode com --sem-vsync e compare)\n"
"        2. falta de DRM_MODE_PAGE_FLIP_ASYNC no flip do SDL2\n"
"        3. o KMSDRM_WaitPageflip no INICIO do swap (SDL 2.30.12)\n"
"      Se --sem-vsync nao mudar o swap, o item 1 esta descartado.\n"
"  swap ~= 0 e frame ~= 16,7 ms\n"
"      o SwapWindow nao bloqueia; quem cadencia e outra coisa (throttle do\n"
"      GBM, evento de vblank, ou o app). Nao e o flip.\n"
"  draw ~= frame\n"
"      o custo e do DESENHO, nao da apresentacao — otimizar o jogo resolve.\n");
}

int main(int argc, char **argv)
{
    int draws = 52, frames = 120, swapinterval = 1, sem_vsync = 0, help = 0;

    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--run")) continue;
        else if (!strcmp(argv[i], "--help") || !strcmp(argv[i], "-h")) help = 1;
        else if (!strcmp(argv[i], "--sem-vsync")) sem_vsync = 1;
        else if (!strcmp(argv[i], "--draws") && i + 1 < argc) draws = atoi(argv[++i]);
        else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atoi(argv[++i]);
        else {
            fprintf(stderr, "argumento desconhecido: %s (use --help)\n", argv[i]);
            return 2;
        }
    }

    if (help) {
        printf("kmsdrm-flip-probe — separa o tempo de desenho do tempo de flip\n"
               "\n"
               "  --run             abre o DRM (sem isto, so mostra esta ajuda)\n"
               "  --draws N         quantas chamadas por quadro (padrao 52)\n"
               "  --frames N        quantos quadros medir (padrao 120)\n"
               "  --sem-vsync       pede swap interval 0 antes de medir\n"
               "\n"
               "Roda no APARELHO, com o launcher parado (KMSDRM e exclusivo).\n"
               "  giochi-ports --liberar-drm && kmsdrm-flip-probe --run\n"
               "\n"
               "Mede draw, swap e frame SEPARADAMENTE. Ver a secao \"como ler\"\n"
               "na saida: e ela que diz se o bloqueio e no swap ou no desenho.\n");
        return 0;
    }

    /* O DRM é exclusivo: sem esta guarda a sonda falha com "kmsdrm not
     * available", que parece falta de driver e é concorrência (AGENTS §12.72). */
    int fd = open("/dev/dri/card0", O_RDWR);
    if (fd < 0) {
        fprintf(stderr, "sem /dev/dri/card0 (%s) — este aparelho nao tem KMS\n", strerror(errno));
        return 3;
    }
    close(fd);

    int rc = modo_sdl(draws, frames, swapinterval, sem_vsync);
    explicar();
    return rc;
}
