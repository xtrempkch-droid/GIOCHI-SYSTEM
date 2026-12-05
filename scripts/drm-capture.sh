#!/usr/bin/env bash
# ============================================================
# drm-capture.sh — captura o que está NA TELA e mede a orientação
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/drm-capture.sh powkiddy-x55              # compila
#   bash scripts/drm-capture.sh powkiddy-x55 --run        # compila, envia e captura
#   bash scripts/drm-capture.sh powkiddy-x55 --run --out /tmp/x.ppm
# giochi-system:help:end
#
# ## Para que serve
#
# A pergunta "a tela está na orientação certa?" tem quatro respostas de
# metadata (§12.88: a prop DRM, o `fbcon/rotate`, o `rotation` do DT e o
# `/etc/giochi/rotacao`) e **uma de pixel**. Este script dá a de pixel.
#
# Nem o `/dev/fb0` nem o `glReadPixels` respondem por ela:
#
#   - `/dev/fb0` é o emulador de fbdev do `drm_fb_helper`; com um cliente KMS
#     master no ar ele **não reflete o scanout**. Medido no X55 em 03/12/2026.
#   - `glReadPixels` devolve o conteúdo a partir de (0,0) do **viewport**, não
#     do scanout — quem mede posição por ele erra (§12.35).
#
# O que vale é o CRTC: `drmModeGetCrtc` devolve o FB escaneado naquele instante.
#
# ## O que ele já provou
#
# No X55 em 05/12/2026, com o jogo do DS rodando:
#
#   crtc 50: fb 55  720x1280  bpp=32  pitch=2880
#   conteudo: 1080 de 1280 linhas, 720 de 720 colunas
#
# Ou seja: o app compôs para o buffer **retrato** (720 de largura). Segurando o
# aparelho em paisagem — que é como ele é usado — a imagem aparece girada. É a
# limitação do §12.93: o VOP2 do RK3566 só gira nos planes Cluster (AFBC), e o
# plane primário que o KMSDRM usa aceita apenas espelhamento.
#
# ## Por que compilar aqui
#
# O aparelho não tem compilador, e o programa fala a ABI de libdrm da imagem.
# Compilar contra o sysroot do `work/<device>` é o que faz ele falar com o
# NOSSO kernel (§12.54).
#
# ## O que ele NÃO faz
#
# Não muda nada (só lê), então roda com o launcher no ar.

set -euo pipefail

DEVICE="${1:-}"
shift || true

ajuda() {
    awk '/^# giochi-system:help:begin$/ { d = 1; next }
         /^# giochi-system:help:end$/   { exit }
         d                              { sub(/^# ?/, ""); print }' "$0"
}

if [ -z "$DEVICE" ] || [ "$DEVICE" = "--help" ] || [ "$DEVICE" = "-h" ]; then
    ajuda
    exit 0
fi

RODAR=0
OUT_APARELHO="/tmp/scanout.ppm"
BANDAS=1
while [ $# -gt 0 ]; do
    case "$1" in
        --run) RODAR=1; shift ;;
        --out) OUT_APARELHO="${2:?--out precisa de um caminho}"; shift 2 ;;
        --sem-bandas) BANDAS=0; shift ;;
        --help|-h) ajuda; exit 0 ;;
        *) echo "ERRO: opção desconhecida: $1" >&2; exit 2 ;;
    esac
done

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
WORK_ROOT="${GIOCHI_SYSTEM_WORK_DIR:-$HOME/.cache/giochi-system/work}"
WORK="$WORK_ROOT/$DEVICE"
SYSROOT="$WORK/build/host/aarch64-buildroot-linux-gnu/sysroot"
CC="$WORK/build/host/bin/aarch64-buildroot-linux-gnu-gcc"
FONTE="$RAIZ/scripts/drm-capture.c"
BIN="${GIOCHI_CAPTURE_OUT:-/tmp/drm-capture}"

[ -f "$FONTE" ] || { echo "ERRO: falta $FONTE" >&2; exit 2; }
[ -d "$SYSROOT" ] || {
    echo "ERRO: sysroot de '$DEVICE' não existe em $SYSROOT" >&2
    echo "      sem ele a captura ligaria contra a libdrm do host (§12.54)." >&2
    exit 2
}
[ -x "$CC" ] || { echo "ERRO: compilador do Buildroot ausente: $CC" >&2; exit 2; }

echo "fonte:   $FONTE"
echo "sysroot: $SYSROOT"
echo "saída:   $BIN"

# `--sysroot` também no link: sem ele o linker acha a libdrm do host e o
# binário sai x86_64 sem avisar (§12.55).
"$CC" -O2 -Wall -Wextra -o "$BIN" "$FONTE" \
    --sysroot="$SYSROOT" \
    -I"$SYSROOT/usr/include" \
    -I"$SYSROOT/usr/include/libdrm" \
    -L"$SYSROOT/usr/lib" \
    -Wl,-rpath-link,"$SYSROOT/usr/lib" \
    -ldrm || {
    echo "ERRO: não compilou." >&2
    exit 1
}

echo -n "arquitetura do binário: "
file -b "$BIN" 2>/dev/null | cut -d, -f1 || echo "(sem file)"

# Um `ls` por caminho, nunca dois no mesmo comando (§12.34).
FALTA=""
achou_lib() {
    for _d in "$WORK/build/target/lib" "$WORK/build/target/usr/lib"; do
        ls "$_d/$1" >/dev/null 2>&1 && return 0
    done
    return 1
}
while IFS= read -r lib; do
    [ -n "$lib" ] || continue
    case "$lib" in ld-linux-*|libc.so.*) continue ;; esac
    achou_lib "$lib" || FALTA="$FALTA $lib"
done < <(readelf -d "$BIN" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p')
if [ -n "$FALTA" ]; then
    echo "ERRO: biblioteca(s) fora do target/:$FALTA" >&2
    exit 1
fi
echo "dependências: todas presentes no target/"

if [ "$RODAR" = 0 ]; then
    echo
    echo "compile ok. Para capturar no aparelho:"
    echo "  bash scripts/drm-capture.sh $DEVICE --run"
    exit 0
fi

IFACE="${GIOCHI_USB_IFACE:-usb0}"
DESTINO="${GIOCHI_APARELHO:-10.55.0.2}"
echo
echo "enviando para $DESTINO por $IFACE…"
if ! scp -o BindInterface="$IFACE" -o StrictHostKeyChecking=no \
        -o UserKnownHostsFile=/dev/null -o ConnectTimeout=15 \
        "$BIN" "root@$DESTINO:/tmp/" >/dev/null 2>&1; then
    scp -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        "$BIN" "root@$DESTINO:/tmp/" || {
        echo "ERRO: não subiu. Com dois aparelhos, use GIOCHI_USB_IFACE." >&2
        exit 1
    }
fi

ARGS="--out $OUT_APARELHO"
[ "$BANDAS" = 1 ] && ARGS="$ARGS --bandas"
echo "capturando:"
echo "────────────────────────────────────────────────────────"
# shellcheck disable=SC2029
ssh -o BindInterface="$IFACE" -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null -o ConnectTimeout=15 "root@$DESTINO" \
    "chmod +x /tmp/$(basename "$BIN") && /tmp/$(basename "$BIN") $ARGS"
