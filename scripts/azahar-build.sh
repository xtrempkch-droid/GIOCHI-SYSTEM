#!/usr/bin/env bash
# ============================================================
# azahar-build.sh — compila o core Azahar (3DS) em renderizador de SOFTWARE
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/azahar-build.sh powkiddy-x55            # compila e empacota
#   bash scripts/azahar-build.sh powkiddy-x55 --local    # sem container
#   bash scripts/azahar-build.sh powkiddy-x55 --so-conferir
# giochi-system:help:end
#
# ## Por que compilar, e por que SEM OpenGL
#
# O Azahar (fork do Citra/Lime3DS) é **GPL-3.0** (LICENSE.txt): não entra na
# imagem (§15), mora em /user como app de terceiros.
#
# O release 2128.0-alpha1 (15/12/2026) **não tem binário Linux aarch64** — a
# lista de assets tem android-arm64, linux-x86_64, macos, windows, ios e tvos
# (medido com a API do GitHub em 22/12/2026). E o core do buildbot, `citra`,
# pede OpenGL de desktop 4.3.
#
# O caminho OpenGL/GLES do fonte também não serve, e é medido:
#
#   src/citra_libretro/CMakeLists.txt:72-73   USING_GLES só no Android
#   src/citra_libretro/citra_libretro.cpp:578-582
#       RETRO_HW_CONTEXT_OPENGLES3, version_major=3, version_minor=2
#
# Ou seja: com GLES ele pede **ES 3.2**, e o panfrost do Mesa 24.0.9 entrega
# **ES 3.1** (§12.51/§12.88). Sem USING_GLES pede OpenGL Core 4.3, que a imagem
# não tem (é GLES/EGL, §15). Logo, a única via de vídeo que o aparelho suporta
# é o **renderizador de software** — que o Azahar tem de primeira
# (`video_core/renderer_software`, opção `ENABLE_SOFTWARE_RENDERER`).
#
# ## O que foi medido no host (qemu-aarch64-static, 22/12/2026)
#
# Com `-DENABLE_LIBRETRO=ON -DENABLE_OPENGL=OFF -DENABLE_VULKAN=OFF
# -DENABLE_SOFTWARE_RENDERER=ON -DENABLE_LTO=OFF`:
#
#   RetroArch 1.22.2 r5, 3DShell.3dsx (homebrew):
#     [Core] Geometry: 400x480, Aspect: 0.833, FPS: 60.00
#     [Environ] SET_PIXEL_FORMAT: XRGB8888
#     Shared Font file missing. Loading open source replacement from memory
#
#   frontend mínimo (retro_init/retro_load_game/60x retro_run):
#     frames=60 max=400x480 pixel_nao_preto=21598
#
# O `NEEDED` fica só com libstdc++, libm, libmvec, libgcc_s, libc e o loader —
# todas no target/ do X55. **Zero símbolos GL/Vulkan/SDL/X11** no .so.
#
# ## O que este script NÃO faz
#
# Não põe nada na imagem: o Azahar é GPL-3.0 (§15). O pacote vai para
# `out/azahar/azahar-aarch64-r2.tar.gz` e é instalado em `/user`.

set -euo pipefail

DEVICE="${1:-}"
shift || true
LOCAL=0
SO_CONFERIR=0
while [ $# -gt 0 ]; do
    case "$1" in
        --local) LOCAL=1; shift ;;
        --so-conferir) SO_CONFERIR=1; shift ;;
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
OUT="$REPO_ROOT/out/azahar"
IMAGE="${GIOCHI_BUILDER_IMAGE:-giochi-builder:2}"

# Fonte fixada em TAG + sha256. O tarball `unified-source` do release já traz
# os submódulos (boost, dynarmic, libressl, teakra, …), então o build não
# precisa de rede depois do download.
AZ_TAG="${GIOCHI_AZAHAR_TAG:-2128.0-alpha1}"
AZ_SOURCE_SHA256="${GIOCHI_AZAHAR_SHA256:-eb14904ae6a802f72df35dec6f6225a9f60abe968cc5065feacd3a7ea97539d6}"
AZ_URL="https://github.com/azahar-emu/azahar/releases/download/${AZ_TAG}/azahar-unified-source-${AZ_TAG}.tar.xz"
AZ_SRC_NAME="azahar-unified-source-${AZ_TAG}"
# O diretório de build carrega o aparelho porque o CMake grava o caminho
# ABSOLUTO do fonte no cache: um build do container não se retoma no host (§12.40).
AZ_BUILD="$OUT/build-$DEVICE"
# r2 (30/12/2026): o r1 foi construído com o toolchain do X55 (Cortex-A55,
# ARMv8.1) e no R35S (Cortex-A35, ARMv8.0) o core tem 17725 instruções LSE/RCpc
# no texto (medido em 29/12/2026) — SIGILL garantido. O r2 é construído com o
# toolchain de ARMv8.0 (r35s), a base comum que roda nos dois SoCs (§12.89).
PKG_REV="${GIOCHI_AZAHAR_PKG_REV:-r2}"

SYSROOT="$WORK/build/host/aarch64-buildroot-linux-gnu/sysroot"
TARGET="$WORK/build/target"

[ -d "$SYSROOT" ] || {
    echo "ERRO: sysroot de '$DEVICE' não existe em $SYSROOT" >&2
    echo "      O sysroot vem do build da imagem. Rode primeiro:" >&2
    echo "      ALLOW_DRAFT=1 bash scripts/build-device.sh $DEVICE" >&2
    exit 1
}
[ -d "$TARGET" ] || {
    echo "ERRO: target/ de '$DEVICE' não existe em $TARGET" >&2
    echo "      É dele que sai a lista de bibliotecas da imagem." >&2
    exit 1
}

mkdir -p "$OUT"
SRC_TAR="$OUT/azahar-unified-source-${AZ_TAG}.tar.xz"

if [ ! -f "$SRC_TAR" ]; then
    echo "baixando $AZ_URL"
    curl -fsSL --retry 3 -o "$SRC_TAR.part" "$AZ_URL" || {
        echo "ERRO: falhou o download de $AZ_URL" >&2; exit 1; }
    mv "$SRC_TAR.part" "$SRC_TAR"
fi

SHA="$(sha256sum "$SRC_TAR" | awk '{print $1}')"
if [ "$SHA" != "$AZ_SOURCE_SHA256" ]; then
    echo "ERRO: sha256 do fonte não confere" >&2
    echo "  esperado: $AZ_SOURCE_SHA256" >&2
    echo "  obtido:   $SHA" >&2
    echo "  Se a versão foi trocada de propósito, atualize AZ_SOURCE_SHA256." >&2
    exit 1
fi
echo "fonte:     $SRC_TAR (sha256 OK)"

SRC_DIR="$OUT/$AZ_SRC_NAME"
if [ ! -d "$SRC_DIR" ]; then
    echo "extraindo $AZ_SRC_NAME"
    tar xJf "$SRC_TAR" -C "$OUT"
fi
[ -d "$SRC_DIR" ] || {
    echo "ERRO: o tarball não extraiu para $SRC_DIR" >&2; exit 1; }

# ── as opções do CMake, num lugar só (§12.49) ──────────────────────────────
#
# `-DENABLE_OPENGL=OFF` e `-DENABLE_VULKAN=OFF` não são preferência: a imagem
# não tem nenhum dos dois, e o fonte ainda pediria ES 3.2 (acima do panfrost).
# `-DENABLE_SOFTWARE_RENDERER=ON` é o que faz o core rodar sem contexto GL.
# `-DENABLE_LTO=OFF`: LTO no cross-link com 50 MB de código estoura memória e
# não traz ganho que pague.
# `-DCITRA_WARNINGS_AS_ERRORS=OFF` e `-DCITRA_USE_PRECOMPILED_HEADERS=OFF`:
# o primeiro porque o GCC 13 do Buildroot acusa avisos que o upstream não vê
# no GCC 12; o segundo porque header pré-compilado no cross com `-fno-gnu-unique`
# (que o próprio CMake passa para libretro) não é o caminho que o CI deles testa.
AZ_CMAKE_OPTS=(
    -DCMAKE_BUILD_TYPE=Release
    -DENABLE_LIBRETRO=ON
    -DENABLE_OPENGL=OFF
    -DENABLE_VULKAN=OFF
    -DENABLE_SOFTWARE_RENDERER=ON
    -DENABLE_LTO=OFF
    -DENABLE_TESTS=OFF
    -DCITRA_WARNINGS_AS_ERRORS=OFF
    -DCITRA_USE_PRECOMPILED_HEADERS=OFF
)
AZ_CMAKE_OPTS_STR="${AZ_CMAKE_OPTS[*]}"

# ── o CMake reaproveita cache de outro lugar: limpa antes ───────────────────
#
# Medido em 22/12/2026 (o mesmo defeito do PPSSPP em §12.99): um build-dir que
# nasceu no container tem `CMAKE_HOME_DIRECTORY=/repo/out/azahar/...`; rodar no
# host com outro caminho morre em "CMakeCache.txt directory ... is different".
criar_build_dir() {
    if [ -f "$AZ_BUILD/CMakeCache.txt" ]; then
        _src_no_cache="$(sed -n 's|^CMAKE_HOME_DIRECTORY:INTERNAL=\(.*\)$|\1|p' "$AZ_BUILD/CMakeCache.txt" | head -n 1)"
        if [ "$_src_no_cache" != "$1" ]; then
            echo "cache:     CMAKE_HOME_DIRECTORY era $_src_no_cache (não $1) — limpando $AZ_BUILD"
            rm -rf "$AZ_BUILD"
        fi
    fi
    mkdir -p "$AZ_BUILD"
}

# ── compilar ───────────────────────────────────────────────────────────────
if [ "$SO_CONFERIR" -eq 0 ]; then
    if [ "$LOCAL" -eq 0 ]; then
        command -v docker >/dev/null || {
            echo "ERRO: docker não encontrado. Sem ele, use --local (work do host)." >&2
            exit 1
        }
        # O caminho do fonte DENTRO do container: o repositório é montado em
        # /repo, então o cache de um build no host não serve aqui — a limpeza
        # fica do lado do container, com o mesmo caminho que ele usa.
        echo "container: $IMAGE (work em /cache/work, repositório em /repo)"
        docker run --rm --user "$(id -u):$(id -g)" \
            -v "$WORK_ROOT:/cache/work" \
            -v "$REPO_ROOT:/repo" \
            -e DEVICE="$DEVICE" -e AZ_SRC_NAME="$AZ_SRC_NAME" \
            -e AZ_CMAKE_OPTS_STR="$AZ_CMAKE_OPTS_STR" \
            -e AZ_BUILD_NAME="$(basename "$AZ_BUILD")" \
            "$IMAGE" bash -lc '
set -euo pipefail
W=/cache/work/$DEVICE/build
export PATH="$W/host/bin:$PATH"
test -x $W/host/bin/cmake || { echo "ERRO: cmake do Buildroot nao esta em $W/host/bin" >&2; exit 1; }
SRC="/repo/out/azahar/$AZ_SRC_NAME"
B="/repo/out/azahar/$AZ_BUILD_NAME"
[ -d "$SRC" ] || { echo "ERRO: fonte ausente em $SRC" >&2; exit 1; }
# mesmo gate de cache do caminho local, com o caminho do container
if [ -f "$B/CMakeCache.txt" ]; then
    _s=$(sed -n "s|^CMAKE_HOME_DIRECTORY:INTERNAL=\(.*\)$|\1|p" "$B/CMakeCache.txt" | head -n 1)
    [ "$_s" = "$SRC" ] || { echo "cache: CMAKE_HOME_DIRECTORY era $_s — limpando $B"; rm -rf "$B"; }
fi
mkdir -p "$B"
cmake -G Ninja -S "$SRC" -B "$B" \
  -DCMAKE_TOOLCHAIN_FILE=$W/share/buildroot/toolchainfile.cmake \
  $AZ_CMAKE_OPTS_STR \
  > /repo/out/azahar/cmake.log 2>&1 || { tail -40 /repo/out/azahar/cmake.log; exit 1; }
cmake --build "$B" --target azahar_libretro -j"$(nproc)" \
  > /repo/out/azahar/build.log 2>&1 || { tail -40 /repo/out/azahar/build.log; exit 1; }
echo "compilado"
'
    else
        echo "modo --local: usando o toolchain de $WORK (work construído no host)"
        [ -x "$WORK/build/host/bin/cmake" ] || {
            echo "ERRO: cmake do Buildroot ausente em $WORK/build/host/bin" >&2; exit 1; }
        criar_build_dir "$SRC_DIR"
        (
            export PATH="$WORK/build/host/bin:$PATH"
            cmake -G Ninja -S "$SRC_DIR" -B "$AZ_BUILD" \
                -DCMAKE_TOOLCHAIN_FILE="$WORK/build/host/share/buildroot/toolchainfile.cmake" \
                "${AZ_CMAKE_OPTS[@]}" \
                >"$OUT/cmake.log" 2>&1 || { tail -40 "$OUT/cmake.log"; exit 1; }
            cmake --build "$AZ_BUILD" --target azahar_libretro -j"$(nproc)" \
                >"$OUT/build.log" 2>&1 || { tail -40 "$OUT/build.log"; exit 1; }
        ) || exit 1
        echo "compilado"
    fi
fi

# ── o gate das opções: `-D` de variável que não existe é aceito calado ─────
#
# O CMake grava `UNINITIALIZED` e segue (§12.90). A pergunta é a consequência:
# o que pedimos virou opção de verdade no cache?
CACHE="$AZ_BUILD/CMakeCache.txt"
[ -f "$CACHE" ] || { echo "ERRO: $CACHE não existe — o configure não rodou" >&2; exit 1; }
exigir_bool() {
    _linha="$(grep -E "^$1:BOOL=" "$CACHE" | head -n 1 || true)"
    [ -n "$_linha" ] || {
        echo "ERRO: $1 não está no CMakeCache (o CMake aceita -D desconhecido calado)" >&2
        echo "      O nome mudou no upstream? Confira AZ_CMAKE_OPTS em scripts/azahar-build.sh" >&2
        exit 1; }
    _valor="${_linha#*:BOOL=}"
    [ "$_valor" = "$2" ] || {
        echo "ERRO: $1=$_valor no cache, esperado $2" >&2; exit 1; }
}
exigir_bool ENABLE_LIBRETRO ON
exigir_bool ENABLE_OPENGL OFF
exigir_bool ENABLE_VULKAN OFF
exigir_bool ENABLE_SOFTWARE_RENDERER ON
exigir_bool ENABLE_LTO OFF
exigir_bool ENABLE_TESTS OFF
echo "opções:    ENABLE_LIBRETRO=ON, OPENGL/VULKAN=OFF, SOFTWARE_RENDERER=ON no cache"

# ── achar e estabilizar o .so ─────────────────────────────────────────────
SO_ORIG="$AZ_BUILD/bin/Release/azahar_libretro.so"
[ -f "$SO_ORIG" ] || {
    echo "ERRO: $SO_ORIG não foi gerado" >&2
    echo "      O alvo do CMake mudou de nome/caminho? Veja $OUT/build.log" >&2
    exit 1
}
SO="$OUT/azahar_libretro.so"
H="$WORK/build/host"
STRIP="$H/bin/aarch64-buildroot-linux-gnu-strip"
[ -x "$STRIP" ] || STRIP="strip"
"$STRIP" -s "$SO_ORIG" -o "$SO"

# ── os gates perguntam pela CONSEQUÊNCIA no artefato ───────────────────────
#
# Nenhum lê o log: o ninja é incremental e um build retomado não recompila
# nada — o log não teria as flags e o gate reprovaria um artefato correto
# (§12.34). As provas saem do .so.
READELF="$H/bin/aarch64-buildroot-linux-gnu-readelf"
NM="$H/bin/aarch64-buildroot-linux-gnu-nm"
[ -x "$READELF" ] || READELF="readelf"
[ -x "$NM" ] || NM="nm"

# 1. o renderizador de SOFTWARE entrou? A string é de `sw_blitter.cpp`, que só
#    é compilado com ENABLE_SOFTWARE_RENDERER.
SW_MARCA="$(strings -n 8 "$SO" | grep -c -F "Scaling is only implemented on tiled input" || true)"
[ "${SW_MARCA:-0}" -ge 1 ] || {
    echo "ERRO: o binário não tem o blitter do renderizador de software." >&2
    echo "      Sem ele o 3DS não desenha — e com OPENGL/VULKAN=OFF não há outro" >&2
    echo "      caminho de vídeo neste aparelho. Veja AZ_CMAKE_OPTS." >&2
    exit 1; }

# 2. NENHUM símbolo GL/EGL/Vulkan/SDL/X11 indefinido: com os três renderizadores
#    de hardware desligados não pode sobrar backend de GPU no binário. Se
#    sobrar, o CMake ligou OpenGL/Vulkan por dependência e o core vai pedir
#    contexto de GPU que o aparelho não tem (ES 3.2 × panfrost 3.1).
# A contagem é feita num awk só: `... | grep -E | wc -l` com `set -o pipefail`
# morre em silêncio no caso BOM (zero casamentos = grep sai 1), que é o caso
# que este gate existe para confirmar — §12.53 e §12.59/2. O awk sai 0 sempre.
UND_HW="$("$NM" -D --undefined-only "$SO" 2>/dev/null \
    | awk '$1 == "U" && $2 ~ /^(gl|egl|vk|XDyn|X11|wl_|SDL_)[A-Za-z0-9_]*/ { n++ } END { print n + 0 }')"
[ "${UND_HW:-0}" -eq 0 ] || {
    echo "ERRO: o .so tem $UND_HW símbolo(s) indefinido(s) de GPU/janela (gl/egl/vk/SDL/X11)." >&2
    echo "      Este build tinha de ser só software: a imagem não tem GL 4.3 nem ES 3.2." >&2
    { "$NM" -D --undefined-only "$SO" 2>/dev/null \
        | awk '$1 == "U" && $2 ~ /^(gl|egl|vk|XDyn|X11|wl_|SDL_)[A-Za-z0-9_]*/ { print "        " $2 }' \
        | head -10 >&2; } || true
    exit 1; }

# 3. `citra_graphics_api` é a opção do core; tem de existir mesmo (é o que o
#    usuário vê no menu do RetroArch). O awk (e não `grep -q`) porque com
#    `set -o pipefail` o `grep -q` fecha o pipe ao achar e o `strings` morre
#    de SIGPIPE (141) — pipeline falha justamente no caso em que a string
#    EXISTE (§12.99: o mesmo defeito do `ppsspp-deps.sh`).
OPCOES_CORE="$(strings -n 8 "$SO" | awk '/citra_graphics_api/ { n++ } END { print n + 0 }')"
[ "${OPCOES_CORE:-0}" -ge 1 ] || {
    echo "ERRO: o core não registra citra_graphics_api — o build não é o do Azahar?" >&2
    exit 1; }

NEEDED="$("$READELF" -d "$SO" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p')"
echo "so:        azahar_libretro.so ($(wc -c <"$SO") bytes)"
echo "gate:      renderizador de software presente; zero símbolos GL/Vulkan/SDL"
echo "NEEDED:    $(echo "$NEEDED" | tr '\n' ' ')"

# 4. NEEDED: nada de GPU/desktop, e cada uma existe no target/.
for proibida in libGL.so libGLESv2.so libEGL.so libvulkan.so libSDL2 libX11 libwayland libgomp.so; do
    case "$NEEDED" in
        *"$proibida"*)
            echo "ERRO: o core linkou contra $proibida — este build tinha de ser só software." >&2
            exit 1 ;;
    esac
done
FALTA=""
for lib in $NEEDED; do
    [ "$lib" = "ld-linux-aarch64.so.1" ] && continue
    # um `ls` por diretório: `ls A B` devolve não-zero quando UM padrão não casa
    # e acusa todas as bibliotecas ausentes (§12.34).
    achou=0
    for d in "$TARGET/lib" "$TARGET/usr/lib"; do
        compgen -G "$d/$lib" >/dev/null 2>&1 && { achou=1; break; }
    done
    [ "$achou" -eq 1 ] || FALTA="$FALTA $lib"
done
if [ -n "$FALTA" ]; then
    echo "ERRO: biblioteca(s) ausente(s) no target/ de $DEVICE:$FALTA" >&2
    echo "      O core não abriria no aparelho." >&2
    exit 1
fi
echo "NEEDED:    todas presentes no target/"

# 5. ABI: ELF64 (byte 4 = 02) e e_machine no offset 18 (b7 00 = AARCH64).
MAGIC="$(dd if="$SO" bs=1 count=5 2>/dev/null | od -An -tx1 | tr -d ' \n')"
case "$MAGIC" in
    7f454c4602*) : ;;
    *) echo "ERRO: $SO não é ELF 64 bits (magic $MAGIC)" >&2; exit 1 ;;
esac
EMACH="$(dd if="$SO" bs=1 skip=18 count=2 2>/dev/null | od -An -tx1 | tr -d ' \n')"
[ "$EMACH" = "b700" ] || {
    echo "ERRO: e_machine=$EMACH, esperado b700 (AARCH64)" >&2; exit 1; }
echo "ABI:       ELF64 aarch64 (e_machine=b700)"

# ── ARMv8.0: sem instrução LSE/RCpc fora de IFUNC ─────────────────────────
# O toolchain do X55 (Cortex-A55, ARMv8.1) gera `casa`/`ldaddal`/`swpal`; o
# R35S (Cortex-A35, ARMv8.0) morre com SIGILL. O r1 tinha 17725 instruções
# dessas (medido em 29/12/2026) — o r2 sai do toolchain de ARMv8.0 e este gate
# reprova se alguma voltar. O binário é stripado, então as IFUNC do libgcc
# são reconhecidas pelo padrão de fallback (`cbz` do flag + `ret`, §12.114).
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$SO" --host "$WORK/build/host" --rotulo "$(basename "$SO")" || exit 1

# ── empacotar ─────────────────────────────────────────────────────────────
# Layout `retroarch/cores/` de propósito: `tar -C /user -xzf` põe o core onde o
# RetroArch procura (`libretro_directory=/user/retroarch/cores`).
PKG_DIR="$OUT/azahar-$PKG_REV"
rm -rf "$PKG_DIR"; mkdir -p "$PKG_DIR/retroarch/cores"
cp "$SO" "$PKG_DIR/retroarch/cores/azahar_libretro.so"
cat >"$PKG_DIR/LEIA-ME.txt" <<LEIAME
azahar_libretro.so — core Azahar (Nintendo 3DS) para o RetroArch do Giochi System

Por que este arquivo existe: o Azahar 2128.0-alpha1 NÃO tem binário Linux
aarch64 no release (só android-arm64, linux-x86_64, macos, windows, ios e
tvos), e o core do buildbot, citra, pede OpenGL de desktop 4.3 — que esta
imagem não tem (ela é GLES/EGL, panfrost).

O caminho GLES do próprio fonte também não serve: ele só existe no Android
(USING_GLES em src/citra_libretro/CMakeLists.txt:72-73) e, quando ligado, pede
RETRO_HW_CONTEXT_OPENGLES3 com versão 3.2 — o panfrost entrega 3.1.

Este core foi compilado do código-fonte com o renderizador de SOFTWARE
(-DENABLE_SOFTWARE_RENDERER=ON, -DENABLE_OPENGL=OFF, -DENABLE_VULKAN=OFF):
não há símbolo GL/Vulkan no binário, e o NEEDED é só libstdc++, libm, libmvec,
libgcc_s, libc e o loader — todas na imagem.

Consequência que precisa ser dita: a GPU não é usada. Jogos 3D ficam lentos
(não foi medido fps no aparelho); homebrew e jogos leves são o alvo.

Instalar (o pacote já traz retroarch/cores/, então extrair em /user basta):
  tar -C /user -xzf azahar-aarch64-$PKG_REV.tar.gz
ou:  giochi-retro --instalar-core /caminho/azahar-aarch64-$PKG_REV.tar.gz

Jogos: .3ds, .cia, .cci, .app e .3dsx em /user/games (veja giochi-3ds --jogos).
Os arquivos de sistema (nand/sdmc) ficam em
/user/retroarch/.config/retroarch/saves/Azahar/Azahar/ — o core cria o que falta;
a fonte de sistema (shared fonts) é substituída pela embutida (open source)
quando não há a original (medido: "Shared Font file missing. Loading open source
replacement from memory").

Licença: GPL-3.0 (ver LICENSE.txt do fonte). O fonte está em
https://github.com/azahar-emu/azahar/releases/tag/$AZ_TAG

O Azahar NÃO faz parte da imagem: é app de terceiros na partição de dados do
usuário (o mesmo desenho do RetroArch e do PPSSPP, §15).
LEIAME
( cd "$PKG_DIR/retroarch/cores" && sha256sum azahar_libretro.so > azahar_libretro.so.sha256 )

# O tar é DETERMINÍSTICO (ordem, dono, data fixa e `gzip -n`): sem isso cada
# execução muda o sha256 do pacote sem mudar o conteúdo, e o hash publicado
# deixa de casar com o arquivo.
TAR="$OUT/azahar-aarch64-$PKG_REV.tar.gz"
tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner \
    -cf - -C "$PKG_DIR" . | gzip -n >"$TAR"
( cd "$OUT" && sha256sum "$(basename "$TAR")" > "$(basename "$TAR").sha256" )

echo
echo "pacote:    $TAR ($(wc -c <"$TAR") bytes)"
echo "sha256:    $(awk '{print $1}' "$TAR.sha256")"
echo
echo "Para instalar no aparelho:"
echo "  scp $TAR root@10.55.0.2:/tmp/"
echo "  ssh root@10.55.0.2 'tar -C /user -xzf /tmp/$(basename "$TAR")'"
echo "  ssh root@10.55.0.2 'giochi-3ds --status'"
echo
echo "Para testar um jogo:"
echo "  ssh root@10.55.0.2 'giochi-3ds --jogos'"
echo "  ssh root@10.55.0.2 'giochi-3ds --rodar 1'"
