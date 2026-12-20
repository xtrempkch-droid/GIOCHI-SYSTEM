# panvk (Vulkan sobre panfrost): medido, e **não** entra agora

Pergunta do dono do projeto (20/12/2026): *"aproveitando que estamos mexendo no
driver, o panfrost tem Vulkan (panvk). No início eu resolvi não usar Vulkan por
pensar que não havia suporte no driver padrão (panfrost), mas parece que está
estável — se estiver estável vale pôr no projeto"*.

**Resposta: não, não nesta versão do Mesa.** "Estável" aqui não é impressão de
`libvulkan.so existe` — foi medido o caminho até a GPU executar, e o que separa
"cria device" de "é um driver confiável" está abaixo, com número.

Medido no **X55** em 21/12/2026 (`commit=71fa755b`, kernel 6.12, Mesa 24.0.9 do
Buildroot 2025.02, GPU `Mali-G52 r1 (Panfrost)`).

---

## 1. O que foi medido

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

### O que os dois resultados de clear querem dizer

O clear por `vkCmdClearColorImage` mostra que o driver **abre**, cria device,
submete job e a GPU **executa** — não é um stub. O clear por **render pass**
falhar é a limitação do panvk 24.0.9, lida no próprio fonte da árvore:

```text
src/panfrost/vulkan/panvk_vX_cmd_buffer.c
  cmd_close_batch():  só emite o clear junto do job de fragmento
  cmd_alloc_fb_desc(): chamado de panvk_cmd_draw(), não do Begin/EndRenderPass
```

Ou seja: um render pass que só limpa (sem draw) não gera job nenhum. Numa cena
real há draw, então isso não quebra um jogo — mas é a medida do quanto o driver
está longe de "conformante", ao lado do aviso que ele mesmo imprime.

## 2. Os quatro bloqueios, em ordem de peso

### 2.1 O driver se declara não conformante — e exige um override para abrir

`src/panfrost/vulkan/panvk_device.c` (Mesa 24.0.9):

```c
if (!getenv("PAN_I_WANT_A_BROKEN_VULKAN_DRIVER")) {
    return vk_errorf(instance, VK_ERROR_INCOMPATIBLE_DRIVER,
        "WARNING: panvk is not a conformant vulkan implementation, "
        "pass PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1 if you know what you're doing.");
}
```

Sem a variável, **nenhum** app Vulkan enxerga GPU. Com ela, todo app enxerga
uma implementação declaradamente experimental. Nenhuma das duas é o que se quer
numa imagem que vai para o cliente — e não é uma opinião: é o upstream dizendo.

### 2.2 O PPSSPP 2.0.1 **não consegue** usar Vulkan no KMSDRM

O PPSSPP é o motivo prático da pergunta (é o emulador desta rodada). Em Linux
ele usa SDL3, e o `DetermineVulkanWindowSystem` (`SDL/SDLUtil.cpp`) só conhece
**X11, Wayland e Metal**:

```cpp
void *x11Display = SDL_GetPointerProperty(windowProps, SDL_PROP_WINDOW_X11_DISPLAY_POINTER, nullptr);
...
*errorMessage = "Unable to determine Vulkan window system from SDL3 window properties";
return false;
```

Medido no X55 com `--graphics=vulkan`: essa mensagem, e o PPSSPP cai no OpenGL
(o caminho que já funciona a 60 fps em MHP3rd). Não existe `VK_KHR_display` no
caminho dele — habilitar panvk não mudaria **nada** no PPSSPP.

### 2.3 O Buildroot 2025.02 não tem símbolo para o panvk

`package/mesa3d/Config.in` só oferece `VULKAN_DRIVER_BROADCOM`, `INTEL`,
`SWRAST` e `VIRTIO`; `mesa3d.mk` só passa `-Dvulkan-drivers=` quando
`BR2_PACKAGE_MESA3D_VULKAN_DRIVER` está ligado. Para habilitar panvk seria
preciso **patch de `mesa3d/Config.in` + `mesa3d.mk`** (em `buildroot-external/`,
como o `sdl2` e o `sdl3`) mais `BR2_PACKAGE_VULKAN_LOADER=y` e um hook para
instalar o ICD json + `libvulkan_panfrost.so`. Não é uma linha de fragmento.

### 2.4 O custo não é zero

~8,5 MB na imagem (7,5 MiB do driver + 0,6 MiB do loader + json) para **zero**
apps da imagem que usem Vulkan hoje:
- o launcher e a engine são SDL2 + GLES3 (`graphics_api_min: vulkan` é
  **recusado** pelo validador do `forge.json`, ver [`dependencies-manifest.md`](dependencies-manifest.md));
- o RetroArch foi compilado com `--disable-vulkan`;
- o PPSSPP não tem WSI no KMSDRM (§2.2).

## 3. Como foi medido (e como repetir)

O probe está versionado: `scripts/vulkan-probe.c` + `scripts/vulkan-probe.sh`.

```bash
# uma vez, no work local do aparelho (NÃO commitado — ver abaixo):
#   BR2_PACKAGE_VULKAN_LOADER=y no .config do work && make vulkan-loader
#   no build do mesa3d-24.0.9:
#     meson configure . -Dvulkan-drivers=panfrost
#     ninja src/panfrost/vulkan/libvulkan_panfrost.so

bash scripts/vulkan-probe.sh              # compila
bash scripts/vulkan-probe.sh --run 10.55.0.2
```

Saída medida no X55 em 21/12/2026:

```text
--- 1. sem o override (esperado: devices: 0)
devices: 0
--- 2. com PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1 (esperado: Mali-G52 r1)
WARNING: panvk is not a conformant Vulkan implementation, testing use only.
devices: 1
  [0] Mali-G52 r1 (Panfrost)  api=1.0.274  driver=0x6000009  type=1
      queue[0] flags=0x7 count=1
      heap[0] 983 MiB flags=0x1
--- 3. clear por vkCmdClearColorImage (esperado PASS 64,128,191,255)
vkCmdClearColorImage: pixel[0] = 64,128,191,255  (esperado 64,128,191,255)
RESULTADO clear-img: PASS
--- 4. render pass loadOp=CLEAR sem draw (esperado FALHOU no Mesa 24.0.9)
submit+fence: OK
pixel[0] = 0,0,0,0  (esperado 64,128,191,255)
RESULTADO: FALHOU (clear nao chegou ao buffer)
```

O probe roda em `/tmp/vk` (tmpfs) e não toca em `/usr` nem no DRM: é 100%
offscreen, sem surface. Nada do panvk foi instalado na imagem do X55.

**Nota sobre o work local:** construir o panvk reconfigurou o build dir do
`mesa3d` do work de teste (`-Dvulkan-drivers=panfrost`) e ligou
`BR2_PACKAGE_VULKAN_LOADER=y` no `.config` **desse work** — não está em
fragmento, defconfig nem `buildroot-external/`, e o próximo build (do zero, ou
`prepare-config` + `olddefconfig`) volta ao que a árvore declara.

## 4. Quando reavaliar

Três condições independentes — qualquer uma que mude reabre a pergunta:

1. **Mesa com panvk conformante.** O Mesa 24.0.9 é da série 24.0 (2024), e é
   o próprio driver que se recusa a abrir sem `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER`
   ("not a conformant vulkan implementation, testing use only"). Um upgrade do
   Buildroot (ou de Mesa) em que essa recusa não exista mais é o sinal para
   reavaliar. O gate de upgrade já existe (`tests/buildroot-upgrade.test.mjs`);
   ao subir, conferir o `panvk_device.c`.
2. **Um app concreto que peça Vulkan e rode no KMSDRM.** Nenhum dos da imagem
   pede. O primeiro candidato natural é um jogo Godot 4 **Forward+** — e o
   contrato atual o recusa (`graphics_api_min: vulkan`), o que também teria de
   ser revisto.
3. **o PPSSPP ganhar WSI Vulkan no KMSDRM** (Vulkan display) — hoje não tem.

Enquanto as três forem "não", habilitar panvk adiciona ~8,5 MB, exige patch de
Mesa/Buildroot e um override de ambiente que diz ao driver que ele está quebrado
— para nada.

## 5. O que NÃO foi medido

- **Um app Vulkan de verdade desenhando** (pipeline gráfico, triangle, swap).
  O que foi provado é: device criado, job submetido, fence sinalizado e o
  resultado do clear de uma imagem (via `vkCmdClearColorImage`) chegando ao
  host.
- **Desempenho** do panvk contra GLES/panfrost.
- **Drivers de kernel** de outros aparelhos (R35S = Mali-G31, `pan_arch` 6,
  também aceito pelo `panvk_device.c`; X35H = G52 como a X55). O probe foi
  rodado só na X55.

## 6. Os testes que prendem a decisão

`tests/panvk.test.mjs` falha se alguém:
- ligar `BR2_PACKAGE_VULKAN_LOADER=y` em fragmento/defconfig/`buildroot-external/`
  ou pedir `vulkan-drivers=...panfrost` / `libvulkan_panfrost` na imagem;
- tirar do documento a recusa do driver (`PAN_I_WANT_A_BROKEN_VULKAN_DRIVER`),
  a limitação do render pass, o limite do PPSSPP ou os números medidos.

Quem decidir habilitar tem de rever o doc **e** este teste — a decisão fica
visível no diff, que é o mesmo desenho do gate do `gpu-drivers`.
