################################################################################
#
# host-libdrm-host — libdrm PARA O HOST, só para o host-mesa3d-tools
#
################################################################################
#
# O Buildroot 2025.02 não tem `$(eval $(host-meson-package))` no
# package/libdrm/libdrm.mk (o 2026.x passou a ter). O `vtn_bindgen2` e o
# `panfrost_compile` do Mesa 26.3.3 linkam `src/panfrost/lib/kmod/pan_kmod.c`,
# que inclui `xf86drm.h` SEM condicional — sem libdrm de host a compilação para
# em:
#
#   fatal error: xf86drm.h: No such file or directory
#
# O pacote reusa o MESMO tarball do libdrm de target (o cache fica em
# dl/libdrm/libdrm-2.4.124.tar.xz; DL_SUBDIR aponta para lá) e o mesmo hash.
# Só os headers e o .so do host são instalados em host/include e host/lib.
#
# Drivers KMS do libdrm todos desligados: o Mesa host só usa o core (`xf86drm.h`,
# `libdrm.so`), não os módulos intel/amdgpu/freedreno etc. Nada de udev/valgrind/
# testes, que puxariam dependências de host que a imagem não precisa.

HOST_LIBDRM_HOST_VERSION = 2.4.124
HOST_LIBDRM_HOST_SOURCE = libdrm-$(HOST_LIBDRM_HOST_VERSION).tar.xz
HOST_LIBDRM_HOST_SITE = https://dri.freedesktop.org/libdrm
HOST_LIBDRM_HOST_LICENSE = MIT
HOST_LIBDRM_HOST_DL_SUBDIR = libdrm

HOST_LIBDRM_HOST_CONF_OPTS = \
	-Dcairo-tests=disabled \
	-Dman-pages=disabled \
	-Dtests=false \
	-Dvalgrind=disabled \
	-Dudev=false \
	-Dintel=disabled \
	-Dradeon=disabled \
	-Damdgpu=disabled \
	-Dnouveau=disabled \
	-Dvmwgfx=disabled \
	-Domap=disabled \
	-Dexynos=disabled \
	-Dfreedreno=disabled \
	-Dtegra=disabled \
	-Dvc4=disabled \
	-Detnaviv=disabled

$(eval $(host-meson-package))
