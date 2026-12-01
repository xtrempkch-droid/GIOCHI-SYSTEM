#!/usr/bin/env bash
# ============================================================
# Giochi System — força um job de GPU que nunca termina (exercita o reset)
# ============================================================
# giochi-system:help:begin
# Uso:
#   bash scripts/gpu-hang.sh powkiddy-x55            # só compila
#   bash scripts/gpu-hang.sh powkiddy-x55 --run      # compila, envia e roda
#   bash scripts/gpu-hang.sh powkiddy-x55 --run 10.55.0.2
#   bash scripts/gpu-hang.sh powkiddy-x55 --run --iteracoes 1e7 --lado 128
#
# Existe para provar, de propósito, o caminho de reset do panfrost — o que só
# aparecia quando um jogo de terceiro travava a GPU (issue #9, medido no X55 em
# 01/12/2026).
#
# O QUE CADA RESULTADO SIGNIFICA
#
#   glFinish RETORNOU      o kernel sinalizou a fence. É o comportamento
#                          correto: o app morre com erro, o sistema continua.
#   morto pelo timeout     a fence NÃO foi sinalizada. Antes da correção isto
#                          era o esperado: o kworker do `panfrost-reset` morria
#                          no Oops e ninguém sinalizava nada.
#   sem EGL                não chegou a falar com a GPU (permissão em /dev/dri,
#                          ou a GPU já está travada de um teste anterior).
#
# DEPOIS DE RODAR: o kernel pode ter um kworker morto e a GPU inutilizável até o
# reboot. `dmesg | grep -A20 "gpu sched timeout"` mostra o que aconteceu, e
# `giochi-selftest` mostra se o 3D voltou.
# giochi-system:help:end
# ============================================================

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

case "${1:-}" in
  -h|--help)
    sed -n '/giochi-system:help:begin/,/giochi-system:help:end/p' "$0" |
      sed '1d;$d;s/^# \{0,1\}//'
    exit 0
    ;;
esac

DEVICE="${1:-}"
[ -n "$DEVICE" ] || {
  echo "uso: $0 <device-id> [--run [ip] [--iteracoes N] [--lado PX]]" >&2
  exit 2
}
shift

MODE="build"
SSH_HOST=""
EXTRA=()
while (($#)); do
  case "$1" in
    --run)
      MODE="run"
      # O próximo argumento só é endereço se não for opção.
      if (($# >= 2)) && [[ "$2" != --* ]]; then
        SSH_HOST="$2"
        shift
      fi
      ;;
    --iteracoes|--lado)
      EXTRA+=("$1" "${2:?$1 precisa de um valor}")
      shift
      ;;
    *)
      echo "ERRO: opção desconhecida: $1" >&2
      exit 2
      ;;
  esac
  shift
done

WORK_ROOT="${GIOCHI_SYSTEM_WORK_DIR:-$HOME/.cache/giochi-system/work}"
WORK="$WORK_ROOT/$DEVICE"
SRC="$REPO_ROOT/scripts/gpu-hang.c"
OUTDIR="$REPO_ROOT/out/$DEVICE"
BIN="$OUTDIR/gpu-hang"

[ -f "$SRC" ] || { echo "ERRO: $SRC não existe" >&2; exit 1; }
[ -d "$WORK/build/host/bin" ] || {
  echo "ERRO: $WORK/build/host/bin não existe." >&2
  echo "      O cross-toolchain vem do build. Rode o build do aparelho antes." >&2
  exit 1
}

CC=""
for c in "$WORK"/build/host/bin/*-buildroot-linux-gnu-gcc; do
  [ -x "$c" ] && CC="$c" && break
done
[ -n "$CC" ] || { echo "ERRO: nenhum *-buildroot-linux-gnu-gcc em $WORK/build/host/bin" >&2; exit 1; }

mkdir -p "$OUTDIR"

# Link DINÂMICO de propósito: o que se quer exercitar é o panfrost do APARELHO,
# através da Mesa da imagem — não uma cópia do sysroot embutida (§12.51).
"$CC" -O2 -Wall -Wextra -o "$BIN" "$SRC" -lEGL -lGLESv2 \
  || { echo "ERRO: compilação falhou" >&2; exit 1; }

echo "binário: $BIN"
ls -l "$BIN"

[ "$MODE" = "run" ] || exit 0

SSH_HOST="${SSH_HOST:-10.55.0.2}"
run_ssh() {
  ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
    -o ConnectTimeout=8 "root@$SSH_HOST" "$@"
}

# O aparelho é identificado pelo `device=` da imagem, não pelo IP: 10.55.0.2 é
# compartilhado por projeto (AGENTS §12.64) e o teste errado mede o aparelho
# errado.
echo
echo "conferindo o aparelho em $SSH_HOST..."
REAL="$(run_ssh 'sed -n "s/^device=//p" /etc/giochi/build-info.txt' 2>/dev/null || true)"
if [ -z "$REAL" ]; then
  echo "ERRO: não consegui ler /etc/giochi/build-info.txt em $SSH_HOST" >&2
  exit 1
fi
echo "  device na imagem: $REAL"
if [ "$REAL" != "$DEVICE" ]; then
  # R35S e X55 respondem ao MESMO IP. Trocar um pelo outro é o defeito que o
  # §12.64 descreve; aqui ele aborta antes de travar a GPU de quem está usando.
  echo "ERRO: pedi $DEVICE e o aparelho em $SSH_HOST é '$REAL'." >&2
  echo "      Confira o cabo, ou passe o IP certo como segundo argumento." >&2
  exit 1
fi

echo
echo "enviando..."
scp -q -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
  "$BIN" "root@$SSH_HOST:/tmp/gpu-hang"

# O `timeout` é o instrumento: se ele matar o programa, é porque a fence nunca
# foi sinalizada. 30 s é folgado — o timeout do kernel é 500 ms.
echo
echo "=== rodando (timeout de 30 s do lado de fora) ==="
set +e
run_ssh "dmesg -c >/dev/null 2>&1; timeout 30 /tmp/gpu-hang ${EXTRA[*]:-} ; echo \"RC=\$?\""
RC=$?
set -e

echo
echo "=== o que o kernel disse ==="
run_ssh 'dmesg | grep -E "gpu sched timeout|panfrost|Internal error|Call trace|dma_fence" | head -30'
echo
echo "=== estado dos processos ==="
run_ssh 'for p in /proc/[0-9]*; do c=$(tr "\0" " " < $p/cmdline 2>/dev/null); case "$c" in *gpu-hang*) echo "$(basename $p): $c | wchan=$(cat $p/wchan 2>/dev/null)";; esac; done; echo "(fim)"'

exit $RC
