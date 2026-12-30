#!/usr/bin/env bash
# ============================================================
# ppsspp-build.sh — compila o PPSSPP para /user (emulador de terceiros)
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/ppsspp-build.sh powkiddy-x55          # compila e empacota
#   bash scripts/ppsspp-build.sh r35s --local          # sem container
#   bash scripts/ppsspp-build.sh powkiddy-x55 --so-empacotar   # reempacota
# giochi-system:help:end
#
# ## Por que o PPSSPP NÃO vai na imagem
#
# O PPSSPP é **GPL-2.0-or-later** (`LICENSE.TXT`, linhas 328-329; a receita do
# ROCKNIX confirma com `PKG_LICENSE="GPL-2.0-or-later"`). A regra do projeto
# (AGENTS §15) recusa GPL na imagem assinada — a mesma que barrou o
# `gptokeyb2` do PortMaster (§32) e o `libmali` da ARM.
#
# Ele vem pela loja como **app de terceiros**, instalado em `/user` (partição de
# dados, que sobrevive a regravar a imagem). É o mesmo desenho do RetroArch
# (`retroarch-build.sh` + `giochi-retro`).
#
# ## Por que compilar, e não usar o AppImage oficial
#
# O AppImage existe (`PPSSPP-v2.0-anylinux-aarch64.AppImage`, 60,9 MB) e é o
# caminho de 10 minutos. Ele depende de **FUSE**, e `CONFIG_FUSE_FS` é `=m` nos
# três aparelhos sem autoload — medido no X55 em 05/12/2026: `fuse.ko` em
# `/lib/modules`, nada carregado, `/dev/fuse` ausente. O sintoma é
# `fusermount: fuse device not found`, que não aponta para o kernel (§12.43).
#
# O `S14fuse` do overlay comum resolve o autoload (e é útil por si: **nenhum**
# AppImage roda nesta árvore hoje). Mas o binário nativo é melhor de qualquer
# forma: não depende de montar imagem, não precisa de FUSE para nada, e o
# usuário atualiza como qualquer app.
#
# ## O que este script NÃO faz
#
# Não entra em `config/`, `device/*/defconfig` nem em fragmento nenhum: o
# `tests/ppsspp.test.mjs` reprova se alguém tentar. Ele só produz um `.tar.gz`
# em `out/ppsspp/`, e nada no build da imagem o invoca.
#
# Ver `docs/evaluacao-ppsspp.md` para a avaliação completa, incluindo o que
# **não** foi medido (fps num Cortex-A35).

set -euo pipefail

DEVICE="${1:-}"
shift || true
LOCAL=0
SO_EMPACOTAR=0
while [ $# -gt 0 ]; do
    case "$1" in
        --local) LOCAL=1; shift ;;
        --so-empacotar) SO_EMPACOTAR=1; shift ;;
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
OUT="$REPO_ROOT/out/ppsspp"
IMAGE="${GIOCHI_BUILDER_IMAGE:-giochi-builder:2}"

# Versão e hash do FONTE, fixados. O hash é o que impede um tarball trocado no
# meio — a lição do `buildroot.sha256` (§9). O tarball do release **inclui os
# submódulos** (`ext/libzip` com 131 arquivos, `ext/freetype`, …), então o build
# não precisa de rede depois do download.
#
# ## 2.0 (09/12/2026): o PPSSPP passou a exigir SDL3
#
# Medido no `CMakeLists.txt` da 2.0: `find_package(SDL3 QUIET)` e
# `FATAL_ERROR "SDL3 not found"` — **não há mais caminho SDL2**. E o Buildroot
# 2025.02 não tem pacote `sdl3` (só `sdl`/`sdl2`), então ele é compilado aqui e
# vai **dentro do pacote do app**, em `/user/ppsspp/lib`. A imagem continua com
# SDL2, intocada — é o §15 na letra: nada de GPL nem de biblioteca nova no
# rootfs por causa de um app de loja.
#
# O SDL3 leva o patch de rotação do painel (`patches/sdl3/`), senão o X55
# desenha em retrato e o usuário vê tudo deitado (§12.95/§12.99).
PP_VERSION="${GIOCHI_PPSSPP_VERSION:-2.0.1}"
PP_URL="https://github.com/hrydgard/ppsspp/releases/download/v${PP_VERSION}/ppsspp-${PP_VERSION}.tar.xz"
PP_SOURCE_SHA256="a06ddc7820e0a411bfd55eef87a2a9d5508a1d01aec70b4825e361fc87b0e196"

SDL3_VERSION="${GIOCHI_SDL3_VERSION:-3.4.22}"
SDL3_URL="https://github.com/libsdl-org/SDL/releases/download/release-${SDL3_VERSION}/SDL3-${SDL3_VERSION}.tar.gz"
SDL3_SHA256="60311d7eb782ba4db8dcf29c01c25e04071973a464a31dd96016dcdbe3ec9427"
SDL3_TTF_VERSION="${GIOCHI_SDL3_TTF_VERSION:-3.2.2}"
SDL3_TTF_URL="https://github.com/libsdl-org/SDL_ttf/releases/download/release-${SDL3_TTF_VERSION}/SDL3_ttf-${SDL3_TTF_VERSION}.tar.gz"
SDL3_TTF_SHA256="63547d58d0185c833213885b635a2c0548201cc8f301e6587c0be1a67e1e045d"

SYSROOT="$WORK/build/host/aarch64-buildroot-linux-gnu/sysroot"
TARGET="$WORK/build/target"
TOOLCHAIN="$WORK/build/host/share/buildroot/toolchainfile.cmake"

[ -d "$SYSROOT" ] || {
    echo "ERRO: sysroot de '$DEVICE' não existe em $SYSROOT" >&2
    echo "      O sysroot vem do build da imagem. Rode primeiro:" >&2
    echo "      ALLOW_DRAFT=1 bash scripts/build-device.sh $DEVICE" >&2
    exit 1
}
# O CMake do Buildroot, e **não** o do host: o do host desta máquina é 4.2 e
# recusa `cmake_minimum_required` antigo (§12.32). O do Buildroot é 3.31 e é o
# mesmo que compila os pacotes da imagem — a mesma regra do `pkg-config` (§12.54).
[ -d "$TARGET" ] || {
    echo "ERRO: target/ de '$DEVICE' não existe em $TARGET" >&2
    echo "      É dele que sai a lista de bibliotecas da imagem." >&2
    exit 1
}

mkdir -p "$OUT"
SRC_TAR="$OUT/v${PP_VERSION}.tar.xz"
SDL3_TAR="$OUT/SDL3-${SDL3_VERSION}.tar.gz"
SDL3_TTF_TAR="$OUT/SDL3_ttf-${SDL3_TTF_VERSION}.tar.gz"

baixa_e_confere() {
    local url="$1" destino="$2" esperado="$3" rotulo="$4"
    if [ ! -f "$destino" ]; then
        echo "baixando $url"
        curl -fsSL --retry 3 -o "$destino.part" "$url" || {
            echo "ERRO: falhou o download de $url" >&2; exit 1; }
        mv "$destino.part" "$destino"
    fi
    local sha
    sha="$(sha256sum "$destino" | awk '{print $1}')"
    if [ "$sha" != "$esperado" ]; then
        echo "ERRO: sha256 do fonte de $rotulo não confere" >&2
        echo "  esperado: $esperado" >&2
        echo "  obtido:   $sha" >&2
        echo "  Se a versão foi trocada de propósito, atualize o hash." >&2
        exit 1
    fi
    echo "fonte:     $destino (sha256 OK)"
}

baixa_e_confere "$PP_URL"        "$SRC_TAR"      "$PP_SOURCE_SHA256" "PPSSPP $PP_VERSION"
baixa_e_confere "$SDL3_URL"      "$SDL3_TAR"     "$SDL3_SHA256"      "SDL3 $SDL3_VERSION"
baixa_e_confere "$SDL3_TTF_URL"  "$SDL3_TTF_TAR" "$SDL3_TTF_SHA256"  "SDL3_ttf $SDL3_TTF_VERSION"

# ── a árvore de build carrega caminho ABSOLUTO, e trocar de layout a invalida ─
#
# O CMake grava o caminho do compilador e do sysroot no `CMakeCache.txt`, e os
# `.d` do Makefile guardam o caminho absoluto de cada header. Um build feito no
# container (`/cache/work/...`) e retomado com `--local` morre com
#
#   No rule to make target '/cache/work/<outro>/.../SDL.h'
#
# — a mensagem acusa um header de SDL e a causa é o layout (§12.40/§12.47, a
# mesma que o `retroarch-build.sh` teve de tratar). Aqui o cache é jogado fora
# quando a raiz do toolchain muda: são segundos de CMake contra meia hora de C++.
PP_BUILD="$OUT/build-$DEVICE-$PP_VERSION"
# Onde o SDL3/SDL3_ttf do pacote são instalados. **Fora** do `$WORK`: eles não
# são da imagem e viajam dentro do `.tar.gz` do app (`ppsspp/lib/`).
SDL3_PREFIX="$OUT/deps/usr"
if [ -f "$PP_BUILD/CMakeCache.txt" ]; then
    if [ "$LOCAL" -eq 0 ]; then _esperado="/cache/work/$DEVICE"; else _esperado="$WORK"; fi
    _cache_root="$(sed -n 's|^CMAKE_C_COMPILER:FILEPATH=\(.*\)/host/bin/.*|\1|p' "$PP_BUILD/CMakeCache.txt" | head -n 1)"
    _cache_src="$(sed -n 's|^CMAKE_HOME_DIRECTORY:INTERNAL=\(.*\)$|\1|p' "$PP_BUILD/CMakeCache.txt" | head -n 1)"
    if [ -n "$_cache_root" ] && [ "$_cache_root" != "$_esperado" ]; then
        echo "build:     árvore configurada para '$_cache_root', não '$_esperado' — limpando"
        rm -rf "$PP_BUILD"
    elif [ -n "$_cache_src" ] && [ "$_cache_src" != "$OUT/ppsspp-$PP_VERSION" ]; then
        # A **versão** do fonte também muda a árvore, e o CMake recusa reusar o
        # cache de outra ("does not match the source ... used to generate
        # cache"). Foi o que aconteceu ao subir de 1.20.4 para 2.0: o diretório
        # `build-<device>` era o mesmo e o build morreu no configure, citando
        # dois caminhos — o sintoma aponta para o fonte e a causa é o cache.
        # O nome do diretório passou a levar a versão, e isto é a rede de
        # segurança para quem tiver um `out/ppsspp` de antes.
        echo "build:     cache de '$(basename "$_cache_src")', não de ppsspp-$PP_VERSION — limpando"
        rm -rf "$PP_BUILD"
    fi
fi

# As flags do CMake, num lugar só (§12.49: duas listas divergem na primeira
# correção). **Todos os nomes foram lidos do `CMakeLists.txt` do fonte**, e não
# deduzidos: o CMake ignora `-D` de variável que não existe, em silêncio, e um
# `-DENABLE_EGL=ON` (o nome que eu tinha escrito de memória) não liga nada
# porque a opção se chama `USING_EGL`. É o §12.1 na forma de argumento.
PP_CMAKE_OPTS=(
    -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_INSTALL_PREFIX=/usr
    # GLES2 é o backend gráfico: o panfrost entrega GLES 3.1 + GLSL ES 3.10, e o
    # PPSSPP escolhe GLSL por versão (3.0 a 3.3 no `GLFeatures.cpp`).
    #
    # ## `USING_EGL=OFF`: o contexto vem do SDL, e não é preguiça
    #
    # Duas rodadas de build medidas no X55 em 05/12/2026, e as duas falharam no
    # MESMO ponto — o EGL que o PPSSPP abre por conta própria:
    #
    #   USING_FBDEV=OFF + USING_EGL=ON:
    #     error: 'XOpenDisplay' was not declared in this scope
    #     error: 'union SDL_SysWMinfo' has no member named 'x11'
    #     O bloco `#else` do `EGL_Open` chama X11 sem guarda, e o nosso SDL2 não
    #     tem X11 (de propósito, §15).
    #
    #   USING_FBDEV=ON + USING_EGL=ON:
    #     compila, instala e ABRE — e então:
    #     EGL Error EGL_BAD_NATIVE_WINDOW at SDLGLGraphicsContext.cpp:264
    #     Com FBDEV o PPSSPP passa `window = nullptr` para
    #     `eglCreateWindowSurface`, o que só funciona no EGL do blob da Mali.
    #     O Mesa (panfrost) recusa: `EGL_BAD_NATIVE_WINDOW`.
    #
    # A saída está no próprio fonte: **antes** desses dois caminhos, o PPSSPP já
    # criou a janela e o contexto com `SDL_CreateWindow` +
    # `SDL_GL_CreateContext(window)` — e o swap é `SDL_GL_SwapWindow`. O bloco
    # EGL é um caminho PARALELO para plataformas com EGL próprio (fbdev, X11),
    # e é `#if defined(USING_EGL)` em todos os 3 pontos do fonte (conferido: só
    # `SDL/SDLGLGraphicsContext.cpp` usa a macro).
    #
    # Com `USING_EGL=OFF` o SDL2 entrega o contexto por KMSDRM/GBM — que é
    # exatamente o caminho que o **launcher** e o RetroArch já usam neste
    # aparelho, e portanto o único provado aqui (§11-A).
    -DUSING_GLES2=ON
    -DUSING_EGL=OFF
    -DUSING_FBDEV=OFF
    # 2.0: sem X11 **declarado**. O `PPSSPP_NO_X11` existe desde a 2.0 e é o que
    # troca o `#else` do `EGL_Open`/`SDLGLGraphicsContext` por erro em vez de
    # `XOpenDisplay` — o defeito medido no 1.20.4 (item 3 da tabela do
    # `docs/evaluacao-ppsspp.md`) deixa de poder acontecer por acidente.
    -DPPSSPP_NO_X11=ON
    -DUSING_X11_VULKAN=OFF
    -DUSE_WAYLAND_WSI=OFF
    -DUSE_VULKAN_DISPLAY_KHR=OFF
    # FFmpeg: **ligado**, e agora ele vem de dentro do tarball.
    #
    # Esta linha era `-DUSE_FFMPEG=OFF` e estava certa para o 1.20.4: lá o
    # `USE_FFMPEG=ON` exigia o ffmpeg do **sistema** (`find_package(FFmpeg
    # REQUIRED avcodec avformat avutil swscale)`, CMakeLists:1052), que no
    # Buildroot é GPL — e a imagem não tem.
    #
    # A 2.0 **vendorizou** o FFmpeg em `ext/ffmpeg/` (FFmpeg 3.0.2 com patches
    # do projeto, LGPL-2.1+, `config.h` mantido à mão, sem `--enable-gpl`:
    # conferido, `CONFIG_GPL*` ausentes). Com `USE_SYSTEM_FFMPEG=OFF` e sem
    # `FFMPEG_DIR` o CMake o compila **estaticamente** e não procura nada no
    # sistema. O nome da opção é o mesmo; a consequência inverteu.
    #
    # O custo de ter ficado OFF foi medido no X55 em 10/12/2026: `sceVideocodecOpen
    # ... built without ffmpeg, can't decode video` → todo `Decode` cai em
    # "context that was never opened" → `unreasonable frame size 0x0` → o jogo
    # copia framebuffer não inicializado e a imagem SAI DESTRUÍDA. E o áudio
    # AT3+ (`sceAudiocodecDecode ... got NULL pointer`) também depende dele.
    #
    # Licença: LGPL-2.1 dentro de um binário que já é GPL-2.0-or-later. A LGPL
    # v2.1 §3 permite a conversão, e a obrigação que sobra — distribuir o fonte —
    # é a mesma que o pacote já tinha (o script fixa fonte e sha256).
    -DUSE_FFMPEG=ON
    -DUSE_SYSTEM_FFMPEG=OFF
    # libzip e Snappy vêm no tarball (`ext/`), compiladas junto: a imagem não tem
    # nenhuma das duas. zlib, libpng e freetype vêm do sysroot, o que garante as
    # MESMAS versões da imagem (§12.54).
    -DUSE_SYSTEM_LIBZIP=OFF
    -DUSE_SYSTEM_SNAPPY=OFF
    -DUSE_SYSTEM_ZSTD=OFF
    -DUSE_SYSTEM_LIBCHDR=OFF
    -DUSE_SYSTEM_LIBPNG=ON
    -DUSE_SYSTEM_FREETYPE=ON
    # SDL3/SDL3_ttf são compilados aqui (o Buildroot 2025.02 não os tem) e o
    # PPSSPP os encontra pelo config do nosso prefixo — **não** pelo do sysroot,
    # que é o SDL2. É o §12.55 visto pelo lado bom: o caminho é explícito, então
    # não há como o `pkg-config` do host vencer.
    -DSDL3_DIR=$SDL3_PREFIX/lib/cmake/SDL3
    -DSDL3_ttf_DIR=$SDL3_PREFIX/lib/cmake/SDL3_ttf
    # Rede: o UPnP (miniupnpc) é para ad-hoc entre PPSSPPs. Não é o nosso caso e
    # o pacote não está na imagem.
    -DUSE_MINIUPNPC=OFF
    -DUSE_SYSTEM_MINIUPNPC=OFF
    -DUSE_DISCORD=OFF
    -DHEADLESS=OFF
    -DUNITTEST=OFF
)
# O container recebe a lista como string: lá dentro é outro shell.
PP_CMAKE_OPTS_STR="${PP_CMAKE_OPTS[*]}"

# ── compilar ───────────────────────────────────────────────────────────────
#
# As flags seguem o que o ROCKNIX usa no mesmo binário, com uma diferença: eles
# compilam para FBDEV e nós usamos SDL2 — é a pilha que a imagem já tem e a
# mesma do launcher.
#
# `-DUSING_GLES2=ON`: o PPSSPP escolhe GLSL por versão (3.0 a 3.3 no
# `GLFeatures.cpp`) e o panfrost entrega GLES 3.1 + GLSL ES 3.10. Não usa
# geometry shader.
#
# `-DUSE_SYSTEM_LIBZIP=OFF`: a imagem **não** tem libzip (medido no `target/`);
# o tarball traz `ext/libzip`, então ela entra compilada junto. As demais vêm do
# sysroot, que é o que garante que o binário use as MESMAS versões da imagem.
if [ "$SO_EMPACOTAR" -eq 0 ]; then
    # As dependências primeiro, e pelo **mesmo** script nos dois caminhos
    # (container e host): a árvore de build carrega caminho absoluto (§12.40), e
    # duas cópias do bloco divergiriam na primeira correção (§12.49).
    # ── fonte extraído e patcheado, num lugar só ───────────────────────────
    #
    # Os dois caminhos de build (container e --local) extraem o tarball. Fazer a
    # extração aqui, no host, é o que permite o patch ser aplicado **uma vez**
    # para os dois (§12.49: duas cópias divergem na primeira correção) — e o
    # `[ -d ... ] || tar` de dentro do container passa a encontrar a árvore
    # pronta.
    #
    # `patches/ppsspp/*.patch` leva o `g_defaultFBO`: sem ele o app desenha na
    # janela, o swap apresenta o FBO de rotação vazio e a imagem **congela**
    # (medido no X55 em 10/12/2026). O patch do SDL3 sozinho não resolve, porque
    # no GLES o PPSSPP carrega o GL por GLEW, não por `SDL_GL_GetProcAddress`.
    (
        cd "$OUT"
        [ -d "ppsspp-$PP_VERSION" ] || tar xJf "$SRC_TAR"
        for _p in "$REPO_ROOT"/patches/ppsspp/*.patch; do
            [ -f "$_p" ] || continue
            if ( cd "ppsspp-$PP_VERSION" && patch -p1 --dry-run --forward --silent <"$_p" ) >/dev/null 2>&1; then
                echo "patch:     $(basename "$_p") — aplicando"
                ( cd "ppsspp-$PP_VERSION" && patch -p1 --forward --silent <"$_p" ) || {
                    echo "ERRO: o patch $(basename "$_p") não aplicou" >&2; exit 1; }
            elif ( cd "ppsspp-$PP_VERSION" && patch -p1 --dry-run --reverse --silent <"$_p" ) >/dev/null 2>&1; then
                echo "patch:     $(basename "$_p") — já aplicado"
            else
                echo "ERRO: $(basename "$_p") não aplica nem está aplicado." >&2
                echo "      O fonte é PPSSPP $PP_VERSION; se ele mudou, o patch tem de ser refeito." >&2
                exit 1
            fi
        done
    )

    if [ "$LOCAL" -eq 0 ]; then
        command -v docker >/dev/null || {
            echo "ERRO: docker não encontrado. Sem ele, use --local (work do host)." >&2
            exit 1
        }
        echo "container: $IMAGE (work em /cache/work, repositório em /repo)"
        docker run --rm --user "$(id -u):$(id -g)" \
            -v "$WORK_ROOT:/cache/work" \
            -v "$REPO_ROOT:/repo" \
            -e GIOCHI_SDL3_VERSION="$SDL3_VERSION" \
            -e GIOCHI_SDL3_TTF_VERSION="$SDL3_TTF_VERSION" \
            "$IMAGE" bash -lc '
set -euo pipefail
bash /repo/scripts/ppsspp-deps.sh --work "/cache/work/$1/build" --out /repo/out/ppsspp
' _ "$DEVICE" || { echo "ERRO: as dependências (SDL3) falharam" >&2; exit 1; }
        docker run --rm --user "$(id -u):$(id -g)" \
            -v "$WORK_ROOT:/cache/work" \
            -v "$REPO_ROOT:/repo" \
            -v "$HOME/.cache/giochi-system/src:/src:ro" \
            -e PP_VERSION="$PP_VERSION" -e PP_SOURCE_SHA256="$PP_SOURCE_SHA256" \
            -e PP_URL="$PP_URL" -e DEVICE="$DEVICE" \
            -e PP_CMAKE_OPTS_STR="$PP_CMAKE_OPTS_STR" \
            -e PP_BUILD="/repo/out/ppsspp/build-$DEVICE-$PP_VERSION" \
            "$IMAGE" bash -lc '
set -euo pipefail
W=/cache/work/$DEVICE/build
test -x $W/host/bin/cmake || { echo "ERRO: cmake do Buildroot nao esta em $W/host/bin" >&2; exit 1; }
src=/repo/out/ppsspp/v$PP_VERSION.tar.xz
[ -f "$src" ] || { echo "ERRO: fonte ausente em $src" >&2; exit 1; }
mkdir -p /repo/out/ppsspp
cd /repo/out/ppsspp
[ -d "ppsspp-$PP_VERSION" ] || tar xJf "$src"
cmake -S "ppsspp-$PP_VERSION" -B "$PP_BUILD" \
  -DCMAKE_TOOLCHAIN_FILE=$W/host/share/buildroot/toolchainfile.cmake \
  $PP_CMAKE_OPTS_STR \
  > cmake.log 2>&1 || { tail -40 cmake.log; exit 1; }
cmake --build "$PP_BUILD" -j"$(nproc)" > build.log 2>&1 || { tail -40 build.log; exit 1; }
echo "compilado"
'
    else
        echo "modo --local: usando o toolchain de $WORK (work construído no host)"
        [ -x "$WORK/build/host/bin/cmake" ] || {
            echo "ERRO: cmake do Buildroot ausente em $WORK/build/host/bin" >&2; exit 1; }
        mkdir -p "$OUT"
        GIOCHI_SDL3_VERSION="$SDL3_VERSION" GIOCHI_SDL3_TTF_VERSION="$SDL3_TTF_VERSION" \
            bash "$REPO_ROOT/scripts/ppsspp-deps.sh" \
                --work "$WORK/build" --out "$OUT" || {
            echo "ERRO: as dependências (SDL3) falharam" >&2; exit 1; }
        cd "$OUT"
        [ -d "ppsspp-$PP_VERSION" ] || tar xJf "$SRC_TAR"
        "$WORK/build/host/bin/cmake" -S "ppsspp-$PP_VERSION" -B "$PP_BUILD" \
            -DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN" \
            "${PP_CMAKE_OPTS[@]}" \
            >"$OUT/cmake.log" 2>&1 || { tail -40 "$OUT/cmake.log"; exit 1; }
        "$WORK/build/host/bin/cmake" --build "$PP_BUILD" -j"$(nproc)" \
            >"$OUT/build.log" 2>&1 || { tail -40 "$OUT/build.log"; exit 1; }
        echo "compilado"
        cd "$REPO_ROOT"
    fi
fi

# ── o gate: `-D` de variável inexistente é aceito em silêncio ─────────────
#
# O CMake **não reclama** de `-DFOO=ON` quando `FOO` não existe: ele grava no
# cache como `UNINITIALIZED` e segue. Foi assim que `-DENABLE_EGL=ON` (nome que
# eu escrevi de memória) deixaria o EGL desligado sem uma linha de aviso — e o
# binário compilaria, empacotaria e falharia na GPU do aparelho (§12.1 aplicado
# a argumento de build).
#
# A pergunta certa é a consequência: **cada variável que pedimos virou uma opção
# de verdade?** Tudo o que ficou `UNINITIALIZED` é nome errado.
CACHE="$PP_BUILD/CMakeCache.txt"
[ -f "$CACHE" ] || { echo "ERRO: $CACHE não existe — o configure não rodou" >&2; exit 1; }
ORFAS=""
for opt in "${PP_CMAKE_OPTS[@]}"; do
    case "$opt" in
        -DCMAKE_*) continue ;;
    esac
    nome="${opt#-D}"; nome="${nome%%=*}"
    valor="${opt#*=}"
    linha="$(grep -E "^${nome}:[A-Z]+=" "$CACHE" | head -n 1)"
    case "$linha" in
        "")          ORFAS="$ORFAS $nome(ausente)" ;;
        *UNINITIALIZED*)
            # `*_DIR` é `UNINITIALIZED` por natureza: o CMake não tipa variável
            # de `-D` que ele ainda não definiu, e o `find_package` a consome
            # como dica de onde achar o `<Pacote>Config.cmake`. Punir isso daria
            # falso positivo nos dois caminhos que ACABAM de ser configurados.
            # A pergunta pela consequência é: o config existe, e o log diz que o
            # pacote foi encontrado?
            case "$nome" in
                *_DIR)
                    if [ ! -f "$valor/SDL3Config.cmake" ] && [ ! -f "$valor/SDL3_ttfConfig.cmake" ] \
                       && [ ! -d "$valor" ]; then
                        ORFAS="$ORFAS $nome(caminho inexistente)"
                    fi
                    ;;
                *) ORFAS="$ORFAS $nome(UNINITIALIZED)" ;;
            esac
            ;;
    esac
done
if [ -n "$ORFAS" ]; then
    echo >&2
    echo "ERRO: opção(ões) que o CMake do PPSSPP NÃO conhece:$ORFAS" >&2
    echo "      O CMake aceita -D desconhecido em silêncio e grava UNINITIALIZED." >&2
    echo "      Confira o nome no CMakeLists.txt do fonte e corrija PP_CMAKE_OPTS —" >&2
    echo "      um nome errado é uma feature desligada sem aviso (§12.90)." >&2
    exit 1
fi
# O gate acima não distingue "SDL3_DIR aponta para uma pasta vazia" de "achou".
# Quem responde isso é o log do configure, e é a mesma pergunta do §12.30.
[ -f "$OUT/cmake.log" ] && grep -q "Using SDL3 and SDL3_ttf" "$OUT/cmake.log" || {
    echo "ERRO: o configure não achou o SDL3/SDL3_ttf que acabamos de compilar" >&2
    echo "      Veja $OUT/cmake.log; o SDL2 do sysroot não serve para a 2.0." >&2
    exit 1; }
echo "opções:    ${#PP_CMAKE_OPTS[@]} conferidas contra o CMakeCache (nenhuma órfã)"

# O binário do PPSSPP no Linux com SDL se chama `PPSSPPSDL`. Procurar pelos dois
# nomes porque isso muda entre versões, e o erro de "não achei" depois de uma
# hora de compilação é caro.
BIN=""
for cand in \
    "$PP_BUILD/PPSSPPSDL" \
    "$PP_BUILD/ppsspp" \
    "$PP_BUILD/PPSSPP" ; do
    [ -x "$cand" ] && { BIN="$cand"; break; }
done
[ -n "$BIN" ] || {
    echo "ERRO: binário não encontrado em $PP_BUILD (procurei PPSSPPSDL/ppsspp/PPSSPP)" >&2
    echo "      Se o nome mudou, atualize esta lista — o build em si passou." >&2
    exit 1
}
echo "binário:   $BIN ($(stat -c%s "$BIN") B)"

# ── ABI: a lista de NEEDED tem de ser subconjunto do que a imagem tem ──────
#
# Um binário "ELF aarch64 válido" que pede `libX11` passa por `file` e morre no
# aparelho com uma mensagem que não diz quem compilou. É a mesma checagem do
# `retroarch-build.sh` e do `engine-build.sh`.
echo
echo "=== ABI do binário ==="
READELF="$WORK/build/host/bin/aarch64-buildroot-linux-gnu-readelf"
[ -x "$READELF" ] || READELF="$(command -v readelf)"
NEEDED="$("$READELF" -d "$BIN" | grep NEEDED | sed 's/.*\[//;s/\]//')"
echo "$NEEDED" | sed 's/^/  /'

# O SDL3 e o SDL3_ttf **viajam no pacote** (`ppsspp/lib/`), porque o Buildroot
# 2025.02 não os tem e a imagem continua com SDL2 de propósito (§15). Eles são
# a única exceção legítima: são nossos, vão junto, e o `LD_LIBRARY_PATH` do
# `giochi-psp` aponta para lá. Qualquer outra ausência é erro.
NV=0
NO_PACOTE="libSDL3.so.0 libSDL3_ttf.so.0"
FALTANDO=""
FALTA_PACOTE=""
for lib in $NEEDED; do
    case "$lib" in
        ld-linux-*) continue ;;   # o loader é o da imagem, não um .so
    esac
    if [ -e "$TARGET/usr/lib/$lib" ] || [ -e "$TARGET/lib/$lib" ]; then
        continue
    fi
    case " $NO_PACOTE " in
        *" $lib "*) FALTA_PACOTE="$FALTA_PACOTE $lib" ;;
        *)          FALTANDO="$FALTANDO $lib" ;;
    esac
done
if [ -n "$FALTANDO" ]; then
    echo >&2
    echo "ERRO: o binário pede biblioteca(s) que a imagem NÃO tem:$FALTANDO" >&2
    echo "      Ou o pacote é o de desktop (X11/Pulse/Wayland), ou falta ligar" >&2
    echo "      o pacote correspondente na imagem. Ver docs/evaluacao-ppsspp.md." >&2
    exit 1
fi
echo "todas as NEEDED existem no target/ de $DEVICE"
[ -n "$FALTA_PACOTE" ] && echo "  (vão no pacote, em lib/:$FALTA_PACOTE)"

SUSPEITAS="$(echo "$NEEDED" | grep -E "lib(X11|xcb|xkbcommon|wayland|pulse|fontconfig|udev|v4l)" || true)"
if [ -n "$SUSPEITAS" ]; then
    echo >&2
    echo "ERRO: o binário pede backend de desktop, que a imagem não tem:" >&2
    echo "$SUSPEITAS" | sed 's/^/  /' >&2
    exit 1
fi

# ── ARMv8.0: sem instrução LSE/RCpc fora de IFUNC ─────────────────────────
# O toolchain do X55 (Cortex-A55, ARMv8.1) gera `ldapr`/`swpal`; o R35S
# (Cortex-A35, ARMv8.0) morre com SIGILL. O r2 tinha 2803 instruções dessas no
# PPSSPPSDL e 11 no libSDL3 (medido em 29/12/2026) — o r3 sai do toolchain de
# ARMv8.0 e este gate reprova se alguma voltar (§12.114).
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$BIN" --host "$WORK/build/host" --rotulo "PPSSPPSDL" || exit 1
for _so in "$SDL3_PREFIX/lib/libSDL3.so.0" "$SDL3_PREFIX/lib/libSDL3_ttf.so.0"; do
    _real_so="$(readlink -f "$_so" 2>/dev/null || echo "$_so")"
    [ -f "$_real_so" ] || continue
    node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$_real_so" --host "$WORK/build/host" --rotulo "$(basename "$_real_so")" || exit 1
done

# ── empacotar para /user ───────────────────────────────────────────────────
#
# O tarball extrai em `ppsspp/`, então `tar xzf ... -C /user` produz o layout
# que o `giochi-psp` procura: `/user/ppsspp/bin/PPSSPPSDL`.
#
# ## O `assets/` é obrigatório, e não é enfeite
#
# Sem `assets/`, o PPSSPP não tem fonte para o menu nem os shaders de
# pós-processamento: ele abre, o jogo pode até rodar, e **a interface não
# desenha texto**. O tarball do fonte traz `assets/`, e o build copia para
# `build-<device>/assets` — é de lá que sai.
#
# ## Os gráficos ficam em /user
#
# O PPSSPP grava config e saves em `$HOME/.config/ppsspp`. Como o dispatcher roda
# como root, isso é `/root/.config` — na **partição do sistema**, que é apagada
# quando a imagem é regravada. O `giochi-psp` passa `--config` e `--save-data`
# apontando para `/user/ppsspp/…`; este script só cria as pastas.
# r2 (22/12/2026): o patch 0002 leva o Exit App ao menu (Select+Start fecha o
# app) e o `controls.ini` ganhou a linha `Exit App`. O conteúdo mudou, então o
# nome do pacote mudou junto — trocar o arquivo sob um hash já publicado é a
# mesma classe do `buildroot.sha256` (§12.89).
# r3 (30/12/2026): o r2 foi construído com o toolchain do X55 (Cortex-A55,
# ARMv8.1) e no R35S (Cortex-A35, ARMv8.0) morre com SIGILL: o libSDL3 embutido
# tem `swpal` em SDL_LockSpinlock e o PPSSPPSDL tem 2803 instruções LSE/RCpc
# (medido no R35S em 29/12/2026: `undefined instruction in
# libSDL3.so.0[3d14c]`). O r3 é construído com o toolchain de ARMv8.0 (r35s) —
# a base comum que roda nos dois SoCs — e o conteúdo mudou (§12.89).
PP_PKG_REV="${GIOCHI_PPSSPP_PKG_REV:-r3}"
PKG="$OUT/ppsspp-$PP_VERSION-aarch64"
rm -rf "$PKG"
mkdir -p "$PKG/ppsspp/bin" "$PKG/ppsspp/lib" "$PKG/ppsspp/assets" \
         "$PKG/ppsspp/config" "$PKG/ppsspp/saves" "$PKG/ppsspp/memstick"
cp "$BIN" "$PKG/ppsspp/bin/PPSSPPSDL"
chmod 755 "$PKG/ppsspp/bin/PPSSPPSDL"
cp "$OUT/ppsspp-$PP_VERSION/LICENSE.TXT" "$PKG/ppsspp/COPYING" 2>/dev/null || \
    cp "$OUT/ppsspp-$PP_VERSION/COPYING" "$PKG/ppsspp/COPYING" 2>/dev/null || \
    echo "AVISO: licença não encontrada no fonte — o pacote sai sem COPYING" >&2

# ── as duas bibliotecas que viajam com o app ───────────────────────────────
#
# O PPSSPP 2.0 exige SDL3 e o Buildroot 2025.02 não o empacota; a imagem fica
# com SDL2 (é o que o launcher, o RetroArch e o PortMaster usam). Então o SDL3
# e o SDL3_ttf vão **aqui dentro**, e o `giochi-psp` roda com
# `LD_LIBRARY_PATH=/user/ppsspp/lib` — sem tocar em nada do sistema.
#
# Copiar o `.so` **com o nome real e sem o symlink de dev** (`.so`): o loader
# resolve pelo SONAME (`libSDL3.so.0`), e um symlink pendurado no pacote daria
# "cannot open shared object file" citando o arquivo certo (§12.15).
for par in \
    "$SDL3_PREFIX/lib/libSDL3.so.0:libSDL3.so.0" \
    "$SDL3_PREFIX/lib/libSDL3_ttf.so.0:libSDL3_ttf.so.0" ; do
    _origem="${par%%:*}"
    _nome="${par##*:}"
    _real="$(readlink -f "$_origem" 2>/dev/null || echo "$_origem")"
    [ -f "$_real" ] || {
        echo "ERRO: $_origem não existe — as dependências não foram instaladas" >&2
        echo "      Rode o ppsspp-deps.sh (o ppsspp-build.sh o chama sozinho)." >&2
        exit 1
    }
    cp "$_real" "$PKG/ppsspp/lib/$_nome"
    chmod 644 "$PKG/ppsspp/lib/$_nome"
done
# O `libSDL3_ttf` pede `libSDL3.so.0`; como os dois estão no mesmo diretório e o
# LD_LIBRARY_PATH aponta para ele, o loader resolve. Conferir que o SONAME
# gravado é o mesmo do nome do arquivo evita a classe do §12.15 (nome existe,
# loader não acha).
for _l in "$PKG/ppsspp/lib"/*.so.0; do
    _soname="$("$READELF" -d "$_l" 2>/dev/null | sed -n 's/.*SONAME.*\[\(.*\)\].*/\1/p')"
    [ "$_soname" = "$(basename "$_l")" ] || {
        echo "ERRO: $(basename "$_l") tem SONAME '$_soname' — o loader não vai achá-lo" >&2
        exit 1
    }
done
echo "lib:       $(ls "$PKG/ppsspp/lib" | tr '\n' ' ')(SDL3 e SDL3_ttf, dentro do app)"

# Os assets vêm do build, que os copia do fonte. Se não estiverem lá, o pacote
# sai sem eles e o menu fica sem texto — falhar alto é melhor que descobrir no
# aparelho.
ASSETS_SRC=""
for cand in "$PP_BUILD/assets" "$OUT/ppsspp-$PP_VERSION/assets"; do
    [ -d "$cand" ] && [ -n "$(ls -A "$cand" 2>/dev/null)" ] && { ASSETS_SRC="$cand"; break; }
done
[ -n "$ASSETS_SRC" ] || {
    echo "ERRO: assets/ não encontrado (procurei em $PP_BUILD/assets e no fonte)" >&2
    echo "      Sem eles o menu do PPSSPP não desenha texto." >&2
    exit 1
}
cp -a "$ASSETS_SRC"/. "$PKG/ppsspp/assets/"
echo "assets:    $(du -sh "$PKG/ppsspp/assets" | cut -f1) de $ASSETS_SRC"

# O que ele é, e de onde veio — dentro do pacote, para quem instalar pela loja
# não depender de abrir este repositório.
cat > "$PKG/ppsspp/LEIA-ME.txt" <<EOF
PPSSPP $PP_VERSION — emulador de PlayStation Portable
=====================================================

Compilado contra o sysroot do Giochi System ($DEVICE), com GLES2 (panfrost).

  bin/PPSSPPSDL   o emulador
  lib/            SDL3 e SDL3_ttf — viajam juntos, a imagem não os tem
  assets/         fontes, ícones e shaders do menu (obrigatório)
  config/         ppsspp.ini e controles — fica fora do rootfs de propósito
  saves/          saves de jogo
  memstick/       a "memory stick" virtual do PSP

Licença: GPL-2.0-or-later. Ver COPYING. O fonte está em
https://github.com/hrydgard/ppsspp/releases/tag/v$PP_VERSION

O SDL3 é licença zlib (MIT-like) e o SDL3_ttf também; ver o COPYING deles em
lib/. Eles moram aqui porque o sistema entrega SDL2 — nada do rootfs é alterado,
e remover este diretório remove o emulador por inteiro.

O PPSSPP NÃO faz parte da imagem do sistema: ele é um app de terceiros que mora
na partição de dados do usuário. Quem instala é o usuário (pela loja ou pelo
\`giochi-psp --instalar\`).
EOF

# A versão **dentro do pacote**, e não só no nome do arquivo: o `giochi-psp`
# precisa dela para saber qual `InputDeviceID` escrever no `controls.ini`
# (2.x força pad 0; 1.x usa 10+índice — ver o cabeçalho do script). Pacote de
# campo não tem o arquivo, e é assim que ele continua sendo tratado como 1.x.
printf '%s\n' "$PP_VERSION" > "$PKG/ppsspp/VERSION"

TARBALL="$OUT/ppsspp-$PP_VERSION-aarch64-$PP_PKG_REV.tar.gz"
tar czf "$TARBALL" -C "$PKG" ppsspp
( cd "$OUT" && sha256sum "$(basename "$TARBALL")" > "$(basename "$TARBALL").sha256" )

cat <<EOF

OK: $TARBALL ($(du -h "$TARBALL" | cut -f1))
    $(cat "$TARBALL.sha256")

Instalar no aparelho (o destino é o que o \`giochi-psp\` procura):

  scp $TARBALL $TARBALL.sha256 root@10.55.0.2:/tmp/
  ssh root@10.55.0.2 'giochi-psp --instalar /tmp/$(basename "$TARBALL")'
  ssh root@10.55.0.2 'giochi-psp --status'

Rodar um jogo (o ISO vai em /user/ppsspp/jogos):

  giochi-psp --rodar "/user/ppsspp/jogos/Jogo.iso"

Ele NÃO entra na imagem: é GPL-2.0-or-later (§15). Nenhum fragmento ou defconfig
cita PPSSPP, e \`tests/ppsspp.test.mjs\` reprova se alguém tentar.
EOF
