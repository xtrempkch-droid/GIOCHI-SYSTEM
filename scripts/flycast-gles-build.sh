#!/usr/bin/env bash
# ============================================================
# flycast-gles-build.sh — compila o core Flycast (Dreamcast) com GLES3 para /user
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/flycast-gles-build.sh powkiddy-x55          # compila
#   bash scripts/flycast-gles-build.sh powkiddy-x55 --local  # sem container
#   bash scripts/flycast-gles-build.sh powkiddy-x55 --so-conferir
# giochi-system:help:end
#
# ## Por que este script existe
#
# O core `flycast` do buildbot do libretro **não abre** nesta imagem, e foram
# medidos os dois motivos no X55 em 22/12/2026, com o RetroArch 1.22.2 r4:
#
#   $ flycast_libretro.so (buildbot, 37,5 MB)
#   NEEDED: libgomp.so.1, libstdc++.so.6, libm.so.6, libgcc_s.so.1, libc.so.6
#   error while loading shared libraries: libgomp.so.1: cannot open shared object file
#
#   (com um libgomp emprestado, o core carrega e pede contexto de DESKTOP)
#   [HW] Requesting OpenGL context, but RetroArch is compiled against OpenGLES.
#   [Core] Failed to load content.
#
# O buildbot compila o Flycast com `HAVE_OPENGL` (GL de desktop), e a nossa
# imagem só tem GLES/EGL (panfrost, §15). A conclusão natural seria "forkar o
# core"; não é: o fonte do libretro/parallel-dc (ex-`libretro/flycast`) já tem
# o caminho GLES3, e o `platform=arm64` até liga `FORCE_GLES = 1` — só que
# `FORCE_GLES` vira `GLES=1` e o Makefile só passa
# `-DHAVE_OPENGLES -DHAVE_OPENGLES2` (Makefile:1174-1175).
#
#   core/deps/glsm/glsm.c:2944   hw_render.context_type = RETRO_HW_CONTEXT_OPENGLES3
#                                (só quando HAVE_OPENGLES3 está definido; senão ES2)
#   Makefile:1174-1175           ifeq ($(GLES),1)
#                                  CORE_DEFINES += -DHAVE_OPENGLES -DHAVE_OPENGLES2
#
# Sem `-DHAVE_OPENGLES3` o `glsm` pede contexto **ES2**, e o renderizador perde
# o caminho ES3 (UBO de profundidade, etc.). O patch
# `patches/flycast/0001-gles3-no-arm64.patch` acrescenta a flag no bloco
# `platform=arm64`.
#
# ## O que mudou no build, medido contra o tarball pristino
#
#   make platform=arm64 ARCH=aarch64 CC=... AS=... AR=... HAVE_VULKAN=0 HAVE_LTCG=0
#
# `AS="$(CC)"`: o Makefile faz `CC_AS := ${AS}` (linha 44) e `CC_AS ?= as`; sem
# `AS` explícito ele chama o `as` do PATH do host (x86_64) e morre em
#   as: opção inválida -- "T"
# O driver gcc aceita o modo em que o Makefile usa o `ASFLAGS`.
# `HAVE_LTCG=0` já vem do bloco `arm64`; `HAVE_VULKAN=0` idem — vão explícitos
# para o gate/procedência não dependerem de default.
#
# O resultado: `NEEDED` só com `libGLESv2.so.2, libm.so.6, libc.so.6,
# ld-linux-aarch64.so.1` — **sem libgomp e sem libGL**. O buildbot pede libgomp
# porque usa `#pragma omp` em `tools/rend/tile_geo.c`, que não entra no core.
#
# ## Medido no host (qemu-aarch64-static, RetroArch r5, Crazy Taxi 2 GDI)
#
#   [Environ] SET_HW_RENDER, context type: gl.
#   [HW] Requesting OpenGLES3 context.
#   [libretro WARN] Did not load bios, using reios
#   [Core] Geometry: 640x480, Aspect: 1.333, FPS: 59.83
#
# (com o buildbot, o mesmo jogo parava em "Requesting OpenGL context, but
# RetroArch is compiled against OpenGLES".)
#
# ## O que este script NÃO faz
#
# Não põe nada na imagem: o Flycast é **GPL-2.0** (o repo `libretro/parallel-dc`
# declara GPL-2.0), então ele é app de terceiros em `/user` (§15). O
# `tests/ppsspp.test.mjs`/`tests/flycast-gles.test.mjs` reprovam qualquer
# `BR2_PACKAGE_*` que tente trazê-lo pela porta dos fundos.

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
OUT="$REPO_ROOT/out/flycast"
IMAGE="${GIOCHI_BUILDER_IMAGE:-giochi-builder:2}"

# Fonte fixada em COMMIT, não em tag: o caminho GLES3 vive no master, e o
# sha256 prende o conteúdo (a lição do `buildroot.sha256`, §9).
#
# O repositório foi renomeado de `libretro/flycast` para `libretro/parallel-dc`
# (medido em 22/12/2026: o GitHub responde 301 e o tarball extrai para
# `parallel-dc-<commit>/`); a URL antiga redireciona, e usamos a atual para o
# nome do diretório ser determinístico.
FC_COMMIT="${GIOCHI_FC_COMMIT:-af8f31fbb6a55af579447054630ffd94af854cb5}"
FC_URL="https://github.com/libretro/parallel-dc/archive/${FC_COMMIT}.tar.gz"
FC_SOURCE_SHA256="${GIOCHI_FC_SHA256:-b0dfc2e434c0a887ae5fd74d197e9683a6b9b4e070f032c309df5a91d6707694}"
# O diretório é o primeiro componente do tarball (`parallel-dc-<sha>/`). O nome
# do repo mudou uma vez; derivar do tarball evita um segundo lugar para mentir.
FC_SRC_NAME="parallel-dc-$FC_COMMIT"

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
SRC_TAR="$OUT/parallel-dc-${FC_COMMIT}.tar.gz"

if [ ! -f "$SRC_TAR" ]; then
    echo "baixando $FC_URL"
    curl -fsSL --retry 3 -o "$SRC_TAR.part" "$FC_URL" || {
        echo "ERRO: falhou o download de $FC_URL" >&2; exit 1; }
    mv "$SRC_TAR.part" "$SRC_TAR"
fi

SHA="$(sha256sum "$SRC_TAR" | awk '{print $1}')"
if [ "$SHA" != "$FC_SOURCE_SHA256" ]; then
    echo "ERRO: sha256 do fonte não confere" >&2
    echo "  esperado: $FC_SOURCE_SHA256" >&2
    echo "  obtido:   $SHA" >&2
    echo "  Se o commit foi trocado de propósito, atualize FC_SOURCE_SHA256." >&2
    exit 1
fi
echo "fonte:     $SRC_TAR (sha256 OK)"

# ── sempre do tarball pristino ─────────────────────────────────────────────
#
# A árvore é re-extraída a cada build porque o patch mexe no **Makefile**, e o
# `make` não recompila os `.o` já existentes quando uma flag muda: um build
# anterior (sem `-DHAVE_OPENGLES3`) deixaria objetos ES2 no meio de um build
# ES3 — verde, empacotado, e o core pedindo o contexto errado. Extrair 9 MB
# custa segundos e elimina a classe inteira (§12.11).
#
# Com `--so-conferir` a árvore já compilada fica como está: o objetivo é só
# rodar os gates sobre o `.so` que está lá.
SRC_DIR="$OUT/$FC_SRC_NAME"
if [ "$SO_CONFERIR" -eq 1 ] && [ -d "$SRC_DIR" ]; then
    echo "so-conferir: usando a árvore existente em $SRC_DIR"
else
    rm -rf "$SRC_DIR"
    tar xzf "$SRC_TAR" -C "$OUT"
    [ -d "$SRC_DIR" ] || {
        echo "ERRO: o tarball não extraiu para $SRC_DIR" >&2
        echo "      (o layout do GitHub mudou? veja o conteúdo de $OUT)" >&2
        exit 1
    }

    # ── o patch do caminho GLES3 ───────────────────────────────────────────
    #
    # `patches/flycast/*.patch`, em ordem. O patch é a fonte da verdade da
    # mudança; o script só o aplica e confere que ela entrou.
    for p in "$REPO_ROOT"/patches/flycast/*.patch; do
        [ -f "$p" ] || continue
        if ! patch -d "$SRC_DIR" -p1 --batch --forward <"$p" >/dev/null 2>&1; then
            echo "ERRO: o patch $(basename "$p") não aplica — o upstream mudou o Makefile?" >&2
            patch -d "$SRC_DIR" -p1 --batch --forward --dry-run <"$p" 2>&1 | head -20 >&2 || true
            exit 1
        fi
        echo "patch:     $(basename "$p")"
    done

    # O gate pergunta pela CONSEQUÊNCIA no fonte: a flag está no Makefile que o
    # make vai ler? Sem ela o build compila "normal" e o core volta a pedir ES2.
    grep -q 'CORE_DEFINES += -DHAVE_OPENGLES3' "$SRC_DIR/Makefile" || {
        echo "ERRO: o Makefile não tem -DHAVE_OPENGLES3 — o caminho GLES3 não entrou." >&2
        echo "      Sem ele o glsm pede RETRO_HW_CONTEXT_OPENGLES2 (glsm.c:2944) e o" >&2
        echo "      renderizador perde o ES3." >&2
        exit 1
    }
    echo "fonte:     caminho GLES3 presente (Makefile com -DHAVE_OPENGLES3)"
fi

# As flags do `make`, num lugar só (§12.49). O alvo é `platform=arm64` — é o
# bloco que liga `FORCE_GLES=1` (→ `GLES=1` → `-lGLESv2`) e `WITH_DYNAREC=arm64`.
FC_MAKE_VARS=(
    "platform=arm64"     # Makefile:413 — bloco arm64 (Switch lakka), FORCE_GLES=1
    "ARCH=aarch64"       # o nome do ARCH que o bloco espera
    "HAVE_VULKAN=0"      # a imagem não tem Vulkan (§12.103); explícito para o gate
    "HAVE_LTCG=0"        # idem (já é o default do arm64); sem LTO no cross
)

conferir_fonte() {
    # O gate que pergunta pela CONSEQUÊNCIA: o `glsm` sabe pedir ES3?
    # `glsm.c` usa `#if defined(HAVE_OPENGLES3)` e o Makefile só define ES2 no
    # modo GLES; sem o patch o build compila e o core pede o contexto errado.
    for f in "core/deps/glsm/glsm.c:HAVE_OPENGLES3" \
             "core/deps/glsm/glsm.c:RETRO_HW_CONTEXT_OPENGLES3" \
             "Makefile:FORCE_GLES = 1"; do
        _arq="${f%%:*}"; _marca="${f##*:}"
        [ -f "$SRC_DIR/$_arq" ] || { echo "ERRO: falta $_arq no fonte" >&2; return 1; }
        grep -q "$_marca" "$SRC_DIR/$_arq" || {
            echo "ERRO: $_arq não contém '$_marca' — este commit não tem o caminho GLES3" >&2
            return 1; }
    done
    return 0
}
conferir_fonte || exit 1
echo "fonte:     glsm.c tem o pedido de contexto ES3"

# ── compilar ───────────────────────────────────────────────────────────────
if [ "$SO_CONFERIR" -eq 0 ]; then
    if [ "$LOCAL" -eq 0 ]; then
        command -v docker >/dev/null || {
            echo "ERRO: docker não encontrado. Sem ele, use --local (work do host)." >&2
            exit 1
        }
        echo "container: $IMAGE (work em /cache/work, repositório em /repo)"
        docker run --rm --user "$(id -u):$(id -g)" \
            -v "$WORK_ROOT:/cache/work" \
            -v "$REPO_ROOT:/repo" \
            -e DEVICE="$DEVICE" \
            -e FC_SRC_NAME="$FC_SRC_NAME" \
            -e FC_MAKE_VARS="${FC_MAKE_VARS[*]}" \
            "$IMAGE" bash -lc '
set -euo pipefail
H=/cache/work/$DEVICE/build/host
test -x $H/bin/aarch64-buildroot-linux-gnu-gcc || {
    echo "ERRO: toolchain nao esta em $H/bin" >&2; exit 1; }
cd "/repo/out/flycast/$FC_SRC_NAME"
export PATH="$H/bin:$PATH"
# Sem `environment-setup` de propósito: ele exporta `LD` (linker puro), e o
# Makefile do Flycast linka com `$(CC)`; além disso o CFLAGS dele (O2, sysroot)
# entraria antes dos `+=` do Makefile. O caminho testado é o explícito:
#   CC/AS/AR/STRIP do toolchain, e o resto decidido pelo Makefile.
make -j"$(nproc)" CC=aarch64-buildroot-linux-gnu-gcc \
  AS=aarch64-buildroot-linux-gnu-gcc \
  AR=aarch64-buildroot-linux-gnu-ar \
  STRIP=aarch64-buildroot-linux-gnu-strip \
  $FC_MAKE_VARS > /repo/out/flycast/build.log 2>&1 || {
    tail -40 /repo/out/flycast/build.log; exit 1; }
echo "compilado"
'
    else
        echo "modo --local: usando o toolchain de $WORK (work construído no host)"
        H="$WORK/build/host"
        [ -x "$H/bin/aarch64-buildroot-linux-gnu-gcc" ] || {
            echo "ERRO: toolchain do Buildroot ausente em $H/bin" >&2; exit 1; }
        (
            cd "$SRC_DIR"
            export PATH="$H/bin:$PATH"
            make -j"$(nproc)" \
                CC=aarch64-buildroot-linux-gnu-gcc \
                AS=aarch64-buildroot-linux-gnu-gcc \
                AR=aarch64-buildroot-linux-gnu-ar \
                STRIP=aarch64-buildroot-linux-gnu-strip \
                "${FC_MAKE_VARS[@]}" \
                >"$OUT/build.log" 2>&1 \
                || { tail -40 "$OUT/build.log"; exit 1; }
        ) || exit 1
        echo "compilado"
    fi
fi

SO="$SRC_DIR/parallel_dc_libretro.so"
[ -f "$SO" ] || { echo "ERRO: $SO não foi gerado" >&2; exit 1; }

# ── os gates, e todos perguntam pela CONSEQUÊNCIA ─────────────────────────
#
# Nenhum deles lê o log: o `make` é incremental, e um build retomado não
# recompila nada — o log não teria a flag e o gate reprovaria um artefato
# correto (§12.34). As provas são do objeto e do binário.
H="$WORK/build/host"
READELF="$H/bin/aarch64-buildroot-linux-gnu-readelf"
NM="$H/bin/aarch64-buildroot-linux-gnu-nm"
[ -x "$READELF" ] || READELF="readelf"
[ -x "$NM" ] || NM="nm"

# 1. o caminho ES3 do `glsm` foi compilado? No build ES2, `rglUniformBlockBinding`
#    é resolvido por ponteiro e o binário NÃO tem o símbolo dinâmico
#    `glUniformBlockBinding`; no build ES3, com `glsym_es3.h`, o glsm chama os
#    três do core ES3 direto (medido: ES2 = 0, ES3 = 3).
UND_ES3="$("$NM" -D --undefined-only "$SO" 2>/dev/null \
    | grep -E 'glUniformBlockBinding|glGetActiveUniformBlockiv|glGetUniformBlockIndex' \
    | wc -l | tr -d ' ')"
[ "${UND_ES3:-0}" -ge 3 ] || {
    echo "ERRO: o binário não tem os 3 símbolos ES3 do glsm ($UND_ES3 de 3)." >&2
    echo "      A causa medida: sem -DHAVE_OPENGLES3 o Makefile compila ES2" >&2
    echo "      (Makefile:1174-1175) e o core pede RETRO_HW_CONTEXT_OPENGLES2." >&2
    echo "      Confira o patch em patches/flycast/ e o grep do Makefile acima." >&2
    exit 1; }

# 2. o binário LINKOU contra GLES, e não contra GL? É a diferença que decide se
#    ele abre no aparelho: a imagem tem libGLESv2/libEGL e NÃO tem libGL.
NEEDED="$("$READELF" -d "$SO" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p')"
echo "so:        $(basename "$SO") ($(wc -c <"$SO") bytes)"
echo "gate:      glsm ES3 ($UND_ES3 símbolos dinâmicos) + patch arm64"
echo "NEEDED:    $(echo "$NEEDED" | tr '\n' ' ')"

case "$NEEDED" in
    *libGL.so*) echo "ERRO: o core linkou contra libGL (desktop) — a imagem não tem." >&2
                echo "      O bloco arm64 do Makefile deve usar FORCE_GLES=1 (GLES)." >&2; exit 1 ;;
esac
case "$NEEDED" in
    *libgomp.so*) echo "ERRO: o core linkou contra libgomp (OpenMP) — a imagem não tem." >&2
                  echo "      O build GLES não usa tools/rend/tile_geo.c; algo mudou no upstream." >&2; exit 1 ;;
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
# (b7 00 = AARCH64). A primeira versão do instalador do PPSSPP exigia
# `7f 45 4c 46 b7` e recusava o binário CERTO (§12.90, oitava armadilha).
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
# (Cortex-A35, ARMv8.0) morre com SIGILL. O r1 tinha 345 instruções dessas
# (medido em 29/12/2026) — o r2 sai do toolchain de ARMv8.0 e este gate
# reprova se alguma voltar (§12.114).
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$SO" --host "$WORK/build/host" --rotulo "$(basename "$SO")" || exit 1

# ── empacotar ─────────────────────────────────────────────────────────────
# O layout é `retroarch/cores/…` de propósito: extraído em `/user`, o core cai
# onde o RetroArch procura (`libretro_directory=/user/retroarch/cores`), sem uma
# instrução de `mv` que alguém possa errar. Não é o `giochi-retro --instalar`
# (aquele espera o runtime inteiro e confere `$RA_BIN`); é `tar -C /user`.
#
# O nome do arquivo é `flycast_gles_libretro.so` (como o
# `parallel_n64_gles_libretro.so`): não sobrescreve o `flycast_libretro.so` do
# buildbot, que está no aparelho e NÃO funciona nesta imagem — se sobrescrevesse,
# um rollback para o buildbot ficaria impossível e o diagnóstico perderia a
# comparação.
PKG_DIR="$OUT/flycast-gles"
rm -rf "$PKG_DIR"; mkdir -p "$PKG_DIR/retroarch/cores"
cp "$SO" "$PKG_DIR/retroarch/cores/flycast_gles_libretro.so"
cat >"$PKG_DIR/LEIA-ME.txt" <<'LEIAME'
flycast_gles_libretro.so — core Flycast (Dreamcast) para o RetroArch do Giochi System

Por que este arquivo existe: o core flycast do buildbot do libretro é
compilado com GL de desktop (HAVE_OPENGL) e ainda depende de libgomp.so.1,
que esta imagem não tem. O nosso RetroArch é GLES/EGL (panfrost), e o log
dele responde:

  error while loading shared libraries: libgomp.so.1: cannot open ...
  [HW] Requesting OpenGL context, but RetroArch is compiled against OpenGLES.

Este é o mesmo fonte (libretro/parallel-dc, ex-libretro/flycast), compilado com
o patch que acrescenta -DHAVE_OPENGLES3 ao bloco arm64: o glsm pede contexto
OpenGLES3 (que o RetroArch r5 aceita) e o desenho vai pelo panfrost. O
NEEDED fica só com libGLESv2, libm, libc e o loader — sem libGL, sem libgomp.

A BIOS do Dreamcast é opcional: sem ela o core usa o HLE (reios), medido com
Crazy Taxi 2 (GDI). Com BIOS, ponha os arquivos em
  /user/retroarch/.config/retroarch/system/dc/   (dc_boot.bin, dc_flash.bin)

Instalar (o pacote já traz retroarch/cores/, então extrair em /user basta):
  tar -C /user -xzf flycast-gles-aarch64-r2.tar.gz
ou copiar o .so para /user/retroarch/cores/.

Jogos: .gdi (com os tracks .bin ao lado), .cue, .chd, .cdi ou .m3u em /user/games.
LEIAME
( cd "$PKG_DIR/retroarch/cores" && sha256sum flycast_gles_libretro.so > flycast_gles_libretro.so.sha256 )

# O tar é DETERMINÍSTICO (ordem, dono, data fixa e `gzip -n`): sem isso cada
# execução muda o sha256 do pacote sem mudar o conteúdo, e o hash publicado
# (catálogo da loja, issue) deixa de casar com o arquivo no dia seguinte. É a
# lição do `buildroot.sha256` aplicada ao próprio artefato.
# r2 (30/12/2026): o r1 foi construido com o toolchain do X55 (Cortex-A55,
# ARMv8.1) e no R35S (Cortex-A35, ARMv8.0) morre com SIGILL nas instrucoes
# LSE/RCpc (medido em 29/12/2026). O r2 usa o toolchain de ARMv8.0 (r35s),
# base comum que roda nos dois SoCs; o conteudo mudou (§12.89).
PKG_REV="${GIOCHI_FLYCAST_PKG_REV:-r2}"
TAR="$OUT/flycast-gles-aarch64-$PKG_REV.tar.gz"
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
echo "  ssh root@10.55.0.2 'giochi-dc --status'"
echo
echo "Para testar um jogo:"
echo "  ssh root@10.55.0.2 'giochi-dc --jogos'"
echo "  ssh root@10.55.0.2 'giochi-dc --rodar \"/user/games/<jogo>/<jogo>.gdi\"'"
