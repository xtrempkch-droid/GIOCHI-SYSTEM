/*
 * sdl-rotacao-probe — prova que o giro de painel do KMSDRM está do lado certo.
 * =============================================================================
 *
 * Responde a pergunta que o log NÃO responde: "o toolkit girou 270 graus" é uma
 * afirmação sobre a intenção. Se a fórmula do patch trocar o sinal, o toolkit
 * gira 270 no sentido errado — e o sintoma é a tela de cabeça para baixo, que
 * parece idêntica a "não girou" numa cena de jogo qualquer.
 *
 * O critério é o mesmo que o console deu em §12.95: um padrão ASSIMÉTRICO, cujos
 * quatro cantos são distinguíveis. O programa desenha quatro quadrantes com
 * cores diferentes e LEGENDA em cada um; quem lê a captura (`drm-capture
 * --out`) e gira para a vista do usuário tem de ver:
 *
 *     VERMELHO  sup-esq     VERDE    sup-dir
 *     AZUL      inf-esq     MAGENTA  inf-dir
 *
 * Qualquer inversão (horizontal, vertical, ou 180) troca as cores de lugar.
 *
 * Por que existe, se o patch do SDL2 já foi verificado assim: aquele patch e
 * este (SDL3) são arquivos diferentes. Portar a fórmula sem provar que ela
 * apresenta igual é a classe do §12.26 — herdar a conclusão de outro artefato.
 *
 * Compila com o gcc do Buildroot; não entra na imagem.
 *
 *   ./sdl-rotacao-probe [--segundos N] [--sem-video-driver]
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <SDL3/SDL.h>

static void desenha(SDL_Renderer *r, int w, int h)
{
    const SDL_FRect q[4] = {
        { 0,         0,         w / 2.0f, h / 2.0f },   /* sup-esq */
        { w / 2.0f,  0,         w / 2.0f, h / 2.0f },   /* sup-dir */
        { 0,         h / 2.0f,  w / 2.0f, h / 2.0f },   /* inf-esq */
        { w / 2.0f,  h / 2.0f,  w / 2.0f, h / 2.0f },   /* inf-dir */
    };
    /* As cores da legenda, na ordem acima. */
    const SDL_Color cor[4] = {
        { 255,   0,   0, 255 },   /* VERMELHO */
        {   0, 255,   0, 255 },   /* VERDE    */
        {   0,   0, 255, 255 },   /* AZUL     */
        { 255,   0, 255, 255 },   /* MAGENTA  */
    };
    int i;

    SDL_SetRenderDrawColor(r, 0, 0, 0, 255);
    SDL_RenderClear(r);

    for (i = 0; i < 4; i++) {
        SDL_SetRenderDrawColor(r, cor[i].r, cor[i].g, cor[i].b, 255);
        SDL_RenderFillRect(r, &q[i]);
    }

    /* Uma barra branca no TOPO do espaço lógico. É o "para cima" do app: se o
     * giro inverter, ela aparece embaixo. Cor sozinha não distingue 90 de 270
     * quando os quadrantes são simétricos — a barra, sim. */
    {
        SDL_FRect barra = { 0, 0, (float)w, h / 16.0f };
        SDL_SetRenderDrawColor(r, 255, 255, 255, 255);
        SDL_RenderFillRect(r, &barra);
    }
    /* E uma marca preta no canto superior ESQUERDO, dentro da barra, para
     * separar "girado 90" de "espelhado". */
    {
        SDL_FRect marca = { 0, 0, w / 16.0f, h / 16.0f };
        SDL_SetRenderDrawColor(r, 0, 0, 0, 255);
        SDL_RenderFillRect(r, &marca);
    }

    SDL_RenderPresent(r);
}

int main(int argc, char **argv)
{
    SDL_Window *jan = NULL;
    SDL_Renderer *ren = NULL;
    int segundos = 20;
    int i;

    for (i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--segundos") == 0 && i + 1 < argc) {
            segundos = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--help") == 0) {
            printf("uso: %s [--segundos N]\n"
                   "  desenha 4 quadrantes + barra branca no topo do espaco logico\n"
                   "  e segura a tela por N segundos para o drm-capture ler\n", argv[0]);
            return 0;
        }
    }

    if (!SDL_Init(SDL_INIT_VIDEO)) {
        fprintf(stderr, "ERRO: SDL_Init: %s\n", SDL_GetError());
        return 1;
    }

    /* Tamanho da janela: o SDL KMSDRM devolve o modo DO CONECTOR. Com o patch,
     * o patched SDL expõe 1280x720 (o espaço lógico) num painel 720x1280. */
    if (!SDL_CreateWindowAndRenderer("rotacao", 0, 0,
                                     SDL_WINDOW_FULLSCREEN, &jan, &ren)) {
        fprintf(stderr, "ERRO: janela: %s\n", SDL_GetError());
        SDL_Quit();
        return 1;
    }

    {
        int w = 0, h = 0;
        SDL_GetCurrentRenderOutputSize(ren, &w, &h);
        printf("driver de video : %s\n", SDL_GetCurrentVideoDriver());
        printf("espaco logico   : %dx%d\n", w, h);
        /* A propriedade que o patch publica para o app: e' por ela que um app
         * que liga ao framebuffer 0 (PPSSPP) descobre onde desenhar. */
        printf("FBO de rotacao  : %d  (propriedade SDL.window.kmsdrm.rotation_fbo)\n",
               (int) SDL_GetNumberProperty(SDL_GetWindowProperties(jan),
                                           "SDL.window.kmsdrm.rotation_fbo", -1));
        fflush(stdout);
    }

    desenha(ren, 1280, 720);

    /* Segura a tela. O capture roda do lado de fora, por SSH. */
    for (i = 0; i < segundos * 10; i++) {
        SDL_PumpEvents();
        SDL_Delay(100);
    }

    SDL_DestroyRenderer(ren);
    SDL_DestroyWindow(jan);
    SDL_Quit();
    return 0;
}
