#!/usr/bin/env bash
# Instala (ou remove) o driver EXPERIMENTAL libmali no rootfs do build.
#
# Chamado pelo scripts/post-build.sh:
#   - com GIOCHI_WITH_LIBMALI=1: instala o blob da ARM, troca as bibliotecas
#     EGL/GLES/GBM do Mesa por links para libmali.so.1, copia a licença, grava
#     o marcador /etc/giochi/gpu-libmali e compila/instala o mali_kbase.ko;
#   - sem a flag, mas com o marcador presente (build retomado que desligou o
#     modo): restaura as bibliotecas do Mesa guardadas em /usr/lib/mesa-compat.
#
# Isto só existe no build com a flag: o padrão (panfrost) não passa por aqui.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODO="instalar"
if [[ "${1:-}" = "--desligar" ]]; then
  MODO="desligar"
fi

TARGET_DIR="${TARGET_DIR:-}"
HOST_DIR="${HOST_DIR:-}"
O="${O:-}"
BUILD_DIR="${BUILD_DIR:-}"
BR2_DL_DIR="${BR2_DL_DIR:-}"
GIOCHI_DEVICE_ID="${GIOCHI_DEVICE_ID:-}"
GIOCHI_WITH_LIBMALI="${GIOCHI_WITH_LIBMALI:-0}"
if [[ -z "$TARGET_DIR" ]]; then
  echo "libmali: TARGET_DIR não definido" >&2
  exit 1
fi

LIBS_DIR="$TARGET_DIR/usr/lib"
MESA_BACKUP="$LIBS_DIR/mesa-compat"
MARCADOR="$TARGET_DIR/etc/giochi/gpu-libmali"
BIBLIOTECAS=(libEGL.so.1 libGLESv2.so.2 libGLESv1_CM.so.1 libgbm.so.1)

# ── remoção / volta ao panfrost ─────────────────────────────
desligar_libmali() {
  for lib in "${BIBLIOTECAS[@]}"; do
    if [[ -L "$LIBS_DIR/$lib" && "$(readlink "$LIBS_DIR/$lib" 2>/dev/null || true)" = "libmali.so.1" ]]; then
      rm -f "$LIBS_DIR/$lib"
      if [[ -e "$MESA_BACKUP/$lib" || -L "$MESA_BACKUP/$lib" ]]; then
        mv "$MESA_BACKUP/$lib" "$LIBS_DIR/$lib"
      fi
    fi
  done
  rmdir "$MESA_BACKUP" 2>/dev/null || true
  rm -f "$LIBS_DIR/libmali.so.1" "$LIBS_DIR/libmali.so"
  rm -f "$MARCADOR"
  rm -rf "$TARGET_DIR/usr/share/licenses/libmali"
  rm -f "$TARGET_DIR"/lib/modules/*/extra/mali_kbase.ko 2>/dev/null || true
  # Refaz o modules.dep sem o módulo, para o aparelho não ver um modules.dep
  # apontando para arquivo que não existe.
  for moddir in "$TARGET_DIR"/lib/modules/*; do
    [[ -d "$moddir" ]] || continue
    local release
    release="$(basename "$moddir")"
    if [[ -x "${HOST_DIR:-}/sbin/depmod" ]]; then
      "${HOST_DIR}/sbin/depmod" -a -b "$TARGET_DIR" "$release" >/dev/null 2>&1 || true
    fi
  done
  echo "post-build: libmali removido — bibliotecas do Mesa restauradas"
  exit 0
}

if [[ "$MODO" = "desligar" ]]; then
  desligar_libmali
fi

if [[ "$GIOCHI_WITH_LIBMALI" != "1" ]]; then
  echo "libmali: chamado sem GIOCHI_WITH_LIBMALI=1" >&2
  exit 2
fi

DEVICE_ID="$GIOCHI_DEVICE_ID"
if [[ -z "$DEVICE_ID" ]]; then
  echo "libmali: ERRO — GIOCHI_DEVICE_ID ausente; não sei qual blob de GPU usar" >&2
  exit 1
fi

info() {
  node "$ROOT/scripts/libmali-info.mjs" "$DEVICE_ID" "$1"
}

BLOB="$(info blob)"
BLOB_SHA="$(info blob-sha256)"
KBASE_COMMIT="$(info kbase-commit)"
EULA_FILE="$(info eula-file)"
SOC="$(info soc)"
FAMILY="$(info family)"
GPU="$(info gpu)"
DRIVER_VERSION="$(info driver-version)"
GL_VERSION="$(info gl-version)"

# Buildroot chama o post-build com BR2_DL_DIR no EXTRA_ENV; o fallback cobre um
# build à mão (work/<device>/dl).
DL_DIR="${BR2_DL_DIR:-${O:+$O/dl}}"
if [[ -z "$DL_DIR" ]]; then
  DL_DIR="$TARGET_DIR/../dl"
fi
ASSETS="$DL_DIR/libmali"
bash "$ROOT/scripts/libmali-fetch.sh" "$DEVICE_ID" "$ASSETS"

mkdir -p "$LIBS_DIR"

# Guarda as bibliotecas do Mesa ANTES de trocar os links. O nome
# `mesa-compat` evita confundir com o `mali` de um diretório de pacote.
for lib in "${BIBLIOTECAS[@]}"; do
  if [[ -e "$LIBS_DIR/$lib" || -L "$LIBS_DIR/$lib" ]]; then
    link="$(readlink "$LIBS_DIR/$lib" 2>/dev/null || true)"
    if [[ "$link" != "libmali.so.1" ]]; then
      mkdir -p "$MESA_BACKUP"
      if [[ ! -e "$MESA_BACKUP/$lib" && ! -L "$MESA_BACKUP/$lib" ]]; then
        mv "$LIBS_DIR/$lib" "$MESA_BACKUP/$lib"
      else
        rm -f "$LIBS_DIR/$lib"
      fi
    fi
  fi
  ln -sfn libmali.so.1 "$LIBS_DIR/$lib"
done

# O blob é o userspace inteiro: EGL, GLESv1/2/3, GBM, OpenCL e Vulkan ICD. O
# SONAME dele é libmali.so.1; os links acima fazem o loader encontrá-lo nos
# nomes que os apps pedem. Sem `patchelf` e sem `mount --bind` em tempo de
# execução: no modo experimental o driver é escolhido no build.
cp -f "$ASSETS/$BLOB" "$LIBS_DIR/libmali.so.1"
chmod 0644 "$LIBS_DIR/libmali.so.1"

mkdir -p "$TARGET_DIR/usr/share/licenses/libmali"
cp -f "$ASSETS/$EULA_FILE" "$TARGET_DIR/usr/share/licenses/libmali/$EULA_FILE"
chmod 0644 "$TARGET_DIR/usr/share/licenses/libmali/$EULA_FILE"

# Gate de dependências do blob: se uma NEEDED não existe no target, o loader
# falha no boot com "cannot open shared object file" e o build teria ficado
# verde. Lido do próprio binário, não de uma lista escrita à mão.
READELF=""
for r in "$HOST_DIR/bin"/*-buildroot-linux-gnu-readelf "$HOST_DIR/bin/readelf" "$(command -v readelf 2>/dev/null || true)"; do
  [[ -x "$r" ]] && { READELF="$r"; break; }
done
if [[ -z "$READELF" ]]; then
  echo "libmali: ERRO — sem readelf para conferir as NEEDED de libmali.so.1" >&2
  exit 1
fi
if ! READELF_OUT="$(LC_ALL=C "$READELF" -d "$LIBS_DIR/libmali.so.1" 2>/dev/null)"; then
  echo "libmali: ERRO — não consegui ler as NEEDED de libmali.so.1 com $READELF" >&2
  exit 1
fi
faltando=()
while IFS= read -r needed; do
  [[ -n "$needed" ]] || continue
  achou=0
  for d in "$LIBS_DIR" "$TARGET_DIR/lib"; do
    if [[ -e "$d/$needed" || -L "$d/$needed" ]]; then achou=1; break; fi
  done
  [[ "$achou" = 1 ]] || faltando+=("$needed")
done < <(printf '%s\n' "$READELF_OUT" | \
  sed -n 's/.*Shared library: \[\(.*\)\].*/\1/p')
if [[ ${#faltando[@]} -gt 0 ]]; then
  echo "libmali: ERRO — libmali.so.1 precisa de biblioteca(s) ausente(s) no rootfs:" >&2
  printf '         %s\n' "${faltando[@]}" >&2
  exit 1
fi
echo "libmali: NEEDED do libmali.so.1 todas presentes no rootfs"

mkdir -p "$TARGET_DIR/etc/giochi"
{
  echo "driver=libmali"
  echo "familia=$FAMILY"
  echo "gpu=$GPU"
  echo "soc=$SOC"
  echo "versao=$DRIVER_VERSION"
  echo "gl=$GL_VERSION"
  echo "blob=$BLOB"
  echo "sha256=$BLOB_SHA"
  echo "origem=build"
} >"$MARCADOR"
echo "post-build: libmali $DRIVER_VERSION ($FAMILY/$GPU) instalado — $GL_VERSION"

# ── mali_kbase.ko: compilado contra o kernel deste build ────
BUILD_DIR_ENV="${BUILD_DIR:-}"
if [[ -z "$BUILD_DIR_ENV" && -n "$O" ]]; then
  BUILD_DIR_ENV="$O/build"
fi
if [[ -z "$BUILD_DIR_ENV" ]]; then
  BUILD_DIR_ENV="$(dirname "$TARGET_DIR")/build"
fi
KDIR=""
for d in "$BUILD_DIR_ENV"/linux-*; do
  [[ -f "$d/Module.symvers" && -f "$d/include/config/kernel.release" ]] || continue
  KDIR="$d"
  break
done
if [[ -z "$KDIR" ]]; then
  echo "libmali: ERRO — árvore do kernel construída não encontrada em $BUILD_DIR_ENV/linux-*" >&2
  exit 1
fi
CROSS=""
for g in "$HOST_DIR"/bin/*-buildroot-linux-gnu-gcc; do
  [[ -x "$g" ]] || continue
  CROSS="${g%gcc}"
  break
done
if [[ -z "$CROSS" ]]; then
  echo "libmali: ERRO — cross-compiler do Buildroot não encontrado em $HOST_DIR/bin" >&2
  exit 1
fi

bash "$ROOT/scripts/libmali-kbase-build.sh" \
  "$DEVICE_ID" "$BUILD_DIR_ENV/mali-kbase-$DEVICE_ID" "$KDIR" "$CROSS" "$ASSETS" "$TARGET_DIR"

# modules.dep/alias: o kmod do aparelho lê modules.dep.bin; sem rodar depmod o
# módulo existe mas `modprobe` não o conhece (o S16mali usa insmod, mas o
# `lsmod`/diagnóstico e qualquer `modprobe` futuro esperam o índice correto).
KERNEL_RELEASE="$(cat "$KDIR/include/config/kernel.release")"
DEPMOD=""
for d in "$HOST_DIR/sbin/depmod" "$HOST_DIR/bin/depmod"; do
  [[ -x "$d" ]] && { DEPMOD="$d"; break; }
done
if [[ -n "$DEPMOD" ]]; then
  "$DEPMOD" -a -b "$TARGET_DIR" "$KERNEL_RELEASE"
  echo "post-build: modules.dep atualizado para $KERNEL_RELEASE"
else
  echo "post-build: AVISO — depmod do host ausente; modules.dep não foi atualizado" >&2
fi
echo "post-build: driver de GPU experimental: libmali + mali_kbase ($KBASE_COMMIT)"
