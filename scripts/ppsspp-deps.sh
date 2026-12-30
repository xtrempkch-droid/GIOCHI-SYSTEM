#!/usr/bin/env bash
# ============================================================
# ppsspp-deps.sh — SDL3 + SDL3_ttf para o PPSSPP 2.0
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/ppsspp-deps.sh --work <build-dir-do-device> --out <out/ppsspp>
# giochi-system:help:end
#
# ## Por que este script existe
#
# O PPSSPP 2.0 (09/12/2026) passou a **exigir SDL3** — medido no `CMakeLists.txt`
# dele: `find_package(SDL3 QUIET)` e `FATAL_ERROR "SDL3 not found"`, sem caminho
# SDL2. O Buildroot 2025.02 não tem pacote `sdl3` (só `sdl` e `sdl2`), então as
# duas bibliotecas são compiladas **aqui** e vão dentro do pacote do app, em
# `/user/ppsspp/lib`. A imagem continua com SDL2, intocada: é o §15 aplicado a
# um app de loja — nada de biblioteca nova no rootfs por causa dele.
#
# ## Por que um arquivo separado, e não um bloco dentro do ppsspp-build.sh
#
# O `ppsspp-build.sh` compila **dentro do container** por padrão e no host com
# `--local`, e a árvore de build carrega caminho absoluto (§12.40/§12.47). Duas
# cópias do mesmo bloco divergem na primeira correção (§12.49); com um arquivo
# só, os dois caminhos rodam exatamente o mesmo código — o do container chama
# `/repo/scripts/ppsspp-deps.sh`, o do host chama `$REPO_ROOT/scripts/...`.
#
# ## O patch de rotação
#
# `patches/sdl3/0001-kmsdrm-rotacao-do-painel.patch` é a mesma correção que o
# SDL2 da imagem já carrega (§12.95): o app desenha num FBO do tamanho lógico e
# o swap apresenta girado, detectando pela propriedade DRM "panel orientation"
# do conector. Sem ele, no X55 (painel 720x1280 retrato) o PPSSPP desenha em
# retrato e o usuário vê tudo deitado.
#
# **A detecção não é por aparelho.** Sem a propriedade, ou com ela em NORMAL,
# `panel_rotation` fica 0 e o caminho antigo roda inteiro — R35S e X35H (640x480
# paisagem) não mudam uma linha de comportamento.

set -euo pipefail

WORK_BUILD=""
OUT_DIR=""

while [ $# -gt 0 ]; do
    case "$1" in
        --work) WORK_BUILD="$2"; shift 2 ;;
        --out)  OUT_DIR="$2";   shift 2 ;;
        -h|--help)
            awk '/^# giochi-system:help:begin$/ { d = 1; next }
                 /^# giochi-system:help:end$/   { exit }
                 d                              { sub(/^# ?/, ""); print }' "$0"
            exit 0 ;;
        *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
    esac
done

[ -n "$WORK_BUILD" ] && [ -d "$WORK_BUILD" ] || {
    echo "ERRO: --work <build-dir> não existe: '${WORK_BUILD}'" >&2; exit 2; }
[ -n "$OUT_DIR" ] || { echo "ERRO: --out é obrigatório" >&2; exit 2; }

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CMAKE="$WORK_BUILD/host/bin/cmake"
TOOLCHAIN="$WORK_BUILD/host/share/buildroot/toolchainfile.cmake"

[ -x "$CMAKE" ] || {
    echo "ERRO: cmake do Buildroot não está em $CMAKE" >&2
    echo "      Ele vem do build da imagem (host/share/buildroot), não do host (§12.54)." >&2
    exit 1
}
[ -f "$TOOLCHAIN" ] || { echo "ERRO: toolchainfile ausente em $TOOLCHAIN" >&2; exit 1; }

# Os tarballs são baixados pelo ppsspp-build.sh (que já confere o sha256) —
# aqui só se confere que estão lá, para o erro citar o arquivo, e não o curl.
SDL3_VERSION="${GIOCHI_SDL3_VERSION:-3.4.22}"
SDL3_TTF_VERSION="${GIOCHI_SDL3_TTF_VERSION:-3.2.2}"
SDL3_TAR="$OUT_DIR/SDL3-${SDL3_VERSION}.tar.gz"
SDL3_TTF_TAR="$OUT_DIR/SDL3_ttf-${SDL3_TTF_VERSION}.tar.gz"
for t in "$SDL3_TAR" "$SDL3_TTF_TAR"; do
    [ -f "$t" ] || { echo "ERRO: fonte ausente em $t (o ppsspp-build.sh baixa)" >&2; exit 1; }
done

PREFIX="$OUT_DIR/deps/usr"
SRC_SDL3="$OUT_DIR/SDL3-${SDL3_VERSION}"
SRC_TTF="$OUT_DIR/SDL3_ttf-${SDL3_TTF_VERSION}"
B_SDL3="$OUT_DIR/deps/build-sdl3"
B_TTF="$OUT_DIR/deps/build-ttf"

# ── extração e patch ───────────────────────────────────────────────────────
#
# O patch é aplicado **na extração**, não por `cmake`: assim a árvore em disco é
# a verdade, e um `--so-empacotar` futuro reusa exatamente o que foi compilado.
mkdir -p "$OUT_DIR/deps"

if [ ! -d "$SRC_SDL3" ]; then
    echo "extraindo $(basename "$SDL3_TAR")"
    tar xzf "$SDL3_TAR" -C "$OUT_DIR"
fi
# `--forward` faz patch já aplicado sair 1 sem tocar no arquivo; `--dry-run`
# antes separa "já aplicado" (ok) de "não aplica" (erro), que é o que importa.
for p in "$REPO_ROOT"/patches/sdl3/*.patch; do
    [ -f "$p" ] || continue
    if ( cd "$SRC_SDL3" && patch -p1 --dry-run --forward --silent <"$p" ) >/dev/null 2>&1; then
        echo "patch:     $(basename "$p") — aplicando"
        ( cd "$SRC_SDL3" && patch -p1 --forward --silent <"$p" )
    elif ( cd "$SRC_SDL3" && patch -p1 --dry-run --reverse --silent <"$p" ) >/dev/null 2>&1; then
        echo "patch:     $(basename "$p") — já aplicado"
    else
        echo "ERRO: $(basename "$p") não aplica em $SRC_SDL3" >&2
        echo "      O fonte é $SDL3_VERSION; se ele mudou, o patch tem de ser refeito." >&2
        exit 1
    fi
done

if [ ! -d "$SRC_TTF" ]; then
    echo "extraindo $(basename "$SDL3_TTF_TAR")"
    tar xzf "$SDL3_TTF_TAR" -C "$OUT_DIR"
fi

# ── SDL3 ───────────────────────────────────────────────────────────────────
#
# `SDL_UNIX_CONSOLE_BUILD=ON`: sem X11 nem Wayland, o configure do SDL3 **para**
# com FATAL_ERROR "SDL could not find X11 or Wayland development libraries".
# Essa é a opção que o próprio README dele indica para build sem janela de
# desktop — e aqui é literalmente o caso (o vídeo é KMSDRM).
#
# `SDL_*_SHARED=ON` (o padrão do SDL3): ALSA, libdrm e libgbm são **dlopen**.
# É por isso que o `libSDL3.so` desta build tem só libm/libc em `NEEDED`, e a
# imagem não precisa dos `-dev`: quem precisa existir no aparelho é o `.so` de
# runtime, que já está lá.
SDL3_OPTS=(
    -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_INSTALL_PREFIX="$PREFIX"
    -DSDL_SHARED=ON -DSDL_STATIC=OFF
    -DSDL_TESTS=OFF -DSDL_INSTALL_TESTS=OFF -DSDL_INSTALL_DOCS=OFF
    -DSDL_UNIX_CONSOLE_BUILD=ON
    -DSDL_X11=OFF -DSDL_WAYLAND=OFF
    -DSDL_PIPEWIRE=OFF -DSDL_PULSEAUDIO=OFF -DSDL_JACK=OFF
    -DSDL_VULKAN=OFF
    -DSDL_KMSDRM=ON
    -DSDL_ALSA=ON
    -DSDL_OPENGL=ON -DSDL_OPENGLES=ON
)

echo "sdl3:      configurando ($SDL3_VERSION)"
"$CMAKE" -S "$SRC_SDL3" -B "$B_SDL3" \
    -DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN" \
    "${SDL3_OPTS[@]}" >"$OUT_DIR/deps/sdl3-configure.log" 2>&1 || {
    tail -40 "$OUT_DIR/deps/sdl3-configure.log" >&2; exit 1; }
echo "sdl3:      compilando"
"$CMAKE" --build "$B_SDL3" -j"$(nproc)" >"$OUT_DIR/deps/sdl3-build.log" 2>&1 || {
    tail -40 "$OUT_DIR/deps/sdl3-build.log" >&2; exit 1; }
"$CMAKE" --install "$B_SDL3" --prefix "$PREFIX" >>"$OUT_DIR/deps/sdl3-build.log" 2>&1

# O gate do patch é a **consequência**, não o arquivo: o `.patch` existir em
# `patches/sdl3/` não prova que ele entrou no binário, e um `patch` recusado em
# silêncio daria uma biblioteca que "compilou" e uma tela deitada no aparelho
# (§12.30, §12.59). As duas strings abaixo só existem com o patch aplicado.
#
# **`grep -c`, nunca `grep -q`.** Com `set -o pipefail`, o `grep -q` fecha a
# leitura assim que acha a primeira ocorrência, o `strings` morre de SIGPIPE
# (141) e o pipeline devolve não-zero — o gate reprovaria a biblioteca
# **correta**. Medido em 10/12/2026: `strings | grep -q` reprovou este mesmo
# .so, e `strings | grep -c` devolveu 2. `-c` lê tudo até o fim, e o pipeline
# fecha sem sinal. É a mesma família do §12.53 (pipeline + `set -e` + stderr
# mudo): o defeito não está no que se procura, mas em como se procura.
SDL3_SO="$(ls "$PREFIX"/lib/libSDL3.so.0.* 2>/dev/null | head -n 1)"
[ -n "$SDL3_SO" ] || { echo "ERRO: libSDL3.so.0 não foi instalada em $PREFIX/lib" >&2; exit 1; }
# As marcas, e o que cada uma prende:
#
#   FBO de rotacao                   o `rot_cria` criou o FBO logico
#   panel orientation                a deteccao e' pela propriedade DRM
#   glBindFramebuffer(0) redirecionado  o `rot_cria` anuncia o redirecionamento
#   kmsdrm.rotation_fbo              o FBO foi publicado na janela
#   glmActiveTexture, uniform        o blit liga a TEXTURA e aponta o sampler
#
# As duas ultimas nasceram de defeito medido: sem ligar a textura no unit 0, o
# `texture2D` amostra a textura que o APP deixou la' e a tela sai PRETA — com
# `glGetError` devolvendo 0x0, ou seja, sem um erro sequer para denunciar.
for marca in "FBO de rotacao" "panel orientation" "glBindFramebuffer(0) redirecionado" "kmsdrm.rotation_fbo" "glActiveTexture" "u_tex"; do
    _n="$(strings "$SDL3_SO" 2>/dev/null | grep -c -- "$marca")" || _n=0
    if [ "${_n:-0}" -eq 0 ]; then
        echo "ERRO: o libSDL3 instalado NÃO tem o patch de rotação (falta '$marca')" >&2
        echo "      Sem ele, no X55 o app desenha em retrato e o usuário vê deitado." >&2
        exit 1
    fi
done
echo "sdl3:      ok ($(basename "$SDL3_SO"), patch de rotação presente)"

# ── SDL3_ttf ───────────────────────────────────────────────────────────────
#
# `SDL3_DIR` explícito: o `find_package(SDL3)` do SDL3_ttf procura o config no
# `CMAKE_PREFIX_PATH`, e apontar a pasta do config direto é o que evita ele
# achar — ou não achar — outra instalação (§12.55). Vendored desligado: o
# harfbuzz e o freetype do sysroot são os **da imagem**, o que garante que o
# texto use as mesmas versões (e o `tests/launcher-deps` já cobra a presença
# delas).
echo "sdl3_ttf:  configurando ($SDL3_TTF_VERSION)"
"$CMAKE" -S "$SRC_TTF" -B "$B_TTF" \
    -DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$PREFIX" \
    -DSDL3_DIR="$PREFIX/lib/cmake/SDL3" \
    -DBUILD_SHARED_LIBS=ON -DSDLTTF_VENDORED=OFF \
    -DSDLTTF_SAMPLES=OFF -DSDLTTF_HARFBUZZ=ON \
    >"$OUT_DIR/deps/ttf-configure.log" 2>&1 || {
    tail -40 "$OUT_DIR/deps/ttf-configure.log" >&2; exit 1; }
# Harfbuzz é o que dá shaping correto ao texto; o SDL3_ttf compila sem ele em
# silêncio se o configure não achar. Falhar aqui evita descobrir no aparelho.
grep -q "Using system harfbuzz" "$OUT_DIR/deps/ttf-configure.log" || {
    echo "ERRO: o SDL3_ttf não encontrou o harfbuzz do sysroot" >&2
    echo "      Sem ele o shaping de texto degrada; o pacote sairia 'funcionando'." >&2
    exit 1; }
echo "sdl3_ttf:  compilando"
"$CMAKE" --build "$B_TTF" -j"$(nproc)" >"$OUT_DIR/deps/ttf-build.log" 2>&1 || {
    tail -40 "$OUT_DIR/deps/ttf-build.log" >&2; exit 1; }
"$CMAKE" --install "$B_TTF" --prefix "$PREFIX" >>"$OUT_DIR/deps/ttf-build.log" 2>&1
[ -e "$PREFIX/lib/libSDL3_ttf.so.0" ] || {
    echo "ERRO: libSDL3_ttf.so.0 não foi instalada em $PREFIX/lib" >&2; exit 1; }
echo "sdl3_ttf:  ok"

# ── ARMv8.0: sem instrução LSE/RCpc fora de IFUNC ─────────────────────────
# O toolchain do X55 (Cortex-A55, ARMv8.1) gera `swpal` no SDL3 (11 no
# libSDL3, medido em 29/12/2026); o R35S (Cortex-A35, ARMv8.0) morre com
# SIGILL. As duas bibliotecas saem do toolchain de ARMv8.0 e este gate reprova
# se alguma instrução LSE fora de IFUNC voltar (§12.114).
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$SDL3_SO" --host "$WORK_BUILD/host" --rotulo "$(basename "$SDL3_SO")" || exit 1
TTF_SO="$(ls "$PREFIX"/lib/libSDL3_ttf.so.0.* 2>/dev/null | head -n 1)"
[ -n "$TTF_SO" ] || TTF_SO="$PREFIX/lib/libSDL3_ttf.so.0"
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$TTF_SO" --host "$WORK_BUILD/host" --rotulo "$(basename "$TTF_SO")" || exit 1
