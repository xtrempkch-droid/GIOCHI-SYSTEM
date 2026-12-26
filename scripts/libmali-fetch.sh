#!/usr/bin/env bash
# Baixa e confere os arquivos do driver EXPERIMENTAL libmali.
#
# Uso: scripts/libmali-fetch.sh <device-id> <destino>
#
# O que baixa (e confere por sha256 antes de usar):
#   - libmali-bifrost-<gpu>-g29p1.so   o userspace da ARM (GLES 3.2)
#   - END_USER_LICENCE_AGREEMENT.txt    a licença que acompanha o blob
#   - mali_kbase-<commit>.tar.gz        o módulo de kernel (fora da árvore)
#
# O cache mora em $BUILDROOT_DL_DIR/libmali para o cache de CI o reaproveitar.
# Um arquivo já presente com o hash certo não é baixado de novo.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEVICE_ID="${1:-}"
DEST="${2:-}"

if [[ -z "$DEVICE_ID" || -z "$DEST" ]]; then
  echo "Uso: scripts/libmali-fetch.sh <device-id> <destino>" >&2
  exit 2
fi

info() {
  node "$ROOT/scripts/libmali-info.mjs" "$DEVICE_ID" "$1"
}

BLOB="$(info blob)"
BLOB_URL="$(info blob-url)"
BLOB_SHA="$(info blob-sha256)"
EULA_FILE="$(info eula-file)"
EULA_URL="$(info eula-url)"
EULA_SHA="$(info eula-sha256)"
KBASE_SHA="$(info kbase-sha256)"
KBASE_COMMIT="$(info kbase-commit)"
KBASE_URL="$(info kbase-url)"
KBASE_TAR="mali_kbase-$KBASE_COMMIT.tar.gz"

mkdir -p "$DEST"

verifica_sha() {
  local arquivo="$1" esperado="$2"
  [[ -f "$arquivo" ]] || return 1
  printf '%s  %s\n' "$esperado" "$arquivo" | sha256sum -c --status - 2>/dev/null
}

baixa_confere() {
  local url="$1" sha="$2" destino="$3"
  if verifica_sha "$destino" "$sha"; then
    echo "libmali: cache ok $(basename "$destino")"
    return 0
  fi
  if [[ -e "$destino" ]]; then
    echo "libmali: hash divergente no cache, baixando de novo: $(basename "$destino")" >&2
  fi
  local tmp="$destino.part-$$"
  rm -f "$tmp"
  echo "libmali: baixando $(basename "$destino") ..."
  if ! curl -fsSL --retry 3 --retry-delay 2 -o "$tmp" "$url"; then
    rm -f "$tmp"
    echo "libmali: ERRO ao baixar $url" >&2
    return 1
  fi
  if ! verifica_sha "$tmp" "$sha"; then
    rm -f "$tmp"
    echo "libmali: ERRO — sha256 de $(basename "$destino") NÃO confere." >&2
    echo "  esperado: $sha" >&2
    exit 1
  fi
  mv -f "$tmp" "$destino"
}

baixa_confere "$BLOB_URL" "$BLOB_SHA" "$DEST/$BLOB"
baixa_confere "$EULA_URL" "$EULA_SHA" "$DEST/$EULA_FILE"
baixa_confere "$KBASE_URL" "$KBASE_SHA" "$DEST/$KBASE_TAR"

echo "libmali: ativos prontos em $DEST"
