# ============================================================
# Giochi System — br2-external
# ============================================================
# Este arquivo é incluído DEPOIS das receitas de pacote
# (`include $(BR2_EXTERNAL_MKS)`, Makefile:545), ao contrário do
# `config/package-overrides.mk`, que é incluído ANTES (Makefile:528).
#
# É a diferença que decide onde cada ajuste mora:
#
#   | mecanismo               | quando entra      | `+=` na receita      |
#   | package-overrides.mk    | antes das receitas| SOBRESCREVE (=)      |
#   | br2-external/external.mk| depois das receitas| SOMA                 |
#
# Regra: ajuste que ACRESCENTA opção à receita (usando o que o `.config` do
# aparelho já decidiu) mora aqui. Ajuste que SUBSTITUI variável inteira mora no
# `package-overrides.mk`, com `override`.
#
# ## ATENÇÃO: o Buildroot lembra do `BR2_EXTERNAL` no diretório de saída
#
# O `Makefile:188` regenera `$(O)/.br2-external.mk` a cada invocação a partir da
# variável `BR2_EXTERNAL`. Invocar `make` à mão dentro de `work/<device>/build`
# SEM a variável **zera** o arquivo em silêncio, e o pacote passa a ser
# construído sem os ajustes daqui — sem erro, sem aviso. O `build-device.sh`
# exporta a variável, então o caminho normal está coberto; quem depurar à mão
# precisa repetir:
#
#   BR2_EXTERNAL=/caminho/do/repo/buildroot-external make -O ... 
#
# (o caminho precisa ser ABSOLUTO: o `support/scripts/br2-external` recusa
# relativo).

# ── SDL2: driver de vídeo `dummy` ────────────────────────────────────────────
#
# A receita do Buildroot DESLIGA o dummy e o offscreen em opções fixas:
#
#   package/sdl2/sdl2.mk:26-27
#     --disable-video-dummy \
#     --disable-video-offscreen \
#
# e não existe símbolo de Kconfig para religar. Conferido em 2024.02, 2025.02,
# 2026.02 e 2026.08 — a opção continua cravada em todas. Medido no R35S: o
# `config.log` do build registra os dois `--disable-video-*`, e o aparelho
# reporta `video drivers: 1 -> KMSDRM`.
#
# Pedido da equipe da engine (13/11/2026, item 5): sem o dummy, todo teste que
# abre janela precisa tomar o console — parar o launcher, esperar o DRM master
# ser liberado, rodar, devolver. Com ele, o teste roda com
# `SDL_VIDEODRIVER=dummy` sem tocar em `/dev/dri`.
#
# O dummy NÃO substitui o teste em `kmsdrm`: ele não desenha nada de verdade.
# Os dois se complementam, e a engine já sabe disso.
#
# O QUE ISSO CUSTA, e é o motivo de o `giochi-init` fixar o driver: no
# `SDL_video.c` o `DUMMY_bootstrap` é o ÚLTIMO da lista de bootstrap. Se o
# KMSDRM falhar ao iniciar, o SDL cai no dummy EM SILÊNCIO — processo vivo,
# nenhum pixel na tela. Com `SDL_VIDEODRIVER=kmsdrm` exportado pelo init, a
# falha vira erro explícito em vez de tela preta (§12.62-D).
#
# ## Por que `filter-out`, e não `+= --enable-video-dummy`
#
# A primeira versão deste arquivo usou `+=`. Medido com `make --eval`, o
# resultado foi a linha de comando com **as duas flags**:
#
#   ... --disable-video-dummy ... --enable-video-kmsdrm --enable-video-dummy
#
# O autoconf do SDL2 aceita: ele percorre `$ac_configure_args` em ordem e a
# ÚLTIMA ocorrência vence, então `--enable` ganha. Funciona hoje e é o tipo de
# coisa que não se deve deixar no repositório:
#
#   - o `config.log` passa a registrar as duas flags, e quem lê conclui que a
#     opção está desligada;
#   - a ordem é a única coisa que sustenta o comportamento, e ela depende de
#     onde o `+=` cai na expansão — invisível e não intencional;
#   - se uma versão futura do Buildroot mover o `--disable-video-dummy` para
#     depois, o dummy desaparece **sem erro**.
#
# `filter-out` remove a flag da receita e acrescenta a nossa: uma flag só, e o
# `config.log` diz a verdade. O `:=` é seguro aqui porque este arquivo é o
# ÚLTIMO include do Makefile antes da checagem de dependências (linha 545) —
# nada mais atribui `SDL2_CONF_OPTS` depois, e as condicionais da receita
# (kmsdrm/alsa/opengles, que dependem do `.config` de cada aparelho) já foram
# resolvidas na expansão que este `:=` captura.
SDL2_CONF_OPTS := $(filter-out --disable-video-dummy,$(SDL2_CONF_OPTS)) --enable-video-dummy


# ── SDL2: rotacao do painel no KMSDRM ────────────────────────────────────────
#
# O X55 tem painel de 720x1280 — RETRATO nativo, e o device tree declara
# `rotation = <270>`. O fbcon e o splash giram o conteudo por software; os apps
# KMS/DRM nao giravam, porque o KMSDRM anunciava 720x1280 ao SDL e o app
# desenhava nesse espaco. O usuario via tudo deitado.
#
# Nao da' para resolver no scanout: em `rockchip_vop2_reg.c` os planes primarios
# (Smart/Esmart, os que o KMSDRM usa com FB linear) declaram so
# `DRM_MODE_REFLECT_Y`; ROTATE_90/270 existe apenas nos Cluster/OVERLAY, que
# exigem AFBC. E o SDL2 nao tem rotacao nenhuma no backend KMSDRM (`grep -rn
# rotation src/video/kmsdrm/` -> 0).
#
# O patch `package/sdl2/0001-kmsdrm-rotacao-do-painel.patch` faz o app desenhar
# num FBO de tamanho LOGICO (1280x720) e apresenta a textura girada no GBM.
#
# **E' inerte onde nao precisa.** A deteccao e' pela propriedade DRM
# "panel orientation" do conector — que o kernel deriva do proprio device tree.
# Sem a propriedade, ou com ela em NORMAL, `panel_rotation` fica 0 e o caminho
# antigo roda inteiro: o R35S e o X35H (paineis 640x480 paisagem nativos) nao
# mudam uma linha de comportamento. Nao ha' lista de aparelhos em lugar nenhum.
#
# `SDL_VIDEO_KMSDRM_ROTATE=0|90|180|270` sobrepoe, para A/B e para aparelho
# cujo DT ainda nao declare a rotacao.
#
# `SDL_VIDEO_KMSDRM_ROTATE_SCALE=0.25..1` (padrao 1) reduz o alvo LOGICO — o
# FBO onde o app desenha — e o blit de apresentacao amplia de volta para o
# painel. Num RK3566 o custo por pixel e' o que limita o jogo a 1280x720:
# medido no X55 em 22/12/2026 com o `neon-drift`, 36,8 fps nativo e 57,9 fps a
# 0.5625 (720x405, 9:16 exato como o painel). O valor por aparelho e'
# `panel.renderScale` no device.json -> `escala=` em /etc/giochi/rotacao ->
# exportado pelo `giochi-init`. So vale com rotacao (e' o caminho do FBO).
#
# A transformacao foi MEDIDA no X55 (05/12/2026): escrevendo texto no console e
# capturando o scanout com `scripts/drm-capture` — o console e' a referencia do
# que o usuario ve correto. Ver AGENTS §12.95 e §12.108.


# ── mesa3d 26.3.3 (ALFA, opt-in): GL 3.3 Core no Panfrost v7 + PanVK na v7 ──
#
# SÓ vale com GIOCHI_WITH_MESA_ALPHA=1 (que entrega config/mesa-alpha.fragment,
# com BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y). Sem o símbolo, TODO o bloco abaixo é
# pulado e o build usa o mesa3d 24.0.9 do Buildroot 2025.02, exatamente como
# antes de 26/12/2026 — o padrão estável. Ver config/mesa-alpha.fragment e
# docs/gpu-drivers.md §11.
#
# A receita `package/mesa3d` do Buildroot 2025.02 foi escrita para o Mesa 24.0.9
# e é incluída ANTES deste arquivo (Makefile:534 vs :548). Três coisas precisam
# de ajuste depois dela:
#
#   1. opções de meson que não existem mais no 26.3.3 (`dri3`, `gallium-omx`,
#      `gallium-xa`, `gallium-vdpau`, `gallium-vc4-neon`, `gallium-opencl`,
#      `osmesa`) — o meson falha com "Unknown options" e o build morre antes da
#      primeira linha de C;
#   2. o driver de software mudou de nome: `swrast` saiu de
#      `src/gallium/drivers/`, o fallback do `BR2_PACKAGE_MESA3D_GALLIUM_DRIVER_SWRAST`
#      agora se chama `softpipe` (o `llvmpipe` é outro driver, com LLVM);
#   3. o PanVK não tem símbolo no Buildroot 2025.02; o símbolo
#      `BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST` mora no `Config.in` desta
#      árvore e aqui entra na lista de `MESA3D_VULKAN_DRIVERS-y`.
#
# A versão em si (26.3.3) está no `config/package-overrides.mk` porque a receita
# usa atribuição simples nela.
#
# Conferir com:
#   make -p -n | grep '^MESA3D_CONF_OPTS\|^MESA3D_GALLIUM_DRIVERS\|^MESA3D_VULKAN_DRIVERS'
#   (sem o alfa: MESA3D_CONF_OPTS do Buildroot, sem `softpipe`, sem panvk)

# O símbolo mora no `.config`, que o topo do Makefile já incluiu — o `ifeq`
# funciona mesmo este arquivo sendo lido depois das receitas.
ifeq ($(BR2_PACKAGE_MESA3D_GIOCHI_ALPHA),y)

# Mesa 26 importa yaml nos scripts de build (`meson.build` pede PyYAML).
#
# ATENÇÃO à ordem de expansão: `$(2)_TARGET_CONFIGURE: | $(2)_FINAL_DEPENDENCIES`
# (package/pkg-generic.mk:933) é expandido quando `package/mesa3d/mesa3d.mk` é
# interpretado — ANTES deste arquivo. Um `+=` em MESA3D_DEPENDENCIES aqui
# aparece no `make -p`, mas NÃO cria a ordem de build, e o mesa3d tenta
# configurar antes de host-python-pyyaml/host-mesa3d-tools existirem. Medido em
# 26/12/2026: `Program vtn_bindgen2 found: NO`. Por isso as dependências que
# este arquivo acrescenta entram também como pré-requisito explícito do stamp.
MESA3D_DEPENDENCIES += host-python-pyyaml
$(MESA3D_DIR)/.stamp_configured: | host-python-pyyaml

# 0. `package/mesa3d` do Buildroot 2025.02 carrega patches do Mesa 24.0.9
#    (0001-meson-Set-proper-value-for-LIBCLC_INCLUDEDIR, 0002-vc4, 0003-rand_xor,
#    0004-Fix-uClibc). Com a versão 26.3.3 eles não aplicam e o `patch` falha
#    em "No file to patch". O `pkg-patches-dirs` (package/pkg-utils.mk:165)
#    inclui SEMPRE `$($(PKG)_PKGDIR)`; apontar `MESA3D_PKGDIR` para um
#    diretório vazio faz os patches virem só do BR2_GLOBAL_PATCH_DIR
#    (`buildroot-external/patches/mesa3d/26.3.3`) — o mesmo mecanismo que um
#    `package/mesa3d/26.3.3/` do Buildroot faria.
#    `override` porque a receita atribui `MESA3D_PKGDIR = $(pkgdir)`.
override MESA3D_PKGDIR = $(BR2_EXTERNAL_GIOCHI_SYSTEM_PATH)/mesa3d/pkgdir

# 1. swrast -> softpipe. `MESA3D_GALLIUM_DRIVERS-y` é recursiva na receita e
#    o `-Dgallium-drivers=$(subst ...)` dentro de `MESA3D_CONF_OPTS` só é
#    expandido no uso; por isso o patsubst precisa vir ANTES do filter-out
#    abaixo (que congela a expansão com `:=`).
MESA3D_GALLIUM_DRIVERS-y := $(patsubst swrast,softpipe,$(MESA3D_GALLIUM_DRIVERS-y))

# 2. PanVK. O símbolo seleciona BR2_PACKAGE_MESA3D_VULKAN_DRIVER (o que faz a
#    receita entrar no ramo `-Dvulkan-drivers=...` e adicionar
#    host-python-glslang) e BR2_PACKAGE_VULKAN_LOADER (que puxa headers e
#    instala /usr/lib/libvulkan.so.1).
MESA3D_VULKAN_DRIVERS-$(BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST) += panfrost

# 3. Opções que o 26.3.3 não aceita mais. Lista fechada: são exatamente as que
#    `package/mesa3d/mesa3d.mk` do 2025.02 pode emitir. `filter-out` (e não
#    `+=` de outra opção) para o config.log não registrar flag contraditória.
MESA3D_CONF_OPTS := $(filter-out \
	-Dgallium-omx=disabled \
	-Ddri3=enabled -Ddri3=disabled \
	-Dgallium-xa=enabled -Dgallium-xa=disabled \
	-Dgallium-vdpau=enabled -Dgallium-vdpau=disabled \
	-Dgallium-vc4-neon=auto -Dgallium-vc4-neon=disabled \
	-Dgallium-opencl=standalone -Dgallium-opencl=disabled \
	-Dosmesa=true -Dosmesa=false, \
	$(MESA3D_CONF_OPTS))

# 4. Opções novas do 26.3.3 que a receita antiga não passa. `display-info` e
#    `microsoft-clc` ficam desligados (não há libdisplay-info nem OpenCL na
#    imagem) e o Rust não é usado no panfrost (o compilador Bifrost é C).
MESA3D_CONF_OPTS += \
	-Dmicrosoft-clc=disabled \
	-Ddisplay-info=disabled \
	-Dpanfrost-rust=false

# 5. Host tools sem LLVM. O `mesa_clc` do 26.3.3 precisa de Clang/LLVM no
#    host; o patch 0004 troca a compilação dos .cl do libpan pelos SPIR-V
#    pré-compilados em buildroot-external/mesa3d/prebuilt, então só sobram
#    vtn_bindgen2 e panfrost_compile — construídos por host-mesa3d-tools.
#    Só vale quando há panfrost (Gallium ou Vulkan); um build só-softpipe não
#    tem `with_any_panfrost` e não precisa dos tools.
ifneq ($(BR2_PACKAGE_MESA3D_GALLIUM_DRIVER_PANFROST)$(BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST),)
MESA3D_DEPENDENCIES += host-mesa3d-tools
MESA3D_CONF_OPTS += -Dmesa-clc=system -Dprecomp-compiler=system
$(MESA3D_DIR)/.stamp_configured: | host-mesa3d-tools
endif

# 6. Os SPIR-V do libpan entram antes dos patches (`POST_EXTRACT`); o patch
#    0004 os referencia em src/panfrost/libpan/prebuilt/. O mesmo hook vale
#    para o host-mesa3d-tools, que aplica os mesmos patches no mesmo tarball.
define GIOCHI_MESA3D_PREBUILT_LIBPAN
	mkdir -p $(@D)/src/panfrost/libpan/prebuilt
	cp -a $(BR2_EXTERNAL_GIOCHI_SYSTEM_PATH)/mesa3d/prebuilt/. $(@D)/src/panfrost/libpan/prebuilt/
endef
MESA3D_POST_EXTRACT_HOOKS += GIOCHI_MESA3D_PREBUILT_LIBPAN
HOST_MESA3D_TOOLS_POST_EXTRACT_HOOKS += GIOCHI_MESA3D_PREBUILT_LIBPAN

include $(BR2_EXTERNAL_GIOCHI_SYSTEM_PATH)/package/libdrm-host/libdrm-host.mk
include $(BR2_EXTERNAL_GIOCHI_SYSTEM_PATH)/package/mesa3d-tools/mesa3d-tools.mk

endif # BR2_PACKAGE_MESA3D_GIOCHI_ALPHA
