#!/usr/bin/env bash
# ============================================================
# j2me-build.sh — compila o core FreeJ2ME (J2ME) para /user
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/j2me-build.sh powkiddy-x55            # compila e empacota
#   bash scripts/j2me-build.sh powkiddy-x55 --local    # sem container
#   bash scripts/j2me-build.sh powkiddy-x55 --so-conferir
#
# Requer JDK 17+ (javac/jar) no host para o freej2me-lr.jar; o core C compila
# no container (ou --local) com o toolchain do Buildroot.
# giochi-system:help:end
#
# ## Por que o pacote é próprio, e não do buildbot
#
# O `https://buildbot.libretro.com/nightly/linux/aarch64/latest/freej2me_libretro.so.zip`
# responde **404** (medido em 29/12/2026): o FreeJ2ME não está no buildbot.
# O emulador é **GPL-3.0-or-later** (`LICENSE` do repositório), então não entra
# na imagem assinada (§15) — vive em `/user`, como o RetroArch e o PPSSPP.
#
# O core é só a metade C: ele sobe o `freej2me-lr.jar` (a metade Java do
# emulador) num JRE e fala com ele por pipe (eventos 0x0A load, 0x0B save,
# 0x0F frame). O `freej2me_libretro.c` procura o jar no `system/` do RetroArch
# e, se encontrar `system/freej2me_system/jre.tar.gz`, usa o `java` de dentro
# (bundled_jre.c, que desempacota com o `tar` do sistema no primeiro uso).
# Por isso o pacote leva os três: core, jar e JRE.
#
# ## O que foi medido (29/12/2026, host)
#
#   fonte     hex007/freej2me commit eb4ac87e9a0b212ba701691eb67ee4892b2b1173
#             tarball 452 424 B, sha256 a94aa6ea...
#   FreeJ2ME  GPL-3.0-or-later (LICENSE, "either version 3 of the License, or
#             (at your option) any later version")
#   jar       529 262 B (400 classes de 317 fontes .java, javac --release 17,
#             resources/META-INF, determinístico com --date)
#   core      freej2me_libretro.so 115 080 B, ELF64 aarch64
#             NEEDED: libstdc++.so.6 libm.so.6 libgcc_s.so.1 libc.so.6
#                     ld-linux-aarch64.so.1 — todas no target/ do X55
#   JRE       Temurin 17.0.21.1+2 aarch64, 46 121 315 B,
#             sha256 ed968eb2... (desempacota para ~136 MB no 1º uso)
#   pacote    freej2me-aarch64-r1.tar.gz 45 664 988 B,
#             sha256 eafc6044765204994d5688d7123a56d30329b43452d1a312a02045d13c2c24ec
#             (dois builds seguidos deram o MESMO hash)
#
# O pipeline core↔jar↔JRE foi exercitado no host (JRE 17 x64, sem DISPLAY,
# headless automático) com um MIDlet mínimo de teste compilado com
# `javac --release 8`: `freej2me-lr.jar 240 320 0 0 60 0`, evento de save +
# load + request frame → `+READY`, header 0xFE 00f0 0140 00 (240x320), 230 400
# bytes RGB, 76 703 pixels vermelhos e 97 brancos (o MIDlet pinta a tela).
# MIDlet compilado com `--release 17` QUEBRA no ASM antigo embutido no FreeJ2ME
# (`ClassFormatError: Nest-host class_info_index 47 has bad constant type`);
# use `--release 8` (ou Java ≤ 8). O que NÃO foi medido está em docs/j2me.md
# §"O que não foi medido" (nada em aparelho: fps, RAM do JVM, áudio, controle).
#
# ## O que este script NÃO faz
#
# Não põe nada na imagem: FreeJ2ME é GPL-3.0-or-later e o OpenJDK é
# GPL-2.0+CE, então tudo vai no pacote de `/user` (extraído em /user, não no
# rootfs). Nenhum fragmento/defconfig cita freej2me — `tests/giochi-j2me.test.mjs`
# reprova se alguém tentar.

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
OUT="$REPO_ROOT/out/j2me"
IMAGE="${GIOCHI_BUILDER_IMAGE:-giochi-builder:2}"

# Fonte fixada em COMMIT, não em tag móvel: o sha256 prende o conteúdo (a
# lição do `buildroot.sha256`, §9).
FJ_COMMIT="${GIOCHI_FJ2ME_COMMIT:-eb4ac87e9a0b212ba701691eb67ee4892b2b1173}"
FJ_URL="https://github.com/hex007/freej2me/archive/${FJ_COMMIT}.tar.gz"
FJ_SOURCE_SHA256="${GIOCHI_FJ2ME_SHA256:-a94aa6ea0cf86dc5165e54489e5c2406b5a4ee8d8defa41749c2d1b30842f06c}"
FJ_SRC_NAME="freej2me-$FJ_COMMIT"

# JRE embutido (o core usa o java de dentro do tar.gz — bundled_jre.c).
# Temurin JRE 17 aarch64: 46,1 MB contra 51,3 MB do 21, e o bytecode do jar é
# compilado com --release 17 (o `freej2me-lr.jar` roda em ambos).
JRE_VERSION="${GIOCHI_JRE_VERSION:-17.0.21.1+2}"
JRE_URL_VERSION="$(printf '%s' "$JRE_VERSION" | sed 's/+/%2B/')"
JRE_FILE_VERSION="$(printf '%s' "$JRE_VERSION" | sed 's/+/_/')"
JRE_FILE="OpenJDK17U-jre_aarch64_linux_hotspot_${JRE_FILE_VERSION}.tar.gz"
JRE_URL="https://github.com/adoptium/temurin17-binaries/releases/download/jdk-${JRE_URL_VERSION}/${JRE_FILE}"
JRE_SHA256="${GIOCHI_JRE_SHA256:-ed968eb2cde06ba38c3d957956cab7faced9181aaeebed4904f89e2e6efa8d11}"
# O AWT do JDK precisa de fontes. O Temurin aarch64 desta imagem NÃO traz
# libfontconfig nem /etc/fonts (medido no R35S em 29/12/2026: o FreeJ2ME morria
# em "java.lang.RuntimeException: Fontconfig head is null, check your fonts or
# fonts configuration"), então o caminho (2) do JDK — o arquivo
# $JAVA_HOME/lib/fontconfig.properties — é o que faz o Graphics2D.drawString
# funcionar. Ele aponta para as fontes DejaVu que a imagem já traz
# (/usr/share/fonts/dejavu, §11-A).
J2ME_FONTCONFIG="$REPO_ROOT/patches/j2me/fontconfig.properties"
[ -f "$J2ME_FONTCONFIG" ] || {
    echo "ERRO: falta $J2ME_FONTCONFIG (fontconfig.properties do JRE embutido)" >&2
    exit 1
}

PKG_REV="${GIOCHI_J2ME_PKG_REV:-r3}"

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
SRC_TAR="$OUT/freej2me-$FJ_COMMIT.tar.gz"
JRE_TAR="$OUT/$JRE_FILE"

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

baixa_e_confere "$FJ_URL"  "$SRC_TAR" "$FJ_SOURCE_SHA256" "FreeJ2ME $FJ_COMMIT"
baixa_e_confere "$JRE_URL" "$JRE_TAR" "$JRE_SHA256"       "Temurin JRE $JRE_VERSION"

# ── o JRE vai SEM symlink nem hardlink ────────────────────────────────────
#
# Medido no R35S em 29/12/2026: `/user` é exFAT, que não suporta symlink, e o
# `tar` do busybox aborta no primeiro link do Temurin
# (`can't create symlink 'jdk-.../legal/jdk.unsupported/LICENSE' to
# '../java.base/LICENSE'`) — o core imprime "Could not unpack ... (is tar
# available?)" e o J2ME não abre. O tar do Temurin tem 148 hardlinks além
# dos symlinks; o `--dereference` sozinho NÃO os resolve (o teste no aparelho
# falhou em `can't create hardlink`).
#
# Repacotar com `--dereference --hard-dereference` materializa os links em
# arquivos de verdade (o JRE ocupa ~136 MB desempacotado de qualquer jeito) e
# extrai em exFAT, FAT e ext4. Determinístico (ordem, dono, data, `gzip -n`).
JRE_LINKS_TAR="$OUT/${JRE_FILE%.tar.gz}-sem-links.tar.gz"
if [ ! -f "$JRE_LINKS_TAR" ]; then
    echo "repacotando o JRE sem symlink/hardlink (exFAT não aceita)"
    JRE_TMP="$OUT/.jre-extraido"
    rm -rf "$JRE_TMP"; mkdir -p "$JRE_TMP"
    tar xzf "$JRE_TAR" -C "$JRE_TMP"
    JRE_TOPO="$(find "$JRE_TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
    [ -d "$JRE_TOPO/lib" ] || {
        echo "ERRO: o JRE extraído não tem lib/ em $JRE_TOPO" >&2; exit 1; }
    cp "$J2ME_FONTCONFIG" "$JRE_TOPO/lib/fontconfig.properties"
    tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner \
        --dereference --hard-dereference \
        -cf - -C "$JRE_TMP" . | gzip -n >"$JRE_LINKS_TAR.part"
    mv "$JRE_LINKS_TAR.part" "$JRE_LINKS_TAR"
    rm -rf "$JRE_TMP"
fi

SRC_DIR="$OUT/$FJ_SRC_NAME"
if [ ! -d "$SRC_DIR" ]; then
    echo "extraindo $FJ_SRC_NAME"
    tar xzf "$SRC_TAR" -C "$OUT"
fi
[ -d "$SRC_DIR" ] || {
    echo "ERRO: o tarball não extraiu para $SRC_DIR" >&2; exit 1; }

# ── metade Java: freej2me-lr.jar (precisa de JDK 17+ no host) ─────────────
JAR="$OUT/freej2me-lr.jar"
JAVA_CLASSES="$OUT/classes-java"
# O `jar` é usado nos dois modos: para construir e no gate que lê o conteúdo.
command -v jar >/dev/null 2>&1 || {
    echo "ERRO: jar não encontrado. O freej2me-lr.jar precisa de um JDK 17+ no host." >&2
    echo "      (Ubuntu: sudo apt-get install openjdk-17-jdk-headless, ou aponte JAVA_HOME)" >&2
    exit 1; }
if [ "$SO_CONFERIR" -eq 0 ]; then
    command -v javac >/dev/null 2>&1 || {
        echo "ERRO: javac não encontrado. O freej2me-lr.jar precisa de um JDK 17+ no host." >&2
        echo "      (Ubuntu: sudo apt-get install openjdk-17-jdk-headless, ou aponte JAVA_HOME)" >&2
        exit 1; }
    JAVAC_VER="$(javac -version 2>&1 | awk '{print $2}')"
    JAVAC_MAJOR="${JAVAC_VER%%.*}"
    case "${JAVAC_MAJOR:-}" in
        ''|*[!0-9]*) echo "ERRO: não consegui ler a versão do javac ('$JAVAC_VER')." >&2; exit 1 ;;
    esac
    [ "$JAVAC_MAJOR" -ge 17 ] || {
        echo "ERRO: javac $JAVAC_VER é antigo; o jar é compilado com --release 17." >&2
        exit 1; }

    rm -rf "$JAVA_CLASSES"
    mkdir -p "$JAVA_CLASSES"
    # `src/libretro` e `src/sdl2` são C/C++/Makefile; as classes Java moram em
    # com/, javax/ e org/ (medido: 39 + 158 + 120 arquivos .java).
    find "$SRC_DIR/src/com" "$SRC_DIR/src/javax" "$SRC_DIR/src/org" -name '*.java' \
        | LC_ALL=C sort >"$OUT/javac-sources.txt"
    echo "javac:     $(wc -l <"$OUT/javac-sources.txt" | tr -d ' ') arquivos, --release 17"
    javac --release 17 -encoding UTF-8 -nowarn -d "$JAVA_CLASSES" \
        @"$OUT/javac-sources.txt" >"$OUT/javac.log" 2>&1 || {
        echo "ERRO: compilação Java falhou (veja $OUT/javac.log):" >&2
        tail -30 "$OUT/javac.log" >&2; exit 1; }

    cat >"$OUT/MANIFEST.MF" <<'MF'
Manifest-Version: 1.0
Main-Class: org.recompile.freej2me.Libretro
Implementation-Title: FreeJ2ME
MF
    rm -f "$JAR"
    # resources/ e META-INF/ são da raiz do fonte (é o que o build.xml usa como
    # `<fileset dir="resources">` e `<metainf dir="META-INF">`).
    #
    # ## O jar é determinístico, e o `jar cfm -C dir .` NÃO é
    #
    # Medido em 29/12/2026: dois builds idênticos davam sha256 de pacote
    # diferente. O `jar` grava a hora do build em cada entrada e a ordem do
    # `-C dir .` é a ordem do diretório — os dois mudam entre execuções. Aqui a
    # lista de arquivos é ordenada (`LC_ALL=C sort`) e cada um entra com
    # `-C`, com `--date` fixo (epoch 2026-01-01); o resto do pacote já usa
    # `--sort=name --mtime=@0` e `gzip -n`.
    JAVA_STAGE="$OUT/classes-jar"
    rm -rf "$JAVA_STAGE"
    mkdir -p "$JAVA_STAGE"
    cp -a "$JAVA_CLASSES"/. "$JAVA_STAGE"/
    cp -a "$SRC_DIR/resources"/. "$JAVA_STAGE"/
    cp -a "$SRC_DIR/META-INF"/. "$JAVA_STAGE"/
    {
        printf -- '--create\n--file\nfreej2me-lr.jar\n--manifest\nMANIFEST.MF\n'
        printf -- '--date\n2026-01-01T00:00:00Z\n'
        ( cd "$JAVA_STAGE" && find . -type f | LC_ALL=C sort | sed 's|^\./||' ) \
            | while IFS= read -r _f; do
                  [ -n "$_f" ] || continue
                  printf -- '-C\nclasses-jar\n%s\n' "$_f"
              done
    } >"$OUT/jar-args.txt"
    ( cd "$OUT" && jar @jar-args.txt ) || {
        echo "ERRO: o jar falhou ao empacotar" >&2; exit 1; }
    echo "jar:       $JAR ($(wc -c <"$JAR" | tr -d ' ') bytes)"
fi

# ── metade C: o core libretro ────────────────────────────────────────────
CORE_DIR="$SRC_DIR/src/libretro"
if [ "$SO_CONFERIR" -eq 0 ]; then
    if [ "$LOCAL" -eq 0 ]; then
        command -v docker >/dev/null || {
            echo "ERRO: docker não encontrado. Sem ele, use --local (work do host)." >&2
            exit 1; }
        echo "container: $IMAGE (work em /cache/work, repositório em /repo)"
        docker run --rm --user "$(id -u):$(id -g)" \
            -v "$WORK_ROOT:/cache/work" \
            -v "$REPO_ROOT:/repo" \
            -e DEVICE="$DEVICE" \
            -e FJ_SRC_NAME="$FJ_SRC_NAME" \
            "$IMAGE" bash -lc '
set -euo pipefail
W=/cache/work/$DEVICE/build
export PATH="$W/host/bin:$PATH"
cd "/repo/out/j2me/$FJ_SRC_NAME/src/libretro"
make clean >/dev/null 2>&1 || true
make -j"$(nproc)" platform=unix \
  CC=aarch64-buildroot-linux-gnu-gcc \
  CXX=aarch64-buildroot-linux-gnu-g++ \
  AR=aarch64-buildroot-linux-gnu-ar \
  > /repo/out/j2me/build.log 2>&1 || { tail -40 /repo/out/j2me/build.log; exit 1; }
echo "compilado"
'
    else
        echo "modo --local: usando o toolchain de $WORK (work construído no host)"
        [ -x "$WORK/build/host/bin/aarch64-buildroot-linux-gnu-gcc" ] || {
            echo "ERRO: toolchain do Buildroot ausente em $WORK/build/host/bin" >&2; exit 1; }
        (
            export PATH="$WORK/build/host/bin:$PATH"
            cd "$CORE_DIR"
            make clean >/dev/null 2>&1 || true
            make -j"$(nproc)" platform=unix \
                CC=aarch64-buildroot-linux-gnu-gcc \
                CXX=aarch64-buildroot-linux-gnu-g++ \
                AR=aarch64-buildroot-linux-gnu-ar \
                >"$OUT/build.log" 2>&1
        ) || { tail -40 "$OUT/build.log" >&2; exit 1; }
        echo "compilado"
    fi
fi

SO="$CORE_DIR/freej2me_libretro.so"
[ -f "$SO" ] || { echo "ERRO: $SO não foi gerado" >&2; exit 1; }
[ -f "$JAR" ] || { echo "ERRO: $JAR não existe (rode sem --so-conferir)" >&2; exit 1; }
[ -f "$JRE_TAR" ] || { echo "ERRO: $JRE_TAR não existe" >&2; exit 1; }

# ── os gates perguntam pela CONSEQUÊNCIA no artefato, não pelo log ────────
#
# Nenhum lê o log: o `make` é incremental de um arquivo por vez, mas o build
# é barato; o que importa é que o .so e o jar finais tenham o que precisam.
H="$WORK/build/host"
READELF="$H/bin/aarch64-buildroot-linux-gnu-readelf"
[ -x "$READELF" ] || READELF="readelf"

# 1. o core precisa do jar e do JRE embutido: são as duas strings que dizem
#    que o caminho `freej2me-lr.jar` + `freej2me_system` entrou (o core não
#    tem como funcionar sem elas).
for marca in "freej2me-lr.jar" "freej2me_system"; do
    n="$(strings -n 6 "$SO" | awk -v m="$marca" 'index($0, m) { n++ } END { print n + 0 }')"
    [ "${n:-0}" -ge 1 ] || {
        echo "ERRO: o .so não menciona '$marca' — o core não encontraria o app Java/JRE." >&2
        exit 1; }
done

# 2. o jar tem de ter o Main-Class do modo libretro (não o AWT nem o SDL).
if ! JAR_CLASSES="$(jar tf "$JAR" | awk '/^org\/recompile\/freej2me\/Libretro\.class$/ { n++ } END { print n + 0 }')"; then
    echo "ERRO: não consegui ler $JAR (run: bash scripts/j2me-build.sh $DEVICE)" >&2
    exit 1
fi
[ "${JAR_CLASSES:-0}" -ge 1 ] || {
    echo "ERRO: freej2me-lr.jar não contém org/recompile/freej2me/Libretro.class" >&2
    exit 1; }

# 3. o JRE embutido tem de ter bin/java (o bundled_jre.c procura em bin/java ou
#    no único diretório de topo do tarball) E não pode ter symlink/hardlink
#    (o `tar` do busybox aborta no exFAT, e o J2ME não abre no aparelho).
if ! JRE_JAVA="$(tar tzf "$JRE_LINKS_TAR" | awk '/\/bin\/java$/ { n++ } END { print n + 0 }')"; then
    echo "ERRO: não consegui ler $JRE_LINKS_TAR" >&2
    exit 1
fi
[ "${JRE_JAVA:-0}" -ge 1 ] || {
    echo "ERRO: $JRE_LINKS_TAR não tem bin/java — bundled_jre.c não acharia o java" >&2
    exit 1; }
JRE_FONTCONFIG="$(tar tzf "$JRE_LINKS_TAR" | awk '/\/lib\/fontconfig\.properties$/ { n++ } END { print n + 0 }')"
[ "${JRE_FONTCONFIG:-0}" -ge 1 ] || {
    echo "ERRO: $JRE_LINKS_TAR não tem lib/fontconfig.properties." >&2
    echo "      Sem ele o AWT morre em 'Fontconfig head is null' (não há" >&2
    echo "      libfontconfig nem /etc/fonts nesta imagem) e o J2ME não desenha." >&2
    exit 1; }
JRE_LINKS="$(tar tvzf "$JRE_LINKS_TAR" | awk 'substr($1,1,1) ~ /[lh]/ { n++ } END { print n + 0 }')"
[ "${JRE_LINKS:-0}" -eq 0 ] || {
    echo "ERRO: $JRE_LINKS_TAR tem $JRE_LINKS symlink/hardlink." >&2
    echo "      Em /user (exFAT) o tar do busybox aborta e o J2ME não abre." >&2
    echo "      O repacote é --dereference --hard-dereference (veja o topo)." >&2
    exit 1; }

# 4. NEEDED: todas existem no target/ (um .so com dependência ausente compila,
#    empacota e não abre).
NEEDED="$("$READELF" -d "$SO" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p')"
echo "so:        freej2me_libretro.so ($(wc -c <"$SO") bytes)"
echo "NEEDED:    $(echo "$NEEDED" | tr '\n' ' ')"

FALTA=""
for lib in $NEEDED; do
    [ "$lib" = "ld-linux-aarch64.so.1" ] && continue
    # um `ls` por diretório: `ls A B` devolve não-zero quando UM padrão não casa
    # e acusa todas as bibliotecas de ausentes (§12.34).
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
# O R35S é Cortex-A35 (ARMv8.0); o toolchain do X55 (Cortex-A55, ARMv8.1) gera
# `ldapr`/`swpal` e o aparelho morre com SIGILL. O core r3 sai do toolchain de
# ARMv8.0 e este gate reprova se alguma instrução LSE fora de IFUNC voltar
# (§12.114). O JRE é o Temurin oficial aarch64 (base ARMv8.0).
node "$REPO_ROOT/scripts/lib/verifica-lse.mjs" "$SO" --host "$WORK/build/host" --rotulo "$(basename "$SO")" || exit 1

# ── empacotar ─────────────────────────────────────────────────────────────
# O layout é o que o core e o RetroArch procuram, sem uma instrução de `mv`:
#   retroarch/cores/freej2me_libretro.so                  (libretro_directory)
#   retroarch/.config/retroarch/system/freej2me-lr.jar    (GET_SYSTEM_DIRECTORY)
#   retroarch/.config/retroarch/system/freej2me_system/jre.tar.gz (bundled_jre)
PKG_DIR="$OUT/freej2me-$PKG_REV"
rm -rf "$PKG_DIR"
mkdir -p "$PKG_DIR/retroarch/cores" \
         "$PKG_DIR/retroarch/.config/retroarch/system/freej2me_system"
cp "$SO" "$PKG_DIR/retroarch/cores/freej2me_libretro.so"
cp "$JAR" "$PKG_DIR/retroarch/.config/retroarch/system/freej2me-lr.jar"
cp "$JRE_LINKS_TAR" "$PKG_DIR/retroarch/.config/retroarch/system/freej2me_system/jre.tar.gz"
cp "$SRC_DIR/LICENSE" "$PKG_DIR/LICENSE-FreeJ2ME.txt"

cat >"$PKG_DIR/LEIA-ME.txt" <<LEIAME
FreeJ2ME — emulador de Java ME (J2ME/MIDlet) para o RetroArch do Giochi System

O que este pacote leva:
  retroarch/cores/freej2me_libretro.so
  retroarch/.config/retroarch/system/freej2me-lr.jar
  retroarch/.config/retroarch/system/freej2me_system/jre.tar.gz  (Temurin JRE 17)

Por que existe: o FreeJ2ME não está no buildbot do libretro (404 medido em
29/12/2026) e é GPL-3.0-or-later. O core C sobe freej2me-lr.jar num JRE e fala
com ele por pipe; o jar e o JRE vão junto para o core funcionar sem um java no
PATH (a imagem não tem um, de propósito).

Instalar (o pacote já traz retroarch/...; extrair em /user basta):
  tar -C /user -xzf freej2me-aarch64-$PKG_REV.tar.gz
ou:  giochi-j2me --instalar /caminho/freej2me-aarch64-$PKG_REV.tar.gz

Jogos: .jar (MIDlet) ou .jad (descritor com MIDlet-Jar-URL) em /user/games;
veja: giochi-j2me --jogos
e rode: giochi-j2me --rodar <numero|arquivo.jar|arquivo.jad>

Ajustes: giochi-j2me --tela 176x208 · --fps 30 · --teclado Nokia · --som off

Licença: FreeJ2ME é GPL-3.0-or-later (LICENSE-FreeJ2ME.txt no pacote); o JRE
Temurin é OpenJDK GPL-2.0 com Classpath Exception (ver legal/ dentro do tar.gz).
Tudo vive em /user (fora da imagem assinada, §15).
Fonte: https://github.com/hex007/freej2me (commit $FJ_COMMIT)
JRE:   $JRE_URL
LEIAME

( cd "$PKG_DIR/retroarch/cores" && sha256sum freej2me_libretro.so > freej2me_libretro.so.sha256 )

# O tar é DETERMINÍSTICO (ordem, dono, data fixa e `gzip -n`): sem isso cada
# execução muda o sha256 do pacote sem mudar o conteúdo, e o hash publicado
# deixa de casar com o arquivo.
TAR="$OUT/freej2me-aarch64-$PKG_REV.tar.gz"
tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner \
    -cf - -C "$PKG_DIR" . | gzip -n >"$TAR"
( cd "$OUT" && sha256sum "$(basename "$TAR")" > "$(basename "$TAR").sha256" )

echo
echo "pacote:    $TAR ($(wc -c <"$TAR") bytes)"
echo "sha256:    $(awk '{print $1}' "$TAR.sha256")"
echo
echo "Para instalar no aparelho:"
echo "  scp $TAR root@10.55.0.2:/tmp/"
echo "  ssh root@10.55.0.2 'giochi-j2me --instalar /tmp/$(basename "$TAR")'"
echo "  ssh root@10.55.0.2 'giochi-j2me --status'"
echo
echo "Para testar um jogo:"
echo "  ssh root@10.55.0.2 'giochi-j2me --jogos'"
echo "  ssh root@10.55.0.2 'giochi-j2me --rodar 1'"
