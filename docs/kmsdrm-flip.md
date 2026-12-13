# O flip do KMSDRM soma ao desenho? — o que a imagem faz (issue #20)

> Resposta à issue #20, que mediu no X55 o modelo
> `tempo ≈ 16,8 ms + 0,17 ms × draw calls` e registrou, com honestidade, o que
> **não** conseguiu separar: se o bloqueio está no driver, na configuração do
> SDL2 ou no `direct-to-display`, "não foi possível separar sem acesso ao
> `GIOCHI-SYSTEM`".
>
> Este documento é esse acesso. Ele **não** traz uma correção — traz o que o
> fonte do SDL2 que nós empacotamos faz, uma sonda que separa os ingredientes no
> aparelho, e (§5-A) a primeira medição dela.
>
> **O que já se sabe, medido no R35S com o mesmo SDL2 2.30.12: o flip NÃO soma
> ao desenho.** `draw + swap` fica em 16,7 ms enquanto o desenho couber no
> quadro, e `frame = max(16,67, draw + 1,3)`. O swap interval está em 0 e pedir
> 0 não muda nada. O `neon-drift` do X55 soma porque **algo do X55** serializa —
> e as duas candidatas estão no §5-A, cada uma com o teste que a distingue.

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

## 5-A. MEDIDO no R35S (03/12/2026): o SDL2 faz *pipelining* correto

Rodado no **R35S** (Mali-G31), com a sonda que este documento descreve,
`--frames 60` por série, mediana de cada uma. É outro SoC — e é justamente por
isso que a medição vale: ela separa o que é do **código** do que é do
**aparelho**.

```
driver de video:     KMSDRM
renderer:            Mali-G31 (Panfrost)
version:             OpenGL ES 3.1 Mesa 24.0.9
swap interval:       pedido 1, aplicado 0
```

A curva, série por série:

| draws | `draw` ms | `swap` ms | `draw+swap` | `frame` ms | fps |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0,56 | 16,12 | 16,68 | **16,68** | 60,0 |
| 50 | 1,92 | 14,72 | 16,64 | 16,67 | 60,0 |
| 150 | 3,28 | 13,48 | 16,76 | 16,68 | 60,0 |
| 300 | 5,17 | 11,56 | 16,73 | 16,68 | 60,0 |
| 600 | 7,23 | 9,52 | 16,75 | 16,67 | 60,0 |
| 1200 | 10,34 | 6,36 | 16,70 | 16,66 | 60,0 |
| 1800 | 13,02 | 3,75 | 16,77 | 16,69 | 59,9 |
| 2400 | 17,32 | 1,27 | 18,59 | **18,78** | 53,2 |
| 3600 | 24,67 | 1,56 | 26,23 | **26,30** | 38,0 |

Duas leituras, e as duas importam:

**1. `draw + swap` fica entre 16,64 e 16,77 ms — constante.** Enquanto o desenho
couber no quadro, o `swap` **absorve** exactamente o tempo de desenho: 16,12 +
0,56, 14,72 + 1,92, 11,56 + 5,17, 6,36 + 10,34, 3,75 + 13,02. Isso é
*pipelining*: o app desenha enquanto o buffer anterior está na tela, e o swap
espera só o que falta até o vblank. **A soma não cresce com o desenho — o swap
encolhe.**

**2. `frame = max(16,67, draw + ~1,3 ms)`.** A transição é limpa: 1800 draws
(13,02 ms) ainda cabem no vblank; 2400 (17,32 ms) estouram, e o quadro passa a
ser `draw + 1,27`. É o modelo de um pipeline saudável, não o de um flip aditivo.

A repetição de `--draws 1800` deu `13,09 / 3,58 / 16,67` — dentro de 1% da
primeira, então a série é reprodutível nesta placa.

### O swap interval está morto, e isso foi medido, não deduzido

A hipótese **B** da issue era "o EGL está com swap interval 1, então o
`SwapWindow` espera o vblank e depois o flip espera de novo". Duas medições a
fecham:

| `--draws` | `swap` com intervalo 1 aplicado 0 | `swap` com `--sem-vsync` | diferença |
| ---: | ---: | ---: | ---: |
| 0 | 16,12 ms | 16,14 ms | 0,1% |
| 300 | 11,56 ms | 11,55 ms | 0,1% |
| 1800 | 3,75 ms | 3,52 ms | 6% (e o `frame` é 16,69 × 16,67) |
| 3600 | 1,56 ms | 1,56 ms | 0% |

Ou seja: **`pedido 0, aplicado 0` não muda nada**. O `drmModePageFlip` do
panfrost espera o vblank de qualquer jeito — o que é o comportamento correcto de
um flip com vsync, e não um bloqueio duplo.

### O que isso prova, e o que deixa de ser hipótese

| Antes | Agora |
| --- | --- |
| "o flip soma ao desenho" poderia ser do SDL2 | **não é.** Com o mesmo SDL2 2.30.12, no G31, a soma é constante |
| **B** (swap interval do EGL) podia ser a causa | **descartada**, com a tabela acima: pedir 0 não muda o resultado |
| o `KMSDRM_WaitPageflip` no início do swap podia ser o gargalo | **descartado**: no G31 ele espera o vblank e o desenho cabe *dentro* dessa espera |

Consequência prática: **`SDL_GL_SetSwapInterval(0)` no jogo não resolve nada** —
já está efectivamente em 0. Se a equipe do `neon-drift` ia por esse caminho,
poupa a tentativa.

### O que sobra: é do X55

O `frame` do X55 medido na issue é **aditivo** (`16,8 + 0,17 × draws`) e o do
R35S é `max(16,7, draw + 1,3)`. Mesmo binário de SDL2, mesma Mesa. As duas
diferenças de hardware entre as placas, e o teste de cada:

| Diferença | Por que poderia serializar | Como distinguir no X55 |
| --- | --- | --- |
| painel **720x1280 retrato** (a app renderiza 1280x720 paisagem) vs 640x480 paisagem nativo no R35S | qualquer rotação/transformação de quadro inteiro é uma passagem por pixel que **só pode começar depois** de o desenho terminar — e aí soma | `--draws 0` no X55: se o `swap` for **maior** que os 16,12 ms de cá, o custo é por pixel; se for igual, é serialização |
| **G52** vs G31 | o panfrost do G52 pode esperar a GPU ficar ociosa antes do flip (flush de cache/tile) | `--draws 0` com um `glFinish` explícito antes do swap: se o tempo saltar, é espera de GPU |

**Nenhuma das duas está afirmada como a causa.** O que a medição fez foi
**retirar o SDL2 e o swap interval da lista** — e isso é metade do caminho, com
prova.

### O que NÃO foi medido

- **O X55.** É o aparelho da issue, e não estava disponível. O que roda aqui é a
  sonda; rodá-la lá é o que fecha a issue.
- **O `neon-drift` em si.** A sonda desenha quads sintéticos; ela mede o
  *stack*, não o jogo. Se o jogo tiver um `glFinish` ou um
  `glReadPixels` por quadro, o comportamento dele é outro — e é a primeira coisa
  a olhar quando o `draw` do jogo for maior que o da sonda.

## 5-B. MEDIDO no X55 (13/12/2026): a soma da issue #20 não se reproduz

O relato da `neon-drift` (`GIOCHI-GAMES`) media `tempo ≈ 16,8 ms + 0,17 ms ×
draws`, com 36 fps a 52 draws. A mesma sonda, no **aparelho do relato**, com o
`libSDL2` desta árvore:

| draws | `draw` | `swap` | `draw + swap` | `frame` | fps |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 52 | 1,52 ms | 15,16 ms | **16,68 ms** | 16,69 ms | **59,9** |
| 200 | 4,26 ms | 12,42 ms | **16,68 ms** | 16,69 ms | **59,9** |
| 52 + `--sem-vsync` | 1,32 ms | 15,37 ms | **16,69 ms** | 16,69 ms | **59,9** |

`swap` **absorve** o `draw`: 15,16 + 1,52 = 12,42 + 4,26 = 16,68 ms. É
*pipelining*, igual ao R35S — e com **quatro vezes** os draws do relato.

A fórmula do relato preveria 50,8 ms e 19,7 fps com 200 draws. O medido é
16,69 ms e 59,9 fps. E o `--escala 0.5` piorar (34,9 contra 36) é assinatura de
gargalo de **CPU**, não de fill: reduzir a resolução não reduz o custo de
submeter draw call.

**O que fica sem resposta:** o `neon-drift` não estava instalado no aparelho, e
o binário dele não foi medido. As duas explicações prováveis são de quem mede —
`ms_cpu` somado ao vblank em vez do intervalo entre apresentações, ou custo de
CPU que o `pipelining` esconde do `frame` mas não do relógio do app.

## 6. O que fazer com o resultado

O critério de aceitação da issue
(`--frames 600 --tela corrida --piloto --json --sem-som` passar de 36 para
≥55 fps) depende da hipótese:

| Sonda diz | Caminho |
| --- | --- |
| **B** (swap interval) | ~~`SDL_GL_SetSwapInterval(0)`~~ — **já descartada pela medição**: o driver aplica 0 mesmo quando se pede 1 |
| **A** (EGL bloqueia sem vsync) | é o driver: checar `DRM_CAP_ASYNC_PAGE_FLIP` no panfrost e, se faltar, é patch de kernel — decisão de plataforma, não de app |
| **C** (GBM sem BO livre) | pedir mais buffers na `gbm_surface_create` (hoje o SDL2 usa a criação padrão, sem `GBM_FORMAT_MODIFIER`); exige mudar o SDL2, e é o caso mais caro |
| **D** (é desenho) | otimizar o jogo: nenhuma mudança de imagem resolve |

**Nenhuma dessas quatro está afirmada aqui como a causa.** O que este documento
faz é dizer qual número responde qual pergunta, para a próxima medição custar
uma execução em vez de uma sessão.

## 7. O que não foi medido

- **O X55.** Rodou no R35S, que era o aparelho ligado na bancada. A conclusão
  que isso permite ("não é o SDL2") é forte porque o SDL2 é o mesmo; o que ela
  **não** permite é dizer qual dos dois candidatos do §5-A é o do X55.
- **Se o `rockchip-drm`/panfrost do X55 anuncia `DRM_CAP_ASYNC_PAGE_FLIP`.** No
  R35S o `async_pageflip_support` não foi lido directamente; o que se mediu é a
  consequência (o swap espera o vblank, e o desenho cabe nele).
- **O `--escala 0.5` ser pior que 1,0**, que a issue registrou. Nenhuma das
  quatro hipóteses acima explica isso sozinha; pode ser um segundo efeito
  (upscaler do app). Fica como pergunta aberta, e a sonda não a responde.
