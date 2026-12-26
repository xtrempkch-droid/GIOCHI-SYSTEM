#!/bin/sh
# giochi-system:help:begin
# opengl-probe.sh — compila e roda o probe de suporte OpenGL ES no aparelho.
#
# Uso:
#   bash scripts/opengl-probe.sh <device-id>                 só compila
#   bash scripts/opengl-probe.sh <device-id> --run [ip]      compila, envia e roda
#   bash scripts/opengl-probe.sh <device-id> --run [ip] --json
#   bash scripts/opengl-probe.sh <device-id> --run [ip] --resumo
#   bash scripts/opengl-probe.sh <device-id> --run [ip] --extensoes
#
# O binário sai em out/<device>/giochi-opengl e é ligado dinamicamente às
# bibliotecas EGL/GLES do aparelho — é o driver instalado que ele mede.
# Ele NÃO pede DRM master: todo desenho vai para FBO em contexto EGL
# surfaceless/device; dá para rodar com o launcher no ar.
#
# O ip padrão é 10.55.0.2 (a rede USB do aparelho).
# Precisa de um build em work/<device>/ (a cross-toolchain mora lá); o
# caminho é procurado em GIOCHI_SYSTEM_WORK_DIR, ~/.cache/giochi-system/work
# e /tmp/giochi-system-work.
# giochi-system:help:end

set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

uso() {
    awk '/^# giochi-system:help:begin$/ { dentro = 1; next }
         /^# giochi-system:help:end$/   { exit }
         dentro { sub(/^# ?/, ""); print }' "$0"
}

case "${1:-}" in
    -h|--help) uso; exit 0 ;;
esac

DEVICE="${1:-}"
[ -n "$DEVICE" ] || { echo "ERRO: informe o device-id (ex.: powkiddy-x55)" >&2; exit 2; }
shift

MODE=""
HOST="10.55.0.2"
EXTRA=""

while [ $# -gt 0 ]; do
    case "$1" in
        -h|--help)
            uso
            exit 0
            ;;
        --run)
            MODE="--run"
            shift
            case "${1:-}" in
                ""|--*) ;;
                *) HOST="$1"; shift ;;
            esac
            ;;
        --json|--resumo|--extensoes|--verbose)
            EXTRA="$EXTRA $1"
            shift
            ;;
        --*)
            echo "ERRO: opção desconhecida: $1 (use --help)" >&2
            exit 2
            ;;
        *)
            echo "ERRO: argumento inesperado: $1" >&2
            exit 2
            ;;
    esac
done

SRC="$ROOT/scripts/opengl-probe.c"
[ -f "$SRC" ] || { echo "ERRO: $SRC não existe" >&2; exit 1; }

WORK=""
for base in "${GIOCHI_SYSTEM_WORK_DIR:-}" "$HOME/.cache/giochi-system/work" "/tmp/giochi-system-work"; do
    [ -n "$base" ] || continue
    if [ -d "$base/$DEVICE/build/host/bin" ]; then
        WORK="$base/$DEVICE"
        break
    fi
done
if [ -z "$WORK" ]; then
    echo "ERRO: work/$DEVICE não encontrado (procurei em GIOCHI_SYSTEM_WORK_DIR, ~/.cache/giochi-system/work e /tmp/giochi-system-work)." >&2
    echo "      O cross-toolchain vem do build. Rode o build deste aparelho primeiro." >&2
    exit 1
fi

CC=""
for c in "$WORK"/build/host/bin/*-buildroot-linux-gnu-gcc; do
    [ -x "$c" ] && CC="$c" && break
done
if [ -z "$CC" ]; then
    echo "ERRO: nenhum *-buildroot-linux-gnu-gcc em $WORK/build/host/bin" >&2
    exit 1
fi

SYSROOT=""
for d in "$WORK"/build/host/*-buildroot-linux-gnu/sysroot "$WORK"/build/staging; do
    if [ -f "$d/usr/include/EGL/egl.h" ] && ls "$d"/usr/lib/libGLESv2.so* >/dev/null 2>&1; then
        SYSROOT="$d"
        break
    fi
done
if [ -z "$SYSROOT" ]; then
    echo "ERRO: o sysroot de $DEVICE não tem EGL/GLES (qemu-aarch64 não tem Mesa)." >&2
    echo "      O probe só mede aparelhos com stack gráfico (X55, X35H, R35S)." >&2
    exit 1
fi

OUT="$ROOT/out/$DEVICE/giochi-opengl"
mkdir -p "$ROOT/out/$DEVICE"
echo "CC      = $CC"
echo "sysroot = $SYSROOT"

# Link dinâmico de propósito: o binário deve carregar o libEGL/libGLESv2 DO
# APARELHO (Mesa/panfrost ou libmali), não o sysroot embutido.
"$CC" -O2 -Wall -Wextra -o "$OUT" "$SRC" -lEGL -lGLESv2 \
    || { echo "ERRO: compilação falhou" >&2; exit 1; }

echo "binário: $OUT"
file "$OUT" 2>/dev/null || true

if [ "$MODE" != "--run" ]; then
    echo
    echo "Para rodar no aparelho:"
    echo "  bash scripts/opengl-probe.sh $DEVICE --run $HOST$EXTRA"
    echo "Ou, se o aparelho já tem o binário da imagem:"
    echo "  ssh root@$HOST giochi-opengl"
    exit 0
fi

echo
echo "=== enviando para root@$HOST ==="
scp -o StrictHostKeyChecking=no -o ConnectTimeout=10 \
    "$OUT" "root@$HOST:/tmp/giochi-opengl" || {
    echo "ERRO: scp falhou — o aparelho está em $HOST com sshd de pé?" >&2
    exit 1
}

# shellcheck disable=SC2086  # EXTRA é uma lista de flags simples sem espaços
ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 "root@$HOST" \
    "chmod +x /tmp/giochi-opengl && /tmp/giochi-opengl$EXTRA"
