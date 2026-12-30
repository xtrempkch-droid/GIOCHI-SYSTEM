# RetroArch — o runtime dos ports libretro (01/12/2026)

> **Veredito curto:** o RetroArch **não vai na imagem** — é **GPL-3.0**, e a
> regra do §15 do `AGENTS.md` recusa GPL na imagem assinada, como já recusou o
> `gptokeyb2` (§32) e o PPSSPP (§41). Ele vem pela loja como **runtime de
> terceiros**, em `/user` — que é a partição de dados e sobrevive a regravar.
>
> O que a imagem **precisa** ter é o que está abaixo: um dispatcher de 20
> linhas em `/usr/bin/retroarch` (nosso, MIT), que executa o runtime instalado
> ou explica o que falta. Sem ele, todo port libretro falha sem dizer por quê.

---

## 1. O que foi medido (issue #11, 01/12/2026)

| Verificação | Resultado |
| --- | --- |
| `command -v retroarch` na imagem | nada |
| `/usr/lib/libretro` | não existe |
| `runtimes/` do PortMaster | só `love_11.5` — o RetroArch **não** vem nele |
| nightly oficial aarch64 (2026-11-28, 6 102 013 B) | **27 `DT_NEEDED`, 16 ausentes** nesta imagem |
| rodando o nightly | `error while loading shared libraries: libpulse.so.0` |

As 16 ausentes são de **desktop**: `libX11` e família, `libxcb`,
`libxkbcommon`, Wayland (3), `libGL`, `libpulse`, `libfontconfig`, `libudev`,
`libv4l2`. A imagem não as tem de propósito (§12.54/§12.66) — e trazê-las para
satisfazer um binário de terceiro seria pagar dezenas de MiB e um servidor
Pulse que ninguém usa.

## 2. Por que o port não acha um RetroArch em `/user`

Medido no pacote do PortMaster (`PortMaster.zip`, 24 642 993 B) e no port
`2048` do registry:

```text
control.txt:69-75    else  raloc="/usr/bin"     # CFW desconhecida → Giochi
ports/2048/2048.sh   $raloc/retroarch $raconf -L $GAMEDIR/2048_libretro.so
```

Duas consequências:

1. o caminho é **absoluto** (`/usr/bin/retroarch`), então `PATH` não resolve;
2. o `if/elif` que decide `raloc` roda **depois** do `mod_<CFW>.txt` no próprio
   script do port — nenhum gancho de CFW muda isso.

E dentro do `bwrap` o `/usr` é somente-leitura, então também não dá para criar
o arquivo em tempo de execução. O que sobra é **estar na imagem**: um
dispatcher (não o RetroArch) nesse caminho.

## 3. O dispatcher: `device/common/rootfs-overlay/usr/bin/retroarch`

```sh
RA_DIR="${GIOCHI_RETROARCH_DIR:-/user/retroarch}"
RA_BIN="$RA_DIR/bin/retroarch"
if [ -x "$RA_BIN" ]; then exec "$RA_BIN" "$@"; fi
echo "retroarch: o RetroArch nao esta instalado neste aparelho." >&2
...
exit 127
```

Por que está desenhado assim:

| Decisão | Motivo |
| --- | --- |
| `exec`, não `sh -c` | o `gptokeyb` que o port sobe antes casa pelo **nome do processo**; `exec` mantém o PID e o nome vira `retroarch` |
| falha com 127 e mensagem | §12.15: nó que existe e não funciona em silêncio é pior que ausente |
| `GIOCHI_RETROARCH_DIR` | testar sem o runtime real, e permitir outro layout |
| nada de GPL no arquivo | é código nosso, 2,4 KB, MIT |

`giochi-ports --status` reporta o runtime:

```console
$ giochi-ports --status
...
home:        /user/home (existe — $HOME do sandbox)
retroarch:   AUSENTE em /user/retroarch (ports libretro não rodam; ver docs/retroarch.md)
```

## 4. Gerar o runtime: `scripts/retroarch-build.sh`

O build oficial não serve (§1). O script compila o fonte **contra o sysroot do
Buildroot**, que é a mesma libc, o mesmo SDL2 e a mesma Mesa da imagem — o
mesmo argumento do `engine-build.sh`.

```console
$ bash scripts/retroarch-build.sh r35s
...
=== ABI do binário ===
  liblzma.so.5  libasound.so.2  libfreetype.so.6  libgbm.so.1  libdrm.so.2
  libGLESv2.so.2  libEGL.so.1  libSDL2-2.0.so.0  libstdc++.so.6
  libm.so.6  libmvec.so.1  libgcc_s.so.1  libc.so.6  ld-linux-aarch64.so.1
todas as NEEDED existem no target/ de r35s
```

**Medido na árvore do r35s em 01/12/2026** (Buildroot 2025.02, GCC 13.3.0):

| Item | Valor |
| --- | --- |
| fonte | `v1.22.2.tar.gz`, sha256 `245ef18c…bb232` (fixado no script) |
| binário | 17 735 200 B, aarch64 |
| `--features` | `KMS: yes`, `EGL: yes`, `OpenGLES: yes`, `ALSA: yes`, `SDL2: yes` |
| X11 / Wayland / Pulse / FFmpeg / Qt / Vulkan | **no** (todos desligados) |
| execução | `RetroArch 1.22.2`, `Compiler: GCC (13.3.0) 64-bit` — rodado sob `qemu-aarch64-static` com o sysroot como `-L` |
| tarball | `retroarch-1.22.2-aarch64.tar.gz`, 6 467 120 B, sha256 `0ca43c8e…cf96` |

O perfil de configure, e o motivo de cada flag:

| Flag | Por quê |
| --- | --- |
| `--disable-x11 --disable-wayland` | a imagem não tem servidor gráfico |
| `--disable-pulse` | o áudio é ALSA direto (`rk817`, §12.68) |
| `--disable-ffmpeg --disable-qt` | dependências de desktop sem uso |
| `--disable-vulkan` | o Panfrost entrega GLES 3.1, sem Vulkan (§12.51) |
| `--disable-udev` | a imagem **não tem libudev** (devtmpfs, §45) — o joypad cai em `linuxraw`, que lê `/dev/input/event*`; o controle virtual do §29 é um nó evdev comum |
| `--enable-egl --enable-opengles3` | o caminho de vídeo do Panfrost |
| `--enable-alsa` | o card `rk817` |
| `--enable-sdl2` | o SDL2 do sistema serve (KMSDRM + inotify), e evita o `bundled` |

### As duas armadilhas do próprio script

As duas foram encontradas **rodando-o**, não lendo:

| Sintoma | Causa | Correção |
| --- | --- | --- |
| `aarch64-...-gcc does not work` (e o configure acusa o compilador) | o work era montado em `/cache`, mas o `staging`/`fakeroot` do Buildroot têm o caminho **absoluto** `/cache/work/<device>` gravado (§12.47) — o toolchain existia em outro lugar | montar o work em `/cache/work`, com guarda explícita |
| `unbound variable: CC` **depois** do build inteiro | o `$CC` do caminho container só existe dentro do `docker run`; o `VERSION` era gerado no host | ler o GCC do toolchain do work, no host |

A primeira é o §12.47 de novo: mensagem que aponta para o compilador quando o
problema é o **mount**.

**A armadilha que custou um configure:** o RetroArch procura
`${CROSS_COMPILE}pkg-config`, e o Buildroot **não cria** esse wrapper. Sem
`PKG_CONF_PATH`, o configure imprime `Checking for pkg-config ... none` e cai em
heurísticas que procuram headers em `/usr/include`, não no sysroot. Com o
caminho explícito, ele encontra egl 24.0.9, gbm 24.0.9, libdrm 2.4.124, alsa
1.2.13 e sdl2 2.30.12 — e `HAVE_KMS=1`.

## 5. Instalar no aparelho

O runtime publicado (URL estável, asset de release) — **use o `r2`**:

```text
https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/releases/download/runtime-retroarch-1.22.2/retroarch-1.22.2-aarch64-r2.tar.gz
sha256 54708bd463f921ea5ff97469a46c3cbc42adf8942ae3b5534f24c5874fb2f2eb
```

O `r1` (`retroarch-1.22.2-aarch64.tar.gz`, sha256 `0ca43c8e…`) continua na
release como registro, mas **não abre**: ele não traz o `retroarch.cfg` e cai no
`input_driver` padrão (`linuxraw`), que o sandbox não suporta — ver §5-A. É a
issue #14.

Conferido baixando o asset de volta e comparando o hash com o do build local —
o publicado é byte a byte o compilado aqui.

**O que é reprodutível é o binário, não o tarball.** O hash do `bin/retroarch` é
`f96c48fd…53eb` nas duas compilações (a publicada e a que o script gera), porque
são o mesmo compilador, o mesmo sysroot e o mesmo fonte. O hash do `.tar.gz`
muda a cada empacotamento (mtime dos arquivos e o texto do `VERSION`), então
quem conferir deve comparar o **binário** — ou o hash que estiver no `.sha256`
ao lado do tarball que baixou.

O tarball extrai em `retroarch/`, então o destino é `/user`:

```console
$ scp retroarch-1.22.2-aarch64-r2.tar.gz root@10.55.0.2:/tmp/
$ ssh root@10.55.0.2 'tar xzf /tmp/retroarch-1.22.2-aarch64-r2.tar.gz -C /user && \
      /user/retroarch/bin/retroarch --version'
RetroArch - Frontend for libretro
Version: 1.22.2 ...
```

E o port libretro:

```console
$ ssh root@10.55.0.2 'giochi-ports --rodar 2048'
```

## 5-A. Os dois nomes que custam uma sessão (issue #14)

Medido no aparelho em 02/12/2026, com o runtime do `r1` (sem o cfg): o **vídeo
funciona** e o binário **sai** logo depois.

```text
[INFO] [EGL] Current context: 0xaaaac3f60b50.
[INFO] [GLCore] Found GL context: "kms"
[INFO] [Input] Found input driver: "linuxraw".
[ERROR] [Video] Cannot initialize input driver. Exiting...
```

| Chave | Valor certo | Por que o default não serve |
| --- | --- | --- |
| `input_driver` | **`sdl2`** | sem UDEV o default é `linuxraw`, que exige terminal controlador; o `giochi-ports` roda com `bwrap --new-session`, que o remove |
| `input_joypad_driver` | **`sdl2`** | mesmo motivo; o `sdl2` já está compilado e tem KMSDRM |
| `video_driver` | **`glcore`** | medido no X55 em 03/12/2026: `kms` **não existe** neste build (`Could not find any video driver named "kms"`) e `kmsdrm` também não (é o nome do backend do **SDL2**). Os drivers registrados são `glcore`, `gl`, `sdl2`, `null`, e o que usa EGL/KMS é o `glcore` |

O `r2` do tarball leva `retroarch/bin/retroarch.cfg` com as três linhas, e o
dispatcher passa esse arquivo com `--appendconfig` **antes** dos argumentos do
port: quem precisar de outra coisa passa o próprio `--appendconfig` depois e
vence. O arquivo só sobrescreve essas chaves; o resto vem do config do usuário
em `$HOME/.config/retroarch/retroarch.cfg`.

```console
$ ssh root@10.55.0.2 'retroarch --menu --verbose 2>&1 | grep -E "Input|Fatal"'
[INFO] [Input] Found input driver: "sdl2".
[INFO] [GLCore] Vendor: Mesa, Renderer: Mali-G52 r1 (Panfrost).
[INFO] [GLCore] Version: OpenGL ES 3.1 Mesa 24.0.9.
[INFO] [KMS] New FB: 720x1280 (stride: 2880).
```

### `video_rotation` não gira o MENU — mas gira o JOGO (medido em 30/12/2026)

O binário tem `video_rotation` (0..3) e o `gl3_set_rotation` existe. A primeira
medição (X55, 03/12/2026) foi feita no **menu RGUI** e concluiu que ele não
girava: `rot=1` e `rot=3` davam a mesma imagem, só o viewport trocava
(`retroarch_get_rotation() % 2`). **Isso valia para o menu**, desenhado pelo
caminho de fonte/menu que chama `gl3_set_viewport(..., allow_rotate=false)`.

No **jogo** o `gl3_set_rotation` aplica de verdade: `gl->rotation = 270 *
video_rotation` (`gl3.c:3345`), e o conteúdo da cena gira. Medido no X55 em
30/12/2026 com um core de padrão de teste (barra branca no topo, vermelho/verde
em cima, azul/ciano embaixo) e captura do scanout por DRM, na vista do usuário:

| `video_rotation` | padrão na vista 1280×720 |
| --- | --- |
| 0 | deitado (só a barra vermelha no topo virtual) |
| **1** | **em pé: vermelho/verde em cima, azul/ciano embaixo, barra branca no topo, 4:3 centralizado (960×720)** |
| 2 | deitado/espelhado |
| 3 | de cabeça para baixo (180° do correto) |

E com os cores reais no glcore + `video_rotation = "1"`: NES (Contra, logo em
pé), GBA, NDS, Mega Drive, Flycast (HW GLES3), N64 (HW GLES3), ScummVM e Azahar
(software) — todos rodaram sem erro; os quadros capturados na vista mostram o
conteúdo em pé. **O `gl_sdl` não é necessário para girar o jogo**: `glcore` +
`video_rotation` cobre também os cores de renderização por hardware e evita o
`SDL_NO_SIGNAL_HANDLERS` que o `gl_sdl` exige para o Flycast não cair no
handler de sinal do SDL.

Mapa do `/etc/giochi/rotacao` (`painel_graus`) para `video_rotation` (glcore):

| `painel_graus` | `video_rotation` | arquivo do overlay |
| --- | --- | --- |
| 0° (R35S, X35H) | 0 | `rotacao-0.cfg` |
| 90° | 3 | `rotacao-90.cfg` |
| 180° | 2 | `rotacao-180.cfg` |
| 270° (X55) | 1 | `rotacao-270.cfg` |

O `giochi-retro --rodar` acrescenta esse overlay via `GIOCHI_RETROARCH_CFG`
(`cfg|overlay`, que o dispatcher `/usr/bin/retroarch` passa em
`--appendconfig`). O **menu** do launcher continua com `gl` + `gl_sdl` (o
`emulador.cfg`), porque é o caminho que gira o RGUI.

Por isso o `retroarch.cfg` do pacote **não** fixa `video_rotation`: o valor é
do painel, não do runtime — quem o aplica é o `giochi-retro` lendo
`/etc/giochi/rotacao`, e o overlay existe para contrariar um cfg de usuário que
tenha ficado com valor antigo.

### Contraprova (20/12/2026): `glcore` não passa pelo SDL2 — `gl` + `gl_sdl` passa

O `video_driver = glcore` do pacote usa o caminho KMS/EGL **próprio** do
RetroArch, e não o KMSDRM do SDL2 — logo não vê o patch de rotação do SDL2
(`buildroot-external/patches/sdl2/0001-kmsdrm-rotacao-do-painel.patch`) e a
tela fica em 720×540 no buffer retrato (paisagem escalada, sem giro).

Medido no X55 em 20/12/2026 com `--appendconfig` (o `giochi-retro` não muda o
cfg do pacote; a troca é no cfg do usuário ou pelo append):

| `video_driver` | `video_context_driver` | Resultado |
| --- | --- | --- |
| `glcore` (o do pacote) | (vazio) | roda, sem giro: 720×540 no buffer retrato |
| `glcore` | `gl_sdl` | o SDL2 é usado (`KMSDRM: ...`, `FBO de 1280x720 criado para o app`), mas o `glcore` **falha no shader**: lê `Version: OpenGL ES 3.1` como `%u.%u` → 0 → `GLSL 0.00 is not supported` → `Cannot open video driver. Exiting` |
| **`gl`** | **`gl_sdl`** | **funciona e gira**: `[GL] Found GL context: "gl_sdl"`, `KMSDRM: FBO de 1280x720 criado para o app`, `Vendor: Mesa, Renderer: Mali-G52 r1 (Panfrost)`, `OpenGL ES 3.1 Mesa 24.0.9` |

Log do `gl` + `gl_sdl` (menu RGUI, captura do scanout por DRM):

```text
INFO: KMSDRM: painel 'Left Side Up' -> apresentar girado 270 graus
INFO: KMSDRM: apresentando em 1280x720 (o painel e' 720x1280)
INFO: KMSDRM: FBO de 1280x720 criado para o app
[INFO] [GL] Vendor: Mesa, Renderer: Mali-G52 r1 (Panfrost).
[INFO] [GL] Version: OpenGL ES 3.1 Mesa 24.0.9.
```

A captura da vista girada mostra o menu RGUI em pé, preenchendo 1280×720 (7
cores; 100% de conteúdo em x e y, sem tarja) — é a mesma transformação que o
`sdl-rotacao-probe` mediu no SDL3 e que o `drm-capture` confirma. O único erro
que sobra no log é `snd_seq_open failed` (MIDI), benigno.

**O que isso é:** a contraprova do patch de rotação do SDL2 num app
independente — quem roda por SDL2 KMSDRM recebe o giro, quem não passa por ele
(`glcore`) não recebe. **Jogo por `gl` + `gl_sdl` — medido no X55 em
30/12/2026** (GBA Minish Cap, core mgba, `--appendconfig
"$RA_CFG|/tmp/ra-gl.cfg"` com o overlay `gl` + `gl_sdl`): `[GL] Found GL
context: "gl_sdl"`, `KMSDRM: FBO de 1280x720 criado para o app`, `Vendor:
Mesa, Renderer: Mali-G52 r1 (Panfrost)`, `Geometry 240x160 · 59,73 fps`;
captura da vista **1280x720, 100% de conteúdo em x e em y**, animou 9,32%,
`rc=0` (TERM encerrou limpo). O `retroarch.cfg` do pacote continua `glcore`; o
`giochi-retro --rodar` gira pelo `video_rotation` do overlay de rotação (acima),
e o menu do launcher gira pelo `gl` + `gl_sdl` do `emulador.cfg`.

Se um dia o `linuxraw` for necessário (não há motivo hoje), ele exige
`/dev/tty0` explícito **e** o `bwrap` sem `--new-session` nos ports libretro —
o caminho mais caro dos três.

## 6. O que NÃO foi medido

1. ~~**Rodar um port libretro com o runtime instalado, no aparelho.**~~ —
   **medido em 05/12/2026**: sete cores baixados pelo aparelho e quatro consoles
   abrindo jogos (NES, GBA, NDS, Genesis). Ver §10, que também registra por que o
   **N64** fica fora.
2. **Input.** O driver de joypad cai em `linuxraw` (sem libudev). Ele lê os
   nós evdev existentes — inclusive o controle virtual do §29 — mas **não**
   detecta hotplug. Se o jogo tiver que reagir a controle plugado depois, é
   outra configuração (`input_joypad_driver = "sdl2"`), não medida. **O que foi
   medido:** o `SDL_GAMECONTROLLERCONFIG` chega ao binário e o `Autoconf`
   registra o `Giochi Gamepad` (§12.89). Apertar um botão com o jogo aberto
   continua sem medição.
3. **Menu/assets.** O tarball não leva `assets/` (o port passa `-L` absoluto e
   não abre menu). Se algum port abrir a interface do RetroArch, vai faltar
   arte de menu — e o sintoma é uma tela cinza, não um erro.
4. **Publicação na loja.** O tarball e o `.sha256` são gerados localmente; a URL
   estável é decisão do `Giochi app` (o `forge.json` já aceita
   `runtime: retroarch`).

## 7. Por que não um pacote no Buildroot

Um `BR2_PACKAGE_RETROARCH` no `buildroot-external/` funcionaria, mas é a
ferramenta errada para este caso: o pacote existe para **entrar na imagem**, e
entrar é justamente o que a licença proíbe. Ele também ficaria no `.config` de
todo build, tentador para alguém "resolver" o port ligando o símbolo — o que um
teste prendendo `RETROARCH` fora de `config/` e `device/**` impede.

O caminho que produz o artefato **sem** colocar GPL na imagem é o
`scripts/retroarch-build.sh`, e é ele que existe.

## 8. `giochi-retro`: instalar, configurar o controle, ver o estado e o log

O runtime mora em `/user` e é instalado **no aparelho** (§5). O `giochi-retro`
(`/usr/bin`, MIT, no overlay comum) é o que torna isso operável por quem está com
o handheld na mão:

```sh
giochi-retro --status                 # o estado, e o que cada item quebra
giochi-retro --instalar <pacote>      # tar.gz do retroarch-build.sh, com sha256
giochi-retro --controle               # escreve input_player1_* no cfg
giochi-retro --log [--seguir]         # último log, agrupado por assinatura
giochi-retro --rodar <core|port>      # abre o RetroArch com o cfg injetado
```

### 8.1 O defeito que ele existe para corrigir: `a_btn = "nul"`

Medido no X55 em 03/12/2026: o RetroArch abria, desenhava e **nenhum botão
respondia**. O cfg gerado por ele traz `input_player1_a_btn = "nul"` e companhia
— ele espera um perfil de *autoconfig* que não existe para o nosso pad.

Agrava o caso a topologia do X55: **três joypads**, e o RetroArch entrega o
**índice 0** ao jogador 1.

```text
js0  adc-joystick       só eixos   → índice SDL 0   ← o que o RetroArch dava ao jogador 1
js1  gpio-keys-control  só botões  → descartado pelo SDL
js2  Giochi Gamepad     os dois    → índice SDL 1   ← o certo
```

O `--controle` descobre o índice **no sysfs** e escreve 20 bindings, com
variáveis para testar contra outro aparelho (`GIOCHI_INPUT_SYSFS`,
`GIOCHI_PAD_NOME`, `GIOCHI_RETROARCH_DIR`).

### 8.2 O `jsN` NÃO é o índice que o RetroArch usa

Foi a segunda rodada, e ela custou uma tentativa: cravar `joypad_index = "2"`
(o `js2`) fez o log dizer que o joypad não existia, e o jogador 1 continuou sem
botão. A causa está no fonte do SDL (lido, não suposto):

- `sort_entries` ordena os `event*` pelo `jsN` do device correspondente;
- `IsJoystick` → `SDL_EVDEV_GuessDeviceClass` **descarta** quem não tem
  `ABS_X` **e** `ABS_Y` — o `gpio-keys-control` cai fora;
- a numeração do SDL pula o descartado, então o nosso pad é `#1`.

O `--status` imprime os dois números, porque quem lê `js2` no sysfs e `1` no cfg
conclui que o script errou quando ele acertou:

```text
ok   pad 'Giochi Gamepad' em js2 (índice do SDL: 1)
ok   controle mapeado: joypad 1, A = SDL 0 (a convenção do projeto)
```

Os `input_player1_*_btn` são **enums do SDL** (`a = 0`, `b = 1`, …, `dpup = 11`),
não códigos evdev: `sdl_joypad.c` chama `SDL_GameControllerGetButton` com o
número. Quem traduz para o botão físico é o `gamecontrollerdb.txt`, cuja
convenção é a do projeto (`a:b1` = `BTN_EAST`, §12.74).

### 8.3 O log precisa de `--verbose` e de `--log-file`

Duas medições, as duas de execuções que pareciam certas:

| Sem | Sintoma |
| --- | --- |
| `--verbose` | o log fica com **uma** linha (o erro de ALSA seq de uma biblioteca) e nada sobre driver, rotação ou controle — foi esse silêncio que escondeu o `nul` |
| `--log-file` | o `>>arquivo` do shell fica em buffer cheio (4 KiB) e um SIGTERM **não faz flush**: perde-se justamente o fim, que é onde está o erro |

E o filho roda em background com `wait` + `trap`: com ele em primeiro plano o
`trap` não roda enquanto executa, o script morre no TERM e **deixa o RetroArch
órfão segurando o DRM** — a execução seguinte então falha com `Error when
switching mode` (§34, a mesma forma).

**A saída rápida do launcher (START+B) manda SIGKILL no filho direto**, e
SIGKILL não executa o `trap`: o `giochi-retro` morria e o RetroArch ficava
órfão com o `card0` aberto. O `--rodar` agora lança o RetroArch através do
`giochi-compat-filho` (`PR_SET_PDEATHSIG(SIGKILL)` + `execvp`): o PID é o mesmo
(o `trap` continua matando o RetroArch no TERM), e se o `giochi-retro` morrer
por qualquer motivo — inclusive SIGKILL — o kernel mata o emulador junto. O
`giochi-psp --rodar` recebeu a mesma proteção. Medido no X55 em 30/12/2026:
`kill -9` no `giochi-retro` com o Contra rodando ⇒ RetroArch morto e `card0`
livre; idem para o PPSSPP com o MHP3rd.

### 8.3-A Duas armadilhas de ambiente, medidas no caminho

**Quem segura o `card0` não é nomeado.** A mensagem do RetroArch é
`[ERROR] [KMS] Error when switching mode`, que aponta para o modo de vídeo. Um
RetroArch **órfão** de uma execução anterior segurava o device e a execução
seguinte parecia driver quebrado. O `--rodar` agora lê `/proc/*/fd → card0`
antes de lançar e diz os PIDs.

**A árvore de objetos carrega caminho absoluto.** Os `.d` do `obj-unix` guardam
o caminho do header, então trocar de layout (container × `--local`, ou de
aparelho) faz o `make` morrer com

```text
make: Sem regra para processar o alvo '/cache/work/r35s/…/SDL2/SDL.h'
```

— acusando o **SDL** em vez do layout (§12.40/§12.47). O `retroarch-build.sh`
compara as raízes `<...>/build/host` dos `.d` com o prefixo esperado e limpa só
o `obj-unix`.

E a revisão do pacote é `-r3`: o `r2` saiu com `video_driver = "kms"`, o nome
que não existe neste build. Trocar o conteúdo mantendo o nome daria dois pacotes
diferentes com o mesmo hash publicado — a mesma classe do `buildroot.sha256`.

### 8.4 O que foi medido no X55 com ele (03/12/2026)

```text
$ giochi-retro --rodar 2048       # port libretro do PortMaster
[GLCore] Found GL context: "kms".
[GLCore] Vendor: Mesa, Renderer: Mali-G52 r1 (Panfrost).
[KMS] New FB: 720x1280 (stride: 2880).
[Autoconf] adc-joystick (…)      ← a ORDEM da enumeração: #0
[Autoconf] Giochi Gamepad (…)    ← #1, o que o cfg aponta
```

Sem `Cannot open video driver`, sem órfão, e o `--status` fecha em
`estado: pronto`. O core foi achado em
`/user/ports/2048/2048/2048_libretro.so.aarch64` — o layout do PortMaster tem
**subpasta com o nome do port**, e um glob só no nível de cima passa o NOME ao
RetroArch, que tenta carregá-lo como conteúdo. Os dois layouts são aceitos.

O que **não** foi medido: um botão apertado com o jogo aberto. A prova de que o
jogador 1 é o pad certo é a ordem da enumeração no log + o índice no cfg, e não
uma captura de evento.

## 9. O Core Downloader não baixa nada — e não é a rede (03/12/2026)

Sintoma relatado: "o RetroArch não está baixando os cores". A tela de download
abre e a lista fica vazia. A conclusão natural é "o aparelho está sem rede", e
ela está errada pelo menos metade das vezes.

### O binário aarch64 não tem URL compilada

`config.def.h` do fonte 1.22.2, linhas 1855-1864:

```c
#elif defined(__linux__)
#if defined(__x86_64__)   ... "http://buildbot.libretro.com/nightly/linux/x86_64/latest/"
#elif defined(__i386__)   ... ".../linux/x86/latest/"
#elif defined(__arm__) && __ARM_ARCH == 7 && defined(__ARM_PCS_VFP)
                          ... ".../linux/armhf/latest/"
#else
#define DEFAULT_BUILDBOT_SERVER_URL ""      ← aarch64 cai aqui
```

Confirmado no binário: `strings retroarch | grep buildbot` devolve **uma**
linha, e é a de *assets*. **Zero** de cores. Sem a chave no cfg, o Core
Downloader não tem para onde ir, com internet ou sem.

E o servidor tem os cores — medido:

```text
https://buildbot.libretro.com/nightly/linux/aarch64/latest/2048_libretro.so.zip -> 200  (ELF aarch64, 31 KB)
https://buildbot.libretro.com/nightly/linux/arm64/latest/                       -> 404  (o path é aarch64)
```

### As três causas, e como o `--status` as separa

| Causa | O que se vê | Conserto |
| --- | --- | --- |
| `core_updater_buildbot_url` vazio | lista vazia, **sem erro** | `giochi-retro --cores` |
| sem rota default | nada baixa, de servidor nenhum | `giochi-net --wifi` ou `--usb` |
| cores em `~/.config` (rootfs) | baixa e **some ao regravar a imagem** | `giochi-retro --cores` |

O pacote `-r4` já nasce com a URL e com os diretórios em `/user` (o `-r5` acrescenta
`video_context_driver = ""`, §11):

```text
core_updater_buildbot_url = "https://buildbot.libretro.com/nightly/linux/aarch64/latest/"
libretro_directory   = "/user/retroarch/cores"
core_assets_directory = "/user/retroarch/downloads"
menu_driver = "rgui"
```

### O menu: `rgui`, porque o pacote não leva `assets/`

O default é `ozone`, que desenha com as imagens de `assets_directory`. O tarball
não as leva (30 MB), então o menu sairia **cinza** — e o Core Downloader nem
seria alcançável na tela. O `rgui` usa a fonte embutida. Quem copiar os assets
para `/user/retroarch/assets` pode usar `giochi-retro --menu ozone` (o script
recusa se a pasta estiver vazia, porque aí a tela cinza é garantida).

### O que foi medido, e o que não foi

| Verificação | Como | Resultado |
| --- | --- | --- |
| o buildbot serve aarch64 | `curl` do PC | `200`, ELF aarch64 |
| `URL do cfg → diretório do cfg` | PC servindo o `.so` real na rede on-link; aparelho com `wget` lendo as duas chaves do `retroarch.cfg` | download OK em `/user/retroarch/cores` |
| o core baixado roda | `giochi-retro --rodar /user/retroarch/cores/2048_libretro.so` | `Loading dynamic libretro core`, `Geometry: 376x464`, `Renderer: Mali-G52 r1 (Panfrost)` |

**Não medido:** o download pelo **menu**, com internet no aparelho. Exige NAT no
PC (root) ou Wi-Fi provisionado; não havia nenhum dos dois na bancada. O que está
provado é que a URL existe, que o cfg a entrega, e que o core no destino carrega
— a cadeia inteira, menos o clique no menu.

## 10. O pack de ROMs de verdade: quatro consoles OK, o N64 não (05/12/2026)

Com internet no aparelho (rota default + DNS), o Core Downloader passou a
funcionar e deu para testar o runtime **com jogos**, não com o `2048`.

### Os sete cores baixados, pelo próprio aparelho

```text
/user/retroarch/cores/  2048 · fceumm · mgba · melonds · mupen64plus_next
                        genesis_plus_gx · flycast · parallel_n64
```

Todos vieram de `core_updater_buildbot_url` (`.../nightly/linux/aarch64/latest/`),
ou seja: **o caminho do `--cores` funciona de ponta a ponta** no aparelho.

### O que abriu, e o que não

| Console | Core | ROM | Resultado medido |
| --- | --- | --- | --- |
| NES | `fceumm` | `.nes` | **OK** — `Geometry: 256x224`, ficou aberto até o `timeout` (rc=143) |
| GBA | `mgba` | `.gba` | **OK** — `240x160` |
| NDS | `melonds` | `.nds` | **OK** — `256x384` |
| Genesis | `genesis_plus_gx` | `.md`/`.bin` | **OK** — `256x192` |
| N64 | `mupen64plus_next` (buildbot) | `.z64` | **FALHA** — `libGL.so.1: cannot open shared object file` |
| N64 | `parallel_n64` (buildbot) | `.z64` | **FALHA** — `SET_HW_RENDER: Dynamic request HW context failed` |
| N64 | **`parallel_n64_gles`** (compilado aqui) | `.z64` | **OK** — `Requesting OpenGLES3 context`, `Mali-G52 r1 (Panfrost)`, 640x480 @ 60 fps |

`rc=143` (SIGTERM do `timeout`) com `Geometry:` no log é a assinatura de **jogo
aberto e desenhando** — não é falha. O código 143 do `timeout` do busybox é o
mesmo do §12.72, e continua sendo lido como "rodou até o fim".

### O N64 é a única exceção, e a causa é a camada de vídeo

As duas metades do problema:

1. `mupen64plus_next` usa **GLideN64**, que exige **OpenGL de desktop**
   (`libGL.so.1`). A imagem entrega **GLES/EGL** (`libGLESv2`, `libEGL`) — é a
   pilha do panfrost (§15), e ela não traz `libGL`.
2. `parallel_n64` **tem** caminho GLES, mas pede o contexto por
   `RETRO_ENVIRONMENT_SET_HW_RENDER`, e o `glcore` do RetroArch recusou: sobra
   "the video driver refused both OpenGL and Vulkan".

**A primeira ideia era forkar o core e adicionar GLES.** Lido o fonte do
`libretro/parallel-n64`, o suporte **já existe e é completo** — o que faltava era
a flag de build. Um fork seria uma cópia a manter para ganhar zero (§12.16,
quinta vez: "não existe" e "existe desligado" dão o mesmo sintoma).

```text
Makefile.common:36   "GLideN64 needs OpenGL 3.3 Core or OpenGL ES 3.x ...
                      GLES3=1 selects the GLES 3.x path below and does
                      satisfy GLideN64, so it is left enabled"
Makefile.common:752  ifeq ($(GLES3),1)
                        GLFLAGS += -DHAVE_OPENGLES
                        GLFLAGS += -DHAVE_OPENGLES3
                        SOURCES_C += glsym/glsym_es3.c
glsm.c:3378          #ifdef HAVE_OPENGLES3
                        hw_render.context_type = RETRO_HW_CONTEXT_OPENGLES3
```

Ou seja: compilado com `GLES3=1`, o **próprio core** pede contexto ES3 — e o
nosso RetroArch aceita ES2/ES3 (`runloop.c:827` só recusa GL de desktop).

### O core GLES3: `scripts/parallel-n64-gles-build.sh`

| Peça | Valor / motivo |
| --- | --- |
| fonte | commit `02053d9d…` + sha256 do tarball (tag não serve: o caminho GLES3 vive no master) |
| flags | `GLES=1 GLES3=1` — **juntos**: `GLES=1` sem `GLES3=1` desliga o GLideN64 (`Makefile.common:38-41`), e `GLES3=1` sozinho não vira `-lGLESv2` |
| link | `LD="$CC"` — o Makefile linka com `$(LD)` (`:1171`) e o `environment-setup` do Buildroot aponta `LD` para o **linker puro**, que não acha a libc |
| include | `CPPFLAGS=-I…/src/inc -include stddef.h` — duas lacunas do upstream no caminho GLES3 (abaixo) |
| gates | `glsym_es3.o` existe, GLideN64 no binário (47 símbolos), `NEEDED` com `libGLESv2` e **sem** `libGL` |
| pacote | `out/n64/parallel-n64-gles-aarch64-r2.tar.gz`, **2,4 MB** |

As duas lacunas do upstream no caminho GLES3, as duas com erro literal medido:

| Erro | Causa |
| --- | --- |
| `fatal error: GL/glcorearb.h: No such file` | `GLFunctions.h:24` inclui `<GL/glcorearb.h>`, que existe em `src/inc/GL/`; a regra de compilação (`Makefile:1227`) só passa `-I…/src`. No desktop o header vem do **sistema** |
| `error: unknown type name 'ptrdiff_t'` | com `HAVE_OPENGLES3` o `#include <GL/gl.h>` do sistema é **pulado** de propósito, e era ele que trazia `stddef.h` para o `glext.h` do pacote |

As duas vão por **`CPPFLAGS`** e não `CFLAGS`: variável vinda da linha de comando
**anula** todo `CFLAGS +=` do Makefile, inclusive o `-DHAVE_OPENGLES3` — o build
sairia verde pedindo contexto de desktop, que é o defeito original de volta e
silencioso.

### Medido no X55 em 05/12/2026, com dois jogos

```text
Super Mario 64 (USA).z64
  [HW] Requesting OpenGLES3 context.
  [Core] Geometry: 640x480, Aspect: 1.333, FPS: 60.02, Sample rate: 32040.00 Hz
  [GLCore] Renderer: Mali-G52 r1 (Panfrost).
  [Video] Using HW render, OpenGL driver forced.
  [GLCore] Initializing HW render (1024x1024).
  GPU ocioso 200 MHz -> jogando 400 MHz · CPU 86% de um núcleo · 0 erro
Star Fox 64 (U) (V1.1).z64
  vivo depois de 14 s · GPU 800 MHz (o teto) · 0 erro
```

O único erro que sobra nos dois é `snd_seq_open failed` (MIDI), que a imagem não
tem e não afeta nada.

**O que continua não servindo:** o `mupen64plus_next` do buildbot, que exige
`libGL` de desktop. Entrar Mesa com GLX/X11 num aparelho de 1–2 GB para servir a
um core é o oposto da regra do §12.31.

**O que não foi medido:** framing incremental e desempenho em jogo pesado
(save state carregado, cena cheia) — o que está provado é que abre, desenha pelo
panfrost a 60 fps de timing de core, e enche a GPU.

`tests/n64-gles.test.mjs` (8 casos) prende: fonte por commit+hash, `GLES` e
`GLES3` juntos com o motivo, `LD="$CC"`, as duas flags por `CPPFLAGS` (e a
proibição de `CFLAGS` na linha de comando, que apagaria os `+=`), os gates no
artefato e não no log, a conferência de NEEDED um por um (§12.34) e o core fora
da imagem (GPL, §15).

### O que esta rodada também provou

- **O `--menu` não é mais necessário** para o caso normal: com `menu_driver =
  rgui` e os cores em `/user/retroarch/cores`, o port abre direto.
- **`SDL_GAMECONTROLLERCONFIG`** chega ao RetroArch: com o mapa do projeto, o
  `Autoconf` registra o `Giochi Gamepad` como jogador e o `adc-joystick` como
  #0 — a ordem que o §12.89 documenta.
- **O orfão segurando o DRM** apareceu de novo: um RetroArch que sobreviveu a um
  `kill -9` do wrapper fez a execução seguinte falhar com `Cannot open video
  driver`. É a razão de o `--rodar` nomear os PIDs antes de lançar (§12.78).

## 11. Pacote r5: `--enable-opengles3_1` e `video_context_driver = ""` (22/12/2026)

Dois defeitos medidos ao adicionar ScummVM e PCSX2 (a matriz completa está em
[`docs/emuladores.md`](emuladores.md)):

| Defeito | Medição | Correção no `retroarch-build.sh` |
| --- | --- | --- |
| LRPS2 pede `RETRO_HW_CONTEXT_OPENGLES_VERSION` 3.1; o r4 recusa | `[ERROR] [HW] Requesting OpenGLES3.1 context, but RetroArch is compiled against a lesser version. Cannot use HW context.` → o core cai no software | `--enable-opengles3_1` (medido com um core-sonda: r5 responde `Requesting OpenGLES3.1 context.`) |
| `video_context_driver = "gl_sdl"` do cfg do **usuário** vaza para o `glcore` | ScummVM morre em `GLSL 0.00 is not supported` → `Cannot open video driver. Exiting...` | `video_context_driver = ""` no cfg do sistema; o overlay `gl` + `gl_sdl` dos cartões continua vencendo (é aplicado depois, `--appendconfig "$CFG\|$OVERLAY"`) |

O `giochi-retro --status` passou a acusar cfg sem a chave (`--cores` a escreve
vazia e conserta sem reinstalar) e o `--rodar` exporta
`LD_LIBRARY_PATH=$RA_DIR/lib` quando a pasta existe.
