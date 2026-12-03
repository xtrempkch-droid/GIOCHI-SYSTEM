#!/usr/bin/env bash
# ============================================================
# drm-orientation-probe.sh — compila e roda a sonda de rotação (issue #22)
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/drm-orientation-probe.sh powkiddy-x55            # só compila
#   bash scripts/drm-orientation-probe.sh powkiddy-x55 --run      # compila e roda
# giochi-system:help:end
#
# ## Para que serve
#
# A issue #22 mostrou que existem QUATRO respostas para "para onde eu giro?" e
# que elas podem divergir em silêncio: a propriedade DRM `panel orientation`, o
# `fbcon/rotate`, o `rotation` do device tree e o `/etc/giochi/rotacao`. Sem um
# instrumento que leia as quatro no aparelho, cada sessão redescobre a rotação
# por dedução — e já errou duas vezes (§12.88).
#
# ## Por que compilar aqui
#
# O aparelho não tem compilador, e a sonda precisa falar a ABI de libdrm da
# imagem. Compilar contra o sysroot do `work/<device>` é o que faz ela medir o
# NOSSO kernel/driver, não o do host (§12.54).
#
# ## O que ela NÃO faz
#
# Não muda nada (só lê), então roda com o launcher no ar — diferente das sondas
# de flip e de GLES, que precisam do DRM master.

set -euo pipefail

DEVICE="${1:-}"
shift || true

ajuda() {
    sed -n '/^# giochi-system:help:begin$/,/^# giochi-system:help:end$/p' "$0" \
        | sed '1d;$d;s/^# \{0,1\}//'
}

if [ -z "$DEVICE" ] || [ "$DEVICE" = "--help" ] || [ "$DEVICE" = "-h" ]; then
    ajuda
    exit 0
fi

RODAR=0
for a in "$@"; do
    case "$a" in
        --run) RODAR=1 ;;
        --help|-h) ajuda; exit 0 ;;
        *) echo "ERRO: opção desconhecida: $a" >&2; exit 2 ;;
    esac
done

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
WORK_ROOT="${GIOCHI_SYSTEM_WORK_DIR:-$HOME/.cache/giochi-system/work}"
WORK="$WORK_ROOT/$DEVICE"
SYSROOT="$WORK/build/host/aarch64-buildroot-linux-gnu/sysroot"
CC="$WORK/build/host/bin/aarch64-buildroot-linux-gnu-gcc"
FONTE="$RAIZ/scripts/drm-orientation-probe.c"
BIN="${GIOCHI_PROBE_OUT:-/tmp/drm-orientation-probe}"

[ -f "$FONTE" ] || { echo "ERRO: falta $FONTE" >&2; exit 2; }
[ -d "$SYSROOT" ] || {
    echo "ERRO: sysroot de '$DEVICE' não existe em $SYSROOT" >&2
    echo "      sem ele a sonda ligaria contra a libdrm do host — §12.54." >&2
    exit 2
}
[ -x "$CC" ] || { echo "ERRO: compilador do Buildroot ausente: $CC" >&2; exit 2; }

echo "sonda:   $FONTE"
echo "sysroot: $SYSROOT"
echo "saída:   $BIN"

# `--sysroot` também no link: sem ele o linker acha a libdrm do host (se
# houver) e o binário sai x86_64 sem avisar.
"$CC" -O2 -Wall -Wextra -o "$BIN" "$FONTE" \
    --sysroot="$SYSROOT" \
    -I"$SYSROOT/usr/include" \
    -I"$SYSROOT/usr/include/libdrm" \
    -L"$SYSROOT/usr/lib" \
    -Wl,-rpath-link,"$SYSROOT/usr/lib" \
    -ldrm || {
    echo "ERRO: não compilou. Se a mensagem citar header do host" >&2
    echo "      (/usr/include/libdrm), é o §12.55 — o cflags do sistema vazou." >&2
    exit 1
}

echo -n "arquitetura do binário: "
file -b "$BIN" 2>/dev/null | cut -d, -f1 || echo "(sem file)"

# Um `ls` por caminho, nunca dois no mesmo comando: `ls A B` devolve não-zero
# quando UM dos padrões não casa — o §12.34, que já acusou bibliotecas
# presentes de ausentes neste repositório.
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
    echo "compile ok. Para medir no aparelho:"
    echo "  $BIN"
    exit 0
fi

IFACE="${GIOCHI_USB_IFACE:-usb0}"
DESTINO="${GIOCHI_APARELHO:-10.55.0.2}"
echo
echo "enviando para $DESTINO por $IFACE…"
# A interface é o discriminante, não o IP: com dois aparelhos plugados o
# `10.55.0.2` é o mesmo (§12.64).
if ! scp -o BindInterface="$IFACE" -o StrictHostKeyChecking=no \
        "$BIN" "root@$DESTINO:/tmp/" >/dev/null 2>&1; then
    # Sem `BindInterface` (OpenSSH antigo) a cópia ainda pode funcionar; o
    # aviso é para o caso de dois aparelhos.
    scp -o StrictHostKeyChecking=no "$BIN" "root@$DESTINO:/tmp/" || {
        echo "ERRO: não subiu. Com dois aparelhos, use GIOCHI_USB_IFACE." >&2
        exit 1
    }
fi

echo "rodando no aparelho:"
echo "────────────────────────────────────────────────────────"
# shellcheck disable=SC2029
ssh -o BindInterface="$IFACE" -o StrictHostKeyChecking=no "root@$DESTINO" \
    "chmod +x /tmp/$(basename "$BIN") && /tmp/$(basename "$BIN")"
