################################################################################
#
# host-mesa3d-tools — vtn_bindgen2 e panfrost_compile nativos, SEM LLVM
#
################################################################################
#
# O mesa3d 26.3.3 precisa de dois utilitários de HOST para construir o
# panfrost/PanVK:
#
#   vtn_bindgen2       gera o C a partir dos SPIR-V de src/panfrost/libpan
#   panfrost_compile   compila esses SPIR-V para o formato do Bifrost
#
# O Buildroot 2025.02 constrói o mesa3d sem LLVM (`-Dllvm=disabled`), e o
# `mesa_clc` do upstream exige LLVM/Clang no host. O patch
# `0004-build-without-llvm-prebuilt-libpan.patch` elimina a necessidade do
# `mesa_clc`: os SPIR-V já vêm prontos em `buildroot-external/mesa3d/prebuilt`
# (copiados no post-extract). O que sobra é só estes dois binários, que não
# dependem de LLVM.
#
# O pacote compartilha o MESMO tarball (`mesa3d` como DL_SUBDIR) e recebe os
# MESMOS patches do pacote alvo (o symlink
# `buildroot-external/patches/mesa3d-tools -> mesa3d` faz o
# `pkg-patches-dirs` do host encontrar `mesa3d/26.3.3/*.patch`).
#
# Opções: `-Dgallium-drivers=panfrost` é obrigatório e não é cosmético —
# `src/compiler/nir/meson.build` considera `with_nir_headers_only` verdadeiro
# quando não há gallium computado, e o link dos tools usa os headers reais do
# NIR. `-Dmesa-clc=auto`/`-Dprecomp-compiler=auto` fazem o meson construir os
# dois executáveis (`system` os procuraria no PATH, inclusive a si mesmo).

HOST_MESA3D_TOOLS_VERSION = $(MESA3D_VERSION)
HOST_MESA3D_TOOLS_SOURCE = mesa-$(HOST_MESA3D_TOOLS_VERSION).tar.xz
HOST_MESA3D_TOOLS_SITE = https://archive.mesa3d.org
HOST_MESA3D_TOOLS_LICENSE = MIT, SGI, Khronos
HOST_MESA3D_TOOLS_DL_SUBDIR = mesa3d

HOST_MESA3D_TOOLS_DEPENDENCIES = \
	host-bison \
	host-expat \
	host-flex \
	host-libdrm-host \
	host-python-mako \
	host-python-pyyaml \
	host-zlib

HOST_MESA3D_TOOLS_CONF_OPTS = \
	-Dgallium-drivers=panfrost \
	-Dvulkan-drivers= \
	-Dtools=panfrost \
	-Dllvm=disabled \
	-Dmesa-clc=auto \
	-Dprecomp-compiler=auto \
	-Dinstall-mesa-clc=false \
	-Dinstall-precomp-compiler=false \
	-Dplatforms= \
	-Dglvnd=disabled \
	-Dglx=disabled \
	-Degl=disabled \
	-Dgbm=disabled \
	-Dgles1=disabled \
	-Dgles2=disabled \
	-Dgallium-extra-hud=false \
	-Dgallium-va=disabled \
	-Dmicrosoft-clc=disabled \
	-Ddisplay-info=disabled \
	-Dpanfrost-rust=false \
	-Dvalgrind=disabled \
	-Dlibunwind=disabled \
	-Dlmsensors=disabled \
	-Dzstd=disabled \
	-Dvideo-codecs=all_free

define HOST_MESA3D_TOOLS_INSTALL_CMDS
	$(INSTALL) -D -m 0755 $(@D)/build/src/compiler/spirv/vtn_bindgen2 $(HOST_DIR)/bin/vtn_bindgen2
	$(INSTALL) -D -m 0755 $(@D)/build/src/panfrost/clc/panfrost_compile $(HOST_DIR)/bin/panfrost_compile
endef

$(eval $(host-meson-package))
