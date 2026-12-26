#!/usr/bin/env bash
# Compila o módulo `mali_kbase` (fora da árvore) contra o kernel do build e o
# instala no rootfs. Só é chamado no modo experimental GIOCHI_WITH_LIBMALI=1.
#
# Uso:
#   scripts/libmali-kbase-build.sh <device-id> <work-dir> <kernel-build-dir> \
#        <cross-prefix> <assets-dir> <target-dir>
#
# O módulo vem de rocknix/mali_kbase (commit pinado em config/libmali.json),
# com os patches do SoC que ficam em config/libmali/mali-kbase-patches/<soc>/.
# O vermagic do .ko tem de casar com o `kernel.release` do build; se não casar
# o `insmod` falharia no aparelho com "invalid module format", e o build não
# pode ficar verde.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEVICE_ID="${1:-}"
WORK_DIR="${2:-}"
KDIR="${3:-}"
CROSS="${4:-}"
ASSETS="${5:-}"
TARGET_DIR="${6:-}"

if [[ -z "$DEVICE_ID" || -z "$WORK_DIR" || -z "$KDIR" || -z "$CROSS" || -z "$ASSETS" || -z "$TARGET_DIR" ]]; then
  echo "Uso: scripts/libmali-kbase-build.sh <device-id> <work-dir> <kernel-build-dir> <cross-prefix> <assets-dir> <target-dir>" >&2
  exit 2
fi

info() {
  node "$ROOT/scripts/libmali-info.mjs" "$DEVICE_ID" "$1"
}

SOC="$(info soc)"
KBASE_COMMIT="$(info kbase-commit)"
KBASE_TAR="$ASSETS/mali_kbase-$KBASE_COMMIT.tar.gz"
PATCH_DIR="$ROOT/config/libmali/mali-kbase-patches/$SOC"

if [[ ! -f "$KBASE_TAR" ]]; then
  echo "libmali: ERRO — tarball do mali_kbase ausente: $KBASE_TAR" >&2
  exit 1
fi
if [[ ! -d "$PATCH_DIR" ]]; then
  echo "libmali: ERRO — sem patches de mali_kbase para $SOC em $PATCH_DIR" >&2
  exit 1
fi
if [[ ! -f "$KDIR/Module.symvers" ]] || [[ ! -f "$KDIR/include/config/kernel.release" ]]; then
  echo "libmali: ERRO — árvore do kernel não está construída (sem Module.symvers): $KDIR" >&2
  exit 1
fi
if [[ ! -f "$KDIR/.config" ]]; then
  echo "libmali: ERRO — .config do kernel ausente em $KDIR" >&2
  exit 1
fi

KERNEL_RELEASE="$(cat "$KDIR/include/config/kernel.release")"
if [[ ! -x "${CROSS}gcc" ]]; then
  echo "libmali: ERRO — cross-compiler ausente: ${CROSS}gcc" >&2
  exit 1
fi

SRC="$WORK_DIR/src"
rm -rf "$SRC"
mkdir -p "$SRC"
tar -xzf "$KBASE_TAR" -C "$SRC" --strip-components=1

# Os patches do SoC são aplicados em ordem e SEM fuzz: um patch que só aplica
# com fuzz esconde contexto que mudou e é o primeiro a quebrar no build real.
mapfile -t PATCHES < <(find "$PATCH_DIR" -maxdepth 1 -type f -name '*.patch' | sort)
if [[ ${#PATCHES[@]} -eq 0 ]]; then
  echo "libmali: ERRO — nenhum patch para $SOC em $PATCH_DIR" >&2
  exit 1
fi
for p in "${PATCHES[@]}"; do
  if ! patch -d "$SRC" -p1 -F0 -g0 --no-backup-if-mismatch -i "$p" >/dev/null; then
    echo "libmali: ERRO — patch de mali_kbase não aplica: $p" >&2
    exit 1
  fi
done
echo "libmali: mali_kbase ($SOC) com ${#PATCHES[@]} patch(es) aplicado(s)"

MIDGARD="$SRC/product/kernel/drivers/gpu/arm/midgard"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"
make -C "$MIDGARD" -j"$JOBS" \
  KDIR="$KDIR" ARCH=arm64 CROSS_COMPILE="$CROSS" \
  CONFIG_MALI_MIDGARD=m CONFIG_MALI_PLATFORM_NAME=devicetree CONFIG_MALI_REAL_HW=y \
  >"$WORK_DIR/make.log" 2>&1 || {
    echo "libmali: ERRO — falha ao compilar mali_kbase; últimas linhas:" >&2
    tail -40 "$WORK_DIR/make.log" >&2 || true
    exit 1
  }

KO="$MIDGARD/mali_kbase.ko"
if [[ ! -s "$KO" ]]; then
  echo "libmali: ERRO — mali_kbase.ko não foi gerado" >&2
  exit 1
fi
if ! grep -aq "vermagic=$KERNEL_RELEASE" "$KO"; then
  echo "libmali: ERRO — mali_kbase.ko não é do kernel $KERNEL_RELEASE (vermagic diferente)" >&2
  exit 1
fi

DEST_DIR="$TARGET_DIR/lib/modules/$KERNEL_RELEASE/extra"
mkdir -p "$DEST_DIR"
cp -f "$KO" "$DEST_DIR/mali_kbase.ko"
chmod 0644 "$DEST_DIR/mali_kbase.ko"
echo "libmali: mali_kbase.ko instalado em /lib/modules/$KERNEL_RELEASE/extra/ ($(wc -c < "$DEST_DIR/mali_kbase.ko") bytes)"
