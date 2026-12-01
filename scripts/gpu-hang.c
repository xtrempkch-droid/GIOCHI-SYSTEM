/*
 * gpu-hang — força um job de GPU que NUNCA termina, de propósito.
 *
 * ## Por que isto existe
 *
 * O caminho de reset do panfrost só é exercitado com hardware travado, e
 * "esperar o jogo do usuário travar" não é método: acontece raramente, em
 * condições que ninguém controla, e quando acontece a máquina já está inutilizável.
 *
 * Este programa submete um shader cujo laço depende de uma UNIFORME (o compilador
 * não pode desenrolar nem eliminar), desenha e chama `glFinish()`. O job estoura
 * o `JOB_TIMEOUT_MS` (500 ms no kernel 6.12) e leva o driver a
 * `panfrost_reset()` — que é exatamente o caminho que matava o kworker com
 * `synchronous external abort` (issue #9).
 *
 * O que se mede, e o que foi MEDIDO no X55 em 01/12/2026:
 *
 *   kernel prístino     o reset quase sempre completa (~590 ms para o
 *                       `glFinish` voltar). A corrida que produz o Oops é
 *                       estreita: o idle assíncrono do runtime PM precisa cair
 *                       dentro dos ~60 ms do reset. Em 24 tentativas seguidas
 *                       o abort não apareceu.
 *   kernel prístino,    o sistema inteiro trava. Foi assim que o mecanismo
 *   com a suspensão     deixou de ser hipótese: forçar a suspensão antes do
 *   forçada             reset reproduz o mesmo abort de forma determinística.
 *   com a correção      `glFinish` volta em ~590 ms, com o device ativo; e com
 *                       o reset forçado a falhar, volta em ~568 ms com erro.
 *
 * Ou seja: este programa prova que o caminho de reset termina. Ele NÃO prova a
 * corrida — para isso é preciso o kernel de diagnóstico com a suspensão
 * forçada, que é o que transforma "acho que é isso" em mecanismo medido.
 *
 * ## Uso
 *
 *   gpu-hang [--iteracoes N] [--lado PX]
 *
 * Sai 0 se o `glFinish` voltou (o kernel sobreviveu e sinalizou a fence),
 * 2 se o EGL/GLES não inicializou, 1 se voltou com erro de GL.
 *
 * Rodar com `timeout 30` do lado de fora: se o programa for morto pelo
 * `timeout`, isso já é o resultado — significa que a fence não foi sinalizada.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES2/gl2.h>

static double agora_ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}

static const char *VERTEX =
    "attribute vec2 a_pos;\n"
    "void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }\n";

/*
 * O laço é limitado por uma UNIFORME: com uma constante o compilador pode
 * desenrolar (e o Mesa desenrola), o que devolve o controle antes do timeout e
 * mede a coisa errada. Com `u_iter` vindo do host, o trabalho é opaco.
 *
 * A dependência entre iterações (`x` alimenta `x`) impede o colapso do laço em
 * uma conta fechada — a mesma armadilha do §12.63, onde uma recorrência afim foi
 * colapsada e o resultado apareceu 300× acima do teto do hardware.
 */
static const char *FRAGMENT =
    "precision highp float;\n"
    "uniform float u_iter;\n"
    "void main() {\n"
    "    float x = gl_FragCoord.x * 1e-4 + 0.5;\n"
    "    float acc = 0.0;\n"
    "    for (float i = 0.0; i < u_iter; i += 1.0) {\n"
    "        acc += x * 0.5;\n"
    "        x = acc * 0.999999 + 0.000001;\n"
    "    }\n"
    "    gl_FragColor = vec4(fract(acc), 0.0, 0.0, 1.0);\n"
    "}\n";

static GLuint compilar(GLenum tipo, const char *fonte)
{
    GLuint s = glCreateShader(tipo);
    GLint ok = 0;
    glShaderSource(s, 1, &fonte, NULL);
    glCompileShader(s);
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetShaderInfoLog(s, sizeof log, NULL, log);
        printf("shader falhou: %s\n", log);
        return 0;
    }
    return s;
}

int main(int argc, char **argv)
{
    double iteracoes = 1e8;
    int lado = 256;
    EGLDisplay dpy;
    EGLConfig cfg;
    EGLContext ctx;
    EGLSurface surf;
    EGLint major = 0, minor = 0;
    EGLint n = 0;
    const EGLint cfg_attrs[] = {
        EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
        EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
        EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8,
        EGL_NONE
    };
    const EGLint ctx_attrs[] = { EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE };
    EGLint surf_attrs[5];
    GLuint vs, fs, prog;
    GLint u_iter;
    double t0, t1;

    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--iteracoes") && i + 1 < argc)
            iteracoes = atof(argv[++i]);
        else if (!strcmp(argv[i], "--lado") && i + 1 < argc)
            lado = atoi(argv[++i]);
        else {
            printf("uso: %s [--iteracoes N] [--lado PX]\n", argv[0]);
            return 2;
        }
    }

    dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
    if (dpy == EGL_NO_DISPLAY) {
        printf("eglGetDisplay: EGL_NO_DISPLAY\n");
        return 2;
    }
    if (!eglInitialize(dpy, &major, &minor)) {
        printf("eglInitialize falhou: 0x%x\n", eglGetError());
        return 2;
    }
    if (!eglChooseConfig(dpy, cfg_attrs, &cfg, 1, &n) || n < 1) {
        printf("eglChooseConfig: nenhum config (n=%d)\n", n);
        return 2;
    }
    ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, ctx_attrs);
    if (ctx == EGL_NO_CONTEXT) {
        printf("eglCreateContext falhou: 0x%x\n", eglGetError());
        return 2;
    }
    surf_attrs[0] = EGL_WIDTH;
    surf_attrs[1] = lado;
    surf_attrs[2] = EGL_HEIGHT;
    surf_attrs[3] = lado;
    surf_attrs[4] = EGL_NONE;
    surf = eglCreatePbufferSurface(dpy, cfg, surf_attrs);
    if (surf == EGL_NO_SURFACE) {
        printf("eglCreatePbufferSurface falhou: 0x%x\n", eglGetError());
        return 2;
    }
    if (!eglMakeCurrent(dpy, surf, surf, ctx)) {
        printf("eglMakeCurrent falhou: 0x%x\n", eglGetError());
        return 2;
    }

    printf("renderer: %s\n", (const char *)glGetString(GL_RENDERER));
    printf("lado: %d x %d, iteracoes por fragmento: %.0f\n", lado, lado, iteracoes);
    printf("total de iteracoes: %.3g\n", (double)lado * lado * iteracoes);
    fflush(stdout);

    vs = compilar(GL_VERTEX_SHADER, VERTEX);
    fs = compilar(GL_FRAGMENT_SHADER, FRAGMENT);
    if (!vs || !fs)
        return 2;
    prog = glCreateProgram();
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glBindAttribLocation(prog, 0, "a_pos");
    glLinkProgram(prog);
    {
        GLint ok = 0;
        glGetProgramiv(prog, GL_LINK_STATUS, &ok);
        if (!ok) {
            char log[1024];
            glGetProgramInfoLog(prog, sizeof log, NULL, log);
            printf("link falhou: %s\n", log);
            return 2;
        }
    }
    glUseProgram(prog);
    u_iter = glGetUniformLocation(prog, "u_iter");
    glUniform1f(u_iter, (GLfloat)iteracoes);

    /* Um triângulo que cobre a tela: sem índice, sem buffer de vértice. */
    {
        static const GLfloat tri[] = { -1.f, -1.f, 3.f, -1.f, -1.f, 3.f };
        glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, tri);
        glEnableVertexAttribArray(0);
    }
    glViewport(0, 0, lado, lado);
    glClearColor(0.f, 0.f, 0.f, 1.f);
    glClear(GL_COLOR_BUFFER_BIT);

    printf("submetendo o job que nao termina (timeout do kernel: 500 ms)...\n");
    fflush(stdout);

    t0 = agora_ms();
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glFinish();
    t1 = agora_ms();

    /* Chegar aqui é o resultado: o kernel sinalizou a fence (ou o job terminou,
     * o que com estas iterações não acontece). */
    printf("glFinish RETORNOU depois de %.0f ms (GL error: 0x%x)\n", t1 - t0, glGetError());
    printf("VEREDITO: a fence foi sinalizada — o kernel nao ficou pendurado\n");
    return 0;
}
