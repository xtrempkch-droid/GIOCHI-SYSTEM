# Rotação de tela — o DTB é a fonte, e o contrato para os apps

> Medido na X55 em 03/12/2026 (issue #22). O `fbcon=rotate:3` foi **removido**
> da linha de comando: ele era uma segunda fonte que mascarava o device tree.

## 1. O fato

O painel da X55 é MIPI-DSI **720×1280 retrato**. O aparelho é usado em
paisagem, então a imagem precisa ser girada 270° no sentido anti-horário (ou
90° no horário). Quem declara isso é o **device tree**, na propriedade
`rotation` do nó do painel:

```console
$ od -An -tx1 /proc/device-tree/dsi@fe060000/panel@0/rotation
 00 00 01 0e        # u32 big-endian = 270
```

A convenção é **graus no sentido anti-horário** (`of_drm_get_panel_orientation`,
em `drivers/gpu/drm/drm_panel.c`). Valores: `0`, `90`, `180`, `270`.

O `fbcon=rotate:N` da linha de comando **não existe mais**. Ele era uma cópia
manual desse valor, e era a cópia que vencia: mudar o DT sozinho não mudava a
tela.

## 2. O caminho que o kernel faz

```text
DTB: panel@0/rotation = <270>
        │
        ├─ panel-himax-hx8394 (get_orientation)
        │     └─ panel_bridge ──▶ conector DRM
        │            propriedade "panel orientation" = Left Side Up
        │            (para apps que falam KMS/DRM — é o contrato padrão)
        │
        └─ drm_fb_helper (drm_setup_crtcs_fb)
               drm_client_rotation() só aceita 0/180 em plano primário
               → fbcon_rotate_hint = FB_ROTATE_CCW (3)
               → /sys/class/graphics/fbcon/rotate = 3
```

O `fbcon` gira em software quando assume o console (`DEFERRED_TAKEOVER`); o
`/etc/giochi/rotacao` (abaixo) leva o mesmo valor para quem não fala DRM.

## 3. O contrato para os apps

O build grava, a partir do DTB:

```console
$ cat /etc/giochi/rotacao
graus=0
painel_graus=270
sdl=270
fbcon=3
origem=dtb
```

- `graus` — **o que o APP precisa girar**. É 0 quando o toolkit já gira; numa
  imagem sem o patch do `libSDL2` era a rotação do painel.
- `painel_graus` — a rotação do painel, em graus anti-horários, igual ao DT.
  É o **fato do hardware**, e é com ele que os gates comparam.
- `sdl` — quanto o `libSDL2` desta imagem aplica sozinho.
- `fbcon` — o valor equivalente de `fbcon/rotate` (`painel_graus / 90`).
- `origem=dtb` — diz que o valor não é um palpite.

**Duas rotações, e confundi-las custa 180° fora.** Se `sdl` e `graus` forem
ambos diferentes de zero, o app gira por cima do que o toolkit já girou. O
`giochi-selftest` avisa nesse caso, e o `giochi-orientacao` mostra as três.

Imagem de campo não tem as chaves novas: ali `graus` era a do painel, e os dois
formatos continuam válidos de propósito — build novo e imagem antiga convivem.

Quem desenha por KMS pode ler a propriedade **"panel orientation"** do conector
(`drmModeObjectGetProperties`); o arquivo é o caminho barato para quem não quer
falar ioctl. Os dois vêm do mesmo lugar.

## 4. A armadilha: `fb0/rotate` NÃO é a rotação do console

```console
$ cat /sys/class/graphics/fb0/rotate     -> 0
$ cat /sys/class/graphics/fbcon/rotate   -> 3
```

`fb0/rotate` é o `var.rotate` do fbdev (`fbsysfs.c`), e o emulador DRM do fbdev
deixa esse campo em `0` (`drm_fb_helper.c`). Quem gira é a camada `fbcon`, e o
resultado dela aparece em `fbcon/rotate`. Escolher `fb0/rotate` desenha em
retrato num painel usado em paisagem — o desenho existe, está nítido, e está
deitado.

## 5. Rotação em hardware: não existe para tela cheia linear

Lido no kernel 6.12 (`rockchip_drm_vop2.c`, `rockchip_vop2_reg.c`): no RK3566
só os planos **Cluster** (OVERLAY, buffers **AFBC**) aceitam `ROTATE_90|270`;
os planos primários (`Smart`/`Esmart`) só aceitam `REFLECT_Y`. Um framebuffer
linear XRGB — o de SDL/KMSDRM, PortMaster e da engine — **não gira no scanout**.

Portanto **quem gira é o toolkit ou o app** — o scanout não gira nenhum dos
dois. Nesta imagem quem gira é o `libSDL2` (patch abaixo), então app que roda
por SDL2 **não deve girar nada**; app KMS puro gira o próprio conteúdo.

### O patch do `libSDL2` no KMSDRM

`buildroot-external/patches/sdl2/0001-kmsdrm-rotacao-do-painel.patch`: o app
desenha num FBO do tamanho lógico e o swap apresenta a textura girada no
framebuffer do GBM. A detecção é pela propriedade DRM `panel orientation` — não
há lista de aparelhos, e painel paisagem (R35S, X35H) não muda uma linha de
comportamento. `SDL_VIDEO_KMSDRM_ROTATE=0|90|180|270` sobrepõe, para A/B.

**A armadilha que custou a issue #24 (13/12):** os objetos GL (FBO, textura,
programa, VBO) eram criados em `KMSDRM_GLES_CreateContext`, e **criar o
contexto não o deixa corrente no KMSDRM** — quem liga o contexto à superfície
é o `MakeCurrent`. Os objetos nasciam sem contexto e o draw com eles mandava a
GPU ler descritor não mapeado: `Unhandled Page fault ... TRANSLATION_FAULT_1`,
uma vez a cada dois quadros, tela piscando e preta. A criação foi para o
`MakeCurrent`.

**O FBO tem de nascer nos DOIS pontos (19/12):** com a criação só no
`MakeCurrent` o FBO **nunca nascia** no renderer `opengles2` — logo após
`SDL_GL_CreateContext` o SDL considera o contexto corrente e o
`SDL_GL_MakeCurrent` seguinte cai no atalho "já é corrente", sem chamar o
driver. Sem FBO, `rot_apresenta` saía cedo e a tela ficava sem giro (o
launcher desenhava 720x720 no canto inferior esquerdo do buffer 720x1280). O
`CreateContext` cria (onde o `SDL_EGL_CreateContext` já terminou em
`eglMakeCurrent`) e o `MakeCurrent` fica de reserva para quem troca de
contexto depois.

**O blit devolve o estado GL inteiro (20/12, "os jogos não abrem"):** salva e
restaura programa, framebuffer, viewport, textura ativa, `TEXTURE_BINDING_2D`
da unidade 0, `ARRAY_BUFFER` **sempre** (inclusive quando o app tinha 0 — o
`if (vbo_antes)` de antes deixava o `rot_vbo` ligado e o `glVertexAttribPointer`
com ponteiro de CPU do renderer GLES2 do SDL virava um offset dentro de 64
bytes: o trace do panfrost mostrou `ATTRIBUTE_BUFFER ... Size 82270656`),
os dois atributos de vértice que usa (enable, size, type, stride, normalized,
pointer e o buffer ligado) e as capacidades `DEPTH_TEST`/`BLEND`/
`SCISSOR_TEST`/`CULL_FACE`. O `glBufferData` só roda quando o giro ou o
tamanho mudam (reeleção de BO por quadro dava page fault).

**`glBindFramebuffer(0)` é redirecionado para o FBO de rotação (20/12):** o
FBO só vale para quem desenha no framebuffer corrente. O glow da engine liga
explicitamente ao 0 (`gl.bind_framebuffer(glow::FRAMEBUFFER, None)`), desenhava
na janela e o swap apresentava o FBO vazio — tela preta com o jogo rodando
(`giochi-cobrinha` vivo, master do DRM, log normal, scanout 100% preto).
`SDL_GL_GetProcAddress` (que é por onde o app recebe as funções GL) devolve,
para `glBindFramebuffer`, um redirecionador que mapeia `0` → FBO de rotação
quando ele existe. O próprio blit usa o ponteiro real
(`_this->GL_GetProcAddress`), senão ligaria o FBO que está amostrando.

Medido no X55 em 20/12/2026 (libSDL2 md5 `b2092df0…`): `sdltest` textura 60
quadros 0 page faults (eram 30); launcher 0 faults, vista 88% da referência;
`cobrinha` e `neon-drift` desenham; PPSSPP 2.0.1 desenha (SDL3 embutido, fora
deste patch).

**Contraprova num app independente (20/12/2026):** o RetroArch rodado com
`video_driver = "gl"` + `video_context_driver = "gl_sdl"` passa pelo SDL2
KMSDRM e aparece girado (1280×720 na vista, `KMSDRM: FBO de 1280x720 criado para
o app`); com o `glcore` do pacote — que usa KMS/EGL próprio — não gira. Ver
[`retroarch.md`](retroarch.md) §5-A.

## 6. Como conferir num aparelho

```sh
# 0. as QUATRO fontes de uma vez, e o veredito
bash scripts/drm-orientation-probe.sh powkiddy-x55 --run

# 1. a fonte
od -An -tx1 /proc/device-tree/*/panel*/rotation       # 00 00 01 0e = 270

# 2. o contrato gravado no build
cat /etc/giochi/rotacao

# 3. o console (se ele assumiu)
cat /sys/class/graphics/fbcon/rotate

# 4. o relatório completo
giochi-selftest    # PASS/ WARN com o DTB, o fbcon e a armadilha do fb0/rotate
```

O probe (`drm-orientation-probe`) imprime a propriedade DRM `panel orientation`,
o `fbcon/rotate`, o `rotation` do DT e o `/etc/giochi/rotacao`, e **falha** (exit
1) quando divergem. Medido no X55 em 03/12/2026 com o DTB da imagem:

```text
conector 52  : connected
  panel orientation = 2 "Left Side Up" → 270°
fbcon/rotate : 3 (× 90 = 270°)
DT rotation  : 270°  (/proc/device-tree/dsi@fe060000/panel@0/rotation)
/etc/giochi/rotacao: graus=270 origem=dtb
OK: DTB 270° = fbcon 3 = DRM 270° = contrato 270°.
```

e com o DTB trocado para `rotation = <90>` (A/B, mesmo aparelho): `panel
orientation = "Right Side Up"`, `fbcon/rotate = 1`, e o probe reprova o contrato
velho com exit 1.

**Não existe arquivo em sysfs para a orientação.** Ela é uma *property* de
conector DRM, alcançável por ioctl (`drmModeObjectGetProperties`). Um app de
verdade (o PortMaster) procura `/sys/class/drm/card*-*/panel_orientation`,
não acha, e cai num fallback "modo retrato ⇒ 270°" — que acerta neste painel e
erraria num DTB com `rotation = <90>`. Para app, use `/etc/giochi/rotacao`.

O `giochi-selftest` compara os três e avisa quando o `fbcon/rotate` não casa
com o DTB (cmdline antiga, override) ou quando `/etc/giochi/rotacao` está
velho. Ele **não** reprova `fb0/rotate=0`: esse é o estado correto.

## 7. Escala de render — o FBO pode ser menor que o painel

A resolução nativa do X55 (720x1280, girada = 1280x720) é o teto do RK3566:
num jogo que enche a tela, o custo por pixel é o que limita o fps. O patch do
`libSDL2` ganhou `SDL_VIDEO_KMSDRM_ROTATE_SCALE` (0.25..1, padrão 1): reduz o
tamanho lógico — o FBO onde o app desenha — e o blit de apresentação amplia de
volta para o painel com `GL_LINEAR`. Só vale no caminho girado (é onde o FBO
existe); sem rotação nada muda.

Medido no X55 em 22/12/2026 (`neon-drift`, 300 quadros):

| escala | lógico | fps | ms_cpu | ms_swap |
| ---: | --- | ---: | ---: | ---: |
| 1.0 | 1280x720 | 36,8 | 10,52 | 16,24 |
| 0.8333 | 1067x600 | 37,2 | 10,50 | 15,91 |
| 0.75 | 960x540 | 38,5 | 10,29 | 15,29 |
| 0.70 | 900x506 | 47,7 | 9,38 | 11,21 |
| 0.625 | 800x450 | 53,9 | 8,82 | 9,37 |
| **0.5625** | **720x405** | **57,9** | 8,57 | 8,36 |
| 0.50 | 640x360 | 57,9 | 8,47 | 8,46 |

O joelho é ~0,70 e a curva **satura em 0,5625 (720x405)** — que é 9:16 exato
como o painel, e ali o quadro cabe num vblank (≈17 ms). O `panel.renderScale`
do `device.json` (o X55 declara `0.5625`) vira `escala=` em `/etc/giochi/rotacao`
e o `giochi-init` o exporta como `SDL_VIDEO_KMSDRM_ROTATE_SCALE`; o launcher e os
filhos herdam.

```console
$ cat /etc/giochi/rotacao
graus=0
painel_graus=270
sdl=270
fbcon=3
escala=0.5625
origem=dtb

$ giochi-orientacao
  escala de render       0.5625 (o toolkit desenha o FBO nesta fracao e amplia para o painel; 1 = nativo)

$ tr '\0' '\n' < /proc/$(pidof giochi-launcher)/environ | grep ROTATE_SCALE
SDL_VIDEO_KMSDRM_ROTATE_SCALE=0.5625
```

Para mudar sem rebuild: `escala=0.70` em `/etc/giochi/rotacao` e reiniciar o
`giochi-init`; `1` desliga. No build, é `panel.renderScale` no `device.json`.

**O que a escala não resolve:** o launcher fica em ~25 fps nos dois tamanhos
(a cadência de efeitos de 30 Hz e a CPU do próprio app é que limitam, não o
pixel). O que ganha é o jogo. Detalhe e o que não foi medido: AGENTS §12.108.
