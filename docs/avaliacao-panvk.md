# panvk (Vulkan sobre panfrost): avaliado no Mesa 24.0.9 e habilitado no Mesa 26.3.3 (Bifrost v7)

Pergunta original do dono do projeto (20/12/2026): *"o panfrost tem Vulkan
(panvk). No início eu resolvi não usar Vulkan por pensar que não havia suporte
no driver padrão (panfrost), mas parece que está estável — se estiver estável
vale pôr no projeto"*.

**Resposta em 21/12/2026, com o Mesa 24.0.9 do Buildroot 2025.02: não.**
O driver se recusava a abrir sem `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1` e o
caminho até a GPU executar tinha limitações medidas (§1).

**Resposta em 26/12/2026, com o Mesa 26.3.3 e os patches deste fork: sim, no
RK3566 (Mali-G52, Bifrost v7).** O patch set, as sondas e o guia de
atualização para versões futuras do Mesa vivem no repositório próprio
[`xtrempkch-droid/mesa-panfrost-rk3566`](https://github.com/xtrempkch-droid/mesa-panfrost-rk3566)
(aqui no GIOCHI-SYSTEM fica a integração no Buildroot e a validação da
imagem). O PanVK 1.3.363 compila, executa pipelines
gráficos e roda nos aparelhos com `arch == 7` (X55 e X35H), ligado por
`BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y` no
`device/<aparelho>/mesa-alpha.fragment` (§2). O R35S (Mali-G31, `arch 6`)
continua **fora**: o gate do v6 não foi removido e o PanVK não tem as features
do v7.

**Desde 27/12/2026 o Mesa 26.3.3 é ALFA (opt-in).** Por decisão do dono do
projeto — *"um novo driver com pouco uso pode travar o sistema e o tornar
obsoleto; uma versão estável (padrão) e uma versão alfa (estável mas em fase
de teste) deixa o sistema mais seguro"* — o 26.3.3 mora atrás de
`GIOCHI_WITH_MESA_ALPHA=1`: o `config/mesa-alpha.fragment` liga
`BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y`, e é esse símbolo que destrava os
overrides (`config/package-overrides.mk`) e o bloco de receita
(`buildroot-external/external.mk`). **Sem a flag o build usa o Mesa 24.0.9 do
Buildroot 2025.02**, o padrão estável; o PanVK só existe no modo alfa (o
símbolo depende do alfa). Ver [`gpu-drivers.md`](gpu-drivers.md) §11.

---

## 1. Histórico: a medição do Mesa 24.0.9 (21/12/2026) — fora

Medido no **X55** (`commit=71fa755b`, kernel 6.12, Mesa 24.0.9 do Buildroot
2025.02, GPU `Mali-G52 r1 (Panfrost)`).

| Verificação | Resultado |
| --- | --- |
| `vkCreateInstance` + `vkEnumeratePhysicalDevices` **sem** variável | **0 devices** — o panvk responde `VK_ERROR_INCOMPATIBLE_DRIVER` |
| o mesmo com `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1` | `Mali-G52 r1 (Panfrost)`, api **1.0.274**, 1 queue family `flags=0x7`, heap **983 MiB**; imprime *"WARNING: panvk is not a conformant Vulkan implementation, testing use only"* |
| `vkCmdClearColorImage` + `vkCmdCopyImageToBuffer` + fence + leitura do staging | **PASS** — `64,128,191,255` (exatamente o esperado) |
| render pass com `loadOp = CLEAR` e **nenhum draw**, o mesmo alvo | **FALHOU** — `0,0,0,0` (o clear não foi executado) |
| `libvulkan_panfrost.so` | 7 916 744 B (7,5 MiB) |
| `libvulkan.so.1` (loader) | 661 064 B (646 KiB) |
| ICD json | 149 B |

Os NEEDED do `libvulkan_panfrost.so` — `libdrm.so.2`, `libz.so.1`,
`libzstd.so.1`, `libexpat.so.1`, `libm`, `libc` — **todos presentes** na
imagem. Não puxa LLVM.

### O que os dois resultados de clear queriam dizer

O clear por `vkCmdClearColorImage` mostra que o driver **abre**, cria device,
submete job e a GPU **executa** — não é um stub. O clear por **render pass**
falhava porque, no panvk 24.0.9:

```text
src/panfrost/vulkan/panvk_vX_cmd_buffer.c
  cmd_close_batch():  só emite o clear junto do job de fragmento
  cmd_alloc_fb_desc(): chamado de panvk_cmd_draw(), não do Begin/EndRenderPass
```

### Os quatro bloqueios do 24.0.9, em ordem de peso

1. **O driver se declarava não conformante e exigia override**
   (`src/panfrost/vulkan/panvk_device.c`): sem
   `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER`, `VK_ERROR_INCOMPATIBLE_DRIVER`.
   No Mesa 26.3.3 o gate continua para `arch != 7`; o patch
   `0003-panvk-enable-v7-features.patch` o remove **só para `arch == 7`**
   (`panvk_physical_device.c`).
2. **O PPSSPP 2.0.1 não tem WSI Vulkan no KMSDRM**: `DetermineVulkanWindowSystem`
   em `SDL/SDLUtil.cpp` só conhece **X11, Wayland e Metal** e termina em
   `"Unable to determine Vulkan window system from SDL3 window properties"`.
   Continua verdade — habilitar panvk não muda o PPSSPP.
3. **O Buildroot 2025.02 não tem símbolo para o panvk** (`package/mesa3d/Config.in`
   só oferece `VULKAN_DRIVER_BROADCOM`, `INTEL`, `SWRAST` e `VIRTIO`). Resolvido
   neste fork com o símbolo `BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST` em
   `buildroot-external/Config.in`, mais `buildroot-external/external.mk` e o
   pacote `host-mesa3d-tools` (§2.2).
4. **O custo não era zero**: ~8,5 MB na imagem. Com o Mesa 26.3.3 o driver
   `libvulkan_panfrost.so` fica em **17 154 768 B** (16,4 MiB, build sem strip
   na medição) e o loader é o `libvulkan.so.1` do Buildroot (`vulkan-loader`).
   Como os aparelhos com `arch == 7` agora têm um caminho Vulkan funcional, o
   custo é aceito de forma explícita (o R35S, `arch 6`, não paga).

### O que o Buildroot 2025.02 ainda não tem (e como este fork resolve)

O Mesa **26.3.3** não compila com a receita do Buildroot 2025.02 sem ajustes:

| Problema | Solução neste repositório |
| --- | --- |
| `package/mesa3d/mesa3d.mk` fixa `MESA3D_VERSION = 24.0.9` com `=` | `override MESA3D_VERSION = 26.3.3` em `config/package-overrides.mk`, **dentro de `ifeq ($(BR2_PACKAGE_MESA3D_GIOCHI_ALPHA),y)`** — sem o símbolo alfa, o override nem é avaliado e a receita fica no 24.0.9 |
| O alfa precisa ser opt-in (estável × alfa) | `BR2_PACKAGE_MESA3D_GIOCHI_ALPHA` em `buildroot-external/Config.in` (`depends on BR2_PACKAGE_MESA3D`) + `config/mesa-alpha.fragment` (ligado por `GIOCHI_WITH_MESA_ALPHA=1`); o bloco de `external.mk` também está sob o mesmo `ifeq` |
| Opções de meson que não existem no 26.3.3 (`-Ddri3`, `-Dgallium-omx`, `-Dgallium-xa`, `-Dgallium-vdpau`, `-Dgallium-vc4-neon`, `-Dgallium-opencl`, `-Dosmesa`) | `filter-out` em `buildroot-external/external.mk` |
| `GALLIUM_DRIVER_SWRAST` agora se chama `softpipe` em `src/gallium/drivers/` | `patsubst swrast,softpipe` em `MESA3D_GALLIUM_DRIVERS-y` |
| `mesa_clc` (compila os `.cl` do libpan) exige LLVM/Clang no host; o build é `-Dllvm=disabled` | Patch `0004-build-without-llvm-prebuilt-libpan.patch` + `buildroot-external/mesa3d/prebuilt/libpan_v*.spv` + `host-mesa3d-tools` (só `vtn_bindgen2` e `panfrost_compile`, sem LLVM) |
| O Buildroot 2025.02 não tem `host-libdrm`; `pan_kmod.c` inclui `xf86drm.h` sem condicional | `buildroot-external/package/libdrm-host` (reusa o tarball `libdrm-2.4.124`, drivers KMS desligados) |
| `package/mesa3d` do 2025.02 aplica os 4 patches do Mesa 24.0.9 sobre o 26.3.3 | `override MESA3D_PKGDIR` para um diretório vazio (`buildroot-external/mesa3d/pkgdir`) — os patches vêm só do `BR2_GLOBAL_PATCH_DIR` |
| `MESA3D_DEPENDENCIES += ...` no `external.mk` não cria ordem de build (`FINAL_DEPENDENCIES` já expandido) | pré-requisito explícito `$(MESA3D_DIR)/.stamp_configured: \| host-mesa3d-tools host-python-pyyaml` |
| `Mesa 26` exige PyYAML no build (`u_format_parse.py`) | `MESA3D_DEPENDENCIES += host-python-pyyaml` |
| PanVK sem símbolo de Kconfig | `BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST` em `buildroot-external/Config.in` |
| `Mesa 26.3.3` exige `wayland-protocols >= 1.49` quando a plataforma wayland é habilitada (`meson.build:2275`); o Buildroot 2025.02 traz a 1.39, e o `compat.fragment` (cage/Xwayland, `GIOCHI_WITH_COMPAT=1`) liga `BR2_PACKAGE_WAYLAND` | `override WAYLAND_PROTOCOLS_VERSION = 1.49` em `config/package-overrides.mk` (dentro do `ifeq ($(BR2_PACKAGE_MESA3D_GIOCHI_ALPHA),y)`) + hash em `buildroot-external/patches/wayland-protocols/wayland-protocols.hash`. Sem isto o configure do mesa3d morre em `Dependency wayland-protocols found: NO. Found 1.39 but need: '>= 1.49'` — medido no CI de 27/12/2026 (run 52042308040, `x35h` e `x55`). O `wayland` também sobe para **1.25.0** (`override WAYLAND_VERSION` + hash em `buildroot-external/patches/wayland/wayland.hash`): o `color-management-v1.xml` da 1.49 usa `frozen="true"` e o DTD do wayland-scanner 1.23.1/1.24.0 não conhece o atributo (`XML failed validation against built-in DTD` no run 52049240029) |

Os patches de código do Mesa ficam em
`buildroot-external/patches/mesa3d/26.3.3/`:

| Patch | O que faz |
| --- | --- |
| `0001-panfrost-enable-gl33-on-bifrost-v7.patch` | `is_gl3 = (dev->debug & PAN_DBG_GL3) || dev->arch == 7`: OpenGL 3.3 Core/GLSL 3.30 sem `PAN_MESA_DEBUG=gl3` |
| `0002-panfrost-cpu-timestamp-fallback.patch` | kernel 6.12 (panfrost UAPI 1.2.0) não fornece `SYSTEM_TIMESTAMP_FREQUENCY`: fallback de CPU em `PIPE_QUERY_TIMESTAMP`/`TIME_ELAPSED`/`TIMESTAMP_DISJOINT`, destravando `ARB_timer_query` e GL 3.3 |
| `0003-panvk-enable-v7-features.patch` | remove o gate do `arch == 7`; habilita `VK_EXT_descriptor_indexing` + `descriptorIndexing` (inclui `descriptorBindingUpdateAfterBind`/`UpdateUnusedWhilePending`/`PartiallyBound`), `shaderFloat16`, `extendedDynamicState3ProvokingVertexMode`; mantém `shader*ArrayNonUniformIndexing = PAN_ARCH >= 9` e `customBorderColorWithoutFormat = PAN_ARCH != 7` |
| `0004-build-without-llvm-prebuilt-libpan.patch` | usa os SPIR-V pré-compilados do libpan e dispensa `mesa_clc`/LLVM; `vtn_bindgen2` continua sendo construído quando há panfrost |

---

## 2. Mesa 26.3.3 + PanVK no Bifrost v7 — habilitado no modo ALFA

### 2.1 O que foi medido no X55 (26/12/2026)

Ambiente: X55, kernel 6.12, Mesa **26.3.3** (compilado com os patches acima,
sem LLVM), PanVK `libvulkan_panfrost.so`, loader Vulkan do Buildroot, **sem
nenhuma variável de ambiente** (`PAN_I_WANT_A_BROKEN_VULKAN_DRIVER` não é
mais necessária na v7).

- `vkEnumeratePhysicalDevices`: `Mali-G52 r1 MC1 (Panfrost)`,
  **apiVersion 1.3.363**, `driverVersion=0x6803003`, **160 extensões**.
  O aviso *"WARNING: panvk is not a conformant Vulkan implementation, testing
  use only"* ainda é impresso — é experimental.
- `vulkan-probe --enum`: PASS (1 device).
- `vk_tri_test`: triângulo Vulkan 1.3 com `VK_KHR_dynamic_rendering` +
  `VK_KHR_synchronization2` + draw: pixel `64,128,191,255` — PASS.
- `vk_v7_test`: array de descriptors runtime indexado por push constant
  (`0..3`) e `shaderFloat16` — PASS.
- `vk_prov_test`: provoking vertex dinâmico `FIRST`/`LAST` via
  `VK_EXT_extended_dynamic_state3` — PASS.
- `vk_info_probe` (features relevantes para `arch == 7`):

| Feature / propriedade | Valor na v7 |
| --- | --- |
| `apiVersion` | 1.3.363 |
| extensões | 160 (inclui `VK_KHR_dynamic_rendering`, `VK_KHR_synchronization2`, `VK_EXT_provoking_vertex`, `VK_EXT_descriptor_indexing`, `VK_EXT_extended_dynamic_state*`) |
| `descriptorIndexing` / `runtimeDescriptorArray` / `descriptorBindingVariableDescriptorCount` | **1** |
| `descriptorBindingPartiallyBound` / `descriptorBindingUpdateUnusedWhilePending` | **1** |
| `descriptorBinding*UpdateAfterBind` (sampler, sampled image, uniform buffer, storage buffer, etc.) | **habilitados** (teste funcional `vk_di_test`: update-after-bind + descriptor array partially bound com `vkUpdateDescriptorSets` após `vkCmdBeginCommandBuffer` — PASS) |
| `shaderFloat16` | **1** (teste funcional PASS) |
| `extendedDynamicState3ProvokingVertexMode` / `provokingVertex` | **1** / **1** (FIRST/LAST PASS) |
| `customBorderColors` / `customBorderColorWithoutFormat` | 1 / **0** (v7 usa reswizzle AFBC BGR no border color) |
| `samplerFilterMinmax` | **0** (descritor SAMPLER da v7 não tem campo Reduction mode; só v10+) |
| `transformFeedback` / `geometryStreams` | **0** (PanVK 26.3.3 não implementa XFB; GS/tess por compute só em CSF v10+ com `src/poly` + drirc `panvk_enable_gs_xfb`) |
| `shader*ArrayNonUniformIndexing` | **0** (intencional: na v7 o índice não-uniforme divergente por lane colapsa para o primeiro lane do quad; indexação uniforme via push constant funciona — testada) |
| `drawIndirectCount` | 0 (`PAN_GPU_SUPPORTS_DRAW_INDIRECT` só em v10+; indirect draw é resolvido na CPU na v7) |

Nenhum `JS_FAULT`/`DATA_INVALID_FAULT` do panfrost no `dmesg` após os testes.

### 2.2 Como habilitar no build

- `BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y` no
  `device/powkiddy x55/defconfig` e `device/powkiddy x35h/defconfig` (os dois
  RK3566/Bifrost v7). O símbolo (em `buildroot-external/Config.in`) seleciona
  `BR2_PACKAGE_MESA3D_VULKAN_DRIVER` e `BR2_PACKAGE_VULKAN_LOADER` (que puxa
  `BR2_PACKAGE_VULKAN_HEADERS`).
- `buildroot-external/external.mk` acrescenta `panfrost` a
  `MESA3D_VULKAN_DRIVERS-y`, monta `host-mesa3d-tools` (sem LLVM) e copia os
  SPIR-V pré-compilados para `src/panfrost/libpan/prebuilt/`.
- Artefatos instalados na imagem: `/usr/lib/libvulkan_panfrost.so` (16,2 MB
  no build do Buildroot), `/usr/lib/libvulkan.so.1.3.262` (loader),
  `/usr/share/vulkan/icd.d/panfrost_icd.cortex-a55.json` (nome gerado pelo
  Mesa 26.3.3 com a arquitetura; o loader lê todos os `*.json` do diretório),
  `/usr/lib/libgallium-26.3.3.so`, `/usr/lib/libEGL.so.1.0.0`,
  `/usr/lib/libGLESv2.so.2.0.0`, `/usr/lib/libGLESv1_CM.so.1.1.0`,
  `/usr/lib/libgbm.so.1.0.0`, `/usr/lib/gbm/dri_gbm.so`,
  `/usr/share/drirc.d/00-panvk-defaults.conf` e `00-panfrost-defaults.conf`.
  (No Mesa 26 o EGL/GBM linkam direto `libgallium-26.3.3.so`; não há
  `*_dri.so` em `/usr/lib/dri` — o megadriver antigo do 24.0.9 não é usado.)
- **R35S (Mali-G31, `arch 6`): não liga.** O patch mantém o gate
  `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER` para `arch == 6` e as features
  `PAN_ARCH >= 7` não existem lá; ligar o símbolo na v6 só gastaria imagem.

### 2.2.1 Validado com os binários que o Buildroot gerou (26/12/2026)

O build completo de `powkiddy-x55` (`scripts/build-in-container.sh powkiddy-x55`,
log em `work/powkiddy-x55/build.log`) passou com `rc=0` e gerou
`out/powkiddy-x55/{rootfs.ext4,Image,dtb,...}`. Os binários de
`target/usr/lib` foram copiados para o X55 e TODOS os testes repetiram:

- `gl_ver_probe`: `3.3 (Core Profile) Mesa 26.3.3`, GLSL 3.30, 184 extensões
- `gl33_test`: PASS · `gl33_features`: 0 falhas · `giochi-opengl --resumo`:
  `OpenGL ES 3.1 Mesa 26.3.3 | 44 PASS, 0 FAIL, 2 SKIP`
- `vk_info_probe`: api 1.3.363, 160 extensões; `vk_v7_test`, `vk_di_test`,
  `vk_prov_test`, `vk_tri_test` e `vulkan-probe` (`--enum`, `--clear-img`,
  render pass `loadOp=CLEAR`) todos PASS — sem variável de ambiente
- `giochi-selftest`: **46 PASS, 0 FAIL, 3 WARN (rede/bateria/relógio,
  pré-existentes), 1 SKIP** (kmscube); `dmesg` sem `JS_FAULT`/`DATA_INVALID_FAULT`
- `node tests/run-all.mjs`: **1077 PASS, 0 FAIL, 1 SKIP**

### 2.3 O que NÃO foi medido

- **Um emulador ou jogo Vulkan de verdade desenhando em tela** (PS2, Switch,
  PSP, DXVK/Zink). O que foi provado é: device criado, pipeline gráfico 1.3
  com dynamic rendering/synchronization2, descriptor indexing (uniforme e
  update-after-bind), `shaderFloat16` e provoking vertex dinâmico, com pixel
  lido de volta.
- **Desempenho** do PanVK 26.3.3 contra GLES/panfrost.
- **O R35S** (`arch 6`, Mali-G31): o PanVK não está habilitado lá.
- O PPSSPP continua sem WSI Vulkan no KMSDRM; para ele o caminho segue sendo
  OpenGL/GLES.
- **Nada rodou no aparelho com a imagem alfa do CI.** O que o build de
  27/12/2026 provou (runs `52057882266` estável e `52069961535` alfa, 4/4
  verdes no commit `449077c`): o mesa3d 26.3.3 compila com o PanVK, e o
  `rootfs.ext4` do x55 traz `libgallium-26.3.3.so` (21 148 728 B),
  `libvulkan_panfrost.so` (16 284 160 B), `libvulkan.so.1.3.262`, o ICD
  `panfrost_icd.cortex-a55.json`, `wayland` 1.25.0 (`libwayland-*.so.0.25.0`)
  e `cage`/`Xwayland`/`giochi-opengl`. O X55 testado em 26/12 tinha o Mesa
  26.3.3 instalado à mão sobre a imagem de `d78628b`.

---

## 3. Os testes que prendem a decisão

`tests/panvk.test.mjs` e `tests/mesa-alpha.test.mjs` agora:
- exigem `BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y` no
  `device/<aparelho>/mesa-alpha.fragment` dos aparelhos com panfrost **v7**
  (X55 e X35H), proíbem no aparelho com panfrost v6 (R35S, que não tem o
  arquivo) e proíbem no defconfig — o símbolo depende do alfa, e o defconfig
  é lido antes dos fragmentos (§12.60);
- exigem o gate `BR2_PACKAGE_MESA3D_GIOCHI_ALPHA` em volta do override do
  26.3.3 (`package-overrides.mk`) e do bloco de receita (`external.mk`): o
  padrão sem a flag volta a ser o Mesa 24.0.9;
- executam `build-device.sh` para provar as duas recusas de
  `GIOCHI_WITH_MESA_ALPHA=1` (com `KEEP_WORK=1`, e em aparelho sem Mesa);
- exige o símbolo em `buildroot-external/Config.in`, os patches do Mesa em
  `buildroot-external/patches/mesa3d/26.3.3/` e o `host-mesa3d-tools` em
  `buildroot-external/package/mesa3d-tools/`;
- lê `docs/avaliacao-panvk.md` e falha se alguém apagar o histórico do
  24.0.9 (o gate `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER`, o
  `VK_ERROR_INCOMPATIBLE_DRIVER`, `0 devices`, os tamanhos `7 916 744` /
  `661 064`, o PPSSPP/KMSDRM) ou os números/limites medidos no 26.3.3
  (`apiVersion 1.3.363`, `160 extensões`, `samplerFilterMinmax`,
  `transformFeedback`, `descriptorBindingPartiallyBound`, etc.);
- continua rodando o probe (`scripts/vulkan-probe.sh --help`) e conferindo o
  `scripts/vulkan-probe.c`.
