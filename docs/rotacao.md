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

**A armadilha que custou a issue #24:** os objetos GL (FBO, textura, programa,
VBO) eram criados em `KMSDRM_GLES_CreateContext`, e **criar o contexto não o
deixa corrente no KMSDRM** — quem liga o contexto à superfície é o
`MakeCurrent`. Os objetos nasciam sem contexto e o draw com eles mandava a GPU
ler descritor não mapeado: `Unhandled Page fault ... TRANSLATION_FAULT_1`, uma
vez a cada dois quadros, tela piscando e preta. A criação agora acontece no
`MakeCurrent`.

E o blit **devolve** o estado GL do app (programa, framebuffer, viewport,
textura ativa, VBO e atributos de vértice): mexer em estado global sem
restaurar faz o próximo draw do app rodar com o estado do blit.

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
