#!/usr/bin/env bash
# ============================================================
# parallel-n64-gles-build.sh — compila o core N64 com GLES3 para /user
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/parallel-n64-gles-build.sh powkiddy-x55          # compila
#   bash scripts/parallel-n64-gles-build.sh powkiddy-x55 --local  # sem container
#   bash scripts/parallel-n64-gles-build.sh powkiddy-x55 --so-conferir
# giochi-system:help:end
#
# ## Por que este script existe
#
# O core N64 do RetroArch **não funciona** nesta imagem, e o motivo foi medido
# no X55 em 05/12/2026 (`docs/retroarch.md` §10):
#
#   mupen64plus_next  ->  libGL.so.1: cannot open shared object file
#   parallel_n64      ->  SET_HW_RENDER: Dynamic request HW context failed
#
# O primeiro quer **GL de desktop** (GLideN64 sem GLES). O segundo falha por
# outro motivo: o binário do buildbot é compilado com `HAVE_OPENGL`, e o nosso
# RetroArch — que tem `HAVE_OPENGLES3` e `HAVE_OPENGL=0` — recusa o pedido em
# `runloop.c`:
#
#     case RETRO_HW_CONTEXT_OPENGL:
#     case RETRO_HW_CONTEXT_OPENGL_CORE:
#        RARCH_ERR("[HW] Requesting OpenGL context, but RetroArch "
#                  "is compiled against OpenGLES. Cannot use HW context.");
#        return false;
#
# ## Por que NÃO é um fork
#
# A primeira ideia foi "fazer um fork e adicionar GLES". Lido o fonte, **o
# suporte já existe** e é completo — o que faltava era a flag de build:
#
#   Makefile.common:36   "GLideN64 needs OpenGL 3.3 Core or OpenGL ES 3.x ...
#                         GLES3=1 selects the GLES 3.x path below and does
#                         satisfy GLideN64, so it is left enabled"
#   Makefile.common:752  ifeq ($(GLES3),1)
#                           GLFLAGS += -DHAVE_OPENGLES -DHAVE_OPENGLES3
#                           SOURCES_C += glsym/glsym_es3.c
#   glsm.c:3378          #ifdef HAVE_OPENGLES / HAVE_OPENGLES3
#                           hw_render.context_type = RETRO_HW_CONTEXT_OPENGLES3
#
# Ou seja: compilado com `GLES3=1`, o próprio core pede contexto **ES3** — que é
# exatamente o que o nosso RetroArch aceita. Um fork seria uma cópia a manter
# (dois repos, duas correções) para ganhar zero. É o §15 na letra: "não existe"
# e "existe desligado" dão o mesmo sintoma (§12.16, quinta vez).
#
# ## A combinação de flags, e por que ela é contraintuitiva
#
# `GLES3=1` **sozinho** não liga `GLES=1`, e `GLES=1` **sem** `GLES3=1`
# *desliga o GLideN64*:
#
#   Makefile.common:38   ifeq ($(GLES),1)
#   Makefile.common:39   ifneq ($(GLES3),1)
#   Makefile.common:40      HAVE_GLIDEN64 = 0
#
# Então os dois andam juntos. Sem `GLES=1` o `GL_LIB` não vira `-lGLESv2`
# (Makefile:936) e o link procura `-lGL`, que a imagem não tem — o defeito
# original de volta.
#
# ## `LD` do Buildroot não serve para o link final
#
# O Makefile linka com `$(LD)` (Makefile:1171), e o `environment-setup` do
# Buildroot exporta `LD=aarch64-buildroot-linux-gnu-ld` — o **linker puro**. Uma
# `.so` com `-lGLESv2 -lpthread -lm` precisa do driver `gcc` para achar a libc.
# Medido: com `LD` do environment-setup o link falha em `cannot find -lc`.
# Por isso `LD="$CC"`.
#
# ## O que este script NÃO faz
#
# Não põe nada na imagem: o core é **GPL-2.0-or-later** (como o PPSSPP), então
# ele é app de terceiros em `/user` (§15). O `tests/ppsspp.test.mjs` reprova
# qualquer `BR2_PACKAGE_*` que tente trazê-lo pela porta dos fundos.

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
OUT="$REPO_ROOT/out/n64"
IMAGE="${GIOCHI_BUILDER_IMAGE:-giochi-builder:2}"

# Fonte fixada em COMMIT, não em tag: o `master` do parallel-n64 é onde o
# suporte GLES3 é mantido, e uma tag antiga pode não tê-lo. O sha256 prende o
# conteúdo — a lição do `buildroot.sha256` (§9).
PN_COMMIT="${GIOCHI_PN64_COMMIT:-02053d9de45510dbe40fd2afc27db835daae963e}"
PN_URL="https://github.com/libretro/parallel-n64/archive/${PN_COMMIT}.tar.gz"
PN_SOURCE_SHA256="${GIOCHI_PN64_SHA256:-7729f884c7bd2b92f0fd116c49d9a5f2e1d52c8248b0cbd7702c0247780aec1d}"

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
SRC_TAR="$OUT/parallel-n64-${PN_COMMIT}.tar.gz"

if [ ! -f "$SRC_TAR" ]; then
    echo "baixando $PN_URL"
    curl -fsSL --retry 3 -o "$SRC_TAR.part" "$PN_URL" || {
        echo "ERRO: falhou o download de $PN_URL" >&2; exit 1; }
    mv "$SRC_TAR.part" "$SRC_TAR"
fi

SHA="$(sha256sum "$SRC_TAR" | awk '{print $1}')"
if [ "$SHA" != "$PN_SOURCE_SHA256" ]; then
    echo "ERRO: sha256 do fonte não confere" >&2
    echo "  esperado: $PN_SOURCE_SHA256" >&2
    echo "  obtido:   $SHA" >&2
    echo "  Se o commit foi trocado de propósito, atualize PN_SOURCE_SHA256." >&2
    exit 1
fi
echo "fonte:     $SRC_TAR (sha256 OK)"

SRC_DIR="$OUT/parallel-n64-$PN_COMMIT"
if [ ! -d "$SRC_DIR" ]; then
    tar xzf "$SRC_TAR" -C "$OUT"
    # o tarball do GitHub extrai para `parallel-n64-<sha>/`
    [ -d "$SRC_DIR" ] || {
        echo "ERRO: o tarball não extraiu para $SRC_DIR" >&2
        echo "      (o layout do GitHub mudou? veja o conteúdo de $OUT)" >&2
        exit 1; }
fi

# ── a árvore de objetos carrega caminho ABSOLUTO ───────────────────────────
#
# O `.o` do Makefile não guarda caminho, mas o `config.mk` guarda o prefixo do
# toolchain e os `.d` guardam headers absolutos do sysroot. Um build feito no
# container (`/cache/work/...`) e retomado com `--local` morre citando um header
# de outro layout — a mesma armadilha do `retroarch-build.sh` e do
# o script do PPSSPP (§12.47). Aqui a árvore é limpa quando o prefixo muda.
if [ "$LOCAL" -eq 0 ]; then _esperado="/cache/work/$DEVICE"; else _esperado="$WORK"; fi
if [ -f "$SRC_DIR/config.mk" ]; then
    _cache_root="$(sed -n 's|^CROSS_COMPILE[[:space:]]*=[[:space:]]*\(.*\)/host/bin/.*|\1|p' \
        "$SRC_DIR/config.mk" | head -n 1)"
    if [ -n "$_cache_root" ] && [ "$_cache_root" != "$_esperado" ]; then
        echo "build:     árvore configurada para '$_cache_root', não '$_esperado' — limpando"
        rm -f "$SRC_DIR"/*.o "$SRC_DIR"/*.d "$SRC_DIR"/config.mk "$SRC_DIR"/config.log 2>/dev/null || true
        find "$SRC_DIR" -name '*.o' -delete 2>/dev/null || true
    fi
fi

# As flags do `make`, num lugar só (§12.49). Todas lidas do Makefile, com a
# linha de onde saíram — o `make` **não reclama de variável inexistente**, ele
# só não faz nada com ela, e aí o build fica verde com o defeito dentro (§12.1
# na forma de argumento, o mesmo caso do `-DENABLE_EGL` do PPSSPP).
PN_MAKE_VARS=(
    "platform=unix"      # Makefile:153 — o caminho genérico que tem `-shared`
    "ARCH=aarch64"       # Makefile:103 — liga WITH_DYNAREC=aarch64
    "GLES=1"             # Makefile:936 — GL_LIB=-lGLESv2, e mantém o GLideN64
    "GLES3=1"            # Makefile.common:752 — HAVE_OPENGLES3 + glsym_es3.c
    "HAVE_OPENGL=1"      # Makefile.common:751 — sem isto o bloco GL inteiro sai
    "HAVE_OPENGLES=1"    # idem (o Makefile.common usa o par)
    "HAVE_THR_AL=1"      # Makefile:163 — threading do áudio (padrão do unix)
    "HAVE_PARALLEL_RSP=0"  # sem o RSP do paraLLEl: é o que o buildbot usa
    "WITH_CRC=brumme"    # padrão; o cálculo de CRC do N64
)

# ── as duas correções que o caminho GLES3 precisa, e o desktop não ────────
#
# As duas são **defeito do upstream no caminho GLES3**, não nossa configuração:
#
# 1. `-I.../mupen64plus-video-gliden64/src/inc`
#    `GLFunctions.h:24` faz `#include <GL/glcorearb.h>`. O arquivo existe em
#    `src/inc/GL/glcorearb.h`, mas a regra de compilação (Makefile:1227) só
#    passa `-I.../src`. No caminho desktop isso nunca doeu porque glcorearb.h
#    vem do sistema; no GLES3 ele vem do pacote, e o include não resolve:
#        fatal error: GL/glcorearb.h: Arquivo ou diretório inexistente
#
# 2. `-include stddef.h`
#    `GLFunctions.h:61` faz `#include <GL/glext.h>`, e o `glext.h` do pacote
#    declara `typedef ptrdiff_t GLsizeiptrARB;`. Com `HAVE_OPENGLES3` o
#    `#include <GL/gl.h>` do sistema é **pulado** (comentário no próprio
#    arquivo: "Desktop <GL/gl.h> must stay out"), e era ele que trazia
#    `stddef.h`. Resultado:
#        error: unknown type name 'ptrdiff_t'
#
# Passar por `CPPFLAGS` é seguro porque o Makefile só mexe nessa variável no
# bloco **Apple/macOS** (Makefile:366/376/386) — no `platform=unix` de Linux ela
# chega intacta na linha de compilação. E é `CPPFLAGS`, não `CFLAGS`: variável
# vinda da linha de comando **anula** todo `CFLAGS +=` do Makefile, o que
# perderia `-DHAVE_OPENGLES3` e o build sairia "verde" pedindo contexto de
# desktop (o defeito original, de volta e silencioso).
PN_CPPFLAGS="-Imupen64plus-video-gliden64/src/inc -include stddef.h"

# ── compilar ───────────────────────────────────────────────────────────────
conferir_fonte() {
    # O gate que pergunta pela CONSEQUÊNCIA: a árvore tem o caminho GLES3?
    # Um commit em que ele sumisse compilaria "normal" e voltaria a pedir
    # contexto de desktop — o defeito original, com build verde.
    for f in "Makefile.common:GLES3" "libretro/glsm/glsm.c:HAVE_OPENGLES3" \
             "libretro/glsym/glsym_es3.c:rglgen"; do
        _arq="${f%%:*}"; _marca="${f##*:}"
        [ -f "$SRC_DIR/$_arq" ] || { echo "ERRO: falta $_arq no fonte" >&2; return 1; }
        grep -q "$_marca" "$SRC_DIR/$_arq" || {
            echo "ERRO: $_arq não contém '$_marca' — este commit não tem o caminho GLES3" >&2
            return 1; }
    done
    return 0
}
conferir_fonte || exit 1
echo "fonte:     caminho GLES3 presente (Makefile.common, glsm.c, glsym_es3.c)"

if [ "$SO_CONFERIR" -eq 0 ]; then
    if [ "$LOCAL" -eq 0 ]; then
        command -v docker >/dev/null || {
            echo "ERRO: docker não encontrado. Sem ele, use --local (work do host)." >&2
            exit 1
        }
        echo "container: $IMAGE (work em /cache/work, repositório em /repo)"
        # O heredoc é aspas simples: o que precisa chegar lá dentro vai por `-e`.
        docker run --rm --user "$(id -u):$(id -g)" \
            -v "$WORK_ROOT:/cache/work" \
            -v "$REPO_ROOT:/repo" \
            -e DEVICE="$DEVICE" \
            -e PN_COMMIT="$PN_COMMIT" \
            -e PN_MAKE_VARS="${PN_MAKE_VARS[*]}" \
            -e PN_CPPFLAGS="$PN_CPPFLAGS" \
            "$IMAGE" bash -lc '
set -euo pipefail
W=/cache/work/$DEVICE/build
H=$W/host
test -x $H/bin/aarch64-buildroot-linux-gnu-gcc || {
    echo "ERRO: toolchain nao esta em $H/bin" >&2; exit 1; }
cd /repo/out/n64
[ -d "parallel-n64-$PN_COMMIT" ] || tar xzf "parallel-n64-$PN_COMMIT.tar.gz"
cd "parallel-n64-$PN_COMMIT"
. "$H/environment-setup"
# O LINKER: o Makefile usa $(LD) para linkar a .so, e o environment-setup aponta
# `LD` para o linker PURO — que nao acha a libc. O driver gcc faz o trabalho.
make -j"$(nproc)" CC="$CC" CXX="$CXX" AR="$AR" LD="$CC" \
  $PN_MAKE_VARS CPPFLAGS="$PN_CPPFLAGS" \
  > /repo/out/n64/build.log 2>&1 || { tail -40 /repo/out/n64/build.log; exit 1; }
echo "compilado"
'
    else
        echo "modo --local: usando o toolchain de $WORK (work construído no host)"
        H="$WORK/build/host"
        [ -x "$H/bin/aarch64-buildroot-linux-gnu-gcc" ] || {
            echo "ERRO: toolchain do Buildroot ausente em $H/bin" >&2; exit 1; }
        (
            cd "$SRC_DIR"
            # shellcheck disable=SC1091
            . "$H/environment-setup"
            make -j"$(nproc)" \
                CC="$CC" CXX="$CXX" AR="$AR" LD="$CC" \
                "${PN_MAKE_VARS[@]}" "CPPFLAGS=$PN_CPPFLAGS" \
                >"$OUT/build.log" 2>&1 \
                || { tail -40 "$OUT/build.log"; exit 1; }
        ) || exit 1
        echo "compilado"
    fi
fi

SO="$SRC_DIR/parallel_n64_libretro.so"
[ -f "$SO" ] || { echo "ERRO: $SO não foi gerado" >&2; exit 1; }

# ── os gates, e todos perguntam pela CONSEQUÊNCIA ─────────────────────────
#
# Nenhum deles lê o log: o `make` é incremental, e um build retomado não
# recompila nada — o log não teria a flag e o gate reprovaria um artefato
# correto (§12.34). As provas são do objeto e do binário.
READELF="$WORK/build/host/bin/aarch64-buildroot-linux-gnu-readelf"
[ -x "$READELF" ] || READELF="readelf"

# 1. o wrapper GLES3 existe? É ele que faz o `glsm` pedir contexto ES3 em vez de
#    desktop — sem este objeto o core volta a pedir GL e o RetroArch recusa.
[ -f "$SRC_DIR/libretro/glsym/glsym_es3.o" ] || {
    echo "ERRO: glsym_es3.o não foi compilado — o caminho GLES3 não entrou." >&2
    echo "      Sem ele o core pede contexto de desktop e o RetroArch recusa" >&2
    echo "      (runloop.c: 'Requesting OpenGL context, but RetroArch is" >&2
    echo "      compiled against OpenGLES')." >&2
    exit 1; }

# 2. o GLideN64 entrou? Ele é o ÚNICO plugin de vídeo que funciona no modo
#    GLES3, e o Makefile.common:38-41 o **desliga** quando GLES=1 vem sem
#    GLES3=1. Ou seja: procurar o símbolo é procurar a flag certa, pelo
#    resultado dela. Sem GLideN64 o core não desenha N64 nenhum.
GLIDE="$("$READELF" -sW "$SO" 2>/dev/null | grep -ci gliden64 || true)"
[ "${GLIDE:-0}" -ge 10 ] || {
    echo "ERRO: o GLideN64 não está no binário ($GLIDE símbolos)." >&2
    echo "      A causa medida: \`GLES=1\` sem \`GLES3=1\` desliga o GLideN64" >&2
    echo "      (Makefile.common:38-41) — o core compilaria e não desenharia." >&2
    exit 1; }

# 3. o binário LINKOU contra GLES, e não contra GL? É a diferença que decide se
#    ele abre no aparelho: a imagem tem libGLESv2/libEGL e NÃO tem libGL.
NEEDED="$("$READELF" -d "$SO" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p')"
echo "so:        $(basename "$SO") ($(wc -c <"$SO") bytes)"
echo "gate:      glsym_es3.o + GLideN64 ($GLIDE símbolos) no artefato"
echo "NEEDED:    $(echo "$NEEDED" | tr '\n' ' ')"

case "$NEEDED" in
    *libGL.so*) echo "ERRO: o core linkou contra libGL (desktop) — a imagem não tem." >&2
                echo "      Falta GLES=1 GLES3=1 na linha do make." >&2; exit 1 ;;
esac
case "$NEEDED" in
    *libGLESv2.so*) : ;;
    *) echo "ERRO: o core NÃO depende de libGLESv2 — o caminho GLES não entrou." >&2
       exit 1 ;;
esac

# ── cada NEEDED tem de existir no target/ ─────────────────────────────────
#
# Um `.so` com dependência ausente "compila, empacota e não abre" — o sintoma é
# `cannot open shared object file` no aparelho, que não diz qual build o gerou.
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

# ── ABI: aarch64, e a leitura certa ───────────────────────────────────────
#
# O byte 4 é `EI_CLASS` (02 = 64 bits) e o `e_machine` fica no offset **18**
# (b7 00 = AARCH64). A primeira versão do instalador exigia a sequência
# `7f 45 4c 46 b7` e recusou o binário CERTO: o `b7` não está no byte 4.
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
# O toolchain do X55 (Cortex-A55, ARMv8.1) gera `ldapr`/`swpal`; o R35S
# (Cortex-A35, ARMv8.0) morre com SIGILL. O r1 tinha 117 instruções dessas
# (medido em 29/12/2026) — o r2 sai do toolchain de ARMv8.0 e este gate
# reprova se alguma voltar (§12.114).
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$SO" --host "$WORK/build/host" --rotulo "$(basename "$SO")" || exit 1

# ── empacotar ─────────────────────────────────────────────────────────────
# O layout é `retroarch/cores/…` de propósito: extraído em `/user`, o core cai
# onde o RetroArch procura (`libretro_directory=/user/retroarch/cores`), sem uma
# instrução de `mv` que alguém possa errar. Não é o `giochi-retro --instalar`
# (aquele espera o runtime inteiro e confere `$RA_BIN`); é `tar -C /user`.
PKG_DIR="$OUT/parallel-n64-gles"
rm -rf "$PKG_DIR"; mkdir -p "$PKG_DIR/retroarch/cores"
cp "$SO" "$PKG_DIR/retroarch/cores/parallel_n64_gles_libretro.so"
cat >"$PKG_DIR/LEIA-ME.txt" <<'LEIAME'
parallel_n64_gles_libretro.so — core N64 para o RetroArch do Giochi System

Por que este arquivo existe: o core N64 do buildbot é compilado com
HAVE_OPENGL (GL de desktop). Esta imagem só tem GLES/EGL (panfrost), então o
RetroArch recusa o pedido de contexto com
"the video driver refused both OpenGL and Vulkan".

Este é o mesmo source (libretro/parallel-n64), compilado com GLES=1 GLES3=1:
o core pede contexto OpenGLES3, que é o que o RetroArch aceita, e o GLideN64
— o único plugin de vídeo que compila nesse modo — desenha pelo panfrost.

Instalar (o pacote já traz retroarch/cores/, então extrair em /user basta):
  tar -C /user -xzf parallel-n64-gles-aarch64-r2.tar.gz
ou copiar o .so para /user/retroarch/cores/.

Não use `giochi-retro --instalar` para isto: aquele caminho é do runtime
inteiro (confere o binário do RetroArch), não de um core avulso.
LEIAME
( cd "$PKG_DIR/retroarch/cores" && sha256sum parallel_n64_gles_libretro.so > parallel_n64_gles_libretro.so.sha256 )

# r2 (30/12/2026): o r1 foi construido com o toolchain do X55 (Cortex-A55,
# ARMv8.1) e no R35S (Cortex-A35, ARMv8.0) morre com SIGILL nas instrucoes
# LSE/RCpc (medido em 29/12/2026). O r2 usa o toolchain de ARMv8.0 (r35s),
# base comum que roda nos dois SoCs; o conteudo mudou (§12.89).
PKG_REV="${GIOCHI_N64_PKG_REV:-r2}"
TAR="$OUT/parallel-n64-gles-aarch64-$PKG_REV.tar.gz"
tar czf "$TAR" -C "$PKG_DIR" .
( cd "$OUT" && sha256sum "$(basename "$TAR")" > "$(basename "$TAR").sha256" )

echo
echo "pacote:    $TAR ($(wc -c <"$TAR") bytes)"
echo "sha256:    $(awk '{print $1}' "$TAR.sha256")"
echo
echo "Para instalar no aparelho:"
echo "  scp $TAR root@10.55.0.2:/tmp/"
echo "  ssh root@10.55.0.2 'tar -C /user -xzf /tmp/$(basename "$TAR")'"
echo
echo "  (o pacote traz retroarch/cores/ — extrair em /user põe o core onde o"
echo "   RetroArch procura; não use --instalar, que é para o runtime inteiro)"
echo
echo "Para testar um jogo:"
echo "  ssh root@10.55.0.2 'giochi-retro --rodar /user/retroarch/cores/parallel_n64_gles_libretro.so /user/games/<rom>.z64'"
