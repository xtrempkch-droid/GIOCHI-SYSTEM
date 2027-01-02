# Tutorial: portar um jogo para o Giochi

> **Leia antes o [manifesto de portabilidade](manifesto-portabilidade.md).** Ele
> diz o que o sistema garante e o que não existe; este documento é o passo a
> passo para transformar o seu jogo num pacote **`.giochi`** que abre no aparelho.
>
> O `.giochi` **já é a extensão oficial** do Giochi app — não é preciso inventar
> formato novo. Ele é um `tar` ustar assinado com `metadata.json`, `capa.png` e
> `bin/`, definido em
> [docs/pacote.md](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/pacote.md).

**Se você não programa:** não precisa decorar os comandos de compilação. Se o
seu jogo já tem um export **Linux arm64/aarch64** (Godot, itch.io, engine com
essa opção), o caminho é só organizar a pasta, preencher `metadata.json` e
`forge.json`, empacotar (Passo 5) e testar no aparelho (Passo 6). Se o jogo só
existe em Windows/x86_64 ou é um `.jar` Java SE, o Passo 1 mostra o que pedir a
quem programa. Se o que você tem é uma **ROM** de console, nem precisa portar:
pule para a tabela abaixo.

## O que você vai produzir

```text
meu-jogo/                      ← pasta do projeto (ou app/device/meu-jogo no GIOCHI-APP)
├── metadata.json              ← identidade (obrigatório)
├── forge.json                 ← requisitos (obrigatório na prática: sem ele vira "Godot")
├── capa.png                   ← 320×320 (obrigatório)
├── README.md                  ← o que é o jogo, licença, como jogar
└── bin/                       ← o que vai para o aparelho (tudo que o jogo lê em runtime)
    ├── meu-jogo               ← executável aarch64 (0755)
    ├── iniciar.sh             ← opcional; o empacotador cria sozinho para ELF
    ├── lib/                   ← opcional: bibliotecas que não vêm no sistema
    └── assets/                ← opcional: imagens, sons, fontes…
```

O resultado é `meu-jogo.giochi` (+ `.sig` + `.manifest.json`), instalado em
`/user/games/<slug>` (jogo) ou `/user/apps/<slug>` (app).

## Qual é o caminho do seu jogo?

| O que você tem | Dá para rodar? | Caminho |
| --- | --- | --- |
| **ROM** de console (NES, GBA, Mega Drive, DS, N64, Dreamcast, 3DS, PSP, PS2…) | sim, com emulador | Não é port nem `.giochi`: use `giochi-retro`, `giochi-psp`, `giochi-ds`, `giochi-dc`, `giochi-3ds`, `giochi-ps2`. ROMs em `/user/roms/<console>/`; cores em `/user/retroarch/cores/`. Ver [emuladores.md](emuladores.md) e [retroarch.md](retroarch.md) |
| **`.jar` / `.jad` Java ME (MIDlet)** | sim | `giochi-j2me` (FreeJ2ME + JRE 17 em `/user`). `.jar` **Java SE de desktop não é MIDlet** e é recusado. Ver [j2me.md](j2me.md) |
| **PortMaster** (port pronto do registry) | sim | `/user/ports/<nome>/` + `giochi-ports --rodar`. Ver [evaluacao-portmaster.md](evaluacao-portmaster.md) |
| **Binário Linux aarch64 pronto** (Godot export, build itch.io, app de PC) | depende | Este tutorial: empacote em `.giochi`; jogos que pedem X11/Wayland passam pelo `giochi-compat` |
| **Código-fonte** (C/C++, Rust, Godot…) | sim, se compilar aarch64 | Este tutorial: compile contra o sysroot do Giochi e siga as regras do manifesto |
| **Core libretro** (você escreve um emulador) | sim | Core em `/user/retroarch/cores/<nome>_libretro.so`; não é `.giochi`. Use GLES3/ARMv8.0; veja [retroarch.md](retroarch.md) |
| **Binário x86_64, Windows, Java SE, Unity/Unreal sem export arm64** | não há caminho hoje | Peça build aarch64/fonte ao autor, ou porte. Não há Wine/Proton/box64 na imagem |

## Passo 1 — tenha um binário aarch64

Se o seu jogo já é um export **Linux arm64/aarch64** (Godot, itch.io, engine
própria), pule para o passo 2. Se você compila do código:

### 1.1 Use o toolchain/sysroot do Giochi — nunca o do host

O binário precisa rodar contra **glibc 2.41** e as bibliotecas que a imagem tem
(SDL2 2.30.12 com KMSDRM, ALSA, EGL/GLES, `libstdc++`). O jeito certo é o SDK do
Buildroot ou o `work/<aparelho>/build/host` de um build já feito.

**Opção A — SDK (tarball auto-contido):**

```bash
# no GIOCHI-SYSTEM; gera out/<aparelho>/*sdk-buildroot.tar.gz
GIOCHI_SYSTEM_SDK=1 bash scripts/build-device.sh r35s
# ou, sem depender do host: GIOCHI_SYSTEM_SDK=1 bash scripts/build-in-container.sh r35s

tar xf out/r35s/aarch64-buildroot-linux-gnu_sdk-buildroot.tar.gz -C /opt
/opt/aarch64-buildroot-linux-gnu_sdk-buildroot/relocate-sdk.sh
source /opt/aarch64-buildroot-linux-gnu_sdk-buildroot/environment-setup-*
```

O `environment-setup` já define `CC`, `CXX`, `PKG_CONFIG_SYSROOT_DIR` e
`PKG_CONFIG_LIBDIR`. Use `"$PKG_CONFIG" --cflags --libs sdl2 SDL2_image SDL2_mixer SDL2_ttf alsa`
(ou o CMake/Meson do seu projeto) e não deixe o `pkg-config` do Ubuntu responder
no lugar dele.

**Opção B — work local (mais rápido se você já builda o aparelho):**

```bash
WORK=~/.cache/giochi-system/work/r35s
SYSROOT="$WORK/build/host/aarch64-buildroot-linux-gnu/sysroot"
export PATH="$WORK/build/host/bin:$PATH"
export PKG_CONFIG_SYSROOT_DIR="$SYSROOT"
export PKG_CONFIG_LIBDIR="$SYSROOT/usr/lib/pkgconfig:$SYSROOT/usr/share/pkgconfig"
```

**Use o toolchain do `r35s` (Cortex-A35, ARMv8.0)**, mesmo que o jogo vá rodar
na X55/X35H. O contrário não vale: um binário do `x55` (Cortex-A55) pode ter
instruções LSE/RCpc que o R35S não executa (`SIGILL`, exit 132). Depois de
compilar, confira:

```bash
node scripts/lib/verifica-lse.mjs bin/meu-jogo --host "$WORK/build/host"
```

Se você usa Rust/Cargo, veja como `scripts/engine-build.sh` faz (linker do
Buildroot + `PKG_CONFIG_SYSROOT_DIR`). **Não** use o `cross` padrão com SDL2 do
container: ele liga em `libpulse`, `libjack`, `libsndio` e `libwayland-egl`, que
não existem na imagem — o jogo morre no aparelho com `libsndio.so.7 not found`.

### 1.2 Confira as dependências do binário

```bash
readelf -d bin/meu-jogo | grep NEEDED
```

O que pode estar no `NEEDED` (já está na imagem): `libc.so.6`, `libm.so.6`,
`libdl.so.2`, `libpthread.so.0`, `libstdc++.so.6`, `libgcc_s.so.1`,
`libSDL2-2.0.so.0`, `libSDL2_image-2.0.so.0`, `libSDL2_mixer-2.0.so.0`,
`libSDL2_ttf-2.0.so.0`, `libEGL.so.1`, `libGLESv2.so.2`, `libgbm.so.1`,
`libdrm.so.*`, `libasound.so.2`, `libz.so.1`, `libpng16.so.*`,
`libjpeg.so.*`, `libwebp.so.*`, `libfreetype.so.6`, `libharfbuzz.so.0`.

Se o binário pedir `libX11.so.6`, `libGL.so.1`, `libwayland-client.so.0` etc.,
ele é um build de desktop e precisa do wrapper `giochi-compat` (passo 2/5) numa
imagem com `GIOCHI_WITH_COMPAT=1` (as imagens de release dos handhelds desde
29/12/2026 têm). Se pedir algo que não está na lista — ex.: SDL3, ffmpeg; `libudev` só existe
nas imagens com compat/eudev — leve a biblioteca em `bin/lib/` (e ajuste
`LD_LIBRARY_PATH` no wrapper). **Não** empacote glibc, EGL/GLES nem uma SDL2 de desktop junto: se o
seu jogo é SDL2, use a SDL2 do sistema (é a que tem KMSDRM e rotação).

## Passo 2 — crie a pasta do jogo

Você pode fazer isso de duas formas:

- **No repositório do Giochi app** (caminho oficial para publicar no catálogo):
  `cp -r app/_template app/device/meu-jogo`, registre a pasta em
  `app/apps.json` (`target: "device"`; `distribution: "store"` para app de loja)
  e siga
  [docs/adicionar-app.md](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/adicionar-app.md).
- **Numa pasta sua** (para testar/entregar): crie a árvore mostrada no começo
  deste tutorial.

Regras do pacote que valem nos dois caminhos:

- `bin/` é **tudo** o que o jogo vê no aparelho (binário, `assets/`, fontes,
  músicas). `src/` e arte-fonte ficam fora do pacote.
- `bin/meu-jogo` (ou o que o `entrypoint` apontar) precisa ser **executável**
  (`chmod +x`, modo `0755` no pacote).
- `capa.png` tem de ser **exatamente 320×320**.
- `metadata.json` tem no máximo 16 KiB e **não aceita campo desconhecido**
  (`additionalProperties: false`).
- `forge.json` e `README.md` ficam na pasta do projeto; o `forge.json` é
  consumido na publicação e **não** viaja dentro do `.giochi`.

## Passo 3 — adapte o jogo para o aparelho

Se o jogo já foi feito para Linux/PC, estas são as adaptações que mais fazem a
diferença (cada uma tem o porquê medido no manifesto):

### 3.1 Tela: aceite o tamanho que o sistema der

O jogo recebe uma janela lógica diferente em cada aparelho: **720×405**
na X55 (escala de render 0.5625 sobre o painel girado), **640×480** na X35H e
no R35S. Não fixe resolução; leia o tamanho real:

```c
int w, h;
SDL_GetWindowSize(window, &w, &h);        /* tamanho lógico */
SDL_GL_GetDrawableSize(window, &w, &h);   /* pixels do FBO */
```

Desenhe num espaço virtual (ex.: 1280×720 ou 640×480) e escale com letterbox; o
usuário pode ter ligado/desligado a escala em `/etc/giochi/rotacao`. Um jogo que
só aceita 1920×1080 sai cortado ou preto.

### 3.2 Rotação: no SDL2, **não** gire

O `libSDL2` desta imagem lê a propriedade DRM `panel orientation` e já gira a
saída (X55: 270°). Se o jogo também girar, a imagem sai 180° fora (de cabeça
para baixo). Se você precisa rodar também em imagem antiga (sem o patch),
aplique a guarda pela **janela**, que é um fato e não uma intenção:

```c
int w, h;
SDL_GetWindowSize(window, &w, &h);
int girar = (w < h);   /* janela retrato = toolkit não girou; aí o app gira */
```

O valor a usar está em `/etc/giochi/rotacao`: `graus` é o que o **app** precisa
girar (0 quando o toolkit gira), `painel_graus` é o fato do hardware (270 na
X55; 0 nos outros), `sdl` é o que o SDL2 aplica sozinho. **Nunca** use
`/sys/class/graphics/fb0/rotate` (é sempre 0; a rotação do console é
`fbcon/rotate`, e não serve para apps). Um app que fala **KMS/EGL puro** (sem
SDL2) precisa girar o próprio conteúdo usando `painel_graus` (ou a propriedade
do conector) — o scanout do RK3566 não gira framebuffer linear. Detalhes e
fórmulas em [rotacao.md](rotacao.md).

### 3.3 Entrada: use o `Giochi Gamepad`

Com **SDL2** o caminho é curto — o `giochi-init` exporta o
`SDL_GAMECONTROLLERCONFIG` do sistema, e o `GameController` reconhece o pad:

```c
SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMECONTROLLER | SDL_INIT_AUDIO);
SDL_GameController *gc = SDL_GameControllerOpen(0);
/* no laço: SDL_PumpEvents(); ... SDL_GameControllerGetButton(gc, botao) */
```

O mapeamento do sistema (`/etc/giochi/gamecontrollerdb.txt`) faz
`SDL_CONTROLLER_BUTTON_A` ser o **A do plástico** (à direita, `BTN_EAST`).
**Não** carregue um `gamecontrollerdb.txt` próprio que troque os botões.

Se você lê **evdev** direto, procure o device pelo **nome** `Giochi Gamepad` em
`/proc/bus/input/devices` (o `eventN` muda a cada boot), leia `/dev/input/event*`
e **ignore códigos desconhecidos**. `/etc/giochi/buttons.map` tem os nomes
lógicos e os códigos canônicos; o virtual já entrega o layout fixo (17 botões,
4 eixos em -32767..32767), então o mesmo código serve nos três aparelhos.
Regras que já custaram caro:

- **não some** SDL + evdev (foi o defeito do `neon-drift`: o mesmo botão virava
  acelerar e frear, porque o SDL mapeia `a = BTN_SOUTH` e o evdev do projeto usa
  `a = BTN_EAST`);
- **não abra os nós físicos** (`gpio-keys-control`, `adc-joystick`,
  `r36s_Gamepad`): o layout varia por aparelho;
- **não use o número `jsN`** como identidade do controle;
- **volume** (`KEY_VOLUMEUP/DOWN`) é do sistema, não é botão do jogo;
- para um controle USB plugado depois do boot, **bombeie eventos** — o SDL
  detecta por inotify; `SDL_NumJoysticks()` sozinho não descobre o novo.

O contrato completo (códigos, eixos, GUID) está em
[contrato-de-entrada.md](contrato-de-entrada.md) e o guia por stack em
[entrada-para-equipes.md](entrada-para-equipes.md).

### 3.4 Áudio: ALSA, sem morrer se não houver dispositivo

Abra o áudio por SDL2 (`SDL_OpenAudioDevice`) ou `libasound`. **Não há
PulseAudio, JACK nem MIDI**; não linke essas bibliotecas. Se a abertura falhar
(0 dispositivos), o jogo deve continuar sem som com um aviso, não fechar.
Não mexa no mixer de hardware do aparelho: o `S51mixer` aplica o `Playback Mux`
medido de cada placa (a X55 e o R35S chegam ao mesmo `HP` por caminhos de
hardware diferentes; o valor de cada placa é medição, não dedução).

### 3.5 Memória e desempenho

- 1 GB é o piso (R35S 981 MiB, X35H 964 MB); a X55 tem 1968 MB.
- Não aloque 1 GB nem carregue tudo em memória: streaming de assets e cache
  limitado. O classificador marca **Parcial** a partir de 80% da RAM.
- A GPU da X55 (Mali-G52) é ~3× a do R35S (Mali-G31), mas ambas rodam a
  ~60 Hz; o que mais limita são **draw calls** e CPU: 4000 draws pequenos dão
  ~12 fps no R35S e ~23 fps na X55. Agrupe desenhos (batch), reuse texturas e
  shaders, evite compilar shader por quadro.
- A janela SDL2 da X55 já vem em 720×405 por causa da escala de render; não
  force 1280×720 por cima. Não use `SDL_VIDEO_DOUBLE_BUFFER` (o fonte do SDL2
  mostra que ele acrescenta um `WaitPageflip` imediato e dobra a espera, §12.86);
  o vsync do KMSDRM já faz o pipelining correto.
- Se uma textura não carrega ou o jogo fica lento no PC mas rápido no aparelho,
  confira `GL_RENDERER`: se aparecer `softpipe`/`llvmpipe`, a GPU não assumiu —
  algo pediu um contexto que o panfrost não tem (ex.: GL de desktop em vez de
  GLES).

### 3.6 Dados e saves

Grave **em `/user`**, nunca no rootfs:

```c
/* exemplo: /user/.config/giochi/meu-jogo/save.json */
mkdir("/user/.config/giochi", 0777);
mkdir("/user/.config/giochi/meu-jogo", 0777);
```

Por quê:

- o `/` é substituído a cada atualização de imagem; `/user` é a partição de
  dados e sobrevive;
- `/user/games/<slug>` é apagado e recriado quando o pacote é reinstalado
  (`instalar-pacote` faz `rm -rf` no destino) — **não** guarde save dentro da
  pasta do jogo;
- `$HOME` não é garantido (pode resolver para `/` ou `/root`);
- `/tmp` é tmpfs de ~983 MB — bom para arquivo pequeno, ruim para descompactar
  jogo grande;
- exFAT (padrão do `/user`) não tem symlink, é case-insensitive e entrega todos
  os arquivos como `0777`. Use nomes minúsculos, sem depender de permissão ou de
  hardlink, e trate `Save.json` e `save.json` como o mesmo arquivo.

Salve de forma atômica (escreva `save.tmp`, `fsync`, renomeie para `save.json`):
o gesto START+B do launcher mata o jogo com `SIGKILL`.

### 3.7 Ciclo de vida e DRM

- Saia com código 0 quando o usuário escolher "Sair" no jogo; trate `SIGTERM`
  (e `SDL_QUIT`) para fechar organizado.
- **Um cliente DRM master**: não crie outra janela/processo que abra
  `/dev/dri/card0`, não daemonize. O launcher libera o DRM antes de lançar o
  jogo e espera o processo terminar; ao sair, o launcher volta.
- O gesto **START+B por 1,5 s** (saída de emergência do launcher) manda
  `SIGKILL` no filho direto. Se o seu `bin/iniciar.sh` chamar o jogo **sem
  `exec`**, o `SIGKILL` mata o `sh` e deixa o jogo órfão segurando o DRM —
  por isso todo wrapper deste projeto termina com `exec ...`.
- Se o jogo cria processos filhos, faça-os morrer com o pai
  (`/usr/bin/giochi-compat-filho` ou `prctl(PR_SET_PDEATHSIG, SIGKILL)`).
- Não chame `reboot`/`poweroff`; isso é da interface do sistema.

### 3.8 Rede e relógio

- O aparelho é **offline por padrão**. Não exija login/conta no primeiro
  launch; trate falta de rede com mensagem clara. A X55 tem Wi-Fi; a X35H só
  com dongle USB; o R35S **não tem** Wi-Fi nem porta USB host — rede nele só
  pelo PC via `giochi-net --usb` no aparelho (com NAT no PC).
- O relógio pode começar em **2017** num boot sem rede/RTC. Com a hora errada,
  **todo HTTPS falha** com `CERTIFICATE_VERIFY_FAILED: certificate is not yet
  valid` — não é CA faltando. No aparelho, `giochi-net --wifi "SSID" 'senha'`
  ou `--usb` prova a internet e roda o `S50hwclock` (NTP) para acertar a hora;
  `date -u` mostra a hora atual. Não desligue a verificação de TLS do seu HTTP
  client; mostre a mensagem e tente de novo depois.
- Não conte com servidor de entrada (inbound) nem com uma porta aberta no PC:
  use HTTPS/WebSocket de saída.

### 3.9 Licença

- Sua licença é sua. Inclua `LICENSE`/`LICENSE.txt` em `bin/` (é o que viaja no
  pacote) e preencha `license` no `metadata.json` (SPDX, ex.: `MIT`,
  `GPL-3.0-or-later`; no `GIOCHI-APP` ele precisa bater com o `apps.json`).
- Jogos **GPL/AGPL/LGPL** podem ser distribuídos como **app de loja** em
  `/user` (`distribution: store`), mas não entram na imagem assinada. Não
  redistribua ROMs, BIOS, arte ou música de terceiros sem permissão.
- Bibliotecas que você levar em `bin/lib` também têm licença: confira (ex.:
  ffmpeg pode ser GPL se compilado com certos componentes).

## Passo 4 — preencha os dois manifestos

### 4.1 `metadata.json`

Identidade do pacote. Schema e regras completos em
[docs/metadata.md](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/metadata.md).
Exemplo mínimo para um jogo nativo com wrapper:

```json
{
  "title": "Meu Jogo",
  "developer": "Seu Nome",
  "version": "1.0.0",
  "arch": "aarch64",
  "runtime": "native",
  "entrypoint": "bin/iniciar.sh",
  "releaseYear": 2026,
  "category": "Arcade",
  "slug": "meu-jogo",
  "license": "MIT",
  "kind": "game"
}
```

- `version` é **semver** (`1.0.0`, não `1.0`).
- `entrypoint` começa em `bin/`, não é absoluto, não usa `..` e **existe** no
  pacote.
- `kind`: `"game"` vai para a aba Jogos (`/user/games`); `"app"` vai para Apps
  (`/user/apps`). Obrigatório em app de imagem.
- `slug`: a identidade estável do pacote (minúsculas, números, hífen). Sem ele
  a loja deriva do título, e renomear o jogo move a pasta.
- `runtime`: `"native"` (o jogo traz o runtime/usa as bibliotecas do sistema).
- `additionalProperties: false`: campo inventado **reprova** o validador.
- `capa.png` (320×320) fica ao lado do `metadata.json`, não dentro de `bin/`.

### 4.2 `forge.json`

Requisitos que o classificador compara com o perfil do aparelho. Schema em
[docs/forge.md](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/forge.md).

**Sempre** crie o arquivo. Sem ele, os defaults são `runtime: godot` e
`graphics_api_min: gles3`, e como o runtime Godot **não** está na imagem, o jogo
nativo é classificado como Incompatível. Modelo para um jogo SDL2/GLES2 que roda
nos três aparelhos:

```json
{
  "arch": "aarch64",
  "runtime": "native",
  "graphics_api_min": "gles2",
  "graphics_api_fallback": "gles2",
  "ram_min_mb": 128,
  "vram_min_mb": 16,
  "display_min_width": 640,
  "display_min_height": 480,
  "touchscreen_required": false
}
```

Como escolher:

| Campo | Regra prática |
| --- | --- |
| `runtime` | `native`. `godot` é Incompatível nos três aparelhos medidos; `retroarch`/`proton` são apps de `/user`, não runtime da imagem |
| `graphics_api_min` | `gles2` se o renderer é GLES2/SDL2; `gles3` se exige recursos de ES 3.x; `none` só para ferramenta headless; **`vulkan` é sempre Incompatível** |
| `ram_min_mb` | o pico **medido** do jogo (não o total do PC). Acima de 80% da RAM do aparelho vira **Parcial** (risco de swap) |
| `vram_min_mb` | o pico de memória de GPU; na prática é adicional à RAM |
| `display_min_width/height` | comparados em **maior × menor**. 640×480 roda nos três; 1280×720 só cabe na X55 (o classificador compara com a área utilizável 1280×720) |
| `touchscreen_required` | `false` sempre — nenhum aparelho tem touchscreen |

O veredito (`giochi-forge check --device x55|powkiddy-x35h|r35s`) é o pior caso
e lista **todas** as exigências não atendidas. Um jogo que declara `vulkan`,
`runtime: godot`, `ram_min_mb: 1500` ou `display 1280×720` aparece como
incompatível onde não roda. Se o jogo é mais exigente que 640×480, seja honesto:
é melhor ser marcado incompatível no R35S do que abrir quebrado.

## Passo 5 — empacote em `.giochi` e instale no aparelho

### 5.1 Caminho oficial (repositório do Giochi app)

No `GIOCHI-APP`:

```bash
cp -r app/_template app/device/meu-jogo      # ou use sua pasta já pronta
# edite metadata.json, forge.json, capa.png, bin/ e README.md
node scripts/validate-app.mjs
node tests/run-all.mjs
node scripts/empacotar.mjs app/device/meu-jogo
node scripts/verificar-pacote.mjs dist/pacotes/meu-jogo.giochi
bash scripts/aparelho.sh instalar-pacote dist/pacotes/meu-jogo.giochi
```

`empacotar.mjs` gera `dist/pacotes/meu-jogo.giochi` (tar ustar na ordem
`metadata.json → capa.png → thumb.png → bin/`), assina com Ed25519 (`.sig` e
`.manifest.json`) e valida a estrutura. Para pacote sem assinatura (ex.: import
do itch.io), instale com `--aceitar-sideload`. Para a capa: `magick
logo.png -resize 320x320! capa.png`.

Detalhe importante do empacotador: se o `metadata.json` aponta `entrypoint` para
um **ELF** aarch64, ele cria sozinho um `bin/iniciar.sh` com `giochi-compat` e
muda o `entrypoint` do **pacote** para `bin/iniciar.sh`. Se você já traz o seu
próprio `bin/iniciar.sh`, o empacotador não sobrescreve — e o `metadata.json`
tem de apontar para ele.

### 5.2 O wrapper `bin/iniciar.sh`

Use quando o jogo pode precisar de X11/Wayland (Godot, build de itch.io, app de
desktop) ou quando você quer `LD_LIBRARY_PATH` para libs em `bin/lib/`:

```sh
#!/bin/sh
# entrypoint de jogo arm64 (Godot/itch/X11). Sempre exec: o START+B manda
# SIGKILL no filho direto, e sem exec o jogo ficaria órfão segurando o DRM.
D="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$D/lib" ]; then
    LD_LIBRARY_PATH="$D/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    export LD_LIBRARY_PATH
fi
exec /usr/bin/giochi-compat -- "$D/meu-jogo" "$@"
```

- `chmod 755 bin/iniciar.sh`.
- `giochi-compat` decide pelo `DT_NEEDED` do ELF: se houver `libX11`, `libxcb`,
  `libGL`/`libGLX` ou `libwayland-client` → sobe `cage` + Xwayland; se houver
  `libSDL2`/`libSDL3` → executa direto (a SDL2 do sistema é KMSDRM); se não
  houver nenhum → direto.
- **Armadilha:** se o jogo é um build de desktop que **traz a própria SDL2**
  (X11) em `bin/lib/`, o `DT_NEEDED` também tem `libSDL2` e o automático
  escolheria "direto" — e falharia no X11. Nesse caso force o compositor:
  `exec /usr/bin/giochi-compat --forcar-visual -- "$D/meu-jogo" "$@"`.
- Para ver o que o wrapper vai decidir, no aparelho:
  `giochi-compat --check /user/games/meu-jogo/bin/meu-jogo`.

Para um jogo **SDL2 nativo** que usa a SDL2 do sistema, não é preciso wrapper:
`metadata.json` pode apontar direto `"entrypoint": "bin/meu-jogo"` (ou o
empacotador cria o wrapper que executa direto, sem custo).

### 5.3 Teste rápido sem empacotar

Para uma primeira olhada na bancada, copie a pasta do jogo para `/user/games/<slug>/`
(com `metadata.json` e `bin/` dentro; `chmod +x` no executável) e reinicie o
aparelho. O launcher detecta as pastas sob `/user/games` e `/user/apps` pelo
`metadata.json`. O pacote final, porém, deve
ser o `.giochi` (o instalador é que valida assinatura e troca a pasta de forma
atômica).

## Passo 6 — teste no aparelho

### 6.1 Conectar e entrar

1. Ligue o aparelho ao PC pelo cabo USB. O PC recebe `10.55.0.1` e o aparelho
   fica em **`10.55.0.2`**.
2. `ssh root@10.55.0.2` — a senha padrão é **`giochi-dev`** (ou a definida no
   build como `ROOT_PASSWORD`).
3. Se houver **dois** aparelhos plugados ao mesmo tempo, os dois usam o mesmo
   IP e MAC fixos; identifique pelo serial USB em `/sys/bus/usb/devices/*/serial`
   (`giochi-system-x55-`, `giochi-system-r35s-`…) e use um de cada vez ou as
   ferramentas com `--iface`. Não reinicie/instale num aparelho que outra pessoa
   está usando.
4. Confira o aparelho e a imagem:

```bash
cat /etc/giochi/build-info.txt     # commit=, built_at=, mesa=, modelo
cat /proc/device-tree/compatible   # identidade real (o model pode vir do U-Boot)
giochi-selftest                    # PASS/WARN/FAIL/SKIP
giochi-orientacao                  # rotação e escala de render
giochi-opengl --resumo             # GLES/renderer (Mali… = GPU; softpipe = CPU)
giochi-buttons --list              # botões e eixos do Giochi Gamepad
```

### 6.2 Testar o jogo

O launcher segura o DRM master; para rodar pelo caminho real, abra o jogo pelo
launcher. Se você tentar abrir o jogo por SSH com o launcher no ar, ele vai
receber `kmsdrm not available` — **isso não é bug do jogo**, é o DRM ocupado.
Para bancada existe o marcador `/run/giochi/dev-free-console` (detalhes no
`AGENTS.md` §12.86): ele impede o `giochi-init` de subir o launcher enquanto
estiver presente; remova-o (e o `.pid`) ao terminar para a interface voltar.
Depois de instalar (ou ao copiar a pasta), confira o que o pacote precisa no aparelho:

```bash
giochi-compat --check /user/games/meu-jogo/bin/meu-jogo
dmesg | grep -Ei 'panfrost|fault|drm|kmsdrm' | tail -20
tail -40 /user/.giochi/init.log
```

Roteiro mínimo de teste:

| Teste | Esperado |
| --- | --- |
| Abre pelo launcher | tela cheia, sem flash/volta para o menu, processo vivo |
| Tela na X55 | imagem em paisagem, preenche a tela (o FBO lógico é 720×405 ampliado para o painel), sem faixa preta de rotação errada |
| Tela na X35H/R35S | 640×480, sem corte |
| Botões | os botões que o aparelho tem respondem (dpad, A/B/X/Y, L1/R1/L2/R2, select/start, cliques; `home` é opcional em alguns plásticos); analógicos nos 4 eixos |
| Volume | as teclas de volume não são lidas como botão de jogo |
| Áudio | efeitos/música saem; sem som o jogo continua e avisa |
| Sair pelo jogo | volta ao launcher, com o DRM livre (o próximo jogo abre) |
| START+B por 1,5 s | o jogo morre, o launcher volta (sem órfão segurando o DRM) |
| Salvar e reiniciar | o save está em `/user/.config/giochi/<slug>/` depois de reboot |
| Reinstalar o mesmo pacote | o save continua (porque não está dentro de `/user/games/<slug>`) |
| R35S | o mesmo binário abre (sem `Illegal instruction`) |
| `dmesg` | sem `Unhandled Page fault`/`JS_FAULT` do panfrost depois de 1 minuto |

Nota de bancada: o X35H tem um defeito conhecido e não resolvido — em alguns
boots frios a tela não acende; um reset faz voltar (é o assunto do
`AGENTS.md` §31, não é o seu jogo). Se a tela ficar apagada, tente reset antes
de culpar o pacote.

## Erros comuns (e a causa medida)

| Sintoma | Causa provável | O que fazer |
| --- | --- | --- |
| `Exec format error` / `wrong ELF class` | binário x86_64 ou 32 bits | recompile aarch64 (passo 1) |
| `Illegal instruction` (exit 132) só no R35S | instruções ARMv8.1 LSE/RCpc (`ldapr`, `swpal`…) | compile com o toolchain do R35S (ARMv8.0) e rode `verifica-lse.mjs` |
| `GLIBC_2.xx not found` / `error while loading shared libraries` | binário compilado no host contra glibc/libs erradas | compile contra o sysroot do Buildroot; conferir `NEEDED` |
| `cannot open display` / `libGL.so.1: cannot open shared object file` | jogo de desktop (X11/GLX) sem wrapper, ou imagem sem `GIOCHI_WITH_COMPAT=1` | use `bin/iniciar.sh` + `giochi-compat`; confira `giochi-compat --check`; imagem de release dos handhelds tem compat desde 29/12/2026 |
| `kmsdrm not available` / `DRM` ocupado | launcher ou jogo órfão está com o DRM master | rode pelo launcher; mate o órfão; para bancada use `/run/giochi/dev-free-console`; garanta `exec` no wrapper |
| Tela preta, processo vivo | jogo sem contexto GLES ou desenhando fora do FBO (ex.: pediu GL de desktop), ou `softpipe` | `giochi-opengl --resumo`, log do jogo, `dmesg`; force GLES2 (`--video-driver GLES2` em Godot 3); veja o `GL_RENDERER` |
| Imagem de cabeça para baixo / girada errada | rotação dupla (app girou + SDL2 girou) ou usou `fb0/rotate` | no SDL2 não gire; guarde pela janela (`w < h`); app KMS lê `painel_graus` em `/etc/giochi/rotacao` |
| Botões trocados (A vira B) ou sem resposta | somou SDL + evdev, abriu nó físico ou DB de controle próprio | use **só** `Giochi Gamepad` ou `SDL_GameController`; remova mapa próprio; `giochi-buttons --list` |
| Controle USB não aparece | não bombeou eventos | chame `SDL_PumpEvents`/`poll` todo quadro (o SDL detecta por inotify) |
| Sem som; jogo fecha por falta de áudio | usou Pulse/JACK, ou tratou 0 dispositivos como fatal | use ALSA/SDL2 áudio; continuar sem som com aviso; `speaker-test`/`audio-validar.sh` |
| `CERTIFICATE_VERIFY_FAILED` / "certificate is not yet valid" | relógio em 2017 sem rede/NTP | `date -u`; `giochi-net --wifi`/`--usb` (prova rede e acerta o relógio); não desligue TLS |
| `Read-only file system` / configuração não salva | escreveu em `/` ou em `$HOME` | grave em `/user/.config/giochi/<slug>/`; crie as pastas com `mkdir -p` |
| Save desapareceu depois de atualizar o pacote | save dentro de `/user/games/<slug>` (o install faz `rm -rf`) | mova o save para `/user/.config/giochi/<slug>/` |
| `No space left on device` ao descompactar | usou `/tmp` (tmpfs ~983 MB) | extraia/grave em `/user/...` |
| `tar` recusa pacote na instalação | `.giochi` não é ustar na ordem obrigatória ou está corrompido | use `empacotar.mjs` e `verificar-pacote.mjs` |
| Jogo instalado não aparece no launcher | `metadata.json` ausente/inválido, `entrypoint` sem `+x` ou `kind` errado | `validate-app.mjs`; `metadata.json` na raiz de `/user/games/<slug>`; `chmod 755` |
| Funciona no PC e não no aparelho (sem mensagem clara) | resolução fixa, RAM, `/usr` read-only, caminho absoluto do PC, lib de desktop | compare `NEEDED`; teste em 640×480; meça RAM; use caminhos relativos ao `dirname "$0"` |

## Perguntas frequentes (e o que ainda não foi medido)

- **Godot 3**: o caminho medido é o export Linux arm64 sob `giochi-compat` com
  `--video-driver GLES2` (o `satryn` abriu, desenhou em tela cheia e respondeu
  ao controle no X55, 30/12/2026). Na imagem estável (Mesa 24.0.9) o Xwayland
  caiu para `softpipe` — funciona, mas sem performance de GPU; o Mesa 26.3.3
  ALFA tem OpenGL 3.3 Core na X55/X35H. Prefira SDL2/KMSDRM nativo se puder.
- **Godot 4**: exporte com renderizador **Compatibility (GLES3)**; **não foi
  medido no aparelho**, e o Compatibility em desktop pede OpenGL 3.3/GLES3 que
  o Mesa 24.0.9 estável não expõe no caminho de desktop (o ALFA expõe 3.3 Core
  só na X55/X35H). Trate como experimental.
- **Unity/Unreal/LÖVE/outros motores**: não há medição publicada aqui. Se o
  export for aarch64, trate como binário de desktop (passo 1/5/6) e teste; não
  presuma que funciona.
- **Python (pygame/arcade/pyglet)**: o `python3` existe no rootfs das imagens de
  release dos handhelds por causa do runtime opt-in do PortMaster
  (`GIOCHI_WITH_PORTMASTER=1`), mas não é garantia de jogo (não está no
  `qemu-aarch64` nem em build sem a flag); `pygame` é LGPL; `pyglet`/`arcade` só
  têm janela X11, que não é KMSDRM. Como app de loja em `/user` é possível
  empacotar o runtime, mas não foi medido no aparelho.
- **Java SE (`.jar` comum)**: não é MIDlet e não roda no `giochi-j2me`; o
  caminho é gerar um build aarch64 nativo ou usar compat. O caminho Java ME
  (`.jar`/`.jad` de celular) funciona.
- **Vulkan**: só no Mesa 26.3.3 ALFA (X55/X35H), nunca na imagem padrão nem no
  R35S. Não declare `graphics_api_min: vulkan`.
- **Dois controles**: o `giochi-gamepad` publica um único `Giochi Gamepad`; não
  há suporte a dois jogadores com dois pads hoje.
- **Desempenho**: os números variam por jogo; os tetos medidos estão no
  `AGENTS.md` §12.63 (GPU) e §12.108 (escala na X55). Não prometa 60 fps no
  R35S sem medir.

## Checklist para o README do seu jogo

Copie e preencha:

```markdown
- [ ] binário Linux aarch64, ARMv8.0 (sem LSE/RCpc; verifica-lse.mjs ok)
- [ ] roda em 640×480 e em 720×405/1280×720 (não fixa resolução)
- [ ] não gira o conteúdo no SDL2 da imagem (ou usa a guarda janela retrato)
- [ ] entrada só pelo Giochi Gamepad / SDL_GameController (não soma evdev)
- [ ] áudio por ALSA/SDL2; continua sem som se não houver dispositivo
- [ ] pico de RAM medido: ______ MB (declarado em forge.json)
- [ ] saves em /user/.config/giochi/<slug>/ (fora da pasta do pacote)
- [ ] sai com código 0; wrapper usa exec; filhos com pdeathsig
- [ ] sem dependência de internet no primeiro launch; trata relógio errado/HTTPS
- [ ] licença declarada no metadata.json e arquivo LICENSE no pacote
- [ ] testado no X55, no X35H e no R35S; giochi-selftest sem FAIL
```

## Onde ler mais

- [Manifesto de portabilidade](manifesto-portabilidade.md) — o contrato completo
- [Contrato de entrada](contrato-de-entrada.md) e [Entrada para as equipes](entrada-para-equipes.md)
- [Rotação de tela](rotacao.md) — DTB, `/etc/giochi/rotacao`, escala de render
- [Compat X11/Wayland](compat-x11-wayland.md) — cage, Xwayland e `giochi-compat`
- [GPUs e drivers](gpu-drivers.md) — panfrost, GLES 3.1, Mesa ALFA e PanVK
- [Emuladores](emuladores.md), [RetroArch](retroarch.md), [Java ME](j2me.md)
- [Pastas do usuário](pastas-do-usuario.md) e [Sistema base](sistema-base.md) — `/user`, SSH, rede
- [Troubleshooting do projeto](troubleshooting.md)
- Giochi app: [pacote `.giochi`](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/pacote.md),
  [metadata.json](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/metadata.md),
  [forge.json](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/forge.md),
  [adicionar um app](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/adicionar-app.md),
  [licenciamento](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/licenciamento.md),
  [loja](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/loja.md)
