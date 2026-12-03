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

### `video_rotation` não gira o conteúdo — medido

O binário tem `video_rotation` (0..3) e o `gl3_set_rotation` existe, então a
conclusão óbvia seria "basta pôr 1 ou 3". **Não gira.** Medido no X55 em
03/12/2026, com o menu RGUI e captura do framebuffer ativo por DRM:

| `video_rotation` | conteúdo no buffer 720x1280 | ocupação | texto |
| --- | --- | --- | --- |
| 0 | 720x540 | 42% | horizontal |
| 1 | 720x960 | 75% | horizontal |
| 2 | 720x540 | 42% | horizontal |
| 3 | 720x960 | 75% | horizontal |

E `rot=1` vs `rot=3` dá **0,0% de diferença** nos pixels (comparação amostrada
de 14 400 pontos), enquanto `rot=1` vs `rot=2` dá 54,8%. As duas metades de 90°
produzem a mesma imagem: o que muda é só o **viewport**
(`video_driver.c`: `retroarch_get_rotation() % 2` troca largura por altura). O
texto continua horizontal no buffer — deitado para quem segura o aparelho em
paisagem.

A rotação de 90° no `glcore` depende de **shader** (`shader_glsl.c` passa o
valor como uniform); sem shader ela não é aplicada. Consequência: **o RetroArch
não consome `/etc/giochi/rotacao`**, como o PortMaster e os jogos — cada app de
tela cheia gira o próprio conteúdo (§12.88).

Por isso o `retroarch.cfg` do pacote **não** fixa `video_rotation`: fixá-lo daria
a impressão de que o problema está resolvido.

Se um dia o `linuxraw` for necessário (não há motivo hoje), ele exige
`/dev/tty0` explícito **e** o `bwrap` sem `--new-session` nos ports libretro —
o caminho mais caro dos três.

## 6. O que NÃO foi medido

1. **Rodar um port libretro com o runtime instalado, no aparelho.** O binário
   carrega e executa (qemu-user + sysroot), as NEEDED existem no `target/`, mas
   **nenhum aparelho estava disponível** nesta sessão. O que falta é
   `giochi-ports --rodar 2048` num R35S com o tarball em `/user/retroarch`.
2. **Input.** O driver de joypad cai em `linuxraw` (sem libudev). Ele lê os
   nós evdev existentes — inclusive o controle virtual do §29 — mas **não**
   detecta hotplug. Se o jogo tiver que reagir a controle plugado depois, é
   outra configuração (`input_joypad_driver = "sdl2"`), não medida.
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

O pacote `-r4` já nasce com a URL e com os diretórios em `/user`:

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
