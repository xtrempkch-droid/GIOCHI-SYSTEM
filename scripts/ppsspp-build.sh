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
# O AppImage existe (`PPSSPP-v1.20.4-anylinux-aarch64.AppImage`, 48,6 MB) e é o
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
PP_VERSION="${GIOCHI_PPSSPP_VERSION:-1.20.4}"
PP_URL="https://github.com/hrydgard/ppsspp/releases/download/v${PP_VERSION}/ppsspp-${PP_VERSION}.tar.xz"
PP_SOURCE_SHA256="4de21db3105d9d81a465a8a7e78c68ee3c0e0bf6597d1c1d530f7555f3ad8b31"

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

if [ ! -f "$SRC_TAR" ]; then
    echo "baixando $PP_URL"
    curl -fsSL --retry 3 -o "$SRC_TAR.part" "$PP_URL" || {
        echo "ERRO: falhou o download de $PP_URL" >&2; exit 1; }
    mv "$SRC_TAR.part" "$SRC_TAR"
fi

SHA="$(sha256sum "$SRC_TAR" | awk '{print $1}')"
if [ "$SHA" != "$PP_SOURCE_SHA256" ]; then
    echo "ERRO: sha256 do fonte não confere para $PP_VERSION" >&2
    echo "  esperado: $PP_SOURCE_SHA256" >&2
    echo "  obtido:   $SHA" >&2
    echo "  Se a versão foi trocada de propósito, atualize PP_SOURCE_SHA256." >&2
    exit 1
fi
echo "fonte:     $SRC_TAR (sha256 OK)"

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
PP_BUILD="$OUT/build-$DEVICE"
if [ -f "$PP_BUILD/CMakeCache.txt" ]; then
    if [ "$LOCAL" -eq 0 ]; then _esperado="/cache/work/$DEVICE"; else _esperado="$WORK"; fi
    _cache_root="$(sed -n 's|^CMAKE_C_COMPILER:FILEPATH=\(.*\)/host/bin/.*|\1|p' "$PP_BUILD/CMakeCache.txt" | head -n 1)"
    if [ -n "$_cache_root" ] && [ "$_cache_root" != "$_esperado" ]; then
        echo "build:     árvore configurada para '$_cache_root', não '$_esperado' — limpando"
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
    -DUSING_X11_VULKAN=OFF
    -DUSE_WAYLAND_WSI=OFF
    -DUSE_VULKAN_DISPLAY_KHR=OFF
    -DUSING_QT_UI=OFF
    # FFmpeg: **desligado**. A imagem não tem ffmpeg (é GPL no Buildroot, §15) e
    # sem `-DUSE_FFMPEG=OFF` o configure morre em `Could NOT find FFmpeg`, que
    # cita a biblioteca e não a opção. O custo: vídeo de cutscene não toca —
    # alguns jogos usam; o resto roda igual.
    -DUSE_FFMPEG=OFF
    # libzip e Snappy vêm no tarball (`ext/`), compiladas junto: a imagem não tem
    # nenhuma das duas. zlib, libpng, freetype e SDL2 vêm do sysroot, o que
    # garante as MESMAS versões da imagem (§12.54).
    -DUSE_SYSTEM_LIBZIP=OFF
    -DUSE_SYSTEM_SNAPPY=OFF
    -DUSE_SYSTEM_ZSTD=OFF
    -DUSE_SYSTEM_LIBCHDR=OFF
    -DUSE_SYSTEM_LIBPNG=ON
    -DUSE_SYSTEM_FREETYPE=ON
    # `SDL2_ttf`: o config do pacote no sysroot (`/usr/lib/cmake/SDL2_ttf/
    # sdl2_ttf-config.cmake`) faz `EXISTS("/usr/lib/libSDL2_ttf.so")` — caminho
    # **absoluto do host** — e declara `SDL2_ttf_FOUND TRUE` incondicionalmente,
    # então o alvo `SDL2_ttf::SDL2_ttf` não nasce e o `target_link_libraries`
    # morre citando um alvo que "não existe". É o §12.55 (o config do host
    # vencendo o do Buildroot) numa forma nova.
    #
    # Desligar o find_package faz o PPSSPP cair no próprio plano B, que é
    # `pkg_check_modules(SDL2_ttf_PKGCONFIG IMPORTED_TARGET SDL2_ttf)` — e o
    # `.pc` do sysroot resolve para o caminho certo (medido).
    -DCMAKE_DISABLE_FIND_PACKAGE_SDL2_ttf=ON
    -DUSE_SYSTEM_LIBSDL2=ON
    # Rede: o UPnP (miniupnpc) é para ad-hoc entre PPSSPPs. Não é o nosso caso e
    # o pacote não está na imagem.
    -DUSE_MINIUPNPC=OFF
    -DUSE_SYSTEM_MINIUPNPC=OFF
    -DUSE_DISCORD=OFF
    -DHEADLESS=OFF
    -DUNITTEST=OFF
    -DBUILD_TESTING=OFF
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
    if [ "$LOCAL" -eq 0 ]; then
        command -v docker >/dev/null || {
            echo "ERRO: docker não encontrado. Sem ele, use --local (work do host)." >&2
            exit 1
        }
        echo "container: $IMAGE (work em /cache/work, repositório em /repo)"
        docker run --rm --user "$(id -u):$(id -g)" \
            -v "$WORK_ROOT:/cache/work" \
            -v "$REPO_ROOT:/repo" \
            -v "$HOME/.cache/giochi-system/src:/src:ro" \
            -e PP_VERSION="$PP_VERSION" -e PP_SOURCE_SHA256="$PP_SOURCE_SHA256" \
            -e PP_URL="$PP_URL" -e DEVICE="$DEVICE" \
            -e PP_CMAKE_OPTS_STR="$PP_CMAKE_OPTS_STR" \
            "$IMAGE" bash -lc '
set -euo pipefail
W=/cache/work/$DEVICE/build
test -x $W/host/bin/cmake || { echo "ERRO: cmake do Buildroot nao esta em $W/host/bin" >&2; exit 1; }
src=/repo/out/ppsspp/v$PP_VERSION.tar.xz
[ -f "$src" ] || { echo "ERRO: fonte ausente em $src" >&2; exit 1; }
mkdir -p /repo/out/ppsspp
cd /repo/out/ppsspp
[ -d "ppsspp-$PP_VERSION" ] || tar xJf "$src"
cmake -S "ppsspp-$PP_VERSION" -B "build-$DEVICE" \
  -DCMAKE_TOOLCHAIN_FILE=$W/host/share/buildroot/toolchainfile.cmake \
  $PP_CMAKE_OPTS_STR \
  > cmake.log 2>&1 || { tail -40 cmake.log; exit 1; }
cmake --build "build-$DEVICE" -j"$(nproc)" > build.log 2>&1 || { tail -40 build.log; exit 1; }
echo "compilado"
'
    else
        echo "modo --local: usando o toolchain de $WORK (work construído no host)"
        [ -x "$WORK/build/host/bin/cmake" ] || {
            echo "ERRO: cmake do Buildroot ausente em $WORK/build/host/bin" >&2; exit 1; }
        mkdir -p "$OUT"
        cd "$OUT"
        [ -d "ppsspp-$PP_VERSION" ] || tar xJf "$SRC_TAR"
        "$WORK/build/host/bin/cmake" -S "ppsspp-$PP_VERSION" -B "build-$DEVICE" \
            -DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN" \
            "${PP_CMAKE_OPTS[@]}" \
            >"$OUT/cmake.log" 2>&1 || { tail -40 "$OUT/cmake.log"; exit 1; }
        "$WORK/build/host/bin/cmake" --build "build-$DEVICE" -j"$(nproc)" \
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
    linha="$(grep -E "^${nome}:[A-Z]+=" "$CACHE" | head -n 1)"
    case "$linha" in
        "")          ORFAS="$ORFAS $nome(ausente)" ;;
        *UNINITIALIZED*) [ "$nome" = "CMAKE_TOOLCHAIN_FILE" ] || ORFAS="$ORFAS $nome(UNINITIALIZED)" ;;
    esac
done
if [ -n "$ORFAS" ]; then
    echo >&2
    echo "ERRO: opção(ões) que o CMake do PPSSPP NÃO conhece:$ORFAS" >&2
    echo "      O CMake aceita -D desconhecido em silêncio e grava UNINITIALIZED." >&2
    echo "      Confira o nome em CMakeLists.txt (linhas 184-217) e corrija" >&2
    echo "      PP_CMAKE_OPTS — um nome errado é uma feature desligada sem aviso." >&2
    exit 1
fi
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
    echo "      Ou o pacote é o de desktop (X11/Pulse/Wayland), ou falta ligar" >&2
    echo "      o pacote correspondente na imagem. Ver docs/evaluacao-ppsspp.md." >&2
    exit 1
fi
echo "todas as NEEDED existem no target/ de $DEVICE"

SUSPEITAS="$(echo "$NEEDED" | grep -E "lib(X11|xcb|xkbcommon|wayland|pulse|fontconfig|udev|v4l)" || true)"
if [ -n "$SUSPEITAS" ]; then
    echo >&2
    echo "ERRO: o binário pede backend de desktop, que a imagem não tem:" >&2
    echo "$SUSPEITAS" | sed 's/^/  /' >&2
    exit 1
fi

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
PP_PKG_REV="${GIOCHI_PPSSPP_PKG_REV:-r1}"
PKG="$OUT/ppsspp-$PP_VERSION-aarch64"
rm -rf "$PKG"
mkdir -p "$PKG/ppsspp/bin" "$PKG/ppsspp/assets" "$PKG/ppsspp/config" "$PKG/ppsspp/saves" "$PKG/ppsspp/memstick"
cp "$BIN" "$PKG/ppsspp/bin/PPSSPPSDL"
chmod 755 "$PKG/ppsspp/bin/PPSSPPSDL"
cp "$OUT/ppsspp-$PP_VERSION/LICENSE.TXT" "$PKG/ppsspp/COPYING" 2>/dev/null || \
    cp "$OUT/ppsspp-$PP_VERSION/COPYING" "$PKG/ppsspp/COPYING" 2>/dev/null || \
    echo "AVISO: licença não encontrada no fonte — o pacote sai sem COPYING" >&2

# Os assets vêm do build, que os copia do fonte. Se não estiverem lá, o pacote
# sai sem eles e o menu fica sem texto — falhar alto é melhor que descobrir no
# aparelho.
ASSETS_SRC=""
for cand in "$PP_BUILD/assets" "$OUT/ppsspp-$PP_VERSION/assets"; do
    [ -d "$cand" ] && [ -n "$(ls -A "$cand" 2>/dev/null)" ] && { ASSETS_SRC="$cand"; break; }
done
[ -n "$ASSETS_SRC" ] || {
    echo "ERRO: assets/ não encontrado (procurei em build-$DEVICE/assets e no fonte)" >&2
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

Compilado contra o sysroot do Giochi System ($DEVICE), com GLES2 e SDL2.

  bin/PPSSPPSDL   o emulador
  assets/         fontes, ícones e shaders do menu (obrigatório)
  config/         ppsspp.ini e controles — fica fora do rootfs de propósito
  saves/          saves de jogo
  memstick/       a "memory stick" virtual do PSP

Licença: GPL-2.0-or-later. Ver COPYING. O fonte está em
https://github.com/hrydgard/ppsspp/releases/tag/v$PP_VERSION

O PPSSPP NÃO faz parte da imagem do sistema: ele é um app de terceiros que mora
na partição de dados do usuário. Quem instala é o usuário (pela loja ou pelo
\`giochi-psp --instalar\`).
EOF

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
