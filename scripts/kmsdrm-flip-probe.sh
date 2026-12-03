#!/usr/bin/env bash
# ============================================================
# kmsdrm-flip-probe.sh — compila e roda a sonda do flip (issue #20)
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/kmsdrm-flip-probe.sh powkiddy-x55              # só compila
#   bash scripts/kmsdrm-flip-probe.sh powkiddy-x55 --run        # compila e roda
#   bash scripts/kmsdrm-flip-probe.sh powkiddy-x55 --run --sem-vsync
#   bash scripts/kmsdrm-flip-probe.sh powkiddy-x55 --run --draws 0
# giochi-system:help:end
#
# ## Para que serve
#
# A issue #20 mediu, no X55:
#
#   tempo por quadro ≈ 16,8 ms + 0,17 ms × draw calls
#
# e disse, com honestidade, o que NÃO conseguiu separar: "se a causa está no
# libmali/panfrost, na configuração do SDL2 KMSDRM ou no direct-to-display, não
# foi possível separar sem acesso ao GIOCHI-SYSTEM".
#
# Esta sonda é esse acesso. Ela mede **desenho** e **swap** separadamente,
# dentro e fora do SDL2, no aparelho. A leitura dos números está no cabeçalho
# do `kmsdrm-flip-probe.c` e na própria saída (`como ler`).
#
# ## Por que compilar aqui, e não na imagem
#
# O aparelho não tem compilador. O `gcc` do sysroot do Buildroot é o mesmo que
# gerou o SDL2 da imagem — ligar contra ele é o que faz a sonda medir o NOSSO
# stack, e não o de outro CFW (a lição do §12.54: biblioteca de host não entra
# no binário do aparelho).
#
# ## O que a sonda NÃO faz
#
# Não roda com o launcher no ar: o KMSDRM é exclusivo e a sonda falharia com
# `kmsdrm not available`, que parece falta de driver e é concorrência
# (§12.72). O script avisa e não força nada.

set -euo pipefail

DEVICE="${1:-}"
shift || true

if [ -z "$DEVICE" ] || [ "$DEVICE" = "--help" ] || [ "$DEVICE" = "-h" ]; then
    sed -n '/^# giochi-system:help:begin$/,/^# giochi-system:help:end$/p' "$0" \
        | sed '1d;$d;s/^# \{0,1\}//'
    exit 0
fi

RODAR=0
ARGS=()
for a in "$@"; do
    case "$a" in
        --run) RODAR=1 ;;
        --help|-h)
            sed -n '/^# giochi-system:help:begin$/,/^# giochi-system:help:end$/p' "$0" \
                | sed '1d;$d;s/^# \{0,1\}//'
            exit 0
            ;;
        *) ARGS+=("$a") ;;
    esac
done

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
WORK_ROOT="${GIOCHI_SYSTEM_WORK_DIR:-$HOME/.cache/giochi-system/work}"
WORK="$WORK_ROOT/$DEVICE"
SYSROOT="$WORK/build/host/aarch64-buildroot-linux-gnu/sysroot"
CC="$WORK/build/host/bin/aarch64-buildroot-linux-gnu-gcc"
FONTE="$RAIZ/scripts/kmsdrm-flip-probe.c"
BIN="${GIOCHI_PROBE_OUT:-/tmp/kmsdrm-flip-probe}"

[ -f "$FONTE" ] || { echo "ERRO: falta $FONTE" >&2; exit 2; }
[ -d "$SYSROOT" ] || {
    echo "ERRO: sysroot de '$DEVICE' não existe em $SYSROOT" >&2
    echo "      sem ele a sonda ligaria contra a libc do host — §12.54." >&2
    exit 2
}
[ -x "$CC" ] || { echo "ERRO: compilador do Buildroot ausente: $CC" >&2; exit 2; }

echo "sonda:   $FONTE"
echo "sysroot: $SYSROOT"
echo "saída:   $BIN"

# `--sysroot` no LINK também: sem ele o linker acha o `libSDL2` do host (se
# houver) e o binário sai x86_64 sem avisar. O `-Wl,-rpath-link` cobre as
# dependências transitivas do SDL2 (libasound, libGLESv2…), que o linker não
# resolve por `--sysroot` sozinho quando o `NEEDED` está em staging/.
"$CC" -O2 -Wall -Wextra -o "$BIN" "$FONTE" \
    --sysroot="$SYSROOT" \
    -I"$SYSROOT/usr/include" \
    -I"$SYSROOT/usr/include/SDL2" \
    -L"$SYSROOT/usr/lib" \
    -Wl,-rpath-link,"$SYSROOT/usr/lib" \
    -lSDL2 -lGLESv2 -lEGL -ldrm -lgbm -lm || {
    echo "ERRO: não compilou. Se a mensagem citar header do host" >&2
    echo "      (/usr/include/SDL2), é o §12.55 — o pkg-config do sistema vazou." >&2
    exit 1
}

echo -n "arquitetura do binário: "
file -b "$BIN" 2>/dev/null | cut -d, -f1 || echo "(sem file)"

# A conferência que separa "compilou" de "roda no aparelho": todas as
# bibliotecas que ele pede têm de estar no target/. É a mesma checagem do
# `retroarch-build.sh`, e a razão é a mesma — `error while loading shared
# libraries` é o sintoma que não diz de quem é a culpa.
#
# UM `ls` POR CAMINHO, nunca dois no mesmo comando: `ls A B` devolve não-zero
# quando UM dos padrões não casa, mesmo achando o outro — é o §12.34, e o
# sintoma é acusar as sete bibliotecas de ausentes num aparelho que tem todas.
# (A primeira versão deste script fez exatamente isso.)
FALTA=""
achou_lib() {
    _l="$1"
    for _d in "$WORK/build/target/lib" "$WORK/build/target/usr/lib"; do
        if ls "$_d/$_l" >/dev/null 2>&1; then return 0; fi
    done
    return 1
}
while IFS= read -r lib; do
    [ -n "$lib" ] || continue
    case "$lib" in
        # O loader e a libc vêm do próprio toolchain, não de um pacote.
        ld-linux-*|libc.so.*) continue ;;
    esac
    achou_lib "$lib" || FALTA="$FALTA $lib"
done < <(readelf -d "$BIN" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p')
if [ -n "$FALTA" ]; then
    echo "ERRO: biblioteca(s) fora do target/:$FALTA" >&2
    exit 1
fi
echo "dependências: todas presentes no target/"

if [ "$RODAR" = 0 ]; then
    echo
    echo "compile ok. Para medir no aparelho (com o launcher parado):"
    echo "  giochi-ports --liberar-drm"
    echo "  $BIN --run"
    exit 0
fi

IFACE="${GIOCHI_USB_IFACE:-usb0}"
DESTINO="${GIOCHI_APARELHO:-10.55.0.2}"
echo
echo "enviando para $DESTINO por $IFACE…"
# `scp` não é usado de propósito: com dois aparelhos plugados o IP é o mesmo e
# a interface é o único discriminante (§12.64).
if command -v scp >/dev/null 2>&1; then
    scp -o BindInterface="$IFACE" -o StrictHostKeyChecking=no \
        "$BIN" "root@$DESTINO:/tmp/" || {
        echo "ERRO: não subiu. Com dois aparelhos, use GIOCHI_USB_IFACE." >&2
        exit 1
    }
else
    echo "ERRO: sem scp neste host" >&2
    exit 1
fi

echo "rodando no aparelho:"
echo "────────────────────────────────────────────────────────"
# shellcheck disable=SC2029
ssh -o BindInterface="$IFACE" -o StrictHostKeyChecking=no "root@$DESTINO" \
    "chmod +x /tmp/$(basename "$BIN") && /tmp/$(basename "$BIN") --run ${ARGS[*]:-}"
