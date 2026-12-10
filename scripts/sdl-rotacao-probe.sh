#!/bin/sh
# ============================================================
# sdl-rotacao-probe.sh — o giro de painel do SDL3 está do lado certo?
# ============================================================
#
# O `docs/evaluacao-ppsspp.md` §4-C registra "KMSDRM: painel 'Left Side Up' ->
# apresentar girado 270 graus" no log do PPSSPP. Isso é a INTENÇÃO do toolkit.
# Um sinal trocado na fórmula dá 270 no sentido errado, e o sintoma — tela de
# cabeça para baixo — parece igual a "não girou" numa cena de jogo qualquer.
#
# O `.c` desenha um padrão assimétrico (4 quadrantes + barra no topo) e segura a
# tela; `scripts/drm-capture` lê o scanout e a captura é girada para a vista do
# usuário. Os cantos têm de aparecer como:
#
#     VERMELHO sup-esq   VERDE   sup-dir
#     AZUL     inf-esq   MAGENTA inf-dir
#
# **Linka no SDL3 do pacote** (`out/ppsspp/deps/usr`), não no sysroot: o sysroot
# do Buildroot 2025.02 não tem SDL3, e é exatamente o SDL3 que o PPSSPP usa —
# com o nosso patch de rotação — que precisa ser medido.
#
# Uso:
#   bash scripts/sdl-rotacao-probe.sh                    # só compila
#   bash scripts/sdl-rotacao-probe.sh --run              # compila, envia e roda
#   bash scripts/sdl-rotacao-probe.sh --run 10.55.0.2 25 # 25 s de tela
#
# ATENÇÃO: KMSDRM é exclusivo. Com o launcher no ar, use
#   /run/giochi/dev-free-console   (o mecanismo do §12.78)
# ou pare o serviço. O probe **não** mexe no DRM sozinho.

set -eu

HOST="${2:-10.55.0.2}"
SEGUNDOS="${3:-25}"
MODE="${1:-}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$REPO_ROOT/scripts/sdl-rotacao-probe.c"
DEPS="$REPO_ROOT/out/ppsspp/deps/usr"
OUT="$REPO_ROOT/out/ppsspp/sdl-rotacao-probe"

[ -f "$SRC" ] || { echo "ERRO: $SRC não existe" >&2; exit 1; }
[ -d "$DEPS/include/SDL3" ] || {
    echo "ERRO: $DEPS/include/SDL3 não existe." >&2
    echo "      O SDL3 vem do build do PPSSPP. Rode primeiro:" >&2
    echo "      bash scripts/ppsspp-build.sh powkiddy-x55 --local" >&2
    exit 1
}

CC=""
for d in "$HOME"/.cache/giochi-system/work/*/build/host/bin; do
    for c in "$d"/*-buildroot-linux-gnu-gcc; do
        [ -x "$c" ] && CC="$c" && break
    done
    [ -n "$CC" ] && break
done
[ -n "$CC" ] || { echo "ERRO: cross-toolchain não encontrado em work/*/build/host/bin" >&2; exit 1; }

# O SDL3 precisa do sysroot do aparelho para os headers de sistema (libc, EGL,
# GLESv2). Os do SDL3 vêm do prefixo que compilamos.
SYSROOT=""
for d in "$HOME"/.cache/giochi-system/work/*/build/host/*-buildroot-linux-gnu/sysroot; do
    [ -d "$d/usr/include/EGL" ] && SYSROOT="$d" && break
done
[ -n "$SYSROOT" ] || { echo "ERRO: sysroot não encontrado" >&2; exit 1; }

mkdir -p "$(dirname "$OUT")"
echo "CC      = $CC"
echo "sysroot = $SYSROOT"
echo "SDL3    = $DEPS"

"$CC" -O2 -Wall -Wextra -o "$OUT" "$SRC" \
    --sysroot="$SYSROOT" \
    -I"$DEPS/include" -I"$DEPS/include/SDL3" -D_REENTRANT \
    -L"$DEPS/lib" -lSDL3 \
    || { echo "ERRO: compilação falhou" >&2; exit 1; }

echo "binário: $OUT"
file "$OUT" 2>/dev/null || true

echo
echo "Como ler o resultado (captura girada 90 horario):"
echo "  barra BRANCA no topo      -> o 'para cima' do app está certo"
echo "  VERMELHO sup-esq / VERDE sup-dir   -> os quadrantes não inverteram"
echo "  barra embaixo ou cores trocadas    -> a fórmula do patch está girada"

if [ "$MODE" != "--run" ]; then
    echo
    echo "Para rodar no aparelho (com o DRM livre):"
    echo "  bash $0 --run $HOST $SEGUNDOS"
    exit 0
fi

# O `drm-capture` é o leitor do scanout. Compilar e enviar aqui evita a
# armadilha de assumir que ele já está no aparelho — e ele é de propósito o
# mesmo binário que o §12.95 usou, para as duas medições serem comparáveis.
CAPTURA="$REPO_ROOT/out/powkiddy-x55/drm-capture"
if [ ! -x "$CAPTURA" ]; then
    echo
    echo "=== compilando o drm-capture (leitor do scanout) ==="
    bash "$REPO_ROOT/scripts/drm-capture.sh" powkiddy-x55 >/dev/null 2>&1 || true
fi

echo
echo "=== enviando para root@$HOST ==="
if [ -x "$CAPTURA" ]; then
    scp -o StrictHostKeyChecking=no -o ConnectTimeout=10 \
        "$CAPTURA" "root@$HOST:/tmp/drm-capture" >/dev/null 2>&1 || true
fi
# As duas libs do pacote viajam junto: elas são o objeto da medição.
for lib in "$DEPS"/lib/libSDL3.so.0*; do
    [ -f "$lib" ] || continue
    scp -o StrictHostKeyChecking=no -o ConnectTimeout=10 \
        "$lib" "root@$HOST:/tmp/$(basename "$lib")" >/dev/null || {
        echo "ERRO: scp de $lib falhou" >&2; exit 1; }
done
scp -o StrictHostKeyChecking=no -o ConnectTimeout=10 \
    "$OUT" "root@$HOST:/tmp/sdl-rotacao-probe" >/dev/null || {
    echo "ERRO: scp do probe falhou" >&2; exit 1; }

ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 "root@$HOST" \
    "set -e
     mkdir -p /tmp/sdl3
     mv /tmp/libSDL3.so.0* /tmp/sdl3/ 2>/dev/null || true
     chmod +x /tmp/sdl-rotacao-probe
     LD_LIBRARY_PATH=/tmp/sdl3 /tmp/sdl-rotacao-probe --segundos $SEGUNDOS &
     sleep 3
     /tmp/drm-capture --out /tmp/rot.ppm
     wait"
