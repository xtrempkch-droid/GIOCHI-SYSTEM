#!/usr/bin/env bash
# ============================================================
# vulkan-probe.sh — o panvk do Mesa 26.3.3 abre a GPU, e executa?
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
# O `docs/avaliacao-panvk.md` registra as duas medições no X55: a do Mesa
# 24.0.9 (21/12/2026, driver recusado sem override e clear por render pass
# falhando) e a do Mesa 26.3.3 (26/12/2026, PanVK 1.3.363 habilitado na
# Bifrost v7). Este script é o que permite refazê-las:
#
#   --enum       -> 26.3.3: `Mali-G52 r1 MC1`, api 1.3.363, 1 device, SEM
#                   variável de ambiente (24.0.9: zero devices sem
#                   `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1`);
#   --clear-img  -> `vkCmdClearColorImage` + copy + fence + leitura do
#                   staging: `64,128,191,255` (PASS desde o 24.0.9);
#   (sem modo)   -> render pass com `loadOp = CLEAR` e NENHUM draw:
#                   `64,128,191,255` (PASS no 26.3.3; FALHAVA no 24.0.9, onde
#                   o clear só saía junto do job de fragmento de um draw).
#
# ## O que ele lê do work
#
# Com a integração do Mesa 26.3.3 (`BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y`),
# o próprio build do aparelho constrói tudo: vulkan-loader, vulkan-headers e o
# `libvulkan_panfrost.so` dentro de `$WORK/build/mesa3d-26.3.3/build`. O probe
# só LÊ esses artefatos e o ICD json gerado pelo Mesa.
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
    echo "      Confira BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y no aparelho" >&2
    echo "      (buildroot-external/Config.in) e refaça o build do mesa3d 26.3.3." >&2
    exit 1
}

ICD_SRC=""
for j in "$WORK"/build/mesa3d-*/build/src/panfrost/vulkan/panfrost_icd.*.json; do
    [ -f "$j" ] && ICD_SRC="$j" && break
done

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
if [ -n "$ICD_SRC" ]; then
    sed 's#"library_path": "[^"]*"#"library_path": "/tmp/vk/libvulkan_panfrost.so"#' \
        "$ICD_SRC" > "$STAGE/panfrost_icd.json"
else
    cat > "$STAGE/panfrost_icd.json" <<'JSON'
{
    "ICD": {
        "api_version": "1.3.363",
        "library_arch": "64",
        "library_path": "/tmp/vk/libvulkan_panfrost.so"
    },
    "file_format_version": "1.0.1"
}
JSON
fi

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

    echo "--- 1. device sem override (esperado: 1 device, Mali-G52, api 1.3.363)"
    ./vulkan-probe --enum || true

    echo "--- 2. clear por vkCmdClearColorImage (esperado PASS 64,128,191,255)"
    ./vulkan-probe --clear-img || true

    echo "--- 3. render pass loadOp=CLEAR sem draw (esperado PASS no Mesa 26.3.3)"
    ./vulkan-probe || true
'
