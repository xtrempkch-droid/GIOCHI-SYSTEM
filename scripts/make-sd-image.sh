#!/usr/bin/env bash
# ============================================================
# Giochi System — imagem de cartão SD a partir dos artefatos do build
# ============================================================
# giochi-system:help:begin
# Uso (precisa de root: usa loop device, mkfs e mount):
#   sudo bash scripts/make-sd-image.sh powkiddy-x55 [--size-mib N] [--user-fs exfat|vfat|ext4]
#
# `--user-fs` escolhe o formato da partição de DADOS (p3, /user) e SÓ dela.
# A do SISTEMA (p2) é sempre ext4, e a imagem recusa rootfs que não seja ext4:
# FAT não guarda permissão, symlink nem device node, e o kernel não acha o
# /sbin/init. Ver docs/pastas-do-usuario.md.
#
# Pelo container (sem root no host):
#   bash scripts/build-in-container.sh --sd-image powkiddy-x55
#
# Entrada: out/<device>/ com Image, dtbs, rootfs.ext4, idbloader.img, u-boot.itb
# Saída:   out/<device>/giochi-system-<device>-sd.img (+ SHA256SUMS)
#
# Layout (o mesmo do antecessor, medido no aparelho):
#
#   setor 64    (32 KiB)  idbloader.img    ← TPL + SPL (DDR init + BL31 load)
#   setor 16384 (8 MiB)   u-boot.itb       ← U-Boot próprio + ATF
#   64 MiB                p1 FAT32  256 MiB       GIOCHI_BOOT: Image, dtb, extlinux.conf, boot.scr
#   320 MiB               p2 ext4   1024 MiB      GIOCHI: rootfs (FIXO)
#   1344 MiB              p3 exFAT  o resto       GIOCHI_USER: /user — dados do usuário
#
# Por que os offsets: o BootROM do RK3566 lê o idbloader do setor 64 e o U-Boot
# do setor 16384. Gravar só as partições — o que o build entrega hoje — gera um
# cartão que o aparelho nem tenta ler.
#
# ## --user-fs: o formato da p3
#
#   exFAT  padrão. Windows nativo, sem teto de 4 GiB, aceita acento
#          (o kernel precisa de CONFIG_NLS_UTF8).
#   vfat   FAT32. Lido por qualquer coisa, mas teto de 4 GiB por arquivo.
#   ext4   preserva permissão; melhor para /user/ports, pior no Windows.
#
# exFAT e FAT não guardam permissão: o mount aplica fmask=0000 (tudo 0777), e é
# o que faz `ports/*.sh` ser executável. Detalhe em docs/pastas-do-usuario.md.
# giochi-system:help:end
# ============================================================

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEVICE_ID=""
SIZE_MIB=2048
BOOT_PART_MIB=256
BOOT_PART_START_MIB=64
# A partição de dados do usuário (`/user`) — a que sobrevive à regravação da
# imagem. Número do dono do projeto: piso de 4 GiB **no cartão**, não na imagem.
# Na imagem ela nasce pequena (o resto do que sobra) porque o arquivo publicado
# tem limite de 2 GiB; quem a leva ao tamanho real é o `--grow` do `flash-sd.sh`
# ou o primeiro boot (§ abaixo).
DATA_PART_MIN_MIB=512
# Formato da partição de dados. exFAT é o padrão porque o pedido é "usuário no
# Windows copia pelo Explorer": é nativo lá, não tem teto de 4 GiB por arquivo
# e aceita acento. `--user-fs vfat` para compatibilidade máxima, `ext4` para
# quem nunca vai pôr o cartão num Windows.
USER_FS=exfat

usage() {
  awk '/^# giochi-system:help:begin$/ { dentro = 1; next }
       /^# giochi-system:help:end$/   { exit }
       dentro                         { sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"
}

while (($#)); do
  case "$1" in
    --size-mib)
      shift
      SIZE_MIB="${1:-}"
      ;;
    --user-fs)
      shift
      USER_FS="${1:-}"
      case "$USER_FS" in
        exfat|vfat|ext4) ;;
        *)
          # Falhar alto: um typo aqui geraria a p3 em ext4 e o usuário no Windows
          # descobriria depois, com o cartão já gravado.
          echo "ERRO: --user-fs aceita exfat, vfat ou ext4 (recebi '$USER_FS')." >&2
          exit 2
          ;;
      esac
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "ERRO: opção desconhecida: $1" >&2
      exit 2
      ;;
    *)
      if [[ -n "$DEVICE_ID" ]]; then
        echo "ERRO: mais de um device informado" >&2
        exit 2
      fi
      DEVICE_ID="$1"
      ;;
  esac
  shift
done

if [[ -z "$DEVICE_ID" ]]; then
  usage >&2
  exit 2
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "ERRO: esta etapa precisa de root (loop device + mount)." >&2
  echo "Use: bash scripts/build-in-container.sh --sd-image $DEVICE_ID" >&2
  exit 2
fi

for command in losetup mkfs.vfat mkfs.ext4 sfdisk mount umount mkimage dd truncate dumpe2fs; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "ERRO: comando ausente: $command" >&2
    case "$command" in
      mkimage) echo "  instale u-boot-tools (é o que gera o boot.scr)" >&2 ;;
      mkfs.vfat) echo "  instale dosfstools" >&2 ;;
    esac
    exit 2
  fi
done

# `mkfs.exfat` só é exigido quando o formato pedido é exFAT — cobrar sempre
# quebraria quem usa `--user-fs vfat`, que é justamente o caminho "sem
# exfatprogs instalado".
if [[ "$USER_FS" == "exfat" ]] && ! command -v mkfs.exfat >/dev/null 2>&1; then
  echo "ERRO: --user-fs exfat precisa do 'mkfs.exfat' (pacote exfatprogs)." >&2
  echo "  Debian/Ubuntu: sudo apt install exfatprogs" >&2
  echo "  Sem ele: use --user-fs vfat (FAT32, lido por tudo, teto de 4 GiB por arquivo)." >&2
  exit 2
fi

OUT_DIR="${GIOCHI_SYSTEM_OUT_DIR:-$ROOT/out/$DEVICE_ID}"
IMAGE="$OUT_DIR/giochi-system-$DEVICE_ID-sd.img"
FIRMWARE_DIR="$OUT_DIR/boot-firmware"

for required in Image rootfs.ext4; do
  if [[ ! -f "$OUT_DIR/$required" ]]; then
    echo "ERRO: $OUT_DIR/$required não existe." >&2
    echo "Rode o build do aparelho antes de montar a imagem de cartão." >&2
    exit 2
  fi
done

# ── A partição do SISTEMA é ext4, e isso NÃO é negociável ─────────────────────
#
# `--user-fs` escolhe o formato da p3 (dados). A p2 é outra história, e a
# diferença decide se o aparelho boota:
#
#   ext4  guarda permissão, dono, symlink e device node — o Linux PRECISA disso
#         para `/bin`, `/etc`, `/dev` e os scripts de init.
#   FAT   não guarda NADA disso. Um rootfs em FAT não tem bit de execução, os
#         symlinks viram cópias, `/dev/null` não existe: o kernel chega ao
#         `init` e não encontra. Não é "boota com ressalvas" — não boota.
#
# Por isso `--user-fs vfat` muda a p3 e **só** a p3. E por isso esta checagem
# existe: se alguém apontar `rootfs.ext4` para um sistema de arquivos FAT (ou
# substituir o arquivo), o erro tem de aparecer AQUI, na construção, e não num
# cartão gravado que não acende — onde a mensagem é tela preta.
ROOTFS_MAGIC="$(dd if="$OUT_DIR/rootfs.ext4" bs=1 skip=1080 count=2 status=none 2>/dev/null | od -An -tx1 2>/dev/null | tr -d ' \n')"
if [[ "$ROOTFS_MAGIC" != "53ef" ]]; then
  echo "ERRO: $OUT_DIR/rootfs.ext4 NÃO é ext4 (magic 0x${ROOTFS_MAGIC:-vazio}, esperado 0x53ef)." >&2
  echo "  A partição do sistema precisa de ext4: FAT não guarda permissão," >&2
  echo "  symlink nem device node, e o kernel não encontra o /sbin/init." >&2
  echo "  O formato da partição de DADOS é outra coisa — esse sim aceita" >&2
  echo "  exFAT/FAT32, via --user-fs. Ver docs/pastas-do-usuario.md." >&2
  exit 2
fi

# Firmware em dois formatos aceitos, porque o Buildroot nem sempre publica os
# dois: `u-boot-rockchip.bin` é o combinado (idbloader no offset 0 e u-boot.itb
# em 8355840 bytes = 16320 setores), feito para ser escrito no setor 64 — os
# 64 setores de deslocamento põem o FIT exatamente no setor 16384. Medido nos
# artefatos reais deste build.
# Legacy da Rockchip tem PRECEDÊNCIA quando existe.
#
# Não porque o mainline não funcione: ele FUNCIONA desde 06/11/2026 — o que
# travava em `Entry point address = 0x200000` era o `rk_board_late_init()` do
# `odroid-go2` abortando no ADC, corrigido por
# `device/r35s/uboot-patches/0001`. O legacy só é gerado quando o aparelho
# declara `bootloader: "rockchip-legacy"` em `device.json` (hoje nenhum), e
# nesse caso ele É a escolha do aparelho: se as duas peças estivessem em `out/`,
# o mainline herdado de um build anterior venceria por ordem e o cartão sairia
# com o firmware que o aparelho recusou. Gerado por
# scripts/make-rk3326-bootloader.sh.
if [[ -f "$OUT_DIR/u-boot-legacy.bin" ]]; then
  FIRMWARE_MODE="combined"
  FIRMWARE_FILE="$OUT_DIR/u-boot-legacy.bin"
elif [[ -f "$OUT_DIR/u-boot-rockchip.bin" ]]; then
  FIRMWARE_MODE="combined"
  FIRMWARE_FILE="$OUT_DIR/u-boot-rockchip.bin"
elif [[ -f "$OUT_DIR/idbloader.img" && -f "$OUT_DIR/u-boot.itb" ]]; then
  FIRMWARE_MODE="split"
else
  echo "ERRO: firmware do U-Boot ausente em $OUT_DIR." >&2
  echo "Esperado u-boot-rockchip.bin, ou idbloader.img + u-boot.itb." >&2
  echo "Sem firmware o SoC não lê o cartão: ele busca em setores fixos." >&2
  exit 2
fi

# O DTB tem de ser exatamente o do aparelho: a X35S e a X55 têm painéis
# diferentes, e um DTB trocado dá tela preta com backlight aceso.
#
# NÃO existe reserva com o nome de outro aparelho. Até 08/11/2026 existia
# `DTB_NAME="${DTB_NAME:-rk3566-powkiddy-x55}"`, e é a dívida do §12.24 na
# forma exata que ele descreve: um literal "do aparelho" num script de propósito
# geral. Num aparelho novo sem `INTREE_DTS_NAME`, o script procuraria o DTB da
# X55 — que ESTÁ em `out/` no mesmo diretório — e gravaria o painel errado no
# cartão. O cartão bootaria e não mostraria nada, sem uma linha de erro.
DTB_NAME="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" dts 2>/dev/null || true)"
if [[ -z "$DTB_NAME" ]]; then
  echo "ERRO: $DEVICE_ID não declara BR2_LINUX_KERNEL_INTREE_DTS_NAME no defconfig." >&2
  echo "Sem esse campo não há como saber qual DTB vai para o cartão, e" >&2
  echo "adivinhar significa gravar o painel de outro aparelho." >&2
  echo "Declare em device/<pasta>/defconfig, ex.:" >&2
  echo "  BR2_LINUX_KERNEL_INTREE_DTS_NAME=\"rockchip/rk3566-powkiddy-x55\"" >&2
  exit 2
fi
DTB_FILE="$OUT_DIR/dtbs/$DTB_NAME.dtb"
if [[ ! -f "$DTB_FILE" ]]; then
  # Buildroot pode deixar o DTB solto em images/ quando o nome não tem barra.
  DTB_FILE="$OUT_DIR/$DTB_NAME.dtb"
fi
if [[ ! -f "$DTB_FILE" ]]; then
  echo "ERRO: DTB não encontrado para $DEVICE_ID ($DTB_NAME.dtb)." >&2
  echo "Procurei em $OUT_DIR/dtbs e $OUT_DIR." >&2
  echo "Confira BR2_LINUX_KERNEL_INTREE_DTS_NAME no defconfig e os padrões em device.json." >&2
  exit 2
fi

# rootfs maior que o previsto não cabe no layout: melhor falhar aqui do que
# gravar e descobrir no aparelho.
ROOTFS_BYTES="$(stat -c %s "$OUT_DIR/rootfs.ext4")"
ROOTFS_MIB=$(( (ROOTFS_BYTES + 1024 * 1024 - 1) / 1024 / 1024 ))
NEEDED_MIB=$(( BOOT_PART_START_MIB + BOOT_PART_MIB + ROOTFS_MIB + DATA_PART_MIN_MIB + 32 ))
if (( SIZE_MIB < NEEDED_MIB )); then
  echo "  imagem:  $SIZE_MIB MiB é pouco; usando $NEEDED_MIB MiB"
  SIZE_MIB="$NEEDED_MIB"
fi

# A p3 recebe TODO o resto da imagem: assim ela já nasce útil, e o `--grow`
# depois a leva ao tamanho do cartão. O rootfs (p2) fica do tamanho exato dele e
# NUNCA cresce — crescer o rootfs era o comportamento antigo, e é o oposto do
# que se quer: sistema do tamanho da imagem, dados do tamanho do cartão.
DATA_PART_MIB=$(( SIZE_MIB - BOOT_PART_START_MIB - BOOT_PART_MIB - ROOTFS_MIB ))
if (( DATA_PART_MIB < DATA_PART_MIN_MIB )); then
  echo "ERRO: sobraram $DATA_PART_MIB MiB para a partição de dados (mínimo $DATA_PART_MIN_MIB)." >&2
  exit 2
fi

echo "Giochi System — imagem de cartão"
echo "  device:  $DEVICE_ID ($DTB_NAME)"
echo "  entrada: $OUT_DIR"
echo "  imagem:  $IMAGE ($SIZE_MIB MiB)"
echo

WORK="$(mktemp -d)"
LOOP=""
BOOT_LOOP=""
ROOT_LOOP=""
MNT_BOOT="$WORK/boot"
mkdir -p "$MNT_BOOT"

cleanup() {
  set +e
  mountpoint -q "$MNT_BOOT" && umount "$MNT_BOOT"
  [[ -n "${BOOT_LOOP:-}" ]] && losetup -d "$BOOT_LOOP" 2>/dev/null
  [[ -n "${ROOT_LOOP:-}" ]] && losetup -d "$ROOT_LOOP" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

rm -f "$IMAGE"
truncate -s "${SIZE_MIB}M" "$IMAGE"

echo "Criando tabela de partições..."
# p1 começa em 64 MiB: deixa livres os setores do idbloader (64) e do u-boot.itb
# (16384), e a área onde o U-Boot grava o environment (32 MiB).
# 0x47494f43 é "GIOCHI" em ASCII: o id do disco fica reconhecível no lsblk e
# define o PARTUUID das partições de forma determinística.
DISK_ID=0x47494f43
sfdisk --quiet "$IMAGE" <<EOF
label: dos
label-id: $DISK_ID
unit: sectors

start=$(( BOOT_PART_START_MIB * 2048 )), size=$(( BOOT_PART_MIB * 2048 )), type=c, bootable
start=$(( (BOOT_PART_START_MIB + BOOT_PART_MIB) * 2048 )), size=$(( ROOTFS_MIB * 2048 )), type=83
start=$(( (BOOT_PART_START_MIB + BOOT_PART_MIB + ROOTFS_MIB) * 2048 )), type=83
EOF

# Loop devices COM OFFSET, um por partição, em vez de `losetup -P`.
#
# `losetup -P` depende do udev para criar /dev/loopNpM. Em container sem udev
# (é o caso do builder) os nós nunca aparecem e o mkfs falha com
# "unable to open /dev/loop38p1: No such file or directory" — erro que não cita
# udev. Com --offset/--sizelimit cada partição vira um device comum.
BOOT_OFFSET=$(( BOOT_PART_START_MIB * 1024 * 1024 ))
BOOT_SIZE=$(( BOOT_PART_MIB * 1024 * 1024 ))
ROOT_OFFSET=$(( BOOT_OFFSET + BOOT_SIZE ))
ROOT_SIZE=$(( ROOTFS_MIB * 1024 * 1024 ))
DATA_OFFSET=$(( ROOT_OFFSET + ROOT_SIZE ))
DATA_SIZE=$(( DATA_PART_MIB * 1024 * 1024 ))

# Loop device é o caminho normal, mas não é o único. Docker instalado por snap
# confina `losetup` mesmo com `--privileged`: o container vê /dev/loop-control e
# recebe "Permission denied" ao abrir um loop. Sem plano B, gerar imagem nessa
# máquina fica impossível e o erro (`failed to set up loop device`) não diz que a
# causa é o snap.
#
# O plano B não usa loop nenhum:
#   - a FAT é montada num ARQUIVO temporário e povoada com mtools (mmd/mcopy),
#     que não precisa de mount;
#   - o rootfs não precisa ser formatado: o Buildroot já entrega `rootfs.ext4`
#     pronto, e ele é copiado para o offset da partição.
#
# `mke2fs` no lugar do dd também funcionaria, mas reformatar o rootfs que o
# Buildroot acabou de gerar joga fora o trabalho dele e pode divergir do
# tamanho configurado.
LOOP_MODE=1
if ! BOOT_LOOP="$(losetup -f --show --offset "$BOOT_OFFSET" --sizelimit "$BOOT_SIZE" "$IMAGE" 2>/dev/null)"; then
  LOOP_MODE=0
  echo "  loop:    indisponível (container confinado); usando modo sem loop"
fi

if ((LOOP_MODE)); then
  if ! ROOT_LOOP="$(losetup -f --show --offset "$ROOT_OFFSET" --sizelimit "$ROOT_SIZE" "$IMAGE" 2>/dev/null)"; then
    losetup -d "$BOOT_LOOP" 2>/dev/null
    BOOT_LOOP=""
    LOOP_MODE=0
    echo "  loop:    falhou no segundo device; usando modo sem loop"
  fi
fi

if ((LOOP_MODE)); then
  LOOP="$BOOT_LOOP"
  echo "  loop:    $BOOT_LOOP (p1) / $ROOT_LOOP (p2)"
  # -F 32 explícito: sem ele o mkfs escolhe pelo tamanho e 256 MiB dá FAT16,
  # enquanto a MBR diz type=c (FAT32 LBA). O U-Boot lê o BPB e funciona, mas
  # qualquer ferramenta que confie no byte de tipo vê um filesystem diferente
  # do anunciado. Coerência custa uma flag.
  mkfs.vfat -F 32 -n GIOCHI_BOOT "$BOOT_LOOP" >/dev/null
  mkfs.ext4 -q -L GIOCHI -F "$ROOT_LOOP"
else
  # FAT de trabalho, do tamanho exato da partição, dentro de $WORK.
  BOOT_IMAGE="$WORK/boot.fat"
  truncate -s "${BOOT_PART_MIB}M" "$BOOT_IMAGE"
  mkfs.vfat -F 32 -n GIOCHI_BOOT "$BOOT_IMAGE" >/dev/null
fi

# ── a partição de dados do usuário (p3) ──
#
# Nasce formatada e VAZIA, com o rótulo GIOCHI_USER. Vazia de propósito: a
# montagem em `/user` esconde o que estiver no rootfs naquele caminho, então a
# imagem é gravada com o `/user` do rootfs já migrado pelo `S20userdata` no
# primeiro boot (§ device/common/rootfs-overlay/etc/init.d/S20userdata).
#
# Formatada num ARQUIVO e copiada com `conv=sparse`, e não com um terceiro loop
# device: o modo sem loop existe justamente para container confinado, e `mkfs`
# em arquivo comum funciona nos dois. `conv=sparse` mantém a `.img` esparsa —
# sem ele, 700 MiB de zeros viram 700 MiB de verdade no arquivo publicado.
#
# INVARIANTE (issue #8, item 2): o filesystem nasce com EXATAMENTE o tamanho da
# partição (`DATA_PART_MIB`), porque é o mesmo número que o `sfdisk` usa para
# deixar a p3 ir até o fim da imagem. A divergência de 115 GiB × 702 MiB que a
# issue mediu não nasce aqui — nasce depois, quando a partição cresce no cartão
# e o filesystem não; quem corrige isso é o `S20userdata` (filesystem × partição
# a cada boot). Não "otimize" este `truncate` para um número menor: seria criar
# o defeito já na imagem.
DATA_IMAGE="$WORK/data.ext4"
truncate -s "${DATA_PART_MIB}M" "$DATA_IMAGE"
case "$USER_FS" in
  ext4)
    mkfs.ext4 -q -L GIOCHI_USER -F "$DATA_IMAGE"
    ;;
  exfat)
    # `mkfs.exfat` (exfatprogs) aceita arquivo comum, não só block device — é o
    # que permite formatar no modo sem loop também. Rótulo de 11 caracteres:
    # "GIOCHI_USER" tem exatamente 11, que é o teto do FAT e cabe no exFAT.
    mkfs.exfat -L GIOCHI_USER "$DATA_IMAGE" >/dev/null 2>&1 || {
      echo "ERRO: mkfs.exfat falhou. Instale 'exfatprogs' (host) ou use --user-fs vfat." >&2
      exit 2
    }
    ;;
  vfat)
    # -F 32 explícito: a escolha automática daria FAT16 num volume pequeno, e o
    # byte de tipo da MBR diz type=83 (Linux). FAT32 é o que qualquer sistema lê.
    mkfs.vfat -F 32 -n GIOCHI_USER "$DATA_IMAGE" >/dev/null
    ;;
esac
echo "  p3:      GIOCHI_USER (${DATA_PART_MIB} MiB, $USER_FS) — dados do usuário"

# PARTUUID do MBR segue o formato <id-do-disco>-<numero>. O id é fixado no
# sfdisk, então o valor é conhecido ANTES de formatar — não depende de blkid
# nem de udev, e não muda entre builds.
PARTUUID_P2="$(printf '%08x-02' "$DISK_ID")"
PARTUUID_P3="$(printf '%08x-03' "$DISK_ID")"
echo "  p2:      PARTUUID=$PARTUUID_P2"
echo "  p3:      PARTUUID=$PARTUUID_P3 (monta em /user)"

# A linha de comando vem do `kernelCmdline` do device.json — NÃO de um literal
# aqui. Com um aparelho só isso era inofensivo; a partir do segundo, um literal
# herdado da X55 gera cartão que boota e não mostra console nenhum, sem uma
# linha de erro. Cada parâmetro continua com motivo medido, agora no device.json:
#   console=ttyS2,1500000n8      UART do console da X55 é ttyS2 a 1500000
#   earlycon=uart8250,mmio32,..  saída desde o início do kernel; sem ela, uma
#                                falha antes do console subir é silêncio total
#   rootwait rw                  cartão SD enumera depois do rootfs
#
# A ROTAÇÃO não está nesta lista de propósito: ela vem da propriedade `rotation`
# do nó do painel no DTB, que o kernel entrega ao fbcon (`fbcon_rotate_hint`) e
# ao userspace (propriedade "panel orientation" do conector). O `fbcon=rotate:`
# era uma segunda fonte e mascarava o DT (§12.88, issue #22).
#
# O root é identificado pelo UUID do FILESYSTEM, não pelo PARTUUID do MBR.
# O PARTUUID é fixo (0x47494f43) para ser reconhecível e determinístico, mas
# isso significa que uma imagem antiga na eMMC do aparelho tem o MESMO
# `47494f43-02` que o cartão SD — e o kernel pode montar a partição errada. O
# UUID do ext4 é único por build, então o `root=UUID=` aponta para o rootfs
# deste cartão sem ambiguidade (caso real do X35H, que tem uma eMMC com imagem
# antiga).
ROOTFS_UUID="$(dumpe2fs -h "$OUT_DIR/rootfs.ext4" 2>/dev/null \
  | awk -F: '/^Filesystem UUID:/ { gsub(/[ \t]/,"",$2); print $2; exit }')"
if [[ ! "$ROOTFS_UUID" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
  echo "ERRO: não consegui ler o UUID do rootfs em $OUT_DIR/rootfs.ext4 (recebi '${ROOTFS_UUID:-vazio}')." >&2
  echo "Sem UUID não há como garantir que o kernel monte ESTE rootfs." >&2
  exit 2
fi
echo "  rootfs:  UUID=$ROOTFS_UUID"
if ! KERNEL_CMDLINE="$(node "$ROOT/scripts/device-info.mjs" "$DEVICE_ID" cmdline --uuid "$ROOTFS_UUID")"; then
  echo "ERRO: $DEVICE_ID não tem kernelCmdline válido em device.json." >&2
  echo "Sem ele não há console no cartão — e o cartão 'boota' sem ninguém ver." >&2
  exit 2
fi
echo "  cmdline: $KERNEL_CMDLINE"

echo "Gravando firmware nos offsets do BootROM (setor 64)..."
case "$FIRMWARE_MODE" in
  combined)
    # Contém os dois pedaços já posicionados a partir do setor 64.
    dd if="$FIRMWARE_FILE" of="$IMAGE" bs=512 seek=64 conv=notrunc status=none
    echo "  firmware: $(basename "$FIRMWARE_FILE") no setor 64"
    ;;
  split)
    dd if="$OUT_DIR/idbloader.img" of="$IMAGE" bs=512 seek=64 conv=notrunc status=none
    dd if="$OUT_DIR/u-boot.itb" of="$IMAGE" bs=512 seek=16384 conv=notrunc status=none
    echo "  firmware: idbloader.img no setor 64, u-boot.itb no setor 16384"
    ;;
esac

echo "Populando a partição de boot..."
if ((LOOP_MODE)); then
  mount "$BOOT_LOOP" "$MNT_BOOT"
  BOOT_TARGET="$MNT_BOOT"
else
  # mtools opera direto no arquivo da FAT, sem montar. O prefixo `::` é a raiz
  # da imagem. `MTOOLS_SKIP_CHECK=1` evita o aviso de geometria de disco, que
  # não se aplica a uma imagem de partição.
  export MTOOLS_SKIP_CHECK=1
  export MTOOLS_NO_VFAT=0
  BOOT_TARGET="::"
fi

if ((LOOP_MODE)); then
  # `cp -a` NÃO funciona em FAT: o filesystem não tem dono nem permissão, e
  # "failed to preserve ownership" aborta antes de copiar o kernel. `cp -L`
  # dereferencia symlink e respeita só o que o FAT suporta.
  cp -L "$OUT_DIR/Image" "$MNT_BOOT/Image"
  mkdir -p "$MNT_BOOT/dtbs"
  cp -L "$DTB_FILE" "$MNT_BOOT/dtbs/$DTB_NAME.dtb"
  mkdir -p "$MNT_BOOT/extlinux"
else
  # -m preserva o nome do arquivo de origem (senão vira IMAGE.IMG)
  mcopy -i "$BOOT_IMAGE" -m "$OUT_DIR/Image" "::Image"
  mmd -i "$BOOT_IMAGE" "::dtbs" "::extlinux"
  mcopy -i "$BOOT_IMAGE" -m "$DTB_FILE" "::dtbs/$DTB_NAME.dtb"
fi

# TIMEOUT não é cosmético: sem ele o menu extlinux espera uma tecla para sempre
# e o aparelho NÃO boota sozinho. Medido no X55 com a imagem anterior: U-Boot
# achava o extlinux.conf, imprimia "Enter choice:" e ficava parado — num handheld
# isso é o mesmo que não bootar.
#
# A unidade é 1/10 s: 30 = 3 s. Escolhido para dar tempo de ver o menu pelo
# console sem atrasar o uso normal. NÃO use `prompt 0`: ele remove o menu e tira
# a única forma de escolher outra entrada quando há mais de uma.
write_file() {
  # $1 = caminho relativo dentro da FAT, stdin = conteúdo
  local rel="$1"
  if ((LOOP_MODE)); then
    cat > "$MNT_BOOT/$rel"
  else
    cat > "$WORK/staged"
    mcopy -i "$BOOT_IMAGE" -o "$WORK/staged" "::$rel"
  fi
}

# ATENÇÃO: NÃO coloque a linha `menu title`. Ela não é cosmética: no
# `boot/pxe_utils.c` do U-Boot, a keyword `menu` faz `cfg->prompt = 1`, e o
# `common/menu.c` documenta que prompt=1 "will be prompted for input REGARDLESS
# OF THE VALUE OF TIMEOUT". Medido no R35S em 06/11/2026: o menu aparecia e
# ficava em "Enter choice:" para sempre, com o `timeout 30` ali ao lado sem
# efeito nenhum. Com prompt=0 o countdown vale e ele boota sozinho.
write_file "extlinux/extlinux.conf" <<EOF
default giochi
timeout 30

label giochi
    kernel /Image
    fdt /dtbs/$DTB_NAME.dtb
    append $KERNEL_CMDLINE
EOF

# boot.scr é para o U-Boot cujo bootcmd procura script: é o caso do U-Boot que
# está no aparelho hoje, que reclama "nenhum boot.scr legivel" e para no prompt.
# O extlinux.conf atende o U-Boot mainline com distro boot. Os dois convivem.
#
# NÃO crave o número do controlador SD aqui. Com um aparelho só, `mmc 1:1` era
# inofensivo; no R35S o cartão enumera como **mmc 0** (um dos dois controladores
# SD do PX30 fica sem cartão), e o script morria em `load` sem dizer por quê —
# e um `load` que falha dentro de um `boot.scr` NÃO imprime nada de útil. A
# ordem de probe dos dois controladores depende do DTS, então o número não é
# dedutível do build: o script tenta os dois e usa o que responder.
cat >"$WORK/boot.cmd" <<EOF
setenv bootargs $KERNEL_CMDLINE

# Boota do MESMO dispositivo/partição que forneceu este boot.scr.
# O U-Boot 2024.10 (bootmeth_script) exporta devnum e distro_bootpart quando
# localiza o script. Sem isso, no X35H o laço abaixo começava por mmc 0 (a eMMC
# interna com uma imagem antiga) e carregava o /Image dela antes do cartão SD
# (mmc 1) — o aparelho bootava o sistema velho, sem o SSH da imagem nova.
setenv bootpart 1
if test -n "\${distro_bootpart}"; then
  setenv bootpart \${distro_bootpart}
fi
if test -n "\${devnum}"; then
  if load mmc \${devnum}:\${bootpart} \${kernel_addr_r} /Image; then
    if load mmc \${devnum}:\${bootpart} \${fdt_addr_r} /dtbs/$DTB_NAME.dtb; then
      echo "giochi: bootando de mmc \${devnum}:\${bootpart}"
      booti \${kernel_addr_r} - \${fdt_addr_r}
    fi
  fi
fi

for dev in 0 1; do
  if load mmc \${dev}:1 \${kernel_addr_r} /Image; then
    if load mmc \${dev}:1 \${fdt_addr_r} /dtbs/$DTB_NAME.dtb; then
      echo "giochi: bootando de mmc \${dev}:1"
      booti \${kernel_addr_r} - \${fdt_addr_r}
    fi
  fi
done
echo "giochi: nenhuma particao de boot legivel em mmc 0/1"
EOF
mkimage -C none -A arm64 -T script -d "$WORK/boot.cmd" "$WORK/boot.scr" >/dev/null
if ((LOOP_MODE)); then
  cp -L "$WORK/boot.scr" "$MNT_BOOT/boot.scr"
else
  mcopy -i "$BOOT_IMAGE" -o "$WORK/boot.scr" "::boot.scr"
fi
echo "  boot:    Image, dtbs/$DTB_NAME.dtb, extlinux.conf, boot.scr"

if ((LOOP_MODE)); then
  sync
  umount "$MNT_BOOT"
else
  # A FAT pronta vai para o offset da p1 de uma vez.
  dd if="$BOOT_IMAGE" of="$IMAGE" bs=1M seek="$BOOT_PART_START_MIB" \
     conv=notrunc status=none
  echo "  p1:      FAT gravada no offset ${BOOT_PART_START_MIB} MiB"
fi

echo "Gravando o rootfs..."
if ((LOOP_MODE)); then
  dd if="$OUT_DIR/rootfs.ext4" of="$ROOT_LOOP" bs=4M conv=notrunc status=none
  sync
else
  # `rootfs.ext4` já vem formatado do Buildroot; aqui ele só é posicionado.
  # `seek` é contado em blocos de 4 MiB, e o offset da p2 é múltiplo de 4 MiB
  # (320 MiB), então a conta é exata.
  ROOT_SEEK=$(( ROOT_OFFSET / (4 * 1024 * 1024) ))
  dd if="$OUT_DIR/rootfs.ext4" of="$IMAGE" bs=4M seek="$ROOT_SEEK" \
     conv=notrunc status=none
  sync
fi

# A p3 vai para o offset dela. `conv=sparse` porque o conteúdo é quase todo
# zero (ext4 recém-formatado): sem ele a `.img` de 2 GiB viraria 2 GiB densos no
# disco do CI, e o `.gz` do release não comprimiria o que já é zero.
DATA_SEEK=$(( DATA_OFFSET / (4 * 1024 * 1024) ))
if (( DATA_OFFSET % (4 * 1024 * 1024) != 0 )); then
  echo "ERRO: offset da p3 ($DATA_OFFSET) não é múltiplo de 4 MiB." >&2
  exit 2
fi
dd if="$DATA_IMAGE" of="$IMAGE" bs=4M seek="$DATA_SEEK" conv=notrunc,sparse status=none
sync
echo "  p3:      $USER_FS GIOCHI_USER gravada no offset $(( DATA_OFFSET / 1024 / 1024 )) MiB"

sync
if ((LOOP_MODE)); then
  losetup -d "$BOOT_LOOP"
  losetup -d "$ROOT_LOOP"
fi
BOOT_LOOP=""
ROOT_LOOP=""
LOOP=""

echo
echo "Imagem pronta: $IMAGE"
ls -lh "$IMAGE"
(
  cd "$OUT_DIR"
  sha256sum "$(basename "$IMAGE")" >"$(basename "$IMAGE").sha256"
)
echo "SHA256: $(cat "$IMAGE.sha256")"

# Firmware solto também fica no out/: é o que se grava à mão quando o cartão já
# tem layout e só o U-Boot precisa ser atualizado.
mkdir -p "$FIRMWARE_DIR"
cp -aL "$OUT_DIR"/idbloader.img "$OUT_DIR"/u-boot.itb "$OUT_DIR"/u-boot-rockchip.bin \
  "$FIRMWARE_DIR/" 2>/dev/null || true

# Devolve a posse ao usuário do host quando rodou em container como root.
if [[ -n "${HOST_UID:-}" && -n "${HOST_GID:-}" ]]; then
  chown "$HOST_UID:$HOST_GID" "$IMAGE" "$IMAGE.sha256" 2>/dev/null || true
  chown -R "$HOST_UID:$HOST_GID" "$FIRMWARE_DIR" 2>/dev/null || true
fi

cat <<EOF

Para gravar no cartão (o cartão é apagado por inteiro):

  sudo dd if=$IMAGE of=/dev/sdX bs=4M conv=fsync status=progress
  sudo sync

Confira o destino com \`lsblk\` antes. Um /dev/sdX errado apaga o disco do host.
EOF
