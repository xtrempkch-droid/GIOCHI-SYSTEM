# O launcher — o que o sistema precisa entregar

Este repositório não entrega a interface: o launcher é do `Giochi app`. Mas ele
roda **dentro** desta imagem, e há coisas que só o sistema pode fornecer. Esta
página é o contrato — o que já está pronto, o que falta, e as armadilhas que
deixam o build verde com a tela sem texto.

## Estado, por evidência

| Item | Estado | Fonte |
| --- | --- | --- |
| `/dev/dri/card0` + render node | **OK** | medido no X55: `panfrost` + `rockchip-drm`, `card0-DSI-1: connected 720x1280` |
| console na orientação certa | **OK** | medido: `160x45` com `fbcon=rotate=3` (X55); desde 03/12/2026 o valor vem do `rotation` do DTB, não da cmdline (§12.88) |
| SDL2 com KMSDRM compilado | **OK** | `BR2_PACKAGE_SDL2_KMSDRM=y` + `SDL2_OPENGLES=y` (o KMSDRM exige o segundo, senão é descartado em silêncio) |
| Mesa com panfrost + GLES | **OK** | `BR2_PACKAGE_MESA3D_GALLIUM_DRIVER_PANFROST=y`, `SWRAST` como fallback |
| **KMSDRM "real" (não dummy)** | **relatado pelo usuário** | ainda não registrado em log de `giochi-selftest`; quando houver, colar aqui |
| rasterizador de texto + fonte | **adicionado nesta revisão** | ver abaixo |
| `giochi-init` chamado pelo init | **OK** | `scripts/post-build.sh` acrescenta `::respawn:` ao `/etc/inittab` §11 |
| launcher empacotado | **falta** | é do `Giochi app` |

"KMSDRM real" importa porque a alternativa silenciosa é o SDL2 cair no driver
`dummy`: o processo roda, o log diz que inicializou vídeo, e nada aparece na
tela. Quando o launcher existir, o teste que fecha isso é
`SDL_GetCurrentVideoDriver()` devolver `kmsdrm` — não "abriu a janela".

## O stack de texto, e as duas armadilhas

Configurado no `defconfig` de cada aparelho **com SDL2** (X55 e X35H):

```text
BR2_PACKAGE_SDL2_TTF=y
BR2_PACKAGE_HARFBUZZ=y
BR2_PACKAGE_DEJAVU=y
BR2_PACKAGE_DEJAVU_SANS=y
```

As quatro bibliotecas que o launcher carrega, medidas na imagem:

| Biblioteca | Estado |
| --- | --- |
| `libasound` (ALSA) | presente — `BR2_PACKAGE_ALSA_LIB` |
| `libfreetype` | presente — `SDL2_TTF` faz `select` |
| `libharfbuzz` | presente — e ligado no `SDL2_ttf` (ver armadilha 3) |
| `libSDL2_ttf` | presente |

### Armadilha 1 — `SDL2_TTF` é pacote à parte, e `harfbuzz` não vem junto

`BR2_PACKAGE_SDL2_TTF` **não** é uma opção do pacote `sdl2` como
`SDL2_IMAGE`/`SDL2_KMSDRM`. É um pacote próprio (`package/sdl2_ttf/`).

Ele faz `select BR2_PACKAGE_FREETYPE` — o rasterizador vem. Mas **harfbuzz não
vem**: o `.mk` só passa `--enable-harfbuzz` quando `BR2_PACKAGE_HARFBUZZ=y`
existe por conta própria.

| Escrita | Precisa harfbuzz? |
| --- | --- |
| português, inglês (Latim) | **não** |
| árabe, hindi, tailandês, hebraico | **sim** |

A falta **não dá erro**: o texto sai com shaping errado (letras desligadas,
ordem trocada). Para ligar: `BR2_PACKAGE_HARFBUZZ=y` no defconfig do aparelho.
Custo: mais um pacote grande no build.

### Armadilha 2 — `DEJAVU=y` sozinho instala ZERO fontes

O `dejavu.mk` começa com a lista vazia e só a preenche dentro de um `ifeq` por
família:

```make
DEJAVU_FONTS_INSTALL =
ifeq ($(BR2_PACKAGE_DEJAVU_MONO),y)   # ← só aqui a lista cresce
...
```

Consequência de `BR2_PACKAGE_DEJAVU=y` sem sub-opção:

```text
build: verde
/usr/share/fonts/dejavu/    ← existe, e está VAZIO
launcher: TTF_OpenFont: Couldn't load font file
```

A sub-opção da família é **obrigatória**. Aqui: `BR2_PACKAGE_DEJAVU_SANS=y`.

### Armadilha 3 — a dependência nova não reconfigura o pacote antigo

Esta foi medida neste repositório e é a mais traiçoeira das três.

Ligar `BR2_PACKAGE_HARFBUZZ=y` **não basta**. O `sdl2_ttf` já estava compilado
de um build anterior, e o Buildroot **não reconfigura** pacote pronto só porque
uma dependência apareceu. O estado ficou assim:

```text
/usr/lib/libharfbuzz.so.0                  ← instalada
build/sdl2_ttf-2.22.0/config.log:
    --disable-harfbuzz
    TTF_USE_HARFBUZZ='0'                   ← ninguém usa
```

Build verde, biblioteca na imagem, e o recurso que motivou a mudança inativo.
Nenhum gate pega: o símbolo no `.config` está certo.

Correção — limpar o pacote **consumidor** e reconstruir:

```bash
rm -rf ~/.cache/giochi-system/work/<device>/build/build/sdl2_ttf-*
```

Depois: `TTF_USE_HARFBUZZ='1'` e

```text
readelf -d libSDL2_ttf-2.0.so.0 → NEEDED  libharfbuzz.so.0
```

Por isso o `giochi-selftest` **não** se contenta em ver a biblioteca presente:
ele roda `readelf -d` no `SDL2_ttf` e avisa quando o harfbuzz não está ligado.
Presença de `.so` não prova uso.

Mesma regra do `KEEP_WORK`: seguro para depurar, perigoso quando muda **com o
que** um pacote é compilado. `AGENTS.md` §12.29.

`tests/launcher-deps.test.mjs` fecha as três: exige que todo defconfig com
`BR2_PACKAGE_SDL2=y` tenha os quatro símbolos (`SDL2_TTF`, `HARFBUZZ`,
`DEJAVU`, `DEJAVU_SANS`), que `DEJAVU` nunca apareça sem família, e que
harfbuzz não arraste glib/cairo/icu sem necessidade.

### Por que estas linhas não estão no `config/common.fragment`

Porque **o QEMU não tem SDL2**. `BR2_PACKAGE_SDL2_TTF` depende de
`BR2_PACKAGE_SDL2`; sem ele o Kconfig **nem oferece** o símbolo, o
`olddefconfig` descarta em silêncio e o `assert-config` reprova o build — do
aparelho que existe justamente para provar o pipeline.

Então o stack de texto mora junto do SDL2, no `defconfig` de quem tem tela. O
teste garante que a invariante vale para aparelho novo: quem liga SDL2 liga o
texto.

### Se o launcher for Godot

Godot embarca o próprio freetype e **não usa `SDL2_ttf`**. Nesse caso as duas
primeiras linhas só custam tempo de build; a fonte de sistema continua fazendo
falta para texto fora do Godot. Vale confirmar contra o `forge.json` do app
(`runtime: godot | retroarch | proton`) antes de otimizar.

## O que o launcher pode assumir da imagem

| Recurso | Onde |
| --- | --- |
| SDL2 com KMSDRM e GLES | `/usr/lib/libSDL2*.so` |
| Mesa panfrost + swrast (fallback) | `/usr/lib/dri/` |
| `libdrm`, `gbm` | `/usr/lib/` |
| fontes | `/usr/share/fonts/dejavu/DejaVuSans.ttf` |
| hostname/issue | `/etc/hostname`, `/etc/issue` |
| mapa de botões | `/etc/giochi/buttons.map` (por aparelho) |
| ferramenta de teste de controle | `giochi-buttons` |
| log do boot | `giochi-boot.log` na partição FAT (aparelhos com marcador) |
| estado do mixer do aparelho | `/etc/giochi/asound.state` (só onde o roteamento exige) |

### Driver de vídeo: o `giochi-init` fixa `kmsdrm`

A imagem passou a compilar também o driver `dummy` do SDL2, para a engine poder
rodar teste headless sem tomar o console (`buildroot-external/external.mk` — a
receita do Buildroot desliga o dummy em opção fixa e não há símbolo de Kconfig).

O efeito colateral é o que importa para quem escreve o launcher: no
`SDL_video.c` o `DUMMY_bootstrap` é o **ÚLTIMO** da lista de bootstrap. Se o
KMSDRM falhar ao abrir, o SDL cai no dummy **em silêncio** — o processo roda, o
log diz que o vídeo inicializou, e a tela fica preta. É a mesma classe de falha
do §12.62-D do AGENTS.

Por isso o `giochi-init` decide e exporta:

```sh
if [ -e /dev/dri/card0 ]; then  VIDEO_PADRAO=kmsdrm
else                            VIDEO_PADRAO=dummy
fi
SDL_VIDEODRIVER="${SDL_VIDEODRIVER:-$VIDEO_PADRAO}"
export SDL_VIDEODRIVER
```

Três consequências práticas:

* **com card DRM, falha é explícita** — a engine morre com
  `kmsdrm not available` no stderr, que é a mensagem que o
  `docs/ferramentas.md` deles já documenta. Nada de cair para `dummy` depois de
  falhar: isso trocaria a falha visível pela tela preta;
* **sem card DRM, `dummy` é o padrão** — alvo virtual sem `virtio-gpu-pci`
  (QEMU `virt`) não tem `/dev/dri/card0` e o `kmsdrm` falharia sempre. Medido no
  primeiro boot do Giochi OS para QEMU (13/11/2026): cinco `kmsdrm not available`
  e o `giochi-init` desistia;
* **teste headless continua funcionando**: basta definir
  `SDL_VIDEODRIVER=dummy` no ambiente; o `:-` respeita a escolha em qualquer um
  dos dois casos.

O padrão só vale para o que o `giochi-init` inicia. Um shell por SSH, o getty do
console e um binário rodado à mão **não** herdam a variável — ali o SDL2 escolhe
sozinho, e num aparelho com painel DSI o resultado é `kmsdrm`. Quem quiser provar
o caminho headless define a variável explicitamente.

Caminho combinado para o binário (usado pelo `giochi-init` e pelo `post-build`):

```text
/opt/giochi/apps/launcher/bin/giochi-launcher
```

**O `giochi-init` é chamado sozinho, sempre** — `scripts/post-build.sh`
acrescenta `::respawn:/usr/bin/giochi-init` ao `/etc/inittab` em toda imagem. Não
há flag de configuração, e a linha **não** depende de o launcher estar presente.

A primeira versão condicionava a linha à existência do launcher, para não deixar
um processo esperando binário inexistente. Estava errado por um motivo que só
apareceu ao inspecionar a imagem que a equipe do app tinha em mãos:

> **O launcher não vem desta árvore.** Ele é empacotado pela equipe do app e
> entra no rootfs por overlay, **sobre uma imagem nossa**. Se a linha só existe
> quando o launcher já está lá, ela nunca existe na imagem entregue — e o binário
> fica no disco sem ninguém para chamar.

Sem launcher o custo é zero: o `giochi-init` espera em intervalos de
`GIOCHI_LAUNCHER_WAIT` (30 s), sem CPU e sem inundar o console (§11 do AGENTS).

Regra que fica: **não condicione o artefato entregue à presença de algo que o
cliente da imagem é quem instala.**

## O que muda para o launcher: `GL_RENDERER`, e por quê

Medido no R35S em 06/11/2026 (detalhe em `AGENTS.md` §12.51). A imagem que
estava no aparelho saía com `CONFIG_DRM_PANFROST=m`, e o rootfs do Buildroot não
tem `/etc/modules` nem `modules-load` — ninguém carregava o driver. Resultado:
**sem render node**, e a Mesa caía no `swrast`.

O que torna isso perigoso do lado do app é que **a resposta não muda**:

```text
com panfrost:  GL_RENDERER = Mali-G31 (Panfrost)   GL_VERSION = OpenGL ES 3.1 Mesa 24.0.0
sem panfrost:  GL_RENDERER = softpipe              GL_VERSION = OpenGL ES 3.1 Mesa 24.0.0
```

Mesma `GL_VERSION`, mesmo "GLES respondeu", e o mesmo `kmscube` rodando. A
diferença é só o campo que ninguém lê. Um launcher que valida "tem GLES 3.1?"
declara o aparelho pronto e entrega 15 fps na CPU de 1 GB.

**Contrato para o launcher:**

1. **Não conclua nada de `GL_VERSION`.** Leia `glGetString(GL_RENDERER)` e
   registre no log (e no `--dump-frame`, e no diagnóstico).
2. Trate `softpipe` / `llvmpipe` como **degradação**, não como sucesso: avise na
   tela ou no log, com o texto do renderer.
3. Não bloqueie por isso — o jogo roda, só mal. Quem conserta é a imagem
   (`CONFIG_DRM_PANFROST=y`), não o app.

Detecção em uma linha, para o diagnóstico:

```sh
ls /dev/dri/renderD128 || echo "sem render node — 3D na CPU"
```

### Estado por imagem

| Imagem | GPU | O que o launcher vai ver |
| --- | --- | --- |
| `779fc64` (no cartão, estado anterior) | panfrost `=m`, sem autoload | `softpipe` |
| `dc030b0` (gerada em 06/11, `out/r35s/`) | panfrost `=y` | `Mali-G31 (Panfrost)` |

Se o renderer disser `softpipe` num aparelho com a imagem nova, o problema não é
configuração — é outro, e vale abrir com a gente.

## Áudio: o `Playback Mux` agora é por aparelho

O controle `Playback Mux` do RK817 (`HP` | `SPK`) é virtual: nenhum registrador
guarda o valor e o driver não lê nada do device tree — quem escolhe é userspace,
e o default é `HP`.

**Não dá para deduzir o valor do device tree.** `SPKO` e `HPOL` são o mesmo pino
dentro do codec — o próprio driver diz isso (`rk817_codec.c`: *"the speaker output
and L headphone pin are internally the same"*). O mux escolhe o **estágio** que
alimenta aquele pino (analógico de fone, ou class-D), e qual dos dois o falante
de uma placa toca é fato de hardware.

Medido no R35S em 15/11/2026, com o mesmo tom: `SPK` = silêncio (PCM em
`RUNNING`, DAPM todo `On`, registradores certos), `HP` = som. Apesar de o DTS
rotear `Speaker -> SPKO`. Por isso o MESMO valor (`HP`) vale na X55 e no R35S —
por motivos diferentes.

Mecanismo: `/etc/giochi/asound.state` por aparelho + `/etc/init.d/S51mixer`, que
restaura o estado **se o aparelho declarar um** (X55 e X35H não declaram e ficam
no default do driver).

Para o launcher e o app:

1. **Não assuma `HP`.** Se for mexer no mixer, leia o valor atual e restaure o
   que estava, em vez de escrever uma constante.
2. **Não sobrescreva `/etc/giochi/asound.state`** com um estado salvo do aparelho
   de vocês: o arquivo é declarativo, vem da imagem, e é por aparelho.
3. O volume (`Master Playback Volume`, 0–255) é livre para vocês — o
   `asound.state` traz 255/255, e o `S51mixer` só roda no boot.

Referência do roteamento de cada placa: `device/<aparelho>/README.md`.

## Coisas que vão morder, em ordem de probabilidade

1. **`fbcon` e DRM master disputando.** Ao abrir o KMSDRM o launcher vira DRM
   master; o `fbcon` perde a tela. O getty do console continua escrevendo e
   pode aparecer por cima ou corromper o quadro. Se acontecer, a saída é tirar o
   getty do console ativo (`/etc/inittab`) ou desligar o `fbcon` enquanto o
   launcher roda. **Não medido aqui** — anotar o que acontecer.
2. **`SDL_VIDEODRIVER`.** Sem a variável o SDL2 escolhe; com `SDL_VIDEODRIVER=dummy`
   escolhido errado, roda sem desenhar. O `giochi-init` fixa `kmsdrm` quando há
   `/dev/dri/card0` e `dummy` quando não há — diagnóstico melhor que "não
   aparece nada", e cobre o alvo virtual sem `virtio-gpu`.
3. **Permissão no DRM.** O launcher roda como root nesta imagem, então não há
   problema de grupo `video`. Se um dia houver usuário não-root, ele precisa de
   acesso a `/dev/dri/card0` e ao render node.
4. **CPU do X35H.** RK3566 igual à X55, então o que for medido numa vale na
   outra — exceto painel e rotação (640×480 / `rotate:0`).
5. **Entropia na primeira conexão.** O `sshd` bloqueia esperando `crng` se o
   `&rng` não estiver ligado. Já está (patch do DTS de cada aparelho).

## Como verificar no aparelho

```sh
giochi-selftest                 # bloco "render 3D" e "rede por USB"
giochi-usbnet --status          # acesso: UDC, usb0, leases, sshd
giochi-buttons                  # 16 botões + 4 eixos, nome lógico
ls -l /usr/share/fonts/dejavu/  # tem de ter .ttf, não só o diretório
```

E do launcher:

```c
SDL_GetCurrentVideoDriver()      // tem de dizer "kmsdrm"
TTF_Init()                       // falha = freetype ou fonte ausente
```

## Quando o launcher entrar

1. Copiar o binário para `/opt/giochi/apps/launcher/bin/giochi-launcher`.
2. Buildar (ou, se a imagem já foi entregue, copiar o binário e reiniciar — a
   linha do `inittab` já está lá de qualquer forma).
3. No aparelho: `giochi-selftest` deve dizer `inittab chama giochi-init` e
   `launcher: /opt/giochi/apps/launcher/bin/giochi-launcher`.

Se o `giochi-selftest` disser `inittab NÃO chama giochi-init` com o launcher
presente, o `post-build` não rodou — e aí o launcher nunca subiria sem uma pista
do motivo.

## Ports de terceiros: o launcher tem de sair antes

O `Giochi System` passou a suportar o **PortMaster** (loja de ports de
terceiros) com `GIOCHI_WITH_PORTMASTER=1`. Detalhe e números em
[`evaluacao-portmaster.md`](evaluacao-portmaster.md); aqui fica só o que muda
para o launcher.

**O KMSDRM é exclusivo, e isso já foi medido duas vezes** — com o `kmscube`
(§12.72 do AGENTS) e com o PortMaster (20/11/2026). Com o launcher no ar:

```text
SDLError: 'Error encountered initializing the video subsystem: kmsdrm not available'
```

Com o DRM livre, o mesmo comando roda e o `debugfs` mostra o processo como
master, dono de dois framebuffers.

### O contrato, que não exige código novo no app

```text
giochi-init → launcher (DRM master)
            → usuário escolhe "Ports"
            → launcher SAI  (ou faz exec, quando isso existir)
            → giochi-ports  (DRM master)  → GUI do PortMaster
            → GUI sai
            → ::respawn: do inittab sobe o launcher de novo
```

O `::respawn:` já devolve o launcher quando o `giochi-ports` termina — é o mesmo
ciclo que o `giochi-godot` usa. O que o app precisa fazer é **sair**, não rodar
em paralelo.

### O que o launcher deve listar

Os ports ficam em `/user/ports/<jogo>/<jogo>.sh` (e `/roms/ports` é o **mesmo**
lugar, por symlink — é só o nome que o PortMaster usa). Um item de menu por
`.sh`, com o `port.json` ao lado para título e imagem.

Duas coisas que o launcher **não** deve fazer:

1. **Abrir o `pugwash` diretamente.** Use `giochi-ports`: ele acha o python3, o
   sandbox e o `/roms`, e recusa rodar sem isolamento em vez de entregar o
   rootfs gravável.
2. **Marcar os ports como assinados.** Eles vêm de um repositório público sem
   assinatura, e o contrato das duas chaves (§12.41) não cobre esse conteúdo. O
   launcher deve mostrá-los como **sideload**, não como o que veio da loja.

### Como rodar (e como testar hoje)

```bash
giochi-ports --status          # o que está instalado, e quem tem o DRM
giochi-ports --liberar-drm     # abre a GUI; devolve a interface ao sair
giochi-ports --rodar form      # roda um port instalado
```

O `giochi-ports` cuida das duas coisas que o pysdl2 e o PortMaster exigem e que
ninguém mais sabe: exporta `PYSDL2_DLL_PATH=/usr/lib` (sem isso o `pysdl2` carrega
o SDL2 do pacote, que não tem KMSDRM) e apaga o `.pugwash-reboot` antes de abrir
(sem isso o `pugwash` pula a GUI e sai em menos de um segundo, sem mensagem).
Frontend que chamar o `pugwash` **direto** repete a dança — e o primeiro que
esquecer volta a ter "a loja não abre".

`--liberar-drm` para o launcher pelo mecanismo que o `giochi-init` já conhece
(`/run/giochi/dev-free-console`) e **devolve a interface** quando a GUI sai. Ele
grava o próprio PID ao lado do marcador: se morrer sem limpar, o `giochi-init`
vê o dono morto e se cura sozinho, em vez de deixar o aparelho sem interface.

O que **não** funciona, e foi medido: rodar a GUI com o launcher no ar. O SDL
falha em inicializar vídeo (`kmsdrm not available`) e a tela não muda — por isso
o `giochi-ports` recusa, com a mensagem apontando `--liberar-drm`.

### Para testar sem tirar a interface do ar

Existe `/run/giochi/dev-free-console`: com esse arquivo, o `giochi-init` **não**
sobe o launcher, e o DRM fica livre para quem estiver testando. `rm` devolve o
comportamento normal. Foi criado para a engine e serve para o PortMaster.

**Não** suba um segundo `giochi-init` à mão com o `respawn` ativo: os dois sobem
launchers que disputam o DRM, o segundo falha cinco vezes e o supervisor
desiste — e o `giochi-selftest` passa a reportar `DESISTIU` com a interface
funcionando (§12.45).

## GIOCHI-ENGINE: o que a imagem tem de entregar

A engine própria (`GIOCHI-ENGINE`) declara no `Cargo.toml`:

```toml
sdl2 = { version = "0.38", default-features = false,
         features = ["image", "mixer", "ttf"] }
```

Quatro módulos SDL e ALSA. **Três deles a imagem já tinha; o mixer faltava.**
Medido no sysroot do Buildroot:

```text
sdl2         OK        sdl2.pc
SDL2_image   OK        SDL2_image.pc
SDL2_ttf     OK        SDL2_ttf.pc
SDL2_mixer   AUSENTE   ← bloqueava o build
```

O erro que isso produz **não cita a imagem**:

```text
Perhaps you should add the directory containing `SDL2_mixer.pc'
Package 'SDL2_mixer' not found
The system library `SDL2_mixer` required by crate `sdl2-sys` was not found.
```

Quem lê isso procura no `PKG_CONFIG_PATH`, no crate `sdl2-sys`, no Rust — e o
arquivo que falta é uma linha de `defconfig`. Corrigido nos três aparelhos com
tela; `tests/engine-deps.test.mjs` prende a invariante.

### A receita de cross-compile que funciona

**Está automatizada:** `bash scripts/engine-build.sh powkiddy-x35h [--instalar]`.

Resultado medido, compilando a engine de verdade contra o sysroot do X35H:

```text
ELF 64-bit LSB pie executable, ARM aarch64
INTERP /lib/ld-linux-aarch64.so.1
NEEDED:
  libSDL2_image-2.0.so.0
  libSDL2_mixer-2.0.so.0
  libSDL2-2.0.so.0
  libgcc_s.so.1
  libc.so.6
glibc exigida: GLIBC_2.34  (aparelho tem 2.38)
```

Cinco dependências, todas na imagem. Compare com o que o `cross` produz —
`libsndio.so.7`, `libwayland-egl.so.1`, `libjack.so.0`, `libpipewire-0.3.so.0` —
nenhuma existente num rootfs Buildroot.

### Engine verificada no R35S com a imagem nova (07/11/2026)

Imagem de cartão recém-gravada, sem o launcher do app (é a nossa imagem pura).
DRM livre. Rodado por SSH:

```text
driver de vídeo SDL2 ativo: KMSDRM
gamepad conectado: r36s_Gamepad
WARN = 0                        ← o áudio NÃO reclamou mais (§12.56 corrigido)
fds: /dev/dri/card0  /dev/dri/renderD128  /dev/input/event2  /dev/snd/pcmC0D0p
```

E a prova de que **desenha**, não só abre: o debugfs do DRM mostra o framebuffer
que a engine alocou, com `refcount=2` (cliente + CRTC, ativo):

```text
framebuffer[46]:
	allocated by = hello_rect
	refcount = 2
	format = XR24 little-endian
	size = 640x480   pitch = 2560
```

`/sys/kernel/debug/dri/0/clients` lista `master: y` durante a execução.

> **Monte o debugfs antes, senão a prova "não existe".** Medido no R35S em
> 08/11/2026: a imagem **não** monta `/sys/kernel/debug`. Sem ele,
> `/sys/kernel/debug/dri/*/clients` não devolve nada e `ls` responde
> `No such file or directory` — e a conclusão errada é "o launcher não é master"
> num aparelho onde ele é. Ferramenta ausente lida como dado ausente é o §12.30.
>
> ```sh
> mount -t debugfs none /sys/kernel/debug
> ```
>
> Depois de medir, `umount /sys/kernel/debug`. Isto é procedimento de bancada,
> não algo que a imagem faça no boot.

**Confirmado a olho, pelo dono do aparelho:** o exemplo `hello_rect` ficou na
tela como **fundo azul com um quadrado se movendo** — que é exatamente o que ele
desenha (`clear(28,72,150)` + retângulo vermelho em órbita). Sem essa confirmação
visual, o debugfs provava alocação e refcount, mas não provava que os pixels
certos chegavam ao painel.

**Armadilha medida no caminho:** ler `/dev/fb0` para provar que desenhou **não
funciona** com KMSDRM ativo. O pixel do centro ficou idêntico antes e durante —
22 18 16 nos dois. O `/dev/fb0` é o buffer do fbdev; com o DRM master tomado, o
conteúdo não é atualizado ali. É o §12.35 (a ferramenta responde a pergunta
errada) na forma de framebuffer. A prova válida é o `framebuffer[N]` do debugfs
com `allocated by` e `refcount`.

### Verificado no aparelho (R35S, 07/11/2026)

Executado por SSH no R35S — **não é estimativa**:

```text
[INFO] driver de vídeo SDL2 ativo: KMSDRM
[INFO] gamepad conectado: r36s_Gamepad
(sem aviso de áudio)

fds do processo:  /dev/dri/card0   (KMSDRM)
                  /dev/snd/pcmC0D0p  (ALSA, reprodução)
```

Vídeo, input e áudio — os três. O `dummy not available` também foi medido: a
imagem não traz o driver `dummy`, então a falha silenciosa do §11-A (cair no
`dummy` e a tela ficar preta) é **impossível por construção** aqui.

Uma ressalva de método: rodar com `SDL_KMSDRM_REQUIRE_DRM_MASTER=0` permite
testar **sem tirar a tela** de quem está usando o aparelho. O launcher do app
estava rodando e segurando o DRM master; sem essa variável, o SDL2 recusa e a
única saída seria matar a interface.

O `cross` **não** é o caminho para o nosso alvo: o SDL2 que ele vincula vem do
`libsdl2-dev` AMD64 do container, e o binário morre no aparelho em
`error while loading shared libraries: libsndio.so.7`. O caminho que serve é o
**sysroot do próprio Buildroot**, que é a mesma fonte que gerou a imagem.

O script faz exatamente isto:

```bash
W=~/.cache/giochi-system/work/<device>/build
R=$W/host/aarch64-buildroot-linux-gnu/sysroot

PKG_CONFIG_ALLOW_CROSS=1 \
PKG_CONFIG_SYSROOT_DIR="$R" \
PKG_CONFIG_LIBDIR="$R/usr/lib/pkgconfig:$R/usr/share/pkgconfig" \
CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER="$W/host/bin/aarch64-buildroot-linux-gnu-gcc" \
cargo build --release --target aarch64-unknown-linux-gnu \
      --no-default-features --features sdl2-system
```

Isso substitui **quatro** gambiarras que a documentação da engine descreve como
necessárias ao montar sysroot copiando do aparelho:

| O que eles copiam à mão | Por que não é preciso aqui |
| --- | --- |
| `libgcc_s.so.1` | o sysroot do Buildroot já tem |
| `Scrt1.o`/`crti.o`/`crtn.o` | idem — o `rust-lld` não é driver cc, mas o gcc do Buildroot é: ele injeta |
| `--dynamic-linker /lib/ld-linux-aarch64.so.1` | o gcc do toolchain já passa o `--dynamic-linker` correto |
| `libc.so.6`/`libm.so.6` do aparelho (glibc 2.38) | o sysroot é glibc **2.38**, a mesma do aparelho |

A raiz do problema deles é usar o `aarch64-linux-gnu-gcc` **do Ubuntu** (sysroot
glibc 2.35) contra um aparelho com glibc 2.38. Trocar o linker para o do
Buildroot resolve os quatro de uma vez, porque o gcc do Buildroot carrega o
próprio sysroot por padrão.

Verificado nesta árvore: um binário Rust cruzado pelo gcc do Buildroot sai com
`INTERP /lib/ld-linux-aarch64.so.1` e exige no máximo `GLIBC_2.34` — mais baixo
que os 2.38 disponíveis, portanto compatível.

## Ver também

- [`sistema-base.md`](sistema-base.md) — SSH por cabo USB, sistema base.
- [`x55-bringup.md`](x55-bringup.md) — o que foi medido no aparelho.
- [`dependencies-manifest.md`](dependencies-manifest.md) — contrato `forge.json`.
- `AGENTS.md` §11 — a camada de boot e o `giochi-init`.
