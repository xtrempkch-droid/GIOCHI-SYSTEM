#!/usr/bin/env bash
# ============================================================
# retroarch-build.sh — compila o RetroArch para /user (runtime de terceiros)
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/retroarch-build.sh r35s              # compila e empacota
#   bash scripts/retroarch-build.sh powkiddy-x55
#   bash scripts/retroarch-build.sh r35s --local      # roda sem container
# giochi-system:help:end
#
# ## Por que este script existe, e por que o RetroArch NÃO vai na imagem
#
# O RetroArch é **GPL-3.0**, e a regra do projeto (AGENTS §15) recusa GPL na
# imagem assinada — a mesma que barrou o `gptokeyb2` do PortMaster (§32) e o
# PPSSPP (§41). Ele vem pela loja como **runtime de terceiros**, instalado em
# `/user` (partição de dados, que sobrevive a regravar a imagem).
#
# Só que o build oficial aarch64 do libretro.org é **de desktop**: medido em
# 01/12/2026 (issue #11), ele tem 27 `DT_NEEDED` e 16 ausentes nesta imagem
# (`libX11`, `libxcb`, `libxkbcommon`, Wayland ×3, `libGL`, `libpulse`,
# `libfontconfig`, `libudev`, `libv4l2`). Rodá-lo dá:
#
#   /user/retroarch-teste: error while loading shared libraries: libpulse.so.0
#
# O que resolve é compilar contra o **mesmo sysroot** que gerou a imagem, com
# as dependências de desktop desligadas. É o mesmo argumento do
# `engine-build.sh` (§12.54/§12.55): biblioteca de host não entra no binário do
# aparelho, e o `pkg-config` tem de ser o do Buildroot.
#
# ## O perfil de configure, e por que cada flag está aí
#
#   --disable-x11 --disable-wayland   a imagem não tem servidor gráfico
#   --disable-pulse                   idem; o áudio é ALSA direto
#   --disable-ffmpeg --disable-qt     dependências de desktop sem uso
#   --disable-vulkan                  o Panfrost entrega GLES 3.1, sem Vulkan
#   --disable-udev                    a imagem NÃO tem libudev (devtmpfs, §45);
#                                     o driver de joypad cai em `linuxraw`, que
#                                     lê /dev/input/event* (o controle virtual
#                                     do §29 é um nó evdev comum)
#   --enable-egl --enable-opengles3   o caminho de vídeo do Panfrost (§12.51)
#   --enable-opengles3_1              o pedido do LRPS2 (`OPENGLES_VERSION`
#                                    3.1) é ES_VERSION, e sem HAVE_OPENGLES3_1
#                                    o runloop.c o RECUSA e o core cai no
#                                    renderizador de SOFTWARE (medido)
#   --enable-alsa                     o card rk817 (§12.68)
#   --enable-sdl2                     o SDL2 do sistema serve; sem ele, o input
#                                     e o áudio ficam só no linuxraw/OSS
#
# O `configure` do RetroArch procura `${CROSS_COMPILE}pkg-config`, que o
# Buildroot **não cria** — sem `PKG_CONF_PATH`, ele imprime
# `Checking for pkg-config ... none` e cai em heurísticas que procuram headers
# em `/usr/include` (não no sysroot). Medido: com o caminho explícito, ele
# encontra egl 24.0.9, gbm 24.0.9, libdrm 2.4.124, alsa 1.2.13 e sdl2 2.30.12.
#
# ## O que este script NÃO faz
#
#   - não publica nada: gera `out/retroarch/retroarch-<versão>-aarch64.tar.gz`
#     e o `.sha256`. Publicar é `gh release upload` (ver docs/retroarch.md).
#   - não instala no aparelho: o destino é `/user/retroarch`, e quem instala é a
#     loja (ou um `scp` + `tar xzf`, documentado no doc acima).

set -euo pipefail

DEVICE="${1:-}"
shift || true
LOCAL=0
while [ $# -gt 0 ]; do
    case "$1" in
        --local) LOCAL=1; shift ;;
        *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
    esac
done

if [ -z "$DEVICE" ]; then
    awk '/^# giochi-system:help:begin$/ { dentro = 1; next }
         /^# giochi-system:help:end$/   { exit }
         dentro                         { sub(/^# ?/, ""); print }' "$0"
    exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK_ROOT="${GIOCHI_SYSTEM_WORK_DIR:-$HOME/.cache/giochi-system/work}"
WORK="$WORK_ROOT/$DEVICE"
OUT="$REPO_ROOT/out/retroarch"
IMAGE="${GIOCHI_BUILDER_IMAGE:-giochi-builder:2}"

# Versão e hash do FONTE, fixados. O hash é o que impede um tarball trocado no
# meio (a lição do `buildroot.sha256`, §9).
#
# `--help` mostra a versão; o URL é o do GitHub Releases (tag), não um espelho.
RA_VERSION="${GIOCHI_RETROARCH_VERSION:-1.22.2}"
RA_URL="https://github.com/libretro/RetroArch/archive/refs/tags/v${RA_VERSION}.tar.gz"
RA_SOURCE_SHA256="245ef18c8fa8fbd9fbb5eb25cf43e17c6aace2f95c1ed99873cbd794012bb232"

SYSROOT="$WORK/build/host/aarch64-buildroot-linux-gnu/sysroot"
TARGET="$WORK/build/target"

[ -d "$SYSROOT" ] || {
    echo "ERRO: sysroot de '$DEVICE' não existe em $SYSROOT" >&2
    echo "      O sysroot vem do build da imagem. Rode primeiro:" >&2
    echo "      ALLOW_DRAFT=1 bash scripts/build-device.sh $DEVICE" >&2
    exit 1
}

# O `target/` é o que responde "a imagem tem as bibliotecas?". Sem ele, o script
# compilaria e não provaria nada — e provar é o ponto.
[ -d "$TARGET" ] || {
    echo "ERRO: target/ de '$DEVICE' não existe em $TARGET" >&2
    echo "      É dele que sai a lista de bibliotecas da imagem." >&2
    exit 1
}

mkdir -p "$OUT"
SRC_TAR="$OUT/v${RA_VERSION}.tar.gz"

if [ ! -f "$SRC_TAR" ]; then
    echo "baixando $RA_URL"
    curl -fsSL --retry 3 -o "$SRC_TAR.part" "$RA_URL" || {
        echo "ERRO: falhou o download de $RA_URL" >&2; exit 1; }
    mv "$SRC_TAR.part" "$SRC_TAR"
fi

SHA="$(sha256sum "$SRC_TAR" | awk '{print $1}')"
if [ "$SHA" != "$RA_SOURCE_SHA256" ]; then
    echo "ERRO: sha256 do fonte não confere para $RA_VERSION" >&2
    echo "  esperado: $RA_SOURCE_SHA256" >&2
    echo "  obtido:   $SHA" >&2
    echo "  Se a versão foi trocada de propósito, atualize RA_SOURCE_SHA256." >&2
    exit 1
fi
echo "fonte:     $SRC_TAR (sha256 OK)"

# ── a árvore de objetos carrega caminho ABSOLUTO, e trocar de layout a invalida
#
# Medido em 03/12/2026: `out/retroarch/src/RetroArch-1.22.2` foi configurada
# dentro do container num build do **r35s**; depois, um `--local` para o
# `powkiddy-x55` morreu com
#
#   make: Sem regra para processar o alvo
#         '/cache/work/r35s/build/host/.../sysroot/usr/include/SDL2/SDL.h'
#
# Os `.d` do `obj-unix` guardam o caminho absoluto do header, e o `make` procura
# um `host/` que não existe nesta máquina. A mensagem acusa um header de SDL,
# não o layout — é a §12.40/§12.47 na árvore do RetroArch, e quem lê a mensagem
# vai procurar o SDL.
#
# O conserto é jogar fora só os objetos quando o layout mudou (segundos), e não
# o fonte (que é um download de 6 MB por versão).
RA_SRC_DIR="$OUT/src/RetroArch-$RA_VERSION"
if [ -d "$RA_SRC_DIR/obj-unix" ]; then
    if [ "$LOCAL" -eq 0 ]; then
        _esperado="/cache/work/$DEVICE/build/host"
    else
        _esperado="$WORK/build/host"
    fi
    # Os `.d` citam `<raiz>/build/host/...`; extrair as raízes e comparar.
    _raizes="$(grep -rhoE '/[^ :]*/build/host' "$RA_SRC_DIR/obj-unix" 2>/dev/null | sort -u)"
    for _r in $_raizes; do
        if [ "$_r" != "$_esperado" ]; then
            echo "objetos: árvore configurada para '$_r', não '$_esperado' — limpando"
            echo "         (os .d guardam caminho absoluto; o make acusaria um header de SDL)"
            rm -rf "$RA_SRC_DIR/obj-unix"
            break
        fi
    done
fi

# A compilação precisa do `pkg-config` do Buildroot e do sysroot. Os dois vivem
# dentro do `host/` do work, que foi construído **no container** — daí o
# caminho `/cache/...` gravado no wrapper e no fakeroot (§12.40/§12.47).
# Rodar aqui fora com `--local` só funciona se o work foi construído no host.
if [ "$LOCAL" -eq 0 ]; then
    command -v docker >/dev/null || {
        echo "ERRO: docker não encontrado. Sem ele, use --local (work do host)." >&2
        exit 1
    }
    # O work é montado em `/cache/work` — o caminho ABSOLUTO que o próprio
    # Buildroot gravou no `staging` e no `fakeroot` quando compilou (§12.47).
    # Montar em `/cache` deixa `/cache/work/<device>` inexistente, o configure
    # não acha o compilador e a mensagem é "aarch64-...-gcc does not work",
    # que aponta para o toolchain em vez do mount. O repositório entra em /repo
    # (só leitura não serve: escrevemos em out/). `/tmp` do docker snap é
    # privado (§12.10) — nada de fonte ali.
    echo "container: $IMAGE (work em /cache/work, repositório em /repo)"
    docker run --rm --user "$(id -u):$(id -g)" \
        -v "$WORK_ROOT:/cache/work" \
        -v "$REPO_ROOT:/repo" \
        "$IMAGE" bash -lc "
set -euo pipefail
test -x /cache/work/$DEVICE/build/host/bin/aarch64-buildroot-linux-gnu-gcc || {
  echo 'ERRO: toolchain nao esta em /cache/work/$DEVICE/build/host/bin' >&2
  echo '      O work foi construido com outro layout (GIOCHI_CONTAINER_SAME_PATHS?).' >&2
  exit 1
}
export PATH=/cache/work/$DEVICE/build/host/bin:\$PATH
export CC=aarch64-buildroot-linux-gnu-gcc
export CXX=aarch64-buildroot-linux-gnu-g++
export SYSROOT=/cache/work/$DEVICE/build/host/aarch64-buildroot-linux-gnu/sysroot
export PKG_CONFIG_SYSROOT_DIR=\$SYSROOT
export PKG_CONFIG_LIBDIR=\$SYSROOT/usr/lib/pkgconfig:\$SYSROOT/usr/share/pkgconfig
export PKG_CONF_PATH=/cache/work/$DEVICE/build/host/bin/pkg-config
mkdir -p /repo/out/retroarch/src
cd /repo/out/retroarch/src
[ -d RetroArch-$RA_VERSION ] || tar xzf /repo/out/retroarch/v$RA_VERSION.tar.gz
cd RetroArch-$RA_VERSION
./configure --host=aarch64-buildroot-linux-gnu --prefix=/usr \\
  --disable-x11 --disable-wayland --disable-pulse --disable-ffmpeg --disable-qt \\
  --disable-vulkan --disable-jack --disable-udev \\
  --enable-egl --enable-opengles --enable-opengles3 --enable-opengles3_1 --enable-alsa --enable-sdl2 \\
  > configure.log 2>&1 || { tail -30 configure.log; exit 1; }
make -j\"\$(nproc)\" > build.log 2>&1 || { tail -40 build.log; exit 1; }
cp retroarch /repo/out/retroarch/retroarch
"
else
    echo "modo --local: usando o toolchain de $WORK (work construído no host)"
    export PATH="$WORK/build/host/bin:$PATH"
    export CC=aarch64-buildroot-linux-gnu-gcc CXX=aarch64-buildroot-linux-gnu-g++
    export PKG_CONFIG_SYSROOT_DIR="$SYSROOT"
    export PKG_CONFIG_LIBDIR="$SYSROOT/usr/lib/pkgconfig:$SYSROOT/usr/share/pkgconfig"
    export PKG_CONF_PATH="$WORK/build/host/bin/pkg-config"
    mkdir -p "$OUT/src"
    cd "$OUT/src"
    [ -d "RetroArch-$RA_VERSION" ] || tar xzf "$SRC_TAR"
    cd "RetroArch-$RA_VERSION"
    ./configure --host=aarch64-buildroot-linux-gnu --prefix=/usr \
      --disable-x11 --disable-wayland --disable-pulse --disable-ffmpeg --disable-qt \
      --disable-vulkan --disable-jack --disable-udev \
      --enable-egl --enable-opengles --enable-opengles3 --enable-opengles3_1 --enable-alsa --enable-sdl2 \
      > configure.log 2>&1 || { tail -30 configure.log; exit 1; }
    make -j"$(nproc)" > build.log 2>&1 || { tail -40 build.log; exit 1; }
    cp retroarch "$OUT/retroarch"
    cd "$REPO_ROOT"
fi

BIN="$OUT/retroarch"
[ -x "$BIN" ] || { echo "ERRO: binário não gerado em $BIN" >&2; exit 1; }

# ── ABI: a lista de NEEDED tem de ser subconjunto do que a imagem tem ──────
#
# Um binário "ELF aarch64 válido" que pede `libpulse` passa por `file` e morre
# no aparelho com uma mensagem que não diz quem compilou. Esta é a mesma
# checagem do `engine-build.sh`, e é ela que pega o build oficial do libretro.
echo
echo "=== ABI do binário ==="
READELF="$WORK/build/host/bin/aarch64-buildroot-linux-gnu-readelf"
[ -x "$READELF" ] || READELF="$(command -v readelf)"
NEEDED="$("$READELF" -d "$BIN" | grep NEEDED | sed 's/.*\[//;s/\]//')"
echo "$NEEDED" | sed 's/^/  /'

FALTANDO=""
for lib in $NEEDED; do
    case "$lib" in
        ld-linux-*) continue ;;   # o loader é o da imagem, não um .so
    esac
    [ -e "$TARGET/usr/lib/$lib" ] || [ -e "$TARGET/lib/$lib" ] || FALTANDO="$FALTANDO $lib"
done
if [ -n "$FALTANDO" ]; then
    echo >&2
    echo "ERRO: o binário pede biblioteca(s) que a imagem NÃO tem:$FALTANDO" >&2
    echo "      Isso é o defeito do build de desktop (issue #11): X11, Pulse," >&2
    echo "      Wayland, libudev. Verifique se o pkg-config usado foi o do" >&2
    echo "      sysroot (PKG_CONFIG_LIBDIR) e se as flags --disable-* entraram." >&2
    exit 1
fi
echo "todas as NEEDED existem no target/ de $DEVICE"

# Backends de desktop são sinal de que o pkg-config errado respondeu (§12.54).
SUSPEITAS="$(echo "$NEEDED" | grep -E "lib(X11|xcb|xkbcommon|wayland|pulse|fontconfig|udev|v4l)" || true)"
if [ -n "$SUSPEITAS" ]; then
    echo >&2
    echo "ERRO: o binário pede backend de desktop, que a imagem não tem:" >&2
    echo "$SUSPEITAS" | sed 's/^/  /' >&2
    exit 1
fi

# ── ARMv8.0: sem instrução LSE/RCpc fora de IFUNC ──────────────────────────
#
# O toolchain do X55 é Cortex-A55 (ARMv8.1) e gera `ldapr`/`ldaddal`/`swpal`;
# o R35S é Cortex-A35 (ARMv8.0) e morre com SIGILL (exit 132). O binário da
# base comum tem de sair do toolchain de ARMv8.0 — o `verifica-lse.mjs` lê o
# desassembly e reprova instrução LSE fora das IFUNC `__aarch64_*` (§12.114).
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$BIN" --host "$WORK/build/host" --rotulo "retroarch" || exit 1

# ── empacotar para /user ───────────────────────────────────────────────────
#
# O tarball extrai em `retroarch/`, então `tar xzf ... -C /user` produz o
# layout que o dispatcher procura: `/user/retroarch/bin/retroarch`.
#
# ## O `retroarch.cfg` padrão não é conveniência — sem ele o binário NÃO abre
#
# Medido em 02/12/2026 (issue #14), no aparelho: o vídeo KMS inicializa
# (`[GLCore] Found GL context: "kms"`) e o RetroArch **sai** logo depois:
#
#   [INFO] [Input] Found input driver: "linuxraw".
#   [ERROR] [Video] Cannot initialize input driver. Exiting...
#
# O padrão de input sem `HAVE_UDEV` é `linuxraw` (`configuration.c`: a cadeia
# `__linux && !ANDROID` vem antes de `HAVE_SDL`), e o `linuxraw` precisa de um
# terminal controlador — que o `bwrap --new-session` tira. Com
# `input_driver = "sdl2"` o mesmo binário abre e desenha.
#
# E o nome do driver de vídeo é **`kms`**, não `kmsdrm`: pedir `kmsdrm` responde
# `Couldn't find any video driver named "kmsdrm"` e cai no primeiro da lista.
# Duas armadilhas de NOME no mesmo arquivo, por isso ele é gerado aqui e não
# deixado para quem escrever um port.
# A revisão sobe quando o CONTEÚDO do pacote muda, e não quando a versão do
# RetroArch muda: `r2` foi publicado com `video_driver = "kms"` (o nome que não
# existe neste build), e corrigir o arquivo por dentro mantendo o nome daria
# dois pacotes diferentes com o mesmo hash publicado — a mesma classe do
# `buildroot.sha256`. `r3` = o cfg com `glcore`; `r4` = os caminhos em /user e
# a URL do buildbot (sem ela o Core Downloader não tem para onde ir);
# `r5` = `video_context_driver = ""` no cfg E `--enable-opengles3_1` no build
# (o LRPS2 pede OpenGL ES 3.1 versionado, e sem o HAVE_OPENGLES3_1 o
# runloop.c recusa o contexto e o core cai no renderizador de SOFTWARE).
RA_PKG_REV="${GIOCHI_RETROARCH_PKG_REV:-r5}"
PKG="$OUT/retroarch-$RA_VERSION-aarch64"
rm -rf "$PKG"
mkdir -p "$PKG/retroarch/bin"
cp "$BIN" "$PKG/retroarch/bin/retroarch"
cp "$OUT/src/RetroArch-$RA_VERSION/COPYING" "$PKG/retroarch/COPYING"
# Vazios e no pacote: o tar carrega diretório vazio, e o RetroArch não cria
# sozinho o `libretro_directory` — sem eles o primeiro download falha com
# "failed to open", que não diz qual pasta falta.
mkdir -p "$PKG/retroarch/cores" "$PKG/retroarch/downloads" "$PKG/retroarch/assets"
cat > "$PKG/retroarch/bin/retroarch.cfg" <<'CFG'
# Giochi System — padrões do RetroArch para este aparelho.
#
# O dispatcher /usr/bin/retroarch passa este arquivo com `--appendconfig`, que
# sobrescreve só as chaves listadas: o resto vem do config do usuário em
# $HOME/.config/retroarch/retroarch.cfg. Um port que precise de outra coisa
# passa o próprio `--appendconfig` DEPOIS e vence estas linhas.
#
# ## input_driver = sdl2, e não linuxraw
#
# O default do RetroArch sem UDEV é `linuxraw`, que exige um terminal
# controlador. O `giochi-ports` roda com `bwrap --new-session`, que tira o
# terminal: o RetroArch então sai com
#
#   [ERROR] [Video] Cannot initialize input driver. Exiting...
#
# medido no aparelho em 02/12/2026 (issue #14). O `sdl2` está compilado nesta
# imagem, tem KMSDRM e é a mesma pilha do launcher (ver docs/retroarch.md §8).
input_driver = "sdl2"
input_joypad_driver = "sdl2"

# ## video_driver = glcore  (NÃO é "kms")
#
# Medido no X55 em 03/12/2026, com o binário deste build rodando no aparelho:
#
#   [ERROR] Couldn't find any video driver named "kms"
#   [INFO] Available video drivers are:
#   [INFO]   glcore
#   [INFO]   gl
#   [INFO]   sdl2
#   [INFO]   null
#
# Ou seja: **`kms` não existe** nesta build, e `kmsdrm` também não (é o nome do
# backend do SDL2). A versão anterior deste arquivo dizia `kms` e o RetroArch
# imprimia ERROR em todo start, caindo no primeiro da lista por acaso. O driver
# que usa EGL+KMS aqui é o **`glcore`** — é ele que a inicialização escolhe, e
# é ele que a medição de rotação abaixo usou.
video_driver = "glcore"

# ## video_context_driver = "" — o override do driver de vídeo não pode herdar
#
# Medido no X55 em 22/12/2026, com um core (ScummVM) rodando pelo
# `giochi-retro --rodar`: o RetroArch abre e falha no shader com
# `GLSL 0.00 is not supported` → `Cannot open video driver. Exiting...`.
#
# A causa é a combinação que o cfg do USUÁRIO guarda quando um app roda com
# `--appendconfig` (o overlay do launcher usa `gl` + `gl_sdl`, para girar):
#
#   cfg do usuário: video_driver = "gl"   video_context_driver = "gl_sdl"
#   este arquivo:   video_driver = "glcore"  (e o contexto ficava gl_sdl)
#
# Ou seja: o `video_driver = glcore` venceria, mas o `video_context_driver`
# não — e `glcore` + `gl_sdl` falha (docs/retroarch.md §5-A). Pôr a chave
# VAZIA aqui faz o `glcore` usar o contexto EGL/`kms` padrão; um overlay que
# queira `gl` + `gl_sdl` continua vencendo, porque é aplicado DEPOIS.
video_context_driver = ""

# ## video_rotation NÃO gira nesta pilha (medido)
#
# O binário tem `video_rotation` (0..3) e o `gl3_set_rotation` existe, então a
# conclusão óbvia seria "basta pôr 1 ou 3". Medido no X55: **não gira**.
#
#   rot=0 → conteúdo 720x540 (42% da tela), texto horizontal no buffer
#   rot=1 → conteúdo 720x960 (75%)
#   rot=2 → 720x540
#   rot=3 → 720x960
#   rot=1 vs rot=3: 0,0% de diferença nos pixels
#   rot=1 vs rot=2: 54,8% de diferença
#
# As duas metades de 90° dão a MESMA imagem: o que muda é só o viewport
# (`video_driver.c`: `retroarch_get_rotation() % 2` troca largura por altura).
# O texto continua **horizontal no buffer** em todos os casos — deitado para
# quem segura o aparelho em paisagem. Não há chave de configuração que resolva:
# a rotação de 90° no glcore depende de shader (`shader_glsl.c` passa o valor
# como uniform), e sem shader ela não é aplicada.
#
# Consequência, e é a mesma do PortMaster e dos jogos (§12.88): **cada app de
# tela cheia gira o próprio conteúdo**. O sistema entrega a informação em
# `/etc/giochi/rotacao`; o RetroArch não a consome.
#
# ## O cfg chega ao port libretro, e isso foi medido
#
# O port `2048` (do registry do PortMaster, core de 88 KB que só pede libc/libm)
# chama `$raloc/retroarch` com `raloc=/usr/bin` e `raconf=""`. Ou seja: passa
# pelo **dispatcher** `/usr/bin/retroarch`, que injeta `--appendconfig` com
# este arquivo. Com `video_driver = "kms"` o log tinha **2** ocorrências de
# `Couldn't find any video driver named "kms"` por execução; com `glcore`,
# **zero** — e o jogo desenha (720x540 no buffer de 720x1280).

# ## O Core Downloader não tem servidor nenhum neste build, e não é a rede
#
# Medido em 03/12/2026, no `config.def.h` do fonte 1.22.2 (linhas 1855-1864) e
# confirmado por `strings` no binário:
#
#   #elif defined(__linux__)
#   #if defined(__x86_64__)   ... linux/x86_64/latest/
#   #elif defined(__i386__)   ... linux/x86/latest/
#   #elif defined(__arm__) && __ARM_ARCH == 7 && __ARM_PCS_VFP
#                             ... linux/armhf/latest/
#   #else
#   #define DEFAULT_BUILDBOT_SERVER_URL ""      ← aarch64 cai aqui
#
# Ou seja: em Linux aarch64 o default é **string vazia**, e o binário sai com
# **uma** ocorrência de `buildbot.libretro.com` (a de assets, não a de cores).
# O Core Downloader abre a lista e não tem URL — mesmo com internet boa.
#
# E o servidor TEM os cores: `https://buildbot.libretro.com/nightly/linux/`
# lista `aarch64/`, e `.../linux/aarch64/latest/2048_libretro.so.zip` responde
# 200 (medido). O path é `aarch64`, não `arm64` (`.../linux/arm64/` → 404).
# A linha abaixo é o que faz o download funcionar; sem ela a tela de download
# fica vazia e a conclusão natural é "o aparelho está sem rede".
core_updater_buildbot_url = "https://buildbot.libretro.com/nightly/linux/aarch64/latest/"

# ## Os cores e os assets moram em /user, não no rootfs
#
# O default é `~/.config/retroarch/...`, e como o dispatcher roda como root
# isso vira `/root/.config` — dentro da **partição do sistema**, que é apagada
# quando a imagem é regravada (e que tem ~1 GiB, contra o cartão inteiro em
# /user). Cores são dados do usuário: ficam em /user, ao lado dos ports.
libretro_directory = "/user/retroarch/cores"
libretro_info_path = "/user/retroarch/cores"
core_assets_directory = "/user/retroarch/downloads"
assets_directory = "/user/retroarch/assets"

# ## menu_driver = rgui, porque o pacote não leva assets/
#
# O default é `ozone`, que desenha com as imagens de `assets_directory`. O
# tarball não as leva (30 MB), então o menu sairia cinza e o Core Downloader
# nem seria alcançável na tela. O `rgui` usa a fonte embutida e funciona sem
# asset nenhum. Quem copiar assets para /user/retroarch/assets pode trocar
# esta linha no cfg do usuário — ela vence pelo `--appendconfig` deste arquivo,
# então a troca é em /user/retroarch/bin/retroarch.cfg ou por
# `giochi-retro --menu ozone`.
menu_driver = "rgui"

# O resto fica no default do RetroArch; estas linhas existem porque os
# defaults não servem NESTE ambiente (sandbox sem tty, aarch64, sem assets) e
# não têm como ser detectados em tempo de execução.
CFG
# A versão do GCC vem do toolchain do work, **no host**: o `$CC` do caminho
# container só existe dentro do `docker run`, e usá-lo aqui com `set -u`
# abortava o script depois do build inteiro — com a mensagem errada.
GCC_VER="$("$WORK/build/host/bin/aarch64-buildroot-linux-gnu-gcc" -dumpversion 2>/dev/null || echo '?')"

cat > "$PKG/retroarch/VERSION" <<EOF
RetroArch $RA_VERSION (aarch64, Buildroot, GCC $GCC_VER )
Compilado contra o sysroot do Giochi System ($DEVICE).
configure: --disable-x11 --disable-wayland --disable-pulse --disable-ffmpeg
           --disable-qt --disable-vulkan --disable-jack --disable-udev
           --enable-egl --enable-opengles --enable-opengles3 --enable-opengles3_1
           --enable-alsa --enable-sdl2
Fonte: $RA_URL
sha256 da fonte: $RA_SOURCE_SHA256
Licença: GPL-3.0 (COPYING ao lado). Binário sem modificação; fonte na URL acima.
EOF
# O nome do TARBALL carrega a revisão de empacotamento (`-r2`), não só a versão
# do RetroArch: o `r1` da release não tinha o `retroarch.cfg` e não abre no
# sandbox (§8). Trocar o conteúdo de um arquivo cujo hash já foi publicado é a
# mesma família do `buildroot.sha256`: quem baixou tem de poder distinguir.
TARBALL="$OUT/retroarch-$RA_VERSION-aarch64-$RA_PKG_REV.tar.gz"
tar czf "$TARBALL" -C "$PKG" retroarch
( cd "$OUT" && sha256sum "$(basename "$TARBALL")" > "$(basename "$TARBALL").sha256" )

cat <<EOF

OK: $TARBALL
    $(cat "$TARBALL.sha256")

Instalar no aparelho (o destino é o que o dispatcher /usr/bin/retroarch procura):

  scp $TARBALL root@10.55.0.2:/tmp/
  ssh root@10.55.0.2 'tar xzf /tmp/$(basename "$TARBALL") -C /user && \\
      /user/retroarch/bin/retroarch --version'

Conferir com um port libretro:

  giochi-ports --rodar 2048
EOF
