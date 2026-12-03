# O flip do KMSDRM soma ao desenho — o que a imagem faz (issue #20)

> Resposta à issue #20, que mediu no X55 o modelo
> `tempo ≈ 16,8 ms + 0,17 ms × draw calls` e registrou, com honestidade, o que
> **não** conseguiu separar: se o bloqueio está no driver, na configuração do
> SDL2 ou no `direct-to-display`, "não foi possível separar sem acesso ao
> `GIOCHI-SYSTEM`".
>
> Este documento é esse acesso. Ele **não** traz uma correção — traz o que o
> fonte do SDL2 que nós empacotamos faz, e uma sonda que separa os ingredientes
> no aparelho. A conclusão sai dos números, e é por isso que ela não está aqui.

## 1. Qual SDL2 está na imagem

**2.30.12**, de `package/sdl2` do Buildroot 2025.02, compilado com
`--enable-video-kmsdrm` + `--enable-video-opengles` + `--enable-alsa`
(`config/package-overrides.mk` acrescenta `--enable-video-dummy`, e é o único
ajuste nosso no pacote).

Verificação rápida no aparelho: `giochi-selftest` imprime a versão do
`libSDL2-2.0.so.0`, e ela é `2.30.12`.

## 2. As opções de KMSDRM que existem — e as que não existem

O pedido 1 da issue propõe verificar "se o backend está a usar
`eglSwapInterval(0)` com page flip assíncrono". Medido em
`include/SDL_hints.h` da 2.30.12, existem **duas** hints de KMSDRM:

```text
SDL_KMSDRM_REQUIRE_DRM_MASTER   (linha 1238)
SDL_KMSDRM_DEVICE_INDEX         (linha 2674)
```

**Não existe** `SDL_VIDEO_KMSDRM_*` para troca assíncrona, nem para
`direct-to-display`, nem hint que ligue `DRM_MODE_PAGE_FLIP_ASYNC`. O pedido 2
da issue ("avaliar `SDL_VIDEO_KMSDRM_...` ou `drmModeAtomicCommit` com
`ATOMIC_NONBLOCK`") **não tem símbolo** nesta versão: o único caminho é o que o
código faz sozinho, descrito abaixo.

## 3. O que o `KMSDRM_GLES_SwapWindow` faz, linha por linha

`sdl2-2.30.12/src/video/kmsdrm/SDL_kmsdrmopengles.c`, função na linha 89:

| Passo | Linha | O que faz | Bloqueia? |
| --- | --- | --- | --- |
| 1 | 115 | `KMSDRM_WaitPageflip` — espera o flip **anterior** | **sim**, se houver um pendente |
| 2 | 124-127 | libera o BO antigo, `bo = next_bo` | não |
| 3 | 136 | `eglSwapBuffers` | depende do swap interval |
| 4 | 145 | `gbm_surface_lock_front_buffer` | **sim**, se não houver BO livre |
| 5 | 163 | `drmModeSetCrtc` (só no **primeiro** swap) | sim, uma vez |
| 6 | 181 | `drmModePageFlip(...)` | **não** — enfileira e volta |
| 7 | 199 | `if (windata->double_buffer) WaitPageflip` | **sim**, e é opt-in |

Duas coisas caem do código, e as duas importam para a issue:

**O `drmModePageFlip` já não bloqueia.** O próprio comentário na linha 168 diz:
*"drmModePageFlip() never blocks, it just issues the flip"*. Quem espera é o
passo 1 — e ele espera o flip **anterior**, que é a forma correta de não
sobrecarregar o CRTC.

**O `double_buffer` do SDL2 é o oposto do que se quer.** Ele vem de
`SDL_VIDEO_DOUBLE_BUFFER` (`SDL_kmsdrmvideo.c:1510-1512`) e, quando ligado,
acrescenta um `WaitPageflip` **imediatamente** depois de enfileirar o flip
(linha 199) — em vez de sobrepor desenho e vblank, ele dobra a espera. **Nós não
o ligamos** (`giochi-init` só exporta `SDL_VIDEODRIVER`), e a sonda reporta se
alguém o ligou no ambiente.

**O `DRM_MODE_PAGE_FLIP_ASYNC` já é usado quando dá.** Linha 177:

```c
if (_this->egl_data->egl_swapinterval == 0 && viddata->async_pageflip_support) {
    flip_flags |= DRM_MODE_PAGE_FLIP_ASYNC;
}
```

Ou seja: o flip assíncrono já existe nesta versão, condicionado ao
`egl_swapinterval == 0` **e** ao driver anunciar suporte. Onde ele é decidido:
`async_pageflip_support` vem de `drmGetCap(fd, DRM_CAP_ASYNC_PAGE_FLIP, ...)` em
`SDL_kmsdrmvideo.c`. Se o panfrost/rockchip-drm não anunciar a capability, o
`ASYNC` nunca entra — e **isso é medível no aparelho** com a sonda, porque ela
reporta o resultado do pedido de swap interval e o caminho tomado.

## 4. O que isso não responde, e é o que importa

O modelo medido é **aditivo**: `16,8 + 0,17 × draws`. Se o passo 1 espera o flip
anterior e o desenho acontece entre dois swaps, o tempo por quadro deveria ser
**16,7 ms fixos** (o vblank), não a soma. A soma aparece quando uma destas é
verdade:

| Hipótese | O que a sonda mostra |
| --- | --- |
| **A.** o `eglSwapBuffers` (passo 3) bloqueia até o vblank | `swap` ≈ 16,7 ms e `--sem-vsync` **não muda** |
| **B.** o `eglSwapBuffers` bloqueia pelo swap interval | `swap` ≈ 16,7 ms e `--sem-vsync` **derruba** |
| **C.** o `lock_front_buffer` (passo 4) espera um BO | `swap` ≈ 16,7 ms, com ou sem vsync, e o `draw` também cresce |
| **D.** nada disso; o gargalo é o desenho | `draw` ≈ `frame`, `swap` ≈ 0 |

Nenhuma das quatro se distingue olhando o jogo, e é exatamente por isso que a
issue parou onde parou.

## 5. A sonda

```bash
bash scripts/kmsdrm-flip-probe.sh powkiddy-x55          # compila
bash scripts/kmsdrm-flip-probe.sh powkiddy-x55 --run    # compila e roda
bash scripts/kmsdrm-flip-probe.sh powkiddy-x55 --run --sem-vsync
bash scripts/kmsdrm-flip-probe.sh powkiddy-x55 --run --draws 0
```

Ela mede **três séries separadas** por quadro — `draw`, `swap`, `frame` — e
publica mediana e p95. A leitura está na própria saída (`como ler`), e o
cabeçalho do [`kmsdrm-flip-probe.c`](../scripts/kmsdrm-flip-probe.c) explica o
mapeamento número → hipótese.

Compila contra o **sysroot do Buildroot** do aparelho (não contra o host), e
recusa rodar sem ele: é o §12.54, e a diferença entre medir o nosso panfrost e
medir o Mesa do desktop.

Quatro cuidados que o código tem, e o motivo de cada um:

| Cuidado | Por quê |
| --- | --- |
| `glGetUniformLocation` **fora** do laço | dentro, mede a Mesa: o `many_draws` do §12.63 caiu de 90 para 68 kdraws/s |
| cada draw muda a cor por uniform **e** o shader lê `gl_FragCoord` | sem isso o driver troca o tile por um `clear` e elimina os `n-1` primeiros desenhos |
| mediana, não média | o primeiro quadro compila shader e aloca BO; a média mede o arranque |
| `--run` obrigatório | o DRM é exclusivo, e `--help` não pode derrubar a interface (§12.45) |

## 6. O que fazer com o resultado

O critério de aceitação da issue
(`--frames 600 --tela corrida --piloto --json --sem-som` passar de 36 para
≥55 fps) depende da hipótese:

| Sonda diz | Caminho |
| --- | --- |
| **B** (swap interval) | `SDL_GL_SetSwapInterval(0)` no app **ou** `vblank_mode=0` no ambiente do launcher — os dois cabem sem tocar na imagem |
| **A** (EGL bloqueia sem vsync) | é o driver: checar `DRM_CAP_ASYNC_PAGE_FLIP` no panfrost e, se faltar, é patch de kernel — decisão de plataforma, não de app |
| **C** (GBM sem BO livre) | pedir mais buffers na `gbm_surface_create` (hoje o SDL2 usa a criação padrão, sem `GBM_FORMAT_MODIFIER`); exige mudar o SDL2, e é o caso mais caro |
| **D** (é desenho) | otimizar o jogo: nenhuma mudança de imagem resolve |

**Nenhuma dessas quatro está afirmada aqui como a causa.** O que este documento
faz é dizer qual número responde qual pergunta, para a próxima medição custar
uma execução em vez de uma sessão.

## 7. O que não foi medido

- **Nada rodou no aparelho.** O X55 estava com outra equipe, e a sonda foi
  compilada mas não executada. O binário compila para `ARM aarch64` e todas as
  `NEEDED` estão no `target/` do build — o que prova que ele **carrega**, não o
  que ele mede.
- **Se o `rockchip-drm`/panfrost anuncia `DRM_CAP_ASYNC_PAGE_FLIP`.** É uma
  linha no aparelho (`modetest -c`, ou a própria sonda, que reporta o intervalo
  aplicado), e não foi lida.
- **O `--escala 0.5` ser pior que 1,0**, que a issue registrou. Nenhuma das
  quatro hipóteses acima explica isso sozinha; pode ser um segundo efeito
  (upscaler do app). Fica como pergunta aberta, e a sonda não a responde.
