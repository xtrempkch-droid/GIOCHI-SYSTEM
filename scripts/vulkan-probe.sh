#!/usr/bin/env bash
# ============================================================
# vulkan-probe.sh — o panvk do Mesa 24.0.9 abre a GPU, e executa?
# ============================================================
#
# giochi-system:help:begin
# Uso:
#   bash scripts/vulkan-probe.sh                # só compila o probe
#   bash scripts/vulkan-probe.sh --run [ip]     # envia para /tmp/vk e roda
# giochi-system:help:end
#
# ## Para que serve
#
# A pergunta "o panfrost tem Vulkan (panvk) e parece estável, vale pôr no
# projeto?" tem três respostas diferentes, e é preciso separar:
#
#   "a biblioteca existe"  ×  "cria device"  ×  "a GPU executa e o resultado
#   chega ao host"
#
# O `docs/avaliacao-panvk.md` registra a medição de 21/12/2026 no X55. Este
# script é o que permite refazê-la:
#
#   sem o override   -> o panvk responde VK_ERROR_INCOMPATIBLE_DRIVER e o
#                       enumerador vê **zero** devices ("panvk is not a
#                       conformant vulkan implementation, testing use only");
#   --enum           -> com `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1`:
#                       `Mali-G52 r1 (Panfrost)`, api 1.0.274;
#   --clear-img      -> `vkCmdClearColorImage` + copy + fence + leitura do
#                       staging: `64,128,191,255` (PASS — a GPU executa);
#   (sem modo)       -> render pass com `loadOp = CLEAR` e NENHUM draw:
#                       `0,0,0,0` (FAIL no panvk 24.0.9 — o clear só sai no
#                       job de fragmento, que só nasce depois de um draw).
#
# ## O que ele precisa no work (e NÃO entra na imagem)
#
# O Buildroot 2025.02 não tem símbolo para o panvk (`package/mesa3d/Config.in`
# só tem broadcom/intel/swrast/virtio). Para medir foi preciso, no work local:
#
#   BR2_PACKAGE_VULKAN_LOADER=y no .config do work e `make vulkan-loader`
#       -> $WORK/target/usr/lib/libvulkan.so.1.3.262 + vulkan-headers
#   no build dir do mesa3d-24.0.9:
#       meson configure . -Dvulkan-drivers=panfrost
#       ninja src/panfrost/vulkan/libvulkan_panfrost.so
#
# Nada disso é commitado: o probe só LÊ os artefatos que já estão no work.
#
# ## Onde ele mexe no aparelho
#
# Copia quatro arquivos para `/tmp/vk` (tmpfs: somem no reboot) e roda de lá
# com `LD_LIBRARY_PATH=/tmp/vk` e `VK_ICD_FILENAMES=/tmp/vk/panfrost_icd.json`.
# Não toca em `/usr`, no launcher nem no DRM: é 100% offscreen.

set -euo pipefail

ajuda() {
    awk '/^# giochi-system:help:begin$/ { d = 1; next }
         /^# giochi-system:help:end$/   { exit }
         d                              { sub(/^# ?/, ""); print }' "$0"
}

MODO=""
HOST=""
while [ $# -gt 0 ]; do
    case "$1" in
        --help|-h) ajuda; exit 0 ;;
        --run) MODO="run"; shift ;;
        -*) echo "ERRO: opção desconhecida: $1" >&2; exit 2 ;;
        *) HOST="$1"; shift ;;
    esac
done

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$REPO_ROOT/scripts/vulkan-probe.c"
DEVICE="${GIOCHI_DEVICE:-powkiddy-x55}"
WORK="${GIOCHI_WORK:-$HOME/.cache/giochi-system/work/$DEVICE/build}"
OUT_DIR="$REPO_ROOT/out/$DEVICE"
OUT="$OUT_DIR/vulkan-probe"

[ -f "$SRC" ] || { echo "ERRO: $SRC não existe" >&2; exit 1; }
[ -d "$WORK" ] || {
    echo "ERRO: work não encontrado: $WORK" >&2
    echo "      (GIOCHI_WORK aponta para o diretório build do aparelho)" >&2
    exit 1
}

CC=""
for c in "$WORK"/host/bin/*-buildroot-linux-gnu-gcc; do
    [ -x "$c" ] && CC="$c" && break
done
[ -n "$CC" ] || { echo "ERRO: cross-toolchain não encontrado em $WORK/host/bin" >&2; exit 1; }

INC=""
for d in "$WORK"/build/vulkan-headers-*/include; do
    [ -f "$d/vulkan/vulkan.h" ] && INC="$d" && break
done
[ -n "$INC" ] || {
    echo "ERRO: vulkan-headers ausente no work." >&2
    echo "      Ligue BR2_PACKAGE_VULKAN_LOADER=y no .config do work e rode: make vulkan-loader" >&2
    exit 1
}

LOADER=""
for l in "$WORK"/target/usr/lib/libvulkan.so.1.*; do
    [ -f "$l" ] && LOADER="$l" && break
done
[ -n "$LOADER" ] || {
    echo "ERRO: libvulkan.so.1 ausente em $WORK/target/usr/lib." >&2
    echo "      Ligue BR2_PACKAGE_VULKAN_LOADER=y no .config do work e rode: make vulkan-loader" >&2
    exit 1
}

PANVK=""
for p in "$WORK"/build/mesa3d-*/build/src/panfrost/vulkan/libvulkan_panfrost.so; do
    [ -f "$p" ] && PANVK="$p" && break
done
[ -n "$PANVK" ] || {
    echo "ERRO: libvulkan_panfrost.so não foi construído no build do mesa3d." >&2
    echo "      No build dir do mesa3d-24.0.9:" >&2
    echo "        meson configure . -Dvulkan-drivers=panfrost" >&2
    echo "        ninja src/panfrost/vulkan/libvulkan_panfrost.so" >&2
    exit 1
}

mkdir -p "$OUT_DIR"
echo "CC      = $CC"
echo "headers = $INC"
echo "loader  = $LOADER"
echo "panvk   = $PANVK"

"$CC" -O2 -Wall -Wextra -Wno-missing-field-initializers -o "$OUT" "$SRC" \
    -I"$INC" -L"$WORK/target/usr/lib" -lvulkan -Wl,-rpath,/usr/lib \
    || { echo "ERRO: compilação falhou" >&2; exit 1; }

echo "binário: $OUT"

if [ "$MODO" != "run" ]; then
    echo
    echo "Para rodar no aparelho:"
    echo "  bash $0 --run ${HOST:-10.55.0.2}"
    exit 0
fi

HOST="${HOST:-10.55.0.2}"
STAGE="$OUT_DIR/vkstage"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp "$OUT" "$STAGE/vulkan-probe"
cp "$LOADER" "$STAGE/libvulkan.so.1"
cp "$PANVK" "$STAGE/libvulkan_panfrost.so"
cat > "$STAGE/panfrost_icd.json" <<'JSON'
{
    "ICD": {
        "api_version": "1.0.274",
        "library_path": "/tmp/vk/libvulkan_panfrost.so"
    },
    "file_format_version": "1.0.0"
}
JSON

echo
echo "=== enviando para root@$HOST:/tmp/vk ==="
ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ConnectTimeout=10 "root@$HOST" 'mkdir -p /tmp/vk'
scp -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ConnectTimeout=10 "$STAGE"/* "root@$HOST:/tmp/vk/" >/dev/null || {
    echo "ERRO: scp falhou" >&2
    exit 1
}

echo
echo "=== rodando no aparelho ==="
ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ConnectTimeout=10 "root@$HOST" '
    cd /tmp/vk
    chmod +x vulkan-probe
    export LD_LIBRARY_PATH=/tmp/vk
    export VK_ICD_FILENAMES=/tmp/vk/panfrost_icd.json

    echo "--- 1. sem o override (esperado: devices: 0)"
    ./vulkan-probe --enum || true

    echo "--- 2. com PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1 (esperado: Mali-G52 r1)"
    PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1 ./vulkan-probe --enum || true

    echo "--- 3. clear por vkCmdClearColorImage (esperado PASS 64,128,191,255)"
    PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1 ./vulkan-probe --clear-img || true

    echo "--- 4. render pass loadOp=CLEAR sem draw (esperado FALHOU no Mesa 24.0.9)"
    PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1 ./vulkan-probe || true
'
