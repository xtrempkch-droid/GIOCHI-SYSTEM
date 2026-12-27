#!/usr/bin/env bash
# ============================================================
# Giochi System — build de uma imagem Buildroot para um device
# ============================================================
# Uso:
#   bash scripts/build-device.sh <device-id>
#
# Variáveis úteis:
#   BUILDROOT_VERSION     sobrescreve buildroot.version
#   ROOT_PASSWORD          senha de root (padrão: giochi-dev)
#   GIOCHI_SYSTEM_WORK_DIR    diretório de trabalho (padrão: /tmp/giochi-system-work)
#   GIOCHI_SYSTEM_CACHE_DIR   cache de downloads (padrão: /tmp/giochi-system-cache)
#   GIOCHI_SYSTEM_OUT_DIR     saída (padrão: <repo>/out/<device>)
#   JOBS                   paralelismo do make (padrão: nproc)
#   ALLOW_DRAFT=1          permite tentar um device draft
#   GIOCHI_SYSTEM_KEEP_WORK=1     retoma um build existente em vez de apagar
#   GIOCHI_WITH_GODOT=1           compositor Wayland + eudev (não incremental)
#   GIOCHI_WITH_COMPAT=1          X11/Wayland para jogos de desktop (cage +
#                                 Xwayland + Mesa GLX; inclui o godot.fragment)
#   GIOCHI_WITH_LIBMALI=1         driver de GPU EXPERIMENTAL libmali (GLES 3.2;
#                                 desliga panfrost neste build — só RK3566/RK3326)
#   GIOCHI_WITH_MESA_ALPHA=1      pilha gráfica ALFA: Mesa 26.3.3 do fork
#                                 (GL 3.3 Core + PanVK na Bifrost v7). Sem a
#                                 flag o build usa o Mesa 24.0.9 do Buildroot,
#                                 que é o PADRÃO estável (não incremental)
#   GIOCHI_SYSTEM_SDK=1           gera o tarball do SDK e o põe em out/<device>/
#   GIOCHI_SYSTEM_EXTRA_OVERLAY   pasta acrescentada como último overlay (apps
#                                 do Giochi os); relativa ao repo ou absoluta
#
# A árvore `buildroot-external/` é sempre passada ao Buildroot por `BR2_EXTERNAL`
# (ver o comentário no topo do script: mora lá o `--enable-video-dummy` do SDL2).
# ============================================================

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEVICE_ID="${1:-}"

# ---------------------------------------------------------------
# Árvore br2-external — incluída DEPOIS das receitas de pacote.
#
# O `config/package-overrides.mk` (BR2_PACKAGE_OVERRIDE_FILE) é incluído ANTES
# (`Makefile:528` vs `:531`), então nele `VAR += opção` é apagado pela receita e
# `override VAR += opção` bloqueia os `+=` condicionais dela. O que ACRESCENTA
# opção às decisões do `.config` de cada aparelho precisa do `external.mk`,
# incluído em `Makefile:545`.
#
# Hoje mora lá UMA coisa: `SDL2_CONF_OPTS += --enable-video-dummy` (a receita
# desliga o dummy em opção fixa e não há símbolo de Kconfig para religar).
#
# O export é obrigatório em TODA invocação do make: o `Makefile:188` reconstrói
# `$(O)/.br2-external.mk` a partir desta variável, e sem ela o arquivo é zerado
# em silêncio — o pacote passa a ser construído sem o ajuste, e nada avisa.
#
# A checagem é aqui, cedo, e não na primeira compilação: faltar `external.desc`
# faz o Buildroot abortar com mensagem sobre o diretório, 40 minutos depois de o
# build começar.
# ---------------------------------------------------------------
BR2_EXTERNAL_DIR="$ROOT/buildroot-external"
for arquivo in external.desc external.mk Config.in; do
  if [[ ! -f "$BR2_EXTERNAL_DIR/$arquivo" ]]; then
    echo "ERRO: árvore br2-external incompleta: falta $BR2_EXTERNAL_DIR/$arquivo." >&2
    echo "Sem ela o SDL2 é construído sem o driver de vídeo dummy, e o build" >&2
    echo "fica verde — o defeito só aparece no teste headless da engine." >&2
    exit 2
  fi
done
export BR2_EXTERNAL="$BR2_EXTERNAL_DIR"

if [[ -z "$DEVICE_ID" ]]; then
  echo "Uso: bash scripts/build-device.sh <device-id>" >&2
  exit 2
fi

if [[ ! "$DEVICE_ID" =~ ^[a-z0-9][a-z0-9-]{1,62}$ ]]; then
  echo "ERRO: device-id inválido: $DEVICE_ID" >&2
  exit 2
fi

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "ERRO: o Buildroot precisa de Linux. Use Ubuntu/WSL2 ou o GitHub Actions." >&2
  exit 2
fi

for command in curl tar make node sha256sum cp grep sed; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "ERRO: comando ausente: $command" >&2
    exit 2
  fi
done

BUILDROOT_VERSION="${BUILDROOT_VERSION:-$(tr -d '[:space:]' < "$ROOT/buildroot.version")}"
if [[ ! "$BUILDROOT_VERSION" =~ ^[0-9]{4}\.[0-9]{2}(\.[0-9]+)?$ ]]; then
  echo "ERRO: BUILDROOT_VERSION inválido: $BUILDROOT_VERSION" >&2
  exit 2
fi

ENABLED="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" enabled)"
# ALLOW_DRAFT aceita 1/true/yes/on: a variável chega do `env:` do workflow como
# string, e comparar só com "1" já derrubou um build com "Dispositivo
# desabilitado" quando o valor era "true".
case "$(printf '%s' "${ALLOW_DRAFT:-0}" | tr '[:upper:]' '[:lower:]')" in
  1|true|yes|on) ALLOW_DRAFT_OK=1 ;;
  *) ALLOW_DRAFT_OK=0 ;;
esac
if [[ "$ENABLED" != "true" && "$ALLOW_DRAFT_OK" != "1" ]]; then
  echo "ERRO: $DEVICE_ID está desabilitado em device/devices.json." >&2
  echo "Habilite o device ou use ALLOW_DRAFT=1 para uma tentativa de desenvolvimento." >&2
  exit 2
fi

DEFCONFIG="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" defconfig)"
if [[ -z "$DEFCONFIG" ]]; then
  echo "ERRO: $DEVICE_ID não tem buildrootDefconfig definido." >&2
  echo "Preencha device.json antes de construir." >&2
  exit 2
fi

HOSTNAME_VALUE="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" hostname)"
DEVICE_NAME="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" name)"
DEVICE_ARCH="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" arch)"
DEVICE_FOLDER="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" folder)"
DEVICE_DIR="$ROOT/device/$DEVICE_FOLDER"
FRAGMENT="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" fragment)"
DEVICE_DOCS="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" docs)"

mapfile -t OVERLAYS < <(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" overlays)
mapfile -t ARTIFACTS < <(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" artifacts)

if [[ ${#OVERLAYS[@]} -eq 0 || ${#ARTIFACTS[@]} -eq 0 ]]; then
  echo "ERRO: overlays ou artefatos vazios para $DEVICE_ID." >&2
  exit 2
fi

ROOT_PASSWORD="${ROOT_PASSWORD:-giochi-dev}"
JOBS="${JOBS:-$(nproc)}"
if [[ ! "$JOBS" =~ ^[1-9][0-9]*$ ]]; then
  echo "ERRO: JOBS inválido: $JOBS" >&2
  exit 2
fi

CACHE_ROOT="${GIOCHI_SYSTEM_CACHE_DIR:-/tmp/giochi-system-cache}"
WORK_ROOT="${GIOCHI_SYSTEM_WORK_DIR:-/tmp/giochi-system-work}"
WORK_DIR="$WORK_ROOT/$DEVICE_ID"
BUILD_DIR="$WORK_DIR/build"
OVERLAY_STAGE="$BUILD_DIR/giochi-system-overlays"
DOWNLOAD_DIR="$CACHE_ROOT/downloads"
BUILDROOT_DL_DIR="$CACHE_ROOT/dl"
OUT_DIR="${GIOCHI_SYSTEM_OUT_DIR:-$ROOT/out/$DEVICE_ID}"
LOG_FILE="$WORK_DIR/build.log"
TARBALL="$DOWNLOAD_DIR/buildroot-$BUILDROOT_VERSION.tar.gz"
BUILDROOT_URL="${BUILDROOT_URL:-https://buildroot.org/downloads/buildroot-$BUILDROOT_VERSION.tar.gz}"
CCACHE_DIR="${GIOCHI_SYSTEM_CCACHE_DIR:-$CACHE_ROOT/ccache}"
MIN_FREE_GB="${GIOCHI_SYSTEM_MIN_FREE_GB:-15}"

if ! [[ "$MIN_FREE_GB" =~ ^[0-9]+$ ]]; then
  echo "ERRO: GIOCHI_SYSTEM_MIN_FREE_GB inválido: $MIN_FREE_GB" >&2
  exit 2
fi

# Buildroot trata BR2_ROOTFS_OVERLAY, BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES e
# BR2_LINUX_KERNEL_PATCH como listas separadas por espaço. Um caminho com
# espaço no repositório (ou no diretório de trabalho) faz o Buildroot procurar
# metade de um caminho e falhar com erro que não cita a causa. Melhor dizer o
# que é, na hora.
case "$ROOT" in
  *" "*)
    echo "ERRO: o caminho do repositório tem espaço:" >&2
    echo "  $ROOT" >&2
    echo "O Buildroot separa essas opções por espaço. Copie o repositório para" >&2
    echo "um caminho sem espaços (ex.: ~/giochi-system) e rode de novo." >&2
    exit 2
    ;;
esac

echo "Giochi System"
echo "  device:    $DEVICE_ID ($DEVICE_NAME)"
echo "  arch:      $DEVICE_ARCH"
echo "  buildroot: $BUILDROOT_VERSION"
echo "  work:      $WORK_DIR"
echo "  cache:     $CACHE_ROOT"
echo "  out:       $OUT_DIR"
echo "  external:  $BR2_EXTERNAL"
echo

# O `out/<device>/` NÃO é apagado aqui: ele é limpo só na hora de coletar os
# artefatos, no fim do build. A versão anterior fazia `rm -rf "$OUT_DIR"` neste
# ponto, e o efeito era o pior possível num projeto cujo build leva 1–3 h: um
# build que falhasse no `make` (ou no `assert-config`, ou no `assert-kernel`)
# levava junto a última imagem que funcionava — e o `/out/_anterior-x55-…` que
# aparece na documentação foi criado **à mão** justamente por causa disso.
#
# Nada é escrito em `out/` antes da coleta, então adiar a limpeza não muda mais
# nada do build. O que muda é o estado depois de uma falha: o artefato anterior
# continua lá, inteiro, com o `SHA256SUMS` dele.
# ── driver de GPU EXPERIMENTAL libmali ───────────────────────
# Opt-in: o padrão do projeto continua sendo Mesa/panfrost. Com
# GIOCHI_WITH_LIBMALI=1 o kernel vai SEM panfrost (o fragmento opt-in desliga
# CONFIG_DRM_PANFROST), o post-build troca o userspace EGL/GLES/GBM pelo blob
# da ARM (GLES 3.2 com geometry shader) e compila o módulo mali_kbase fora da
# árvore. Só os aparelhos declarados em config/libmali.json têm blob/patches.
WITH_LIBMALI="${GIOCHI_WITH_LIBMALI:-0}"
case "${WITH_LIBMALI,,}" in
  1|true|yes|on) WITH_LIBMALI=1 ;;
  *) WITH_LIBMALI=0 ;;
esac
LIBMALI_SOC=""
LIBMALI_PATCH_DIR=""
LIBMALI_KERNEL_FRAGMENT=""
LIBMALI_KERNEL_FRAGMENT_STAGED=""
if ((WITH_LIBMALI)); then
  if ! LIBMALI_SOC="$(node "$ROOT/scripts/libmali-info.mjs" "$DEVICE_ID" soc 2>/dev/null)"; then
    echo "ERRO: GIOCHI_WITH_LIBMALI=1 não suporta o aparelho '$DEVICE_ID'." >&2
    echo "  Aparelhos com driver libmali: $(node "$ROOT/scripts/libmali-info.mjs" --supported | tr '\n' ' ')" >&2
    echo "  O padrão sem a flag é Mesa/panfrost. Tabela em config/libmali.json." >&2
    exit 2
  fi
  LIBMALI_PATCH_DIR="$ROOT/config/libmali/kernel-patches/$LIBMALI_SOC"
  LIBMALI_KERNEL_FRAGMENT="$ROOT/config/libmali-kernel.fragment"
  if [[ ! -d "$LIBMALI_PATCH_DIR" ]]; then
    echo "ERRO: sem patches de kernel libmali para $LIBMALI_SOC ($LIBMALI_PATCH_DIR)." >&2
    exit 2
  fi
  if [[ ! -f "$LIBMALI_KERNEL_FRAGMENT" ]]; then
    echo "ERRO: fragmento de kernel do libmali ausente: $LIBMALI_KERNEL_FRAGMENT" >&2
    exit 2
  fi
  echo "  libmali:   driver EXPERIMENTAL ativo ($LIBMALI_SOC, GLES 3.2) — panfrost sai do kernel"
fi

mkdir -p "$DOWNLOAD_DIR" "$BUILDROOT_DL_DIR" "$WORK_DIR" "$BUILD_DIR" "$OUT_DIR"

if ((WITH_LIBMALI)); then
  # Baixa e confere os ativos ANTES do build de 1-2 h: um sha256 errado ou
  # rede fora não podem aparecer só no post-build, depois de compilar tudo.
  echo "  libmali:   conferindo/baixando ativos em $BUILDROOT_DL_DIR/libmali"
  bash "$ROOT/scripts/libmali-fetch.sh" "$DEVICE_ID" "$BUILDROOT_DL_DIR/libmali"
fi

# Patch novo em um build retomado (KEEP_WORK=1) NÃO é aplicado: o Buildroot vê
# `.stamp_patched` e pula a fase inteira. O sintoma é o pior tipo — build verde,
# imagem sem a correção, e o log dizendo "patch: ..." como se tivesse entrado.
# Aqui a comparação é feita e, se o conjunto de patches mudou, o pacote do
# kernel é limpo para reaplicar.
#
# A versão anterior era
#
#   ... | xargs -r -d '\n' -I{} sha256sum {} 2>/dev/null | awk ... | sort ...
#
# e tinha três defeitos, os três medidos em 08/11/2026:
#
#   1. `sha256sum` num arquivo inexistente devolve não-zero; o `xargs` então
#      devolve **123**, e com `set -euo pipefail` a ATRIBUIÇÃO derruba o script
#      ali mesmo — antes do cabeçalho, sem uma linha de diagnóstico. É a mesma
#      falha do §12.53 (o `linux.fragment` do qemu-aarch64), num lugar onde
#      ninguém tinha olhado. Reproduzido em shell: `bash t.sh` sai 123 e não
#      imprime nada.
#   2. o `2>/dev/null` no `xargs` escondia justamente a mensagem que diria qual
#      arquivo faltou.
#   3. só os patches do KERNEL eram hasheados. `device/<pasta>/uboot-patches/` e
#      `uboot.fragment` têm exatamente o mesmo problema (§12.11 não distingue
#      pacote), e editá-los num build retomado dava build verde com o U-Boot
#      velho — que no R35S significa o `rk_board_late_init()` do odroid-go2
#      abortar e a placa parar em "Please RESET the board".
#
# `hash_entradas` recebe caminhos um por linha e imprime um hash estável do
# CONJUNTO. Falha alto e claro quando um caminho não existe.
# giochi-system:patch-state:begin
hash_entradas() {
  local linha arquivo="" hashes=()
  while IFS= read -r linha; do
    [ -n "$linha" ] || continue
    if [ ! -e "$linha" ]; then
      echo "ERRO: patch declarado não existe: $linha" >&2
      return 2
    fi
    if [ -d "$linha" ]; then
      while IFS= read -r arquivo; do
        [ -n "$arquivo" ] || continue
        hashes+=("$(sha256sum "$arquivo" | awk '{print $1}')")
      done < <(find "$linha" -type f \( -name '*.patch' -o -name '*.diff' \) | sort)
    else
      hashes+=("$(sha256sum "$linha" | awk '{print $1}')")
    fi
  done
  ((${#hashes[@]})) || return 0
  printf '%s\n' "${hashes[@]}" | sort | tr '\n' ' '
}

PATCH_STATE_FILE="$WORK_DIR/kernel-patches.state"
# `kernelPatches` (caminhos ABSOLUTOS) e `dtsPaths` (RELATIVOS à pasta do
# aparelho, porque é assim que o staging os consome mais abaixo) são as duas
# entradas do pacote linux que podem mudar sem que o `.config` mude. Misturar as
# duas formas sem normalizar daria "patch declarado não existe" para todo
# aparelho que declare DTS — por isso o prefixo aqui.
KERNEL_PATCH_LIST="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" kernelPatches)"
while IFS= read -r dts_rel; do
  [[ -n "$dts_rel" ]] || continue
  KERNEL_PATCH_LIST="$KERNEL_PATCH_LIST
$DEVICE_DIR/$dts_rel"
done <<<"$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" dtsPaths)"
# O modo experimental libmali muda o CONJUNTO de patches do kernel (pmdomain
# e DTS). Sem incluir isto aqui, trocar GIOCHI_WITH_LIBMALI num build retomado
# não limparia o linux e o .config/DTB antigos continuariam valendo.
if [[ -n "${LIBMALI_PATCH_DIR:-}" ]]; then
  KERNEL_PATCH_LIST="$KERNEL_PATCH_LIST
$LIBMALI_PATCH_DIR"
fi
CURRENT_PATCHES="$(printf '%s\n' "$KERNEL_PATCH_LIST" | hash_entradas)" || {
  echo "ERRO: não consegui calcular o estado dos patches do kernel." >&2
  exit 2
}
PREVIOUS_PATCHES="$(cat "$PATCH_STATE_FILE" 2>/dev/null || true)"
FORCE_KERNEL_REBUILD=0
if [[ "$CURRENT_PATCHES" != "$PREVIOUS_PATCHES" ]]; then
  # `[[ -f "$dir/"* ]]` NÃO expande glob no bash — só `[ ]` e comandos externos
  # fazem pathname expansion. Usar compgen, senão a detecção nunca dispara.
  if compgen -G "$BUILD_DIR/build/linux-*/.stamp_patched" >/dev/null; then
    FORCE_KERNEL_REBUILD=1
  fi
  printf '%s' "$CURRENT_PATCHES" >"$PATCH_STATE_FILE" 2>/dev/null || true
fi

# U-Boot: mesmo mecanismo, outro pacote. O fragmento e o diretório de patches
# existem só quando o aparelho os declara (o defconfig usa os placeholders de
# fragmento e de diretório de patches, trocados por caminho sem espaço mais
# abaixo), então a lista é montada a partir do que existe.
UBOOT_STATE_FILE="$WORK_DIR/uboot-inputs.state"
UBOOT_INPUTS=""
[[ -f "$DEVICE_DIR/uboot.fragment" ]] && UBOOT_INPUTS="$DEVICE_DIR/uboot.fragment"
[[ -d "$DEVICE_DIR/uboot-patches" ]] && UBOOT_INPUTS="$UBOOT_INPUTS
$DEVICE_DIR/uboot-patches"
CURRENT_UBOOT_STATE=""
if [[ -n "$UBOOT_INPUTS" ]]; then
  CURRENT_UBOOT_STATE="$(printf '%s\n' "$UBOOT_INPUTS" | hash_entradas)" || {
    echo "ERRO: não consegui calcular o estado dos patches/fragmento do U-Boot." >&2
    exit 2
  }
fi
PREVIOUS_UBOOT_STATE="$(cat "$UBOOT_STATE_FILE" 2>/dev/null || true)"
FORCE_UBOOT_REBUILD=0
if [[ "$CURRENT_UBOOT_STATE" != "$PREVIOUS_UBOOT_STATE" ]]; then
  if compgen -G "$BUILD_DIR/build/uboot-*/.stamp_configured" >/dev/null; then
    FORCE_UBOOT_REBUILD=1
  fi
  printf '%s' "$CURRENT_UBOOT_STATE" >"$UBOOT_STATE_FILE" 2>/dev/null || true
fi
# giochi-system:patch-state:end

# O FRAGMENTO do kernel tem o mesmo problema, por outro caminho: mudar
# `CONFIG_*` não é "patch novo", mas o Buildroot também não reconfigura o
# pacote — `.stamp_configured` já existe e o `olddefconfig` do kernel não roda de
# novo. Aí o `assert-kernel-config` compara o fragmento com um `.config` velho e
# **falha o build** dizendo que o símbolo não entrou, sem citar que a causa é
# `KEEP_WORK=1`. O gate está certo; o incômodo é não ter saída.
#
# Medido em 06/11/2026 ao trocar `CONFIG_DRM_PANFROST` de `=m` para `=y`: o
# fragmento novo pedia `=y`, o `.config` do kernel ainda tinha `=m`, e o build
# parou no assert. Limpar o pacote resolve, e é o que este bloco faz sozinho.
#
# giochi-system:kernel-fragment-state:begin
KERNEL_FRAGMENT_STATE_FILE="$WORK_DIR/kernel-fragment.state"
CURRENT_FRAGMENT=""
# O hash é do arquivo em `device/`, NÃO da cópia em `work/`: este bloco roda antes
# do staging (que acontece na parte de preparação, mais abaixo). Hashear a cópia
# deixava a comparação um build atrasada — medido em 06/11/2026, o build seguinte
# a uma mudança sempre via "fragmento mudou" e limpava o kernel sem necessidade,
# porque o estado gravado era do arquivo velho e a cópia já estava atualizada.
#
# A guarda `-f` não é zelo: com `set -euo pipefail`, `sha256sum` de arquivo
# inexistente derruba o script **em silêncio** (o `2>/dev/null` esconde o erro e
# não há linha de diagnóstico). Aconteceu no CI do commit dc030b0: o
# `qemu-aarch64` não tem `linux.fragment` e o build morreu em 0 s, depois de
# imprimir o cabeçalho e nada mais. §12.53.
if [[ -f "$DEVICE_DIR/linux.fragment" ]]; then
  CURRENT_FRAGMENT="$(sha256sum "$DEVICE_DIR/linux.fragment" | awk '{print $1}')"
fi
if [[ -n "${LIBMALI_KERNEL_FRAGMENT:-}" && -f "$LIBMALI_KERNEL_FRAGMENT" ]]; then
  _libmali_frag="$(sha256sum "$LIBMALI_KERNEL_FRAGMENT" | awk '{print $1}')"
  CURRENT_FRAGMENT="${CURRENT_FRAGMENT:+$CURRENT_FRAGMENT }$_libmali_frag"
fi
PREVIOUS_FRAGMENT="$(cat "$KERNEL_FRAGMENT_STATE_FILE" 2>/dev/null || true)"
if [[ -n "$CURRENT_FRAGMENT" && "$CURRENT_FRAGMENT" != "$PREVIOUS_FRAGMENT" ]]; then
  if compgen -G "$BUILD_DIR/build/linux-*/.stamp_configured" >/dev/null; then
    FORCE_KERNEL_REBUILD=1
    KERNEL_REBUILD_REASON="fragmento do kernel mudou"
  fi
  printf '%s' "$CURRENT_FRAGMENT" >"$KERNEL_FRAGMENT_STATE_FILE" 2>/dev/null || true
fi
# giochi-system:kernel-fragment-state:end

# Pacote REMOVIDO da config continua no target/ e entra na imagem.
#
# Medido: `BR2_PACKAGE_DROPBEAR` saiu do defconfig da X55, o `.config` novo não
# tinha a linha — e `target/usr/sbin/dropbear` continuou lá, de um build
# anterior, junto com `/etc/init.d/S50dropbear`. O Buildroot não remove arquivos
# de `target/` quando um pacote desaparece do Kconfig; ele só instala. O
# resultado era a imagem com DOIS servidores SSH na porta 22, exatamente o
# defeito que a mudança existia para corrigir.
#
# O `.config` é a fonte da verdade; `target/` é estado. Aqui os dois são
# comparados: se algum pacote foi removido desde a última build, o `target/` e o
# staging são apagados. Isso NÃO recompila nada — os `.stamp_*` ficam em
# `build/` — mas força o Buildroot a reinstalar tudo, e o que não está na config
# não volta.

# KEEP_WORK=1 mantém o diretório de build e deixa o Buildroot continuar de onde
# parou. Sem isso, cada tentativa depois de uma falha recomeça do zero: um erro
# no busybox na terceira hora custa outras três horas para ser testado. O padrão
# continua sendo apagar, porque build sujo é a origem de resultado irreproduzível
# — retomar é escolha explícita de quem está depurando.
KEEP_WORK="${GIOCHI_SYSTEM_KEEP_WORK:-0}"
case "${KEEP_WORK,,}" in
  1|true|yes|on) KEEP_WORK=1 ;;
  *) KEEP_WORK=0 ;;
esac
# Compatibilidade X11/Wayland: jogos arm64 feitos para desktop (Godot 3, itch.io,
# builds GLX) rodam dentro do cage + Xwayland, com o Mesa GLX e as libs X11.
# NÃO é o padrão: depende do fragmento do Godot (cage/eudev/Wayland) e ainda
# acrescenta Xwayland + GLX + bibliotecas X11. Ver config/compat.fragment e
# docs/compat-x11-wayland.md.
WITH_COMPAT="${GIOCHI_WITH_COMPAT:-0}"
case "${WITH_COMPAT,,}" in
  1|true|yes|on) WITH_COMPAT=1 ;;
  *) WITH_COMPAT=0 ;;
esac
# Suporte a jogos Godot (compositor Wayland em quiosque). NÃO é o padrão:
# custa ~15-25 MB e troca o gerenciamento de /dev de mdev para eudev. Ver
# config/godot.fragment, que abre com o porquê (o Godot não tem KMSDRM).
WITH_GODOT="${GIOCHI_WITH_GODOT:-0}"
case "${WITH_GODOT,,}" in
  1|true|yes|on) WITH_GODOT=1 ;;
  *) WITH_GODOT=0 ;;
esac
# O compat PRECISA do cage/Wayland/eudev do godot.fragment: sem ele o Xwayland
# não tem compositor onde rodar, e os símbolos do compat.fragment seriam
# descartados pelo olddefconfig (o assert-config acusaria).
if ((WITH_COMPAT)); then
  WITH_GODOT=1
fi
if ((WITH_GODOT)); then
  # eudev não é incremental: o `target/` de um build com mdev tem /dev
  # populado pelo mdev e não tem /lib/udev. Misturar os dois produz imagem com
  # os dois gerenciadores e nenhum funcionando — a mesma família do §12.27.
  if ((KEEP_WORK)); then
    if ((WITH_COMPAT)); then
      echo "ERRO: GIOCHI_WITH_COMPAT=1 troca mdev por eudev e NÃO é incremental." >&2
    else
      echo "ERRO: GIOCHI_WITH_GODOT=1 troca mdev por eudev e NÃO é incremental." >&2
    fi
    echo "  Rode sem GIOCHI_SYSTEM_KEEP_WORK=1 (build do zero)." >&2
    exit 2
  fi
  if ((WITH_COMPAT)); then
    echo "  compat:    X11/Wayland (cage + Xwayland + Mesa GLX + libs X11) — /dev via eudev, ~25-40 MB"
  else
    echo "  godot:     suporte Wayland (cage) — /dev via eudev, ~15-25 MB"
  fi
fi
# Runtime de ports de terceiros (PortMaster). NÃO é o padrão: acrescenta python3
# e bubblewrap à imagem. Só o RUNTIME entra — o pacote do PortMaster (24,6 MB)
# carrega gptokeyb2 (GPL-2.0) e 7zzs (LGPL-2.1) e por isso fica em /user, fora
# da imagem assinada. Ver config/portmaster.fragment e
# docs/evaluacao-portmaster.md.
WITH_PORTMASTER="${GIOCHI_WITH_PORTMASTER:-0}"
PORTMASTER_DIRCLEAN=0
case "${WITH_PORTMASTER,,}" in
  1|true|yes|on) WITH_PORTMASTER=1 ;;
  *) WITH_PORTMASTER=0 ;;
esac
if ((WITH_PORTMASTER)); then
  echo "  portmaster: python3 + bubblewrap (runtime) — o pacote fica em /user"
  # Módulo novo dentro de um python3 JÁ COMPILADO não aparece (§12.29). Medido
  # em 20/11/2026: o `.config` ganhou `PYEXPAT` e `XZ`, o `make python3` disse
  # "nada a fazer", e o `lib-dynload/` continuou sem `_lzma` e `pyexpat` — o
  # sintoma no aparelho é "No module named 'xml'" com o símbolo `=y`.
  #
  # Não há flag para esquecer: num build retomado, o pacote é limpo.
  if ((KEEP_WORK)) && compgen -G "$BUILD_DIR/build/python3-*" >/dev/null; then
    PORTMASTER_DIRCLEAN=1
    echo "  portmaster: python3 já construído — sera limpo e reconfigurado (§12.29)"
  fi
fi
# Pilha gráfica ALFA: Mesa 26.3.3 com os patches do fork (GL 3.3 Core e PanVK
# na Bifrost v7). NÃO é o padrão — o padrão é o Mesa 24.0.9 do Buildroot
# 2025.02, o driver com mais tempo de uso neste hardware. Pedido do dono do
# projeto em 27/12/2026: um driver novo com pouco uso pode travar o aparelho;
# ter uma estável (padrão) e uma alfa (opt-in) deixa o sistema mais seguro.
# O bloco do 26.3.3 em buildroot-external/external.mk e os overrides em
# config/package-overrides.mk só agem com BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y,
# que este fragmento (config/mesa-alpha.fragment) entrega.
WITH_MESA_ALPHA="${GIOCHI_WITH_MESA_ALPHA:-0}"
case "${WITH_MESA_ALPHA,,}" in
  1|true|yes|on) WITH_MESA_ALPHA=1 ;;
  *) WITH_MESA_ALPHA=0 ;;
esac
if ((WITH_MESA_ALPHA)); then
  # Só aparelho com Mesa no defconfig: o qemu-aarch64 não tem Mesa, e o
  # símbolo do alfa depende de BR2_PACKAGE_MESA3D (o olddefconfig o
  # descartaria e o assert-config reprovaria depois).
  if ! grep -qs '^BR2_PACKAGE_MESA3D=y' "$DEVICE_DIR/defconfig"; then
    echo "ERRO: GIOCHI_WITH_MESA_ALPHA=1 exige um aparelho com Mesa (BR2_PACKAGE_MESA3D=y no defconfig)." >&2
    echo "  '$DEVICE_ID' não tem Mesa. O padrão sem a flag é o Mesa 24.0.9 estável." >&2
    exit 2
  fi
  # Troca a VERSÃO do mesa3d (24.0.9 -> 26.3.3): o `target/` de um build
  # estável tem libgallium-24.0.9.so e o loader Vulkan antigo, e o Buildroot
  # não apaga arquivo que sumiu da config (§12.27). Mesma família do eudev
  # do GIOCHI_WITH_COMPAT/GODOT.
  if ((KEEP_WORK)); then
    echo "ERRO: GIOCHI_WITH_MESA_ALPHA=1 troca o Mesa 24.0.9 pelo 26.3.3 e NÃO é incremental." >&2
    echo "  Rode sem GIOCHI_SYSTEM_KEEP_WORK=1 (build do zero)." >&2
    exit 2
  fi
  echo "  mesa:      ALFA — Mesa 26.3.3 do fork (GL 3.3 Core; PanVK na Bifrost v7)"
fi
# SDK do Buildroot (sysroot + toolchain num tarball auto-contido). NÃO é o
# padrão, de propósito: o tarball de um aparelho com mesa+SDL2 passa de ~400 MB,
# e o artefato de CI fica publicado por 14 dias. Para o fluxo normal — compilar
# no PC com `scripts/engine-build.sh`, que lê `work/<device>/build/staging` —
# ele não serve para nada.
#
# Serve para quem NÃO tem o `work/`: um terceiro que quer compilar contra este
# sysroot, ou a própria equipe da engine noutra máquina. Pedido do item 7 do
# relatório de 13/11/2026 ("cabeçalhos e .pc na imagem"), cuja resposta certa é
# esta e não encher o rootfs de `include/`.
WITH_SDK="${GIOCHI_SYSTEM_SDK:-0}"
case "${WITH_SDK,,}" in
  1|true|yes|on) WITH_SDK=1 ;;
  *) WITH_SDK=0 ;;
esac
if ((WITH_SDK)); then
  echo "  sdk:       tarball do SDK será gerado (GIOCHI_SYSTEM_SDK=1)"
fi

if ((KEEP_WORK)); then
  if [[ -f "$BUILD_DIR/.config" ]]; then
    echo "  retomando: build existente em $BUILD_DIR (GIOCHI_SYSTEM_KEEP_WORK=1)"
  else
    echo "  retomando: não há build anterior em $WORK_DIR; começando do zero"
  fi
else
  rm -rf "$WORK_DIR"
  mkdir -p "$WORK_DIR"
fi

# Um build Buildroot completo consome ~15 GiB. Sem esta checagem o build roda
# 1-3 h e morre no meio com erro obscuro quando o disco enche — a causa real
# (falta de espaço) não aparece em lugar nenhum do log.
FREE_KB="$(df -Pk "$WORK_ROOT" 2>/dev/null | awk 'NR==2 {print $4}' || true)"
if [[ -n "$FREE_KB" && "$FREE_KB" =~ ^[0-9]+$ ]]; then
  FREE_GB=$((FREE_KB / 1024 / 1024))
  if (( FREE_GB < MIN_FREE_GB )); then
    echo "ERRO: apenas ${FREE_GB} GiB livres em $WORK_ROOT (mínimo: ${MIN_FREE_GB} GiB)." >&2
    echo "Um build completo precisa de ~15 GiB. Libere espaço ou ajuste GIOCHI_SYSTEM_MIN_FREE_GB." >&2
    exit 1
  fi
  echo "  espaço:    ${FREE_GB} GiB livres (mínimo ${MIN_FREE_GB})"
else
  echo "AVISO: não foi possível medir o espaço livre em $WORK_ROOT." >&2
fi

# Guarda contra o padrão que gera cópia recursiva: diretório de build ou de
# saída dentro do repositório. Por si só isso é normal (`out/` mora no repo),
# mas vira armadilha no dia em que um pacote usar SITE_METHOD = local
# apontando para a raiz do repositório.
for dir_to_check in "$BUILD_DIR" "$OUT_DIR"; do
  case "$dir_to_check/" in
    "$ROOT"/*)
      echo "AVISO: $dir_to_check está dentro do repositório." >&2
      echo "Se algum pacote usar SITE_METHOD = local com SITE na raiz do repo," >&2
      echo "o rsync copia a própria saída e o disco enche em loop." >&2
      echo "Use um snapshot das fontes. Ver docs/troubleshooting.md." >&2
      ;;
  esac
done

# ccache corta o rebuild de 1-3 h para minutos. Ausente, o build continua,
# mas cada execução paga o custo inteiro de novo.
CCACHE_ARG=""
if command -v ccache >/dev/null 2>&1; then
  mkdir -p "$CCACHE_DIR"
  CCACHE_ARG="$CCACHE_DIR"
  echo "  ccache:    $CCACHE_DIR"
else
  echo "AVISO: ccache não encontrado no PATH; build sem cache de compilação." >&2
fi

if [[ ! -s "$TARBALL" ]]; then
  echo "Baixando Buildroot $BUILDROOT_VERSION..."
  curl -fL --retry 3 --retry-delay 2 -o "$TARBALL.part" "$BUILDROOT_URL"
  mv "$TARBALL.part" "$TARBALL"
fi

# Integridade do tarball: o hash fica fixado em buildroot.sha256. Sem isso, um
# download corrompido ou trocado no cache vira erro de compilação horas depois,
# sem citar a causa — e ninguém desconfia do arquivo baixado.
SHA_FILE="$ROOT/buildroot.sha256"
EXPECTED_SHA=""
if [[ -f "$SHA_FILE" ]]; then
  EXPECTED_SHA="$(awk -v want="buildroot-$BUILDROOT_VERSION.tar.gz" '$2 == want { print $1; exit }' "$SHA_FILE")"
fi
if [[ "$EXPECTED_SHA" =~ ^[0-9a-f]{64}$ ]]; then
  ACTUAL_SHA="$(sha256sum "$TARBALL" | awk '{print $1}')"
  if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
    echo "ERRO: SHA256 do tarball do Buildroot não confere." >&2
    echo "  arquivo:  $TARBALL" >&2
    echo "  esperado: $EXPECTED_SHA" >&2
    echo "  obtido:   $ACTUAL_SHA" >&2
    echo "Apague o arquivo e rode de novo. Se o hash continuar diferente, o" >&2
    echo "download está sendo alterado no caminho — não continue o build." >&2
    exit 2
  fi
  echo "  sha256:    OK"
else
  echo "AVISO: buildroot.sha256 não tem hash para buildroot-$BUILDROOT_VERSION" >&2
  echo "O tarball segue sem verificação de integridade." >&2
fi

if ! tar -tzf "$TARBALL" >/dev/null 2>&1; then
  echo "ERRO: tarball do Buildroot inválido: $TARBALL" >&2
  exit 2
fi

BR2_DIR="$WORK_DIR/buildroot-$BUILDROOT_VERSION"
if [[ -f "$BR2_DIR/Makefile" ]]; then
  echo "Buildroot já extraído em $BR2_DIR; reaproveitando."
else
  echo "Extraindo Buildroot..."
  tar -xzf "$TARBALL" -C "$WORK_DIR"
fi
if [[ ! -f "$BR2_DIR/Makefile" ]]; then
  echo "ERRO: diretório do Buildroot não encontrado: $BR2_DIR" >&2
  exit 2
fi

echo "Aplicando defconfig $DEFCONFIG..."
# O Buildroot 2024.02 não tem defconfig para nenhum aparelho Rockchip de
# handheld, e o antecessor resolvia isso com uma árvore BR2_EXTERNAL. Aqui o
# aparelho traz o próprio defconfig em `device/<pasta>/defconfig` e o build o
# instala no lugar onde o `make` procura. Sem árvore externa, sem caminho
# absoluto escrito à mão no fragmento.
DEVICE_DEFCONFIG="$DEVICE_DIR/defconfig"
if [[ -f "$DEVICE_DEFCONFIG" ]]; then
  cp -a "$DEVICE_DEFCONFIG" "$BR2_DIR/configs/$DEFCONFIG"
  echo "  defconfig: fornecido pelo aparelho (device/$DEVICE_FOLDER/defconfig)"

  # `BR2_TARGET_UBOOT_CONFIG_FRAGMENT_FILES` é lista separada por ESPAÇO, e o
  # defconfig do aparelho mora numa pasta que pode ter espaço no nome. O
  # placeholder `__UBOOT_FRAGMENT__` existe para o defconfig continuar legível
  # (e versionável) sem caminho absoluto escrito à mão; aqui ele vira o caminho
  # do staging, que é sem espaço.
  #
  # Mesma armadilha dos fragmentos de kernel e de busybox (§12.6): sem isto o
  # Buildroot lê "device/r35s/uboot.fragment" como um caminho válido, não
  # encontra e o U-Boot compila com a config padrão — em silêncio.
  if grep -q '__UBOOT_FRAGMENT__' "$BR2_DIR/configs/$DEFCONFIG"; then
    UBOOT_FRAGMENT_SRC="$DEVICE_DIR/uboot.fragment"
    if [[ ! -f "$UBOOT_FRAGMENT_SRC" ]]; then
      echo "ERRO: o defconfig pede fragmento de U-Boot, mas não existe:" >&2
      echo "      $UBOOT_FRAGMENT_SRC" >&2
      exit 1
    fi
    cp -a "$UBOOT_FRAGMENT_SRC" "$WORK_DIR/uboot.fragment"
    sed -i "s#__UBOOT_FRAGMENT__#$WORK_DIR/uboot.fragment#" "$BR2_DIR/configs/$DEFCONFIG"
    echo "  uboot:     fragmento aplicado ($(grep -c '^CONFIG_' "$WORK_DIR/uboot.fragment") símbolos)"
  fi

  # Patches de U-Boot: mesmo problema de caminho com espaço, e o Buildroot
  # aceita DIRETÓRIO (aplica todo *.patch em ordem).
  if grep -q '__UBOOT_PATCH_DIR__' "$BR2_DIR/configs/$DEFCONFIG"; then
    UBOOT_PATCH_SRC="$DEVICE_DIR/uboot-patches"
    if [[ ! -d "$UBOOT_PATCH_SRC" ]]; then
      echo "ERRO: o defconfig pede patches de U-Boot, mas não existe:" >&2
      echo "      $UBOOT_PATCH_SRC" >&2
      exit 1
    fi
    rm -rf "$WORK_DIR/uboot-patches"
    cp -a "$UBOOT_PATCH_SRC" "$WORK_DIR/uboot-patches"
    sed -i "s#__UBOOT_PATCH_DIR__#$WORK_DIR/uboot-patches#" "$BR2_DIR/configs/$DEFCONFIG"
    echo "  uboot:     $(find "$WORK_DIR/uboot-patches" -name '*.patch' | wc -l) patch(es) de U-Boot"
  fi
fi
if ! make -C "$BR2_DIR" O="$BUILD_DIR" "$DEFCONFIG" >"$WORK_DIR/defconfig.log" 2>&1; then
  tail -n 120 "$WORK_DIR/defconfig.log" >&2
  exit 1
fi

# Copia overlays para caminhos sem espaços, independentemente do nome
# da pasta do device (ex.: "powkiddy x55").
# O staging é RECRIADO a cada build. `cp -a origem/. destino/` copia e
# sobrescreve, mas nunca APAGA: um arquivo removido do overlay do aparelho
# continuava no staging e era aplicado de novo em target-finalize — inclusive
# sobrescrevendo um arquivo de pacote com a versão antiga.
#
# Medido: `rtl8821cs_config.bin` saiu do overlay, mas a cópia de 25 bytes do
# build anterior continuou no staging e sobrepôs o firmware oficial do
# linux-firmware, idêntico em nome e diferente em conteúdo. O sintoma seria
# "Bluetooth não funciona" com o arquivo presente — o pior tipo.
rm -rf "$OVERLAY_STAGE"
mkdir -p "$OVERLAY_STAGE"
stage_overlay() {
  local source="$1"
  local destination="$2"
  mkdir -p "$destination"
  cp -a "$source/." "$destination/"
}

COMMON_OVERLAY="$ROOT/device/common/rootfs-overlay"
stage_overlay "$COMMON_OVERLAY" "$OVERLAY_STAGE/00-common"
OVERLAY_ARGS=(--overlay "$OVERLAY_STAGE/00-common")

index=1
for overlay in "${OVERLAYS[@]}"; do
  destination="$OVERLAY_STAGE/$(printf '%02d-device' "$index")"
  stage_overlay "$overlay" "$destination"
  OVERLAY_ARGS+=(--overlay "$destination")
  index=$((index + 1))
done

# ---------------------------------------------------------------
# Overlay de fora do repositório (opcional).
#
# É o ponto de entrada do **Giochi os** (repositório que junta sistema + apps):
# a fase `apps` de lá monta `rootfs-overlay/opt/giochi/apps/` e passa o caminho
# aqui. Sem esta variável, o único jeito de embutir app seria copiar arquivos
# para dentro de `device/` — acoplando os dois repositórios, que o contrato
# proíbe.
#
# Entra DEPOIS dos overlays do aparelho, então um app do Giochi os não
# sobrescreve configuração de hardware. Entra antes do build, que é o que
# mantém a decisão de arquitetura: apps já estão no rootfs quando o ext4 é
# gerado, sem remontar imagem assinada depois.
#
# Caminho relativo é resolvido a partir do diretório do repositório.
# ---------------------------------------------------------------
if [[ -n "${GIOCHI_SYSTEM_EXTRA_OVERLAY:-}" ]]; then
  EXTRA_OVERLAY="$GIOCHI_SYSTEM_EXTRA_OVERLAY"
  [[ "$EXTRA_OVERLAY" = /* ]] || EXTRA_OVERLAY="$ROOT/$EXTRA_OVERLAY"
  if [[ ! -d "$EXTRA_OVERLAY" ]]; then
    echo "ERRO: GIOCHI_SYSTEM_EXTRA_OVERLAY aponta para pasta inexistente:" >&2
    echo "      $EXTRA_OVERLAY" >&2
    exit 2
  fi
  destination="$OVERLAY_STAGE/$(printf '%02d-extra' "$index")"
  stage_overlay "$EXTRA_OVERLAY" "$destination"
  OVERLAY_ARGS+=(--overlay "$destination")
  index=$((index + 1))
  echo "  overlay extra: $EXTRA_OVERLAY"
fi

# O mapa de botões mora em device/<pasta>/buttons.map, mas o launcher lê
# /etc/giochi/buttons.map. Sem esta cópia o mapa existe no repositório e NÃO
# existe na imagem: o launcher cai no mapa embutido e os botões erram sem
# mensagem nenhuma — a mesma classe de falha silenciosa do assert-config.
DEVICE_BUTTONS_MAP="$DEVICE_DIR/buttons.map"
if [[ -f "$DEVICE_BUTTONS_MAP" ]]; then
  if [[ -s "$DEVICE_BUTTONS_MAP" ]]; then
    mkdir -p "$OVERLAY_STAGE/01-device/etc/giochi"
    cp -a "$DEVICE_BUTTONS_MAP" "$OVERLAY_STAGE/01-device/etc/giochi/buttons.map"
    echo "  botões:    buttons.map → /etc/giochi/buttons.map ($(wc -l <"$DEVICE_BUTTONS_MAP") linhas)"
  else
    echo "AVISO: $DEVICE_BUTTONS_MAP está vazio; o launcher usaria o mapa embutido." >&2
  fi
else
  echo "  botões:    sem buttons.map neste aparelho (launcher usa o mapa embutido)"
fi

# Firmware declarado pelo aparelho (device.json → firmwareFiles): blobs que NÃO
# vêm do tarball do linux-firmware — ficam versionados em device/<pasta>/.
# Firmware que ESTÁ no tarball vai por LINUX_FIRMWARE_FILES, em
# config/package-overrides.mk (é outra pergunta, §12.17/§12.67).
# Destino é sempre /lib/firmware, preservando a subpasta, porque o driver pede o
# caminho relativo (`rtl_bt/rtl8821cs_config.bin`), não o nome do arquivo.
# Arquivo no lugar errado produz `Direct firmware load ... failed with error -2`
# no dmesg e mais nada: o dispositivo "não funciona" com o arquivo presente
# (§12.15). Por isso cada arquivo é listado com o caminho final no log.
#
# O staging já foi limpo acima (§12.18), então firmware removido do aparelho
# desaparece da imagem em vez de sobreviver de um build anterior.
FIRMWARE_OVERLAY="$OVERLAY_STAGE/02-firmware"
mapfile -t FIRMWARE_DECL < <(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" firmwareFiles)
if [[ ${#FIRMWARE_DECL[@]} -gt 0 ]]; then
  mkdir -p "$FIRMWARE_OVERLAY/lib/firmware"
  for firmware_path in "${FIRMWARE_DECL[@]}"; do
    if [[ ! -e "$firmware_path" ]]; then
      echo "ERRO: firmware declarado não existe: $firmware_path" >&2
      exit 2
    fi
    if [[ -d "$firmware_path" ]]; then
      cp -a "$firmware_path/." "$FIRMWARE_OVERLAY/lib/firmware/"
    else
      cp -a "$firmware_path" "$FIRMWARE_OVERLAY/lib/firmware/"
    fi
  done
  OVERLAY_ARGS+=(--overlay "$FIRMWARE_OVERLAY")
  while IFS= read -r staged_fw; do
    echo "  firmware:  ${staged_fw#"$FIRMWARE_OVERLAY"/}"
  done < <(find "$FIRMWARE_OVERLAY/lib/firmware" -type f | sort)
fi

echo "Mesclando configuração comum + device..."
# O fragmento de kernel também passa pelo staging: Buildroot trata
# BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES como lista separada por ESPAÇO, e
# `device/powkiddy x55/linux.fragment` é lido como dois caminhos. O erro que
# aparece é:
#
#   Kconfig file or fragment '/work/device/powkiddy' for 'linux' does not exist
#
# que não cita espaço nem aparelho. Mesma armadilha dos overlays.
DTS_PATHS="${DTS_PATHS:-$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" dtsPaths 2>/dev/null || true)}"
KERNEL_FRAGMENT="$DEVICE_DIR/linux.fragment"
KERNEL_FRAGMENT_ARGS=()
if [[ -f "$KERNEL_FRAGMENT" ]]; then
  cp -a "$KERNEL_FRAGMENT" "$WORK_DIR/linux.fragment"
  KERNEL_FRAGMENT_ARGS=(--kernel-fragment "$WORK_DIR/linux.fragment")
fi
# O fragmento do libmali vem DEPOIS do aparelho: o `is not set` dele desliga o
# CONFIG_DRM_PANFROST=y do linux.fragment (o merge_config resolve em ordem).
if ((WITH_LIBMALI)); then
  cp -a "$LIBMALI_KERNEL_FRAGMENT" "$WORK_DIR/linux-libmali.fragment"
  LIBMALI_KERNEL_FRAGMENT_STAGED="$WORK_DIR/linux-libmali.fragment"
  KERNEL_FRAGMENT_ARGS+=(--kernel-fragment "$WORK_DIR/linux-libmali.fragment")
  echo "  kernel:    fragmento libmali (desliga CONFIG_DRM_PANFROST) depois do aparelho"
fi

# DTS/DTSI fora da árvore (device.json → dtsPaths). Também passam por staging:
# `BR2_LINUX_KERNEL_CUSTOM_DTS_PATH` é lista separada por espaço, e um aparelho
# em pasta com espaço viraria dois caminhos. O Buildroot COPIA os arquivos para
# dentro do kernel e compila o `.dts` de lá, então os `#include` de um dtsi
# irmão funcionam porque todos vão para o mesmo diretório.
DTS_ARGS=()
if [[ -n "${DTS_PATHS:-}" ]]; then
  while IFS= read -r dts_rel; do
    [[ -z "$dts_rel" ]] && continue
    dts_src="$DEVICE_DIR/$dts_rel"
    if [[ ! -f "$dts_src" ]]; then
      echo "ERRO: DTS declarado em device.json não existe: $dts_rel" >&2
      exit 1
    fi
    dts_stage="$WORK_DIR/dts/$(basename "$dts_src")"
    mkdir -p "$WORK_DIR/dts"
    cp -a "$dts_src" "$dts_stage"
    DTS_ARGS+=(--dts-path "$dts_stage")
    echo "  dts:       $(basename "$dts_src")"
  done <<< "$DTS_PATHS"
fi

# Fragmentos por área (device.json → buildrootFragments). Entram DEPOIS de
# buildroot.fragment e na ordem declarada, que é o contrato do device/README.md:
# "common → buildroot.fragment → fragmentos por área". O common e o principal já
# foram aplicados antes deste ponto, então a ordem sai de graça.
#
# Vão pelo staging pelo mesmo motivo dos outros (§12.6): a pasta do aparelho tem
# espaço no nome, e o nome do arquivo também pode ter.
EXTRA_FRAGMENT_ARGS=()
mapfile -t EXTRA_FRAGMENTS < <(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" buildrootFragments)
if [[ ${#EXTRA_FRAGMENTS[@]} -gt 0 ]]; then
  mkdir -p "$WORK_DIR/fragments"
  extra_index=0
  for extra_fragment in "${EXTRA_FRAGMENTS[@]}"; do
    if [[ ! -f "$extra_fragment" ]]; then
      echo "ERRO: fragmento por área não encontrado: $extra_fragment" >&2
      exit 2
    fi
    extra_index=$((extra_index + 1))
    staged_fragment="$WORK_DIR/fragments/$(printf '%02d' "$extra_index")-$(basename "$extra_fragment")"
    cp -a "$extra_fragment" "$staged_fragment"
    EXTRA_FRAGMENT_ARGS+=(--fragment "$staged_fragment")
    echo "  fragmento: $(basename "$extra_fragment") (área, depois do principal)"
  done
fi

# Patches de kernel (device.json → kernelPatches). Vão para o staging pelo
# mesmo motivo dos fragmentos: BR2_LINUX_KERNEL_PATCH separa por espaço.
KERNEL_PATCH_ARGS=()
mapfile -t KERNEL_PATCHES < <(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" kernelPatches)
if [[ ${#KERNEL_PATCHES[@]} -gt 0 ]]; then
  mkdir -p "$WORK_DIR/patches"
  patch_index=0
  for kernel_patch in "${KERNEL_PATCHES[@]}"; do
    if [[ ! -e "$kernel_patch" ]]; then
      echo "ERRO: patch de kernel não encontrado: $kernel_patch" >&2
      exit 2
    fi
    if [[ -d "$kernel_patch" ]]; then
      cp -a "$kernel_patch/." "$WORK_DIR/patches/"
      KERNEL_PATCH_ARGS+=(--kernel-patch "$WORK_DIR/patches")
      echo "  patches:   $(find "$kernel_patch" -name '*.patch' | wc -l) arquivo(s) de $kernel_patch"
    else
      patch_index=$((patch_index + 1))
      cp -a "$kernel_patch" "$WORK_DIR/patches/"
      KERNEL_PATCH_ARGS+=(--kernel-patch "$WORK_DIR/patches/$(basename "$kernel_patch")")
      echo "  patch:     $(basename "$kernel_patch")"
    fi
  done
fi

# Patches de kernel do modo libmali (pmdomain e DTS do SoC), aplicados DEPOIS
# dos patches do aparelho. Sem eles, o mali_kbase divide os clocks da GPU com o
# genpd e o resume termina em "Enabling unprepared clk_gpu".
if ((WITH_LIBMALI)); then
  mkdir -p "$WORK_DIR/libmali-kernel-patches"
  mapfile -t LIBMALI_KERNEL_PATCHES < <(find "$LIBMALI_PATCH_DIR" -maxdepth 1 -type f -name '*.patch' | sort)
  if [[ ${#LIBMALI_KERNEL_PATCHES[@]} -eq 0 ]]; then
    echo "ERRO: nenhum patch de kernel libmali em $LIBMALI_PATCH_DIR." >&2
    exit 2
  fi
  for libmali_patch in "${LIBMALI_KERNEL_PATCHES[@]}"; do
    cp -a "$libmali_patch" "$WORK_DIR/libmali-kernel-patches/"
    KERNEL_PATCH_ARGS+=(--kernel-patch "$WORK_DIR/libmali-kernel-patches/$(basename "$libmali_patch")")
    echo "  patch:     $(basename "$libmali_patch") (libmali)"
  done
fi

# Fragmento do busybox: fica no staging (caminho sem espaços) e entra por
# BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES. Serve para desligar applet que não
# compila contra os headers do kernel do aparelho — o `tc` do busybox usa
# TCA_CBQ_*, removido no 6.12, e a falha aparece como erro de compilação numa
# linha do busybox, sem relação óbvia com a versão do kernel.
#
# Dois fragmentos: o COMUM (config/common.busybox.fragment) traz os applets do
# sistema base — udhcpd, nc, vi, ip — que todo aparelho precisa para ser
# acessível e diagnosticável. O do APARELHO desliga o que não compila contra o
# kernel escolhido. A ordem importa: o do aparelho vem DEPOIS, então ele vence
# num conflito, que é o comportamento desejado (o que quebra o build é
# específico daquele aparelho).
BUSYBOX_FRAGMENT_ARGS=()
if [[ -f "$ROOT/config/common.busybox.fragment" ]]; then
  cp -a "$ROOT/config/common.busybox.fragment" "$WORK_DIR/busybox-common.fragment"
  BUSYBOX_FRAGMENT_ARGS+=(--busybox-fragment "$WORK_DIR/busybox-common.fragment")
  echo "  busybox:   fragmento comum (sistema base) aplicado"
fi

BUSYBOX_FRAGMENT="$DEVICE_DIR/busybox.fragment"
if [[ -f "$BUSYBOX_FRAGMENT" ]]; then
  cp -a "$BUSYBOX_FRAGMENT" "$WORK_DIR/busybox.fragment"
  BUSYBOX_FRAGMENT_ARGS+=(--busybox-fragment "$WORK_DIR/busybox.fragment")
  echo "  busybox:   fragmento do aparelho aplicado"
fi

# Post-build: ACRESCENTA ao que o defconfig já tiver. Hoje faz uma coisa só —
# põe `::respawn:/usr/bin/giochi-init` no /etc/inittab, e só quando existe
# launcher (ou o marcador /etc/giochi/boot-layer). Ver scripts/post-build.sh.
POST_BUILD_ARGS=()
if [[ -f "$ROOT/scripts/post-build.sh" ]]; then
  POST_BUILD_ARGS=(--post-build "$ROOT/scripts/post-build.sh")
  echo "  post-build: scripts/post-build.sh (ligação do giochi-init)"
fi

OVERRIDE_ARGS=()
if [[ -f "$ROOT/config/package-overrides.mk" ]]; then
  OVERRIDE_ARGS=(--package-override "$ROOT/config/package-overrides.mk")
  echo "  overrides: config/package-overrides.mk"
fi

# Patches de pacote DO BUILDROOT em `buildroot-external/patches/`.
#
# `buildroot-external/package/<pkg>/*.patch` NÃO é encontrado quando o pacote
# mora na árvore do Buildroot: `pkg-patches-dirs` (`package/pkg-utils.mk:165`)
# parte de `$(1)_PKGDIR`, que é o diretório do pacote no Buildroot. O único
# caminho para um br2-external acrescentar patch a um pacote existente é
# `BR2_GLOBAL_PATCH_DIR`, que o infra procura em
# `<dir>/<pkg>/<versao>/` e depois em `<dir>/<pkg>/` (`Config.in:700-716`).
#
# Hoje há um: `patches/sdl2/0001-kmsdrm-rotacao-do-painel.patch` (§12.95).
GLOBAL_PATCH_ARGS=()
if [[ -d "$ROOT/buildroot-external/patches" ]]; then
  GLOBAL_PATCH_ARGS=(--global-patch-dir "$ROOT/buildroot-external/patches")
  echo "  patches de pacote: buildroot-external/patches"
fi

# O fragmento do Godot entra DEPOIS de common + principal e ANTES dos
# fragmentos por área: ele é configuração de plataforma, e um fragmento de área
# do aparelho pode legitimamente querer sobrepor algo daqui.
GODOT_FRAGMENT_ARGS=()
if ((WITH_GODOT)); then
  if [[ ! -f "$ROOT/config/godot.fragment" ]]; then
    echo "ERRO: GIOCHI_WITH_GODOT=1 mas config/godot.fragment não existe." >&2
    exit 2
  fi
  # Staging pelo §12.6: caminho em lista separada por espaço.
  cp -a "$ROOT/config/godot.fragment" "$WORK_DIR/godot.fragment"
  GODOT_FRAGMENT_ARGS=(--fragment "$WORK_DIR/godot.fragment")
fi

# O do compat X11/Wayland entra depois do Godot (ele depende do cage/eudev/
# Wayland de lá) e antes dos fragmentos por área, pelo mesmo motivo.
COMPAT_FRAGMENT_ARGS=()
if ((WITH_COMPAT)); then
  if [[ ! -f "$ROOT/config/compat.fragment" ]]; then
    echo "ERRO: GIOCHI_WITH_COMPAT=1 mas config/compat.fragment não existe." >&2
    exit 2
  fi
  cp -a "$ROOT/config/compat.fragment" "$WORK_DIR/compat.fragment"
  COMPAT_FRAGMENT_ARGS=(--fragment "$WORK_DIR/compat.fragment")
fi

# O do PortMaster é independente do Godot (não troca /dev, não toca em eudev),
# então pode ser combinado. Vem depois do Godot e antes dos fragmentos por área
# pelo mesmo motivo que ele.
PORTMASTER_FRAGMENT_ARGS=()
if ((WITH_PORTMASTER)); then
  if [[ ! -f "$ROOT/config/portmaster.fragment" ]]; then
    echo "ERRO: GIOCHI_WITH_PORTMASTER=1 mas config/portmaster.fragment não existe." >&2
    exit 2
  fi
  cp -a "$ROOT/config/portmaster.fragment" "$WORK_DIR/portmaster.fragment"
  PORTMASTER_FRAGMENT_ARGS=(--fragment "$WORK_DIR/portmaster.fragment")
fi

# O do Mesa ALFA troca a VERSÃO do mesa3d (24.0.9 -> 26.3.3); o tratamento do
# 26.3.3 (external.mk + package-overrides.mk) está preso ao mesmo símbolo
# (BR2_PACKAGE_MESA3D_GIOCHI_ALPHA), então um fragmento só não faz efeito
# pela metade. O fragmento do APARELHO (opcional) é o que liga o PanVK: só a
# Bifrost v7 o destrava (patch 0003), e por isso ele mora junto do aparelho e
# não aqui — o R35S (arch 6) não tem o arquivo.
MESA_ALPHA_FRAGMENT_ARGS=()
if ((WITH_MESA_ALPHA)); then
  if [[ ! -f "$ROOT/config/mesa-alpha.fragment" ]]; then
    echo "ERRO: GIOCHI_WITH_MESA_ALPHA=1 mas config/mesa-alpha.fragment não existe." >&2
    exit 2
  fi
  cp -a "$ROOT/config/mesa-alpha.fragment" "$WORK_DIR/mesa-alpha.fragment"
  MESA_ALPHA_FRAGMENT_ARGS=(--fragment "$WORK_DIR/mesa-alpha.fragment")
  if [[ -f "$DEVICE_DIR/mesa-alpha.fragment" ]]; then
    cp -a "$DEVICE_DIR/mesa-alpha.fragment" "$WORK_DIR/mesa-alpha-device.fragment"
    MESA_ALPHA_FRAGMENT_ARGS+=(--fragment "$WORK_DIR/mesa-alpha-device.fragment")
    echo "  mesa:      PanVK do aparelho: $(basename "$DEVICE_DIR")/mesa-alpha.fragment"
  fi
fi

node "$ROOT/scripts/prepare-config.mjs" \
  --config "$BUILD_DIR/.config" \
  --hostname "$HOSTNAME_VALUE" \
  --issue "Giochi System - $DEVICE_NAME" \
  --root-password "$ROOT_PASSWORD" \
  --dl-dir "$BUILDROOT_DL_DIR" \
  --fragment "$ROOT/config/common.fragment" \
  --fragment "$FRAGMENT" \
  ${GODOT_FRAGMENT_ARGS[@]+"${GODOT_FRAGMENT_ARGS[@]}"} \
  ${COMPAT_FRAGMENT_ARGS[@]+"${COMPAT_FRAGMENT_ARGS[@]}"} \
  ${PORTMASTER_FRAGMENT_ARGS[@]+"${PORTMASTER_FRAGMENT_ARGS[@]}"} \
  ${MESA_ALPHA_FRAGMENT_ARGS[@]+"${MESA_ALPHA_FRAGMENT_ARGS[@]}"} \
  ${EXTRA_FRAGMENT_ARGS[@]+"${EXTRA_FRAGMENT_ARGS[@]}"} \
  --ccache-dir "$CCACHE_ARG" \
  "${KERNEL_FRAGMENT_ARGS[@]+"${KERNEL_FRAGMENT_ARGS[@]}"}" \
  "${DTS_ARGS[@]+"${DTS_ARGS[@]}"}" \
  "${BUSYBOX_FRAGMENT_ARGS[@]+"${BUSYBOX_FRAGMENT_ARGS[@]}"}" \
  "${POST_BUILD_ARGS[@]+"${POST_BUILD_ARGS[@]}"}" \
  "${KERNEL_PATCH_ARGS[@]+"${KERNEL_PATCH_ARGS[@]}"}" \
  "${OVERRIDE_ARGS[@]+"${OVERRIDE_ARGS[@]}"}" \
  "${GLOBAL_PATCH_ARGS[@]+"${GLOBAL_PATCH_ARGS[@]}"}" \
  "${OVERLAY_ARGS[@]}"

make -C "$BR2_DIR" O="$BUILD_DIR" olddefconfig >"$WORK_DIR/olddefconfig.log" 2>&1

# O olddefconfig descarta símbolo em silêncio (nome inexistente, símbolo legacy ou
# pai unset). Sem esta checagem o build fica verde e a imagem sai incompleta.
#
# Os fragmentos por ÁREA (buildrootFragments) entram aqui também: se ficassem de
# fora, um símbolo pedido só neles poderia ser descartado sem ninguém notar —
# que é precisamente o buraco que este gate existe para fechar (§12.1).
#
# E o DEFCONFIG do aparelho entra também. Ele era o único arquivo de
# configuração desta árvore sem gate, e o buraco é medido: `BR2_PACKAGE_KMOD_TOOLS`
# tem `depends on BR2_PACKAGE_BUSYBOX_SHOW_OTHERS`, dependência que só o
# `config/common.fragment` satisfaz. O `make <defconfig>` roda ANTES dos
# fragmentos, então o kconfig descarta o símbolo na leitura do defconfig (ele nem
# aparece no `.config`), e o `olddefconfig` posterior o traz com o DEFAULT `n`.
# O `=y` escrito no defconfig nunca é lido de novo — medido em 08/11/2026 no
# replay do pipeline da X55.
#
# Só o defconfig DO APARELHO: `device/<pasta>/defconfig`. Quando o aparelho usa um
# defconfig do próprio Buildroot (o `qemu-aarch64`), o arquivo é do Buildroot e
# contém símbolos que ele mesmo ajusta — afirmar sobre ele daria falso positivo
# no único aparelho habilitado.
#
# O arquivo usado é o INSTALADO em `$BR2_DIR/configs/`, onde os placeholders de
# U-Boot já foram substituídos pelos caminhos do staging: o valor bate com o do
# `.config` e não há divergência artificial.
ASSERT_FRAGMENTS=(--fragment "$ROOT/config/common.fragment" --fragment "$FRAGMENT")
ASSERT_FRAGMENTS+=(${EXTRA_FRAGMENT_ARGS[@]+"${EXTRA_FRAGMENT_ARGS[@]}"})
# Os fragmentos CONDICIONAIS (opt-in) também entram. Eles ficavam de fora e o
# buraco é medido — é a mesma classe do §12.59/1 e do §12.60/2, na terceira
# roupa: o fragmento do PortMaster pede 8 símbolos (`python3` + `bubblewrap`) e
# nenhum deles passava por gate. Um erro de digitação em
# `BR2_PACKAGE_PYTHON3_UNICODEDATA` seria descartado pelo `olddefconfig` em
# silêncio, o build ficaria VERDE, e a imagem sairia com python3 sem
# `unicodedata` — falhando só semanas depois, no aparelho, com
# `ModuleNotFoundError` dentro da GUI do PortMaster.
# Ver `tests/portmaster-runtime.test.mjs`, que exige a invariante:
# todo `--fragment` dado ao `prepare-config` vai também para o `assert-config`.
ASSERT_FRAGMENTS+=(${GODOT_FRAGMENT_ARGS[@]+"${GODOT_FRAGMENT_ARGS[@]}"})
ASSERT_FRAGMENTS+=(${COMPAT_FRAGMENT_ARGS[@]+"${COMPAT_FRAGMENT_ARGS[@]}"})
ASSERT_FRAGMENTS+=(${PORTMASTER_FRAGMENT_ARGS[@]+"${PORTMASTER_FRAGMENT_ARGS[@]}"})
ASSERT_FRAGMENTS+=(${MESA_ALPHA_FRAGMENT_ARGS[@]+"${MESA_ALPHA_FRAGMENT_ARGS[@]}"})
if [[ -f "$DEVICE_DEFCONFIG" ]]; then
  ASSERT_FRAGMENTS+=(--fragment "$BR2_DIR/configs/$DEFCONFIG")
fi
if ! node "$ROOT/scripts/assert-config.mjs" \
  --config "$BUILD_DIR/.config" \
  "${ASSERT_FRAGMENTS[@]}"; then
  echo "ERRO: símbolos pedidos não sobreviveram ao olddefconfig (ver acima)." >&2
  echo "O log do olddefconfig está em $WORK_DIR/olddefconfig.log." >&2
  exit 1
fi

# Só DEPOIS do olddefconfig/assert-config: antes disso o `.config` ainda é o da
# build anterior, e comparar com ele diria "nada mudou" justamente quando mudou.
#
# Um pacote REMOVIDO da config continua no `target/` e entra na imagem: o
# Buildroot nunca apaga arquivo de `target/` quando o símbolo desaparece do
# Kconfig, ele só instala.
#
# Medido na X55: `BR2_PACKAGE_DROPBEAR` saiu do defconfig, o `.config` novo não
# tinha a linha — e `target/usr/sbin/dropbear` continuava lá, com
# `/etc/init.d/S50dropbear` junto. A imagem saía com DOIS servidores SSH na
# porta 22: exatamente o defeito que a remoção existia para corrigir.
#
# Tentativa que NÃO funciona (medida): apagar `target/` e os `.stamp_*_installed`
# para forçar reinstalação. O `target-finalize` do Buildroot morre em
# `/etc/shells: No such file or directory`, porque a ordem de reinstalação não
# reconstrói o rootfs base na hora certa.
#
# Então a resposta é recusar: build sujo com o conjunto de pacotes diferente não
# é continuável. O caminho padrão (sem KEEP_WORK) apaga `work/<device>` e
# resolve sozinho.
PACKAGE_STATE_FILE="$WORK_DIR/packages.state"
CURRENT_PACKAGES="$(
  grep -E '^BR2_PACKAGE_[A-Z0-9_]+=y$' "$BUILD_DIR/.config" 2>/dev/null \
    | sed 's/=y$//' | sort | tr '\n' ' '
)"
PREVIOUS_PACKAGES="$(cat "$PACKAGE_STATE_FILE" 2>/dev/null || true)"
if [[ -n "$PREVIOUS_PACKAGES" && "$CURRENT_PACKAGES" != "$PREVIOUS_PACKAGES" ]]; then
  REMOVIDOS=""
  for antigo in $PREVIOUS_PACKAGES; do
    [[ " $CURRENT_PACKAGES " == *" $antigo "* ]] || REMOVIDOS="$REMOVIDOS ${antigo#BR2_PACKAGE_}"
  done
  if [[ -n "$REMOVIDOS" ]]; then
    echo "ERRO: pacote(s) removido(s) desde o último build:${REMOVIDOS}" >&2
    echo "  O target/ do build anterior ainda tem os arquivos deles e o" >&2
    echo "  Buildroot NÃO os remove: a imagem sairia com binário que a config" >&2
    echo "  diz que não existe." >&2
    echo "  Rode de novo SEM GIOCHI_SYSTEM_KEEP_WORK=1 (o padrão limpa work/)." >&2
    exit 1
  fi
fi

# `assert-config` acima cobre os fragmentos BR2_*. O fragmento de KERNEL é outra
# história: se o símbolo `BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES` cair (porque o
# defconfig do aparelho não liga BR2_LINUX_KERNEL, por exemplo), o kernel compila
# com o defconfig da arquitetura e o hardware existe no DTS SEM funcionar —
# sem uma linha de erro ligando o sintoma à causa.
if [[ ${#KERNEL_FRAGMENT_ARGS[@]} -gt 0 ]]; then
  if ! grep -q '^BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES=.*linux\.fragment' "$BUILD_DIR/.config"; then
    echo "ERRO: linux.fragment não entrou em BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES." >&2
    echo "Sem isso o kernel sai sem painel, áudio e controles — e nada falha." >&2
    echo "Símbolos BR2_LINUX_KERNEL* no .config final:" >&2
    grep -n '^BR2_LINUX_KERNEL' "$BUILD_DIR/.config" >&2 || echo "  (nenhum)" >&2
    exit 1
  fi
fi

case "$DEVICE_ARCH" in  arm64) ARCH_SYMBOL="BR2_aarch64" ;;
  x86_64) ARCH_SYMBOL="BR2_x86_64" ;;
  arm) ARCH_SYMBOL="BR2_arm" ;;
  *)
    echo "ERRO: arch não suportada: $DEVICE_ARCH" >&2
    exit 2
    ;;
esac

if ! grep -q "^$ARCH_SYMBOL=y" "$BUILD_DIR/.config"; then
  echo "ERRO: a configuração final não contém $ARCH_SYMBOL=y." >&2
  echo "Veja $BUILD_DIR/.config e o defconfig $DEFCONFIG." >&2
  exit 1
fi

if ! grep -q "^BR2_ROOTFS_OVERLAY=.*giochi-system-overlays" "$BUILD_DIR/.config"; then
  echo "ERRO: os overlays do Giochi System não entraram em BR2_ROOTFS_OVERLAY." >&2
  exit 1
fi

if ((FORCE_KERNEL_REBUILD)); then
  echo "  patches:   ${KERNEL_REBUILD_REASON:-conjunto de patches mudou} — limpando o pacote linux para reaplicar"
  make -C "$BR2_DIR" O="$BUILD_DIR" linux-dirclean >/dev/null 2>&1 || true
fi

# U-Boot tem o mesmo `.stamp_patched`/`.stamp_configured`: editar um patch ou o
# fragmento com KEEP_WORK=1 dava build verde e U-Boot velho. `|| true` porque
# falhar aqui não deve derrubar o build — mas o aviso importa, senão o operador
# acha que a correção entrou.
#
# O alvo é `uboot-dirclean`, com o nome do PACOTE (`UBOOT_*` em
# `boot/uboot/uboot.mk`), não o nome do produto: `u-boot-dirclean` não existe e
# o make responde "No rule to make target". Conferido com
# `make -p -n | grep '^uboot-dirclean'` na árvore 2024.02.
if ((FORCE_UBOOT_REBUILD)); then
  echo "  uboot:     fragmento/patches mudaram — limpando o pacote uboot para reaplicar"
  if ! make -C "$BR2_DIR" O="$BUILD_DIR" uboot-dirclean >/dev/null 2>&1; then
    echo "AVISO: 'uboot-dirclean' falhou; o U-Boot pode sair sem a mudança." >&2
  fi
fi

# `GIOCHI_WITH_PORTMASTER=1` num build retomado: o python3 já construído NÃO
# ganha módulo novo só porque o `.config` mudou — o `.stamp_configured` existe e
# o `make` responde "nada a fazer". Medido em 20/11/2026: `PYEXPAT` e `XZ`
# entraram no `.config` como `=y` e o `lib-dynload/` continuou sem `pyexpat` e
# `_lzma`; no aparelho o sintoma é `No module named 'xml'` com o símbolo ligado.
#
# **Não é incremental** (§12.27/§12.29 aplicados ao python3), e o alvo é
# `python3-dirclean`, com o nome do pacote — não `python-dirclean`.
if ((PORTMASTER_DIRCLEAN)); then
  echo "  portmaster: limpando o python3 para que os módulos novos entrem"
  if ! make -C "$BR2_DIR" O="$BUILD_DIR" python3-dirclean >/dev/null 2>&1; then
    echo "AVISO: 'python3-dirclean' falhou; o python3 pode sair sem pyexpat/lzma." >&2
    echo "AVISO: o porte do PortMaster vai falhar com \"No module named 'xml'\"." >&2
  fi
fi

# O `S50hwclock` no aparelho se recusa a gravar no RTC um ano anterior ao da
# construção da imagem — gravar um relógio de 1970 no RTC é pior que não gravar.
# O piso tem de vir do build, não de um número escrito à mão que envelhece.
# Exportado (não argumento) porque é o Buildroot quem chama o post-build, com só
# TARGET_DIR e BINARIES_DIR.
#
# O commit e o instante são capturados UMA VEZ, aqui, e reaproveitados tanto no
# arquivo que vai para dentro da imagem quanto no `out/<device>/build-info.txt`.
# Antes, o de `out/` refazia `git rev-parse HEAD` no FIM do build — e num build
# de 90 minutos o repositório pode mudar no meio. Medido em 09/11/2026 no R35S:
# a imagem dizia `commit=3fcba15` (as fontes usadas) e o artefato dizia
# `commit=c72644b` (o HEAD de quando o build terminou). O artefato é justamente
# o que se usa para saber de onde a imagem veio — ele não pode ser o que muda.
BUILD_COMMIT="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo local)}"
BUILD_AT_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Qual pilha gráfica está nesta imagem — dado de BUILD, não dedução de quem lê
# o artefato. O Giochi os monta e publica a partir do `build-info.txt` deste
# repositório, e com dois níveis gráficos (Mesa 24.0.9 estável / 26.3.3 ALFA,
# §12.111) a pergunta "é o estável ou o alfa?" tem de ser respondida por um
# campo, não pelo tamanho do arquivo nem pelo nome do workflow.
#
# A versão sai da RECEITA (não de um literal aqui): no estável é a do Buildroot
# (`package/mesa3d/mesa3d.mk`, 24.0.9 no 2025.02); no alfa é o `override` do
# `config/package-overrides.mk` (26.3.3). Um literal no build-info envelhece
# calado no dia em que o Buildroot ou o override mudar (§12.30).
if ((WITH_MESA_ALPHA)); then
  MESA_VERSION="$(sed -n 's/^override MESA3D_VERSION[[:space:]]*=[[:space:]]*//p' "$ROOT/config/package-overrides.mk" 2>/dev/null | head -1)"
else
  MESA_VERSION="$(sed -n 's/^MESA3D_VERSION[[:space:]]*=[[:space:]]*//p' "$BR2_DIR/package/mesa3d/mesa3d.mk" 2>/dev/null | head -1)"
fi
MESA_VERSION="${MESA_VERSION:-desconhecida}"
# PanVK só existe no alfa e só nos aparelhos Bifrost v7 — quem o declara é o
# `device/<pasta>/mesa-alpha.fragment` (o R35S não tem o arquivo).
PANVK=0
if ((WITH_MESA_ALPHA)) && grep -qs '^BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y' "$DEVICE_DIR/mesa-alpha.fragment"; then
  PANVK=1
fi
echo "  build-info: mesa=$MESA_VERSION mesa_alpha=$WITH_MESA_ALPHA panvk=$PANVK"

GIOCHI_BUILD_INFO_LINHAS="$(printf '%s\n' \
  "name=Giochi System" \
  "device=$DEVICE_ID" \
  "device_name=$DEVICE_NAME" \
  "arch=$DEVICE_ARCH" \
  "buildroot=$BUILDROOT_VERSION" \
  "version=${GIOCHI_SYSTEM_VERSION:-local}" \
  "commit=$BUILD_COMMIT" \
  "built_at_utc=$BUILD_AT_UTC" \
  "mesa=$MESA_VERSION" \
  "mesa_alpha=$WITH_MESA_ALPHA" \
  "panvk=$PANVK")"
export GIOCHI_BUILD_INFO_LINHAS

# O post-build também confere a rotação declarada (`panel.rotation`) contra a
# propriedade `rotation` do DTB compilado, e grava /etc/giochi/rotacao a partir
# do DTB (§12.88). Sem saber QUAL aparelho, ele não acha o device.json.
GIOCHI_DEVICE_ID="$DEVICE_ID"
export GIOCHI_DEVICE_ID
GIOCHI_DEVICE_JSON="$DEVICE_DIR/device.json"
export GIOCHI_DEVICE_JSON
# O post-build só instala libmali quando isto vale 1; o padrão é 0 (panfrost).
GIOCHI_WITH_LIBMALI="$WITH_LIBMALI"
export GIOCHI_WITH_LIBMALI

# O post-build grava /etc/os-release a partir do nosso release + estes dois.
# Export, e não argumento: o Buildroot chama o post-build com só TARGET_DIR e
# BINARIES_DIR (a mesma armadilha do §12.48).
GIOCHI_VERSION_ID="${GIOCHI_SYSTEM_VERSION:-1.0.0}"
export GIOCHI_VERSION_ID
GIOCHI_BUILDROOT_VERSION="$BUILDROOT_VERSION"
export GIOCHI_BUILDROOT_VERSION

echo "Compilando com $JOBS job(s). O log fica em $LOG_FILE..."

# ---------------------------------------------------------------
# CMake 4.x não configura projeto que declara mínimo anterior a 3.5.
#
# Buildroot 2024.02 é de fevereiro de 2024; muitos pacotes dela ainda declaram
# `cmake_minimum_required(VERSION 3.4)` (o `host-hiredis` 1.2.0 é o primeiro a
# aparecer num build do zero). O CMake 4.0 REMOVEU a compatibilidade com < 3.5,
# então o build morre no `Configuring` com uma mensagem que fala de política,
# não de versão de CMake:
#
#   Compatibility with CMake < 3.5 has been removed from CMake.
#
# Isso não aparece no CI porque o runner tem CMake 3.x. É falha de AMBIENTE, não
# do projeto — e é do tipo que só aparece em build do zero: com `work/` já
# populado, os pacotes de host estão construídos e ninguém vê.
#
# A correção é a que o próprio CMake recomenda: o env var
# `CMAKE_POLICY_VERSION_MINIMUM` inicializa o cache dos projetos novos. Some da
# lista quando o Buildroot for atualizado para uma versão que declare >= 3.5.
# ---------------------------------------------------------------
if command -v cmake >/dev/null 2>&1; then
  CMAKE_HOST_VERSION="$(cmake --version 2>/dev/null | head -1 | grep -oE '[0-9]+\.[0-9]+' | head -1)"
  if [[ "${CMAKE_HOST_VERSION%%.*}" -ge 4 ]] 2>/dev/null; then
    export CMAKE_POLICY_VERSION_MINIMUM=3.5
    echo "CMake do host é $CMAKE_HOST_VERSION — exportando CMAKE_POLICY_VERSION_MINIMUM=3.5" >&2
  fi
fi

# ---------------------------------------------------------------
# Bootsplash: imagem e barra geradas no tamanho lógico da tela deste aparelho.
#
# São DOIS arquivos porque o psplash desenha duas coisas: a imagem de fundo e,
# numa linha fixa do framebuffer, a barra de progresso (que ele mesmo anima com
# as cores de `psplash-colors.h`). Gerar só a imagem deixa a barra em outro
# lugar, com o visual do Yocto — foi o que aconteceu até 14/11/2026.
#
# Os três arquivos vão juntos para `work/<device>/psplash/`:
#
#   splash.png            fundo + "GIOCHI OS", logo acima da linha da barra
#   bar.png               a barra, na mesma largura do logo
#   psplash-{config,colors}.h   geometria e cores, copiadas do repositório
#
# O diretório é curto e sem espaço de propósito: `PSPLASH_IMAGE` e as variáveis
# do hook entram cruas numa linha de make (§12.6), e a pasta do aparelho tem
# espaço no nome em vários casos.
#
# A resolução e a rotação vêm de `panel { width, height, rotation }` no
# device.json, validadas pelo schema. `rotation` é em graus anti-horários, a
# MESMA convenção do DT; o post-build CONFERE a declaração contra o DTB
# compilado e falha se divergirem (§12.88) — o gerador roda antes do kernel, e
# é o único momento em que a declaração é a única fonte disponível. Rotações de
# 90°/270° geram o desenho em paisagem; `S01splash` lê o DTB e passa o ângulo
# ao psplash, que rotaciona tudo.
# ---------------------------------------------------------------
SPLASH_DIR="$WORK_DIR/psplash"
SPLASH_PNG="$SPLASH_DIR/splash.png"
SPLASH_BAR="$SPLASH_DIR/bar.png"
rm -rf "$SPLASH_DIR"
mkdir -p "$SPLASH_DIR"

if node "$ROOT/scripts/gerar-splash.mjs" --device "$DEVICE_ID" \
     --out "$SPLASH_PNG" --bar-out "$SPLASH_BAR" \
     >"$WORK_DIR/splash.log" 2>&1; then
  cp "$ROOT/config/psplash/psplash-config.h" "$ROOT/config/psplash/psplash-colors.h" \
    "$SPLASH_DIR/"
  export GIOCHI_SPLASH_PNG="$SPLASH_PNG"
  export GIOCHI_SPLASH_BAR="$SPLASH_BAR"
  export GIOCHI_SPLASH_DIR="$SPLASH_DIR"
  echo "  splash:    $(sed -n '2p' "$WORK_DIR/splash.log" | sed 's/^ *//')"
  echo "  splash:    $(sed -n '5p' "$WORK_DIR/splash.log" | sed 's/^ *//')"
else
  # Sem splash o aparelho boota igual. Não vale derrubar o build por cosmético,
  # mas o motivo tem de aparecer: rascunho sem `panel` no device.json é o caso
  # normal e o aviso explica o que falta.
  echo "  splash:    NÃO gerado — $(tail -1 "$WORK_DIR/splash.log" 2>/dev/null)" >&2
fi

# O psplash é reconstruído a cada build, de propósito.
#
# A imagem, a barra e os dois headers chegam por hook de POST-EXTRACT, e o
# Buildroot NÃO reexecuta hook num pacote já extraído: num `work/` retomado
# (`GIOCHI_SYSTEM_KEEP_WORK=1`, que é o caminho normal aqui) a pasta
# `build/psplash-*/` já existe, o hook é pulado e o build fica VERDE com o
# splash antigo. Remover a pasta força extrair, aplicar os hooks e compilar de
# novo — segundos, porque as dependências (host-gdk-pixbuf) continuam prontas.
rm -rf "$BUILD_DIR/build/psplash-"*

# ---------------------------------------------------------------
# Monitor de disco durante o build.
#
# A falha que originou isto: uma pasta copiava o repositório inteiro para
# dentro de si mesma, em loop. O disco enchia progressivamente e o build
# morria horas depois, sem mensagem que ligasse o sintoma à causa.
#
# Duas defesas, porque as duas falhas parecem iguais no fim:
#   1. piso de espaço livre — aborta antes de zerar o disco;
#   2. taxa de crescimento — pega a espiral mesmo com disco grande.
# ---------------------------------------------------------------
DISK_ABORT_GIB="${GIOCHI_SYSTEM_ABORT_FREE_GIB:-2}"
DISK_POLL_SECONDS="${GIOCHI_SYSTEM_DISK_POLL_SECONDS:-20}"
DISK_GROWTH_LIMIT_MIB="${GIOCHI_SYSTEM_GROWTH_LIMIT_MIB:-4096}"

if ! [[ "$DISK_ABORT_GIB" =~ ^[0-9]+$ ]]; then
  echo "ERRO: GIOCHI_SYSTEM_ABORT_FREE_GIB inválido: $DISK_ABORT_GIB" >&2
  exit 2
fi
if ! [[ "$DISK_POLL_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "ERRO: GIOCHI_SYSTEM_DISK_POLL_SECONDS inválido: $DISK_POLL_SECONDS" >&2
  exit 2
fi

free_kb() {
  df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}' || true
}

ABORT_FREE_KB=$((DISK_ABORT_GIB * 1024 * 1024))
GROWTH_LIMIT_KB=$((DISK_GROWTH_LIMIT_MIB * 1024))

# setsid coloca o make como líder de grupo, para que o kill derrube também
# os compiladores filhos. Sem isso sobra processo escrevendo em disco.
#
# `--wait` NÃO é opcional: sem ele o `setsid` faz fork e sai na hora, então
# `$!` aponta para um processo que já morreu. Resultado medido no CI: o laço de
# vigia não espera nada, o `wait` devolve status de outro processo, o build é
# declarado falho e o `build.log` fica VAZIO (o make continuava rodando solto).
SETSID_WAIT=""
if command -v setsid >/dev/null 2>&1; then
  if setsid --wait true >/dev/null 2>&1; then
    SETSID_WAIT="--wait"
  else
    echo "AVISO: setsid sem --wait; o vigia de disco pode não acompanhar." >&2
  fi
fi

if [[ -n "$SETSID_WAIT" ]]; then
  setsid "$SETSID_WAIT" make -C "$BR2_DIR" O="$BUILD_DIR" -j"$JOBS" >"$LOG_FILE" 2>&1 &
else
  make -C "$BR2_DIR" O="$BUILD_DIR" -j"$JOBS" >"$LOG_FILE" 2>&1 &
fi
BUILD_PID=$!

WATCHDOG_REASON=""
PREV_FREE_KB="$(free_kb "$WORK_ROOT")"

while kill -0 "$BUILD_PID" 2>/dev/null; do
  sleep "$DISK_POLL_SECONDS"
  kill -0 "$BUILD_PID" 2>/dev/null || break

  CUR_FREE_KB="$(free_kb "$WORK_ROOT")"
  [[ -n "$CUR_FREE_KB" ]] || continue

  if [[ "$CUR_FREE_KB" =~ ^[0-9]+$ ]] && (( CUR_FREE_KB < ABORT_FREE_KB )); then
    WATCHDOG_REASON="espaço livre caiu para $((CUR_FREE_KB / 1024 / 1024)) GiB (piso: ${DISK_ABORT_GIB} GiB)"
  elif [[ "$PREV_FREE_KB" =~ ^[0-9]+$ && "$CUR_FREE_KB" =~ ^[0-9]+$ ]] \
    && (( PREV_FREE_KB - CUR_FREE_KB > GROWTH_LIMIT_KB )); then
    WATCHDOG_REASON="consumiu $(( (PREV_FREE_KB - CUR_FREE_KB) / 1024 / 1024 )) GiB em ${DISK_POLL_SECONDS}s — padrão de cópia recursiva"
  fi

  if [[ -n "$WATCHDOG_REASON" ]]; then
    kill -TERM -- -"$BUILD_PID" 2>/dev/null || kill -TERM "$BUILD_PID" 2>/dev/null || true
    break
  fi

  PREV_FREE_KB="$CUR_FREE_KB"
done

BUILD_STATUS=0
wait "$BUILD_PID" || BUILD_STATUS=$?

if [[ -n "$WATCHDOG_REASON" ]]; then
  echo "" >&2
  echo "ERRO: build interrompido pelo monitor de disco." >&2
  echo "Motivo: $WATCHDOG_REASON" >&2
  echo "" >&2
  echo "A causa mais comum é uma pasta copiando o repositório para dentro de" >&2
  echo "si mesma, em loop. No Buildroot isso acontece com SITE_METHOD = local" >&2
  echo "apontando para a raiz do repositório quando o diretório de saída fica" >&2
  echo "dentro dele: o rsync passa a copiar a própria saída, que cresce a cada" >&2
  echo "volta até encher o disco." >&2
  echo "" >&2
  echo "Como corrigir: aponte SITE para uma cópia congelada das fontes" >&2
  echo "(snapshot), nunca para a raiz do repositório. Detalhes em" >&2
  echo "docs/troubleshooting.md, seção 'Cópia recursiva'." >&2
  echo "" >&2
  echo "Últimas linhas do log:" >&2
  tail -n 40 "$LOG_FILE" >&2
  exit 1
fi

if [[ "$BUILD_STATUS" -ne 0 ]]; then
  echo "ERRO: build falhou (status $BUILD_STATUS)." >&2
  if [[ -s "$LOG_FILE" ]]; then
    echo "Últimas linhas do log:" >&2
    tail -n 160 "$LOG_FILE" >&2
  else
    # Log vazio = o `make` não escreveu nada. Isso separa "make falhou" de
    # "make nunca executou", que pedem correções diferentes — e sem esta
    # mensagem o CI mostra apenas um exit 1 sem contexto.
    echo "O log está VAZIO — o make não chegou a rodar." >&2
    echo "diretório de build: $BUILD_DIR" >&2
    if [[ -d "$BUILD_DIR" ]]; then
      echo "conteúdo (topo):" >&2
      ls -la "$BUILD_DIR" 2>&1 | head -15 >&2
      if [[ -f "$BUILD_DIR/.config" ]]; then
        echo ".config: presente ($(wc -l <"$BUILD_DIR/.config") linhas)" >&2
      else
        echo ".config: AUSENTE" >&2
      fi
    else
      echo "o diretório de build NÃO EXISTE" >&2
    fi
    [[ -d "$BR2_DIR" ]] && echo "buildroot: $BR2_DIR (existe)" >&2 \
                        || echo "buildroot: $BR2_DIR (AUSENTE)" >&2
    echo "make: $(command -v make || echo 'NAO ENCONTRADO NO PATH')" >&2
    echo "setsid: $(command -v setsid || echo 'ausente') ${SETSID_WAIT:-(sem --wait)}" >&2
  fi
  exit 1
fi

# Firmware obrigatório do aparelho (device/<pasta>/firmware-required.txt).
#
# O mesmo raciocínio do kernel-required.txt, aplicado a /lib/firmware: um
# arquivo ausente não impede o boot, então ninguém nota até o Wi-Fi ou o
# Bluetooth simplesmente não existirem. Medido neste repositório: o Buildroot
# 2024.02 não instala `rtl_bt/rtl8821cs_*` mesmo com o pacote de firmware
# ligado, e o sintoma foi "Bluetooth não funciona".
FIRMWARE_REQUIRED="$DEVICE_DIR/firmware-required.txt"
if [[ -f "$FIRMWARE_REQUIRED" ]]; then
  missing_firmware=()
  while IFS= read -r firmware_line; do
    firmware_line="${firmware_line%%#*}"
    firmware_line="$(printf '%s' "$firmware_line" | tr -d '[:space:]')"
    [[ -z "$firmware_line" ]] && continue
    case "$firmware_line" in
      /*|*..*)
        echo "ERRO: firmware-required.txt tem caminho inválido: $firmware_line" >&2
        exit 2
        ;;
    esac
    if [[ ! -e "$BUILD_DIR/target/lib/firmware/$firmware_line" ]]; then
      missing_firmware+=("$firmware_line")
    fi
  done <"$FIRMWARE_REQUIRED"

  if ((${#missing_firmware[@]})); then
    echo "ERRO: firmware obrigatório ausente do rootfs ($DEVICE_ID):" >&2
    printf '  - /lib/firmware/%s\n' "${missing_firmware[@]}" >&2
    echo "" >&2
    echo "A imagem bootaria e o rádio simplesmente não existiria. Se o arquivo" >&2
    echo "está no tarball do linux-firmware mas não é instalado, acrecente-o a" >&2
    echo "LINUX_FIRMWARE_FILES em config/package-overrides.mk." >&2
    exit 1
  fi
fi

# Credenciais no rootfs: o artefato do CI é público. Um `wpa_supplicant.conf`
# com `ssid=`/`psk=` dentro da imagem entrega a senha da rede de quem buildou, e
# ninguém percebe porque o arquivo "só existe no aparelho". O template que o
# Buildroot instala tem apenas `key_mgmt=NONE`, sem rede — é o que se espera.
TARGET_ETC="$BUILD_DIR/target/etc"
if [[ -f "$TARGET_ETC/wpa_supplicant.conf" ]]; then
  if grep -qE '^[[:space:]]*(ssid|psk)=' "$TARGET_ETC/wpa_supplicant.conf" 2>/dev/null; then
    echo "ERRO: $TARGET_ETC/wpa_supplicant.conf tem credencial de rede." >&2
    echo "A imagem publicada levaria a senha do Wi-Fi. Remova o arquivo do" >&2
    echo "overlay do aparelho; ele deve ser criado no aparelho, em tempo de uso" >&2
    echo "(ver docs/x55-bringup.md, seção de Wi-Fi)." >&2
    exit 1
  fi
fi
# Chave privada SSH na imagem é o mesmo problema, com dano maior.
if compgen -G "$TARGET_ETC/ssh/ssh_host_*_key" >/dev/null; then
  echo "ERRO: chave de host SSH dentro da imagem ($TARGET_ETC/ssh)." >&2
  echo "Toda imagem sairia com a mesma identidade. O sshd gera no primeiro boot." >&2
  exit 1
fi

# `assert-config` cobriu os símbolos BR2_*. Os CONFIG_* do kernel são outro
# Kconfig, resolvido por outro `olddefconfig`, e ninguém verificava o resultado:
# símbolo de painel, MMC ou console ausente gera imagem que não boota com o
# build verde. Aqui a verificação acontece com o .config que o kernel REALMENTE
# usou, não com o pedido.
KERNEL_REQUIRED="$DEVICE_DIR/kernel-required.txt"
KERNEL_REQUIRED_ARGS=()
if [[ -f "$KERNEL_REQUIRED" ]]; then
  KERNEL_REQUIRED_ARGS=(--required "$KERNEL_REQUIRED")
fi

if [[ -f "$KERNEL_FRAGMENT" || -f "$KERNEL_REQUIRED" ]]; then
  KERNEL_CONFIG="$(echo "$BUILD_DIR"/build/linux-*/.config | awk '{print $1}')"
  if [[ -f "$KERNEL_CONFIG" ]]; then
    KERNEL_FRAGMENT_ARGS_CHECK=()
    [[ -f "$KERNEL_FRAGMENT" ]] && KERNEL_FRAGMENT_ARGS_CHECK=(--fragment "$KERNEL_FRAGMENT")
    # No modo libmali o fragmento opt-in também é um pedido (o `is not set` dele
    # vence o =y do aparelho e o assert-kernel-config confere o resultado).
    if [[ -n "${LIBMALI_KERNEL_FRAGMENT_STAGED:-}" && -f "$LIBMALI_KERNEL_FRAGMENT_STAGED" ]]; then
      KERNEL_FRAGMENT_ARGS_CHECK+=(--fragment "$LIBMALI_KERNEL_FRAGMENT_STAGED")
    fi
    if ! node "$ROOT/scripts/assert-kernel-config.mjs" \
      --config "$KERNEL_CONFIG" \
      "${KERNEL_FRAGMENT_ARGS_CHECK[@]+"${KERNEL_FRAGMENT_ARGS_CHECK[@]}"}" \
      "${KERNEL_REQUIRED_ARGS[@]+"${KERNEL_REQUIRED_ARGS[@]}"}"; then
      echo "ERRO: o kernel não usou símbolos pedidos pelo linux.fragment." >&2
      echo "Configuração do kernel: $KERNEL_CONFIG" >&2
      exit 1
    fi
  else
    echo "AVISO: .config do kernel não encontrado em $BUILD_DIR/build/linux-*." >&2
    echo "O fragmento do kernel não pôde ser verificado." >&2
  fi
fi

# BUSYBOX é o terceiro Kconfig desta árvore, com o seu próprio `olddefconfig` — e
# era o único SEM gate. Medido em 08/11/2026 no `.config` do busybox 1.36.1 do
# build do R35S: quatro símbolos do fragmento comum não faziam o que diziam.
#
#   CONFIG_FEATURE_TAR_GZIP / _TAR_XZ  -> não existem desde o 1.31 (são
#                                         SEAMLESS_GZ/XZ); `tar xzf` não funcionava
#   CONFIG_FEATURE_PS_WIDE            -> `depends on ... && !DESKTOP`, e
#                                         DESKTOP=y: impossível
#   CONFIG_FEATURE_CROND_DIR          -> é STRING, não bool
#
# Nenhum com aviso: o applet simplesmente não está lá quando alguém precisa
# dele no aparelho, que é o pior momento para descobrir.
BUSYBOX_CONFIG="$(echo "$BUILD_DIR"/build/busybox-*/.config | awk '{print $1}')"
if [[ -f "$ROOT/config/common.busybox.fragment" ]]; then
  if [[ -f "$BUSYBOX_CONFIG" ]]; then
    BUSYBOX_FRAGMENT_ARGS_CHECK=(--fragment "$ROOT/config/common.busybox.fragment")
    if [[ -f "$DEVICE_DIR/busybox.fragment" ]]; then
      BUSYBOX_FRAGMENT_ARGS_CHECK+=(--fragment "$DEVICE_DIR/busybox.fragment")
    fi
    if ! node "$ROOT/scripts/assert-busybox-config.mjs" \
      --config "$BUSYBOX_CONFIG" \
      "${BUSYBOX_FRAGMENT_ARGS_CHECK[@]}"; then
      echo "ERRO: o busybox não usou applets pedidos pelo fragmento." >&2
      echo "Configuração do busybox: $BUSYBOX_CONFIG" >&2
      exit 1
    fi
  else
    echo "AVISO: .config do busybox não encontrado em $BUILD_DIR/build/busybox-*." >&2
    echo "O fragmento de applets não pôde ser verificado." >&2
  fi
fi

# ---------------------------------------------------------------
# SDK do Buildroot (opcional, GIOCHI_SYSTEM_SDK=1).
#
# `make sdk` empacota `host/` inteiro (toolchain + sysroot + os `.pc`) num
# tarball auto-contido, com `relocate-sdk.sh` e `environment-setup` já com
# `PKG_CONFIG_SYSROOT_DIR`/`LIBDIR` apontados pelo bloco acima. É a resposta
# certa ao item 7 do relatório da engine: compilar contra ESTE sysroot sem ter
# este `work/`.
#
# Por que não no rootfs: copiar `include/` e `lib/` para a imagem multiplica o
# tamanho e CONTINUA sem os headers de libc — medido, o `/usr/include` da imagem
# tem zero entradas por decisão de projeto. O SDK resolve as duas coisas de uma
# vez, do lado de quem compila.
#
# Custo: `prepare-sdk` depende de `world`, então o alvo `sdk` RE-EXECUTA as
# partes phony (`target-finalize` → post-build → rootfs). É idempotente por
# desenho — o `post-build.sh` foi escrito assim (§12.49) —, mas o
# `built_at_utc` do `/etc/giochi/build-info.txt` na imagem passa a ser o desta
# segunda passagem, alguns minutos depois do de `out/`. O `commit=` é o mesmo, e
# é ele que identifica a imagem.
if ((WITH_SDK)); then
  echo "Gerando o SDK (sysroot + toolchain)..."
  if ! make -C "$BR2_DIR" O="$BUILD_DIR" sdk >>"$LOG_FILE" 2>&1; then
    echo "ERRO: 'make sdk' falhou. Log completo em $LOG_FILE." >&2
    echo "Últimas linhas:" >&2
    tail -20 "$LOG_FILE" >&2 || true
    exit 1
  fi
fi

# Limpeza do `out/` SÓ agora, com o build já compilado e os gates aprovados.
# Antes de coletar, apagar os artefatos antigos evita que um arquivo que não é
# mais produzido (um DTB renomeado, um `u-boot.itb` que deixou de existir)
# sobreviva de um build anterior e vá para a imagem de cartão em `out/`.
# Se qualquer coisa falhar daqui para trás, o artefato anterior fica intacto.
echo "Coletando artefatos..."
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
shopt -s nullglob
copied=0
# `-L` é obrigatório: o Buildroot entrega `rootfs.ext4` como SYMLINK para
# `rootfs.ext2`. Com `cp -a` o link é copiado como link, aponta para um arquivo
# que não existe em out/ e o build "passa" com um rootfs quebrado — o erro só
# aparece no dd, na hora de gravar o cartão.
for pattern in "${ARTIFACTS[@]}"; do
  for file in "$BUILD_DIR/images/"$pattern; do
    if [[ -f "$file" ]]; then
      cp -aL "$file" "$OUT_DIR/"
      echo "  + $(basename "$file")"
      copied=$((copied + 1))
    fi
  done
done
shopt -u nullglob

# SDK: o nome do tarball vem do tuple (`aarch64-buildroot-linux-gnu_sdk-buildroot
# .tar.gz`), então não dá para declarar em `artifacts` do device.json — que é
# por aparelho e por padrão de imagem. Aqui é por glob, e só quando pedido.
if ((WITH_SDK)); then
  shopt -s nullglob
  for file in "$BUILD_DIR"/images/*sdk-buildroot.tar.gz; do
    cp -aL "$file" "$OUT_DIR/"
    echo "  + $(basename "$file") (SDK)"
    copied=$((copied + 1))
  done
  shopt -u nullglob
  if ! compgen -G "$OUT_DIR/*sdk-buildroot.tar.gz" >/dev/null; then
    echo "ERRO: 'make sdk' rodou mas nenhum *sdk-buildroot.tar.gz apareceu em" >&2
    echo "$BUILD_DIR/images. O artefato sairia sem o SDK prometido." >&2
    exit 1
  fi
fi

# U-Boot: o Buildroot 2024.02 publica em `images/` apenas `u-boot.bin` e
# `u-boot-rockchip.bin`. `idbloader.img` e `u-boot.itb` ficam no diretório de
# build do pacote — são justamente os dois pedaços que o BootROM do RK3566 lê em
# setores fixos. Sem eles a imagem de cartão não tem firmware, e um cartão sem
# firmware não é lido pelo aparelho.
UBOOT_BUILD_DIR="$(echo "$BUILD_DIR"/build/uboot-*/ | awk '{print $1}')"
if [[ -d "$UBOOT_BUILD_DIR" ]]; then
  for uboot_artifact in idbloader.img u-boot.itb; do
    if [[ -f "$OUT_DIR/$uboot_artifact" ]]; then
      continue
    fi
    if [[ -f "$UBOOT_BUILD_DIR/$uboot_artifact" ]]; then
      cp -aL "$UBOOT_BUILD_DIR/$uboot_artifact" "$OUT_DIR/"
      echo "  + $uboot_artifact (do pacote u-boot)"
      copied=$((copied + 1))
    else
      echo "AVISO: $uboot_artifact não encontrado em $UBOOT_BUILD_DIR." >&2
      echo "Sem ele a imagem de cartão não boota (o RK3566 lê por setor fixo)." >&2
    fi
  done
fi

if [[ "$copied" -eq 0 ]]; then
  echo "ERRO: nenhum artefato encontrado em $BUILD_DIR/images." >&2
  echo "Padrões procurados: ${ARTIFACTS[*]}" >&2
  exit 1
fi

# Bootloader legacy da Rockchip (device.json → bootloader: "rockchip-legacy").
#
# Necessário nos SoCs em que o esquema mainline do Buildroot (idbloader TPL+SPL
# + u-boot.itb FIT) não entrega o U-Boot ao hardware. Medido no RK3326
# (06/11/2026): TPL, DDR e BL31 rodam e o U-Boot morre em 0x200000, console
# mudo. O legacy usa as três peças separadas do BootROM.
#
# Gerar aqui, e não num passo manual, é o que impede a imagem sair com o
# firmware errado depois de um build do zero. O `make-sd-image.sh` prefere
# `u-boot-legacy.bin` quando ele existe.
DEVICE_BOOTLOADER="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" bootloader 2>/dev/null || true)"
if [[ "$DEVICE_BOOTLOADER" == "rockchip-legacy" ]]; then
  echo "Bootloader legacy da Rockchip (declarado pelo aparelho)..."
  if bash "$ROOT/scripts/make-rk3326-bootloader.sh" "$WORK_DIR" "$OUT_DIR/u-boot-legacy.bin"; then
    copied=$((copied + 1))
  else
    echo "ERRO: não foi possível gerar u-boot-legacy.bin." >&2
    echo "O aparelho declara bootloader=rockchip-legacy, então a imagem de" >&2
    echo "cartão sairia sem firmware que o BootROM reconheça." >&2
    exit 1
  fi
fi

cp -a "$BUILD_DIR/.config" "$OUT_DIR/buildroot.config"
sed -i 's#^BR2_TARGET_GENERIC_ROOT_PASSWD=.*#BR2_TARGET_GENERIC_ROOT_PASSWD="__REDACTED__"#' "$OUT_DIR/buildroot.config"
cp -a "$DEVICE_DIR/device.json" "$OUT_DIR/device.json"
cp -a "$FRAGMENT" "$OUT_DIR/buildroot.fragment"
cp -a "$DEVICE_DOCS" "$OUT_DIR/DEVICE.md"

{
  echo "name=Giochi System"
  echo "device=$DEVICE_ID"
  echo "device_name=$DEVICE_NAME"
  echo "arch=$DEVICE_ARCH"
  echo "buildroot=$BUILDROOT_VERSION"
  echo "version=${GIOCHI_SYSTEM_VERSION:-local}"
  echo "commit=$BUILD_COMMIT"
  echo "built_at_utc=$BUILD_AT_UTC"
  # Pilha gráfica — as mesmas três linhas que o `/etc/giochi/build-info.txt`
  # da imagem (mesma fonte, `GIOCHI_BUILD_INFO_LINHAS`). É o que o Giochi os
  # lê para saber se a imagem montada é o estável ou o alfa (§12.111).
  echo "mesa=$MESA_VERSION"
  echo "mesa_alpha=$WITH_MESA_ALPHA"
  echo "panvk=$PANVK"
  echo "runner=$(uname -a)"
  echo "hostname=$HOSTNAME_VALUE"
  echo "root_password=definida no build (não registrada)"
} >"$OUT_DIR/build-info.txt"

# A árvore mudou no meio do build? O carimbo gravado é o do INÍCIO (é o das
# fontes que geraram a imagem), mas parte do processo — patches de kernel,
# `post-build.sh`, overlay — é lida em momentos diferentes. Um commit no meio
# produz imagem híbrida, e isso não pode sair em silêncio: foi assim que o R35S
# de 09/11/2026 ficou com overlay de `3fcba15` e `post-build.sh` de `c72644b`.
AGORA="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo local)"
if [ "$AGORA" != "$BUILD_COMMIT" ] && [ -z "${GITHUB_SHA:-}" ]; then
  echo
  echo "AVISO: o repositório mudou DURANTE o build."
  echo "  commit no início: $BUILD_COMMIT"
  echo "  commit no fim:    $AGORA"
  echo "  A imagem é híbrida: overlay e DTS vêm do início, patches e"
  echo "  post-build podem ter vindo do fim. Refaça com a árvore parada"
  echo "  antes de publicar. O carimbo gravado é o do início (o das fontes)."
fi

# `sha256sum *` quebra em diretório (`dtbs/`) e se inclui no próprio arquivo.
# A lista precisa ser só de arquivos regulares, sem o SHA256SUMS.
#
# O `rm -f` antes NÃO bastava, e o defeito era medido: o shell cria (trunca) o
# `SHA256SUMS` do redirect ANTES de rodar o `find`, então o arquivo existia — vazio
# — quando o `find` o listava. O manifesto saía com a entrada "SHA256SUMS =
# hash de arquivo vazio", e `sha256sum -c SHA256SUMS` falhava em TODA imagem
# publicada (`SHA256SUMS: FAILED`), que é o oposto do que um manifesto serve.
#
# Gerar num temporário DENTRO do diretório também não serve: qualquer arquivo
# criado ali é visto pelo `find` (medido — o `.tmp` entrou na lista e o
# `sha256sum -c` reprovou por "could not be read"). A solução é capturar a lista
# ANTES de criar arquivo nenhum, e só então escrever o manifesto por último.
(
  cd "$OUT_DIR"
  rm -f SHA256SUMS SHA256SUMS.tmp
  LISTA="$(find . -maxdepth 1 -type f -printf '%P\n' | sort)"
  # `$LISTA` sem aspas de propósito: é uma lista de nomes, um por linha, e o
  # `xargs` é quem separa. Nomes com espaço não acontecem em `out/` (os artefatos
  # são gerados pelo script), e `-d '\n'` garante isso mesmo assim.
  printf '%s\n' "$LISTA" | xargs -r -d '\n' sha256sum >SHA256SUMS
)

echo
# O estado do conjunto de pacotes só avança com build BEM-SUCEDIDO. Gravar antes
# fazia um build que falha deixar o estado "em dia", e a próxima tentativa
# perdia a detecção de pacote removido — foi o que aconteceu no primeiro teste
# deste gate.
printf '%s' "$CURRENT_PACKAGES" >"$PACKAGE_STATE_FILE" 2>/dev/null || true

# ---------------------------------------------------------------
# Endurece o `environment-setup` do SDK com o sysroot explícito.
#
# `BR2_PACKAGE_HOST_ENVIRONMENT_SETUP=y` gera `host/environment-setup`, que
# exporta CC/AR/LD/STAGING_DIR e um `PKG_CONFIG` apontando para o pkg-config do
# Buildroot. Medido: esse pkg-config JÁ resolve pelo sysroot do device sem
# nenhuma variável — `pkg-config --libs sdl2` devolve `-lSDL2` e o `-L` certo.
#
# Isso funciona, mas é frágil: depende de o `pkg-config` ser o do Buildroot. Se
# alguém trocar o PATH, o `pkg-config` do sistema responde com os `.pc` de
# x86_64 — exatamente o vazamento dos §12.54 e §12.55, que já custou dois
# builds neste projeto. Exportar as duas variáveis torna a dependência
# explícita em vez de implícita, e o SDK passa a funcionar mesmo com o
# pkg-config do host na frente.
# ---------------------------------------------------------------
if [ -f "$BUILD_DIR/host/environment-setup" ]; then
  if ! grep -q "PKG_CONFIG_SYSROOT_DIR" "$BUILD_DIR/host/environment-setup" 2>/dev/null; then
    cat >>"$BUILD_DIR/host/environment-setup" <<'SDKEOF'

# --- Giochi System: sysroot explícito para o pkg-config ----------------
# Sem estas duas linhas o SDK depende de o `pkg-config` do PATH ser o do
# Buildroot. Trocado o PATH, o do sistema responde com .pc de x86_64 e o
# cross-compile liga nas bibliotecas erradas — sem erro até o aparelho.
# `PKG_CONFIG_LIBDIR` (não `PATH`) SUBSTITUI a busca padrão, que é o que
# impede o .pc do host de vencer.
export "PKG_CONFIG_SYSROOT_DIR=$STAGING_DIR"
export "PKG_CONFIG_LIBDIR=$STAGING_DIR/usr/lib/pkgconfig:$STAGING_DIR/usr/share/pkgconfig"
SDKEOF
    echo "  SDK:     environment-setup com sysroot explícito" >&2
  fi
fi

echo "OK: imagem(ns) em $OUT_DIR"
ls -lh "$OUT_DIR"
