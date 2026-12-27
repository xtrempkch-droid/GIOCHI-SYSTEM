#!/usr/bin/env node
// O panvk saiu de "fora" (Mesa 24.0.9) para "habilitado no Bifrost v7"
// (Mesa 26.3.3). Este teste prende as duas metades da decisão:
//
//   - no Mesa 26.3.3, X55 e X35H (Mali-G52, arch 7) ligam
//     BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y; o R35S (Mali-G31, arch 6)
//     NÃO liga (o gate do v6 continua e as features são PAN_ARCH >= 7);
//   - o histórico do Mesa 24.0.9 (driver recusado sem override, clear por
//     render pass falhando, PPSSPP sem WSI no KMSDRM, tamanhos medidos)
//     continua registrado em docs/avaliacao-panvk.md — não se apaga história
//     ao mudar a decisão.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const DOC = readFileSync(new URL("../docs/avaliacao-panvk.md", import.meta.url), "utf8");
const PROBE_C = readFileSync(new URL("../scripts/vulkan-probe.c", import.meta.url), "utf8");
const PROBE_SH = fileURLToPath(new URL("../scripts/vulkan-probe.sh", import.meta.url));
const EXTERNAL_MK = readFileSync(new URL("../buildroot-external/external.mk", import.meta.url), "utf8");
const CONFIG_IN = readFileSync(new URL("../buildroot-external/Config.in", import.meta.url), "utf8");
const OVERRIDES_MK = readFileSync(new URL("../config/package-overrides.mk", import.meta.url), "utf8");

const defconfig = (device) =>
  readFileSync(new URL(`../device/${device}/defconfig`, import.meta.url), "utf8");

test("X55 e X35H (Bifrost v7) ligam o PanVK pelo fragmento ALFA; R35S (v6) nao", () => {
  // O PanVK só existe junto do Mesa ALFA: o símbolo depende de
  // BR2_PACKAGE_MESA3D_GIOCHI_ALPHA (config/mesa-alpha.fragment), então ele
  // NÃO pode morar no defconfig — o defconfig é lido antes dos fragmentos e o
  // olddefconfig o descartaria em silêncio (§12.60). Quem o pede é o
  // `device/<aparelho>/mesa-alpha.fragment`, entregue só com
  // GIOCHI_WITH_MESA_ALPHA=1.
  for (const device of ["powkiddy x55", "powkiddy x35h"]) {
    assert.doesNotMatch(
      defconfig(device),
      /^BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y$/m,
      `${device}: o PanVK depende do Mesa ALFA — no defconfig ele seria descartado`,
    );
    const frag = readFileSync(
      new URL(`../device/${device}/mesa-alpha.fragment`, import.meta.url),
      "utf8",
    );
    assert.match(
      frag,
      /^BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y$/m,
      `${device}: sem BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y no mesa-alpha.fragment`,
    );
  }
  const r35s = defconfig("r35s");
  assert.doesNotMatch(
    r35s,
    /^BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y$/m,
    "R35S é Mali-G31 (arch 6): o gate do v6 continua e as features são PAN_ARCH >= 7",
  );
  assert.doesNotMatch(
    r35s,
    /^\s*BR2_PACKAGE_VULKAN_(LOADER|HEADERS)\s*=\s*y/m,
    "R35S sem panvk não deve pagar o loader Vulkan",
  );
  assert.ok(
    !existsSync(new URL("../device/r35s/mesa-alpha.fragment", import.meta.url)),
    "R35S não pode ter mesa-alpha.fragment: o PanVK do fork não destrava a v6",
  );
});

test("o simbolo do PanVK e a receita do Mesa 26.3.3 estao no buildroot-external", () => {
  assert.match(CONFIG_IN, /config BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST/);
  assert.match(CONFIG_IN, /select BR2_PACKAGE_MESA3D_VULKAN_DRIVER/);
  assert.match(CONFIG_IN, /select BR2_PACKAGE_VULKAN_LOADER/);
  assert.match(EXTERNAL_MK, /MESA3D_VULKAN_DRIVERS-\$\(BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST\)\s*\+= panfrost/);
  assert.match(EXTERNAL_MK, /MESA3D_GALLIUM_DRIVERS-y\s*:=\s*\$\(patsubst swrast,softpipe/);
  assert.match(EXTERNAL_MK, /host-python-pyyaml/);
  assert.match(EXTERNAL_MK, /-Dpanfrost-rust=false/);
  assert.match(EXTERNAL_MK, /-Dmicrosoft-clc=disabled/);
  assert.match(EXTERNAL_MK, /-Dmesa-clc=system -Dprecomp-compiler=system/);
  assert.match(EXTERNAL_MK, /HOST_MESA3D_TOOLS_POST_EXTRACT_HOOKS/);
  assert.match(OVERRIDES_MK, /^override MESA3D_VERSION\s*=\s*26\.3\.3\s*$/m);

  const toolsMk = readFileSync(
    new URL("../buildroot-external/package/mesa3d-tools/mesa3d-tools.mk", import.meta.url),
    "utf8",
  );
  assert.match(toolsMk, /HOST_MESA3D_TOOLS_INSTALL_CMDS/);
  assert.match(toolsMk, /vtn_bindgen2/);
  assert.match(toolsMk, /panfrost_compile/);
  assert.match(toolsMk, /-Dllvm=disabled/);
  assert.match(toolsMk, /-Dgallium-drivers=panfrost/);
  assert.match(toolsMk, /host-libdrm-host/);

  // O Buildroot 2025.02 não tem host-libdrm: sem xf86drm.h o host-mesa3d-tools
  // morre em `fatal error: xf86drm.h: No such file or directory` (pan_kmod.c).
  const libdrmMk = readFileSync(
    new URL("../buildroot-external/package/libdrm-host/libdrm-host.mk", import.meta.url),
    "utf8",
  );
  assert.match(libdrmMk, /host-meson-package/);
  assert.match(libdrmMk, /HOST_LIBDRM_HOST_DL_SUBDIR\s*=\s*libdrm/);
  assert.match(libdrmMk, /-Dtests=false/);
  assert.ok(
    existsSync(new URL("../buildroot-external/package/libdrm-host/libdrm-host.hash", import.meta.url)),
    "falta o hash do libdrm-host",
  );

  // A ordem de build: as dependências acrescentadas no external.mk não entram
  // no FINAL_DEPENDENCIES (já expandido pela receita), então precisam do
  // pré-requisito explícito do stamp — senão o meson do mesa3d diz
  // "Program vtn_bindgen2 found: NO" e o build morre.
  assert.match(EXTERNAL_MK, /\$\(MESA3D_DIR\)\/\.stamp_configured:\s*\|\s*host-mesa3d-tools/);
  assert.match(EXTERNAL_MK, /\$\(MESA3D_DIR\)\/\.stamp_configured:\s*\|\s*host-python-pyyaml/);
  assert.match(EXTERNAL_MK, /override MESA3D_PKGDIR\s*=/);
  assert.match(EXTERNAL_MK, /MESA3D_CONF_OPTS\s*:=\s*\$\(filter-out/);
});

test("os patches do Mesa 26.3.3, o hash e os SPIR-V pre-compilados existem", () => {
  const patchDir = new URL("../buildroot-external/patches/mesa3d/26.3.3/", import.meta.url);
  for (const name of [
    "0001-panfrost-enable-gl33-on-bifrost-v7.patch",
    "0002-panfrost-cpu-timestamp-fallback.patch",
    "0003-panvk-enable-v7-features.patch",
    "0004-build-without-llvm-prebuilt-libpan.patch",
    "mesa3d.hash",
  ]) {
    assert.ok(existsSync(new URL(name, patchDir)), `falta ${name}`);
  }
  const hash = readFileSync(new URL("mesa3d.hash", patchDir), "utf8");
  assert.match(hash, /sha256\s+36d5dd6f96244ceb3ab27e93cd20da63c8c57800151d032955d4d7adc81df025\s+mesa-26\.3\.3\.tar\.xz/);

  // 0003: o gate só cai no v7; descriptor indexing/UAB e float16 na v7;
  // non-uniform array indexing continua fora (colapsa no lane 0 do quad).
  const p3 = readFileSync(new URL("0003-panvk-enable-v7-features.patch", patchDir), "utf8");
  assert.match(p3, /case 7:/);
  assert.match(p3, /PAN_ARCH >= 7/);
  assert.match(p3, /ArrayNonUniformIndexing/);

  const p4 = readFileSync(new URL("0004-build-without-llvm-prebuilt-libpan.patch", patchDir), "utf8");
  assert.match(p4, /prebuilt\/libpan_v/);
  assert.match(p4, /with_any_panfrost/);

  for (const ver of ["6", "7", "9", "10", "11", "12", "13", "14"]) {
    assert.ok(
      existsSync(new URL(`../buildroot-external/mesa3d/prebuilt/libpan_v${ver}.spv`, import.meta.url)),
      `falta o SPIR-V pré-compilado libpan_v${ver}.spv`,
    );
  }
});

test("o documento registra o historico do 24.0.9 (recusa do driver e override)", () => {
  assert.match(DOC, /PAN_I_WANT_A_BROKEN_VULKAN_DRIVER/);
  assert.match(DOC, /not a conformant/i);
  assert.match(DOC, /VK_ERROR_INCOMPATIBLE_DRIVER/);
  assert.match(DOC, /api 1\.0\.274|api=1\.0\.274|1\.0\.274/);
  assert.match(DOC, /Mali-G52 r1 \(Panfrost\)/);
  assert.match(DOC, /0 devices|devices: 0/i);
});

test("o documento registra o que funcionava e o que NAO funcionava no clear (24.0.9)", () => {
  assert.match(DOC, /vkCmdClearColorImage/);
  assert.match(DOC, /64,128,191,255/);
  assert.match(DOC, /loadOp = CLEAR/);
  assert.match(DOC, /0,0,0,0/);
  assert.match(DOC, /cmd_close_batch/);
});

test("o documento registra o limite do PPSSPP no KMSDRM", () => {
  assert.match(DOC, /DetermineVulkanWindowSystem/);
  assert.match(DOC, /X11, Wayland e Metal|X11.*Wayland.*Metal/);
  assert.match(DOC, /Unable to determine Vulkan window system/);
});

test("o documento registra a falta de simbolo no Buildroot 2025.02 e a solucao", () => {
  assert.match(DOC, /BR2_PACKAGE_MESA3D_VULKAN_DRIVER/);
  assert.match(DOC, /broadcom.*intel.*swrast.*virtio/is);
  assert.match(DOC, /BR2_PACKAGE_VULKAN_LOADER/);
  assert.match(DOC, /BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST/);
  assert.match(DOC, /host-mesa3d-tools/);
});

test("o documento traz os tamanhos do 24.0.9 e o que nao foi medido", () => {
  assert.match(DOC, /7 916 744/);
  assert.match(DOC, /661 064/);
  assert.match(DOC, /NÃO foi medido|não foi medido/);
  assert.match(DOC, /emulador ou jogo Vulkan de verdade/i);
});

test("o documento registra a medicao do Mesa 26.3.3 na v7 (features e limites)", () => {
  assert.match(DOC, /apiVersion 1\.3\.363/);
  assert.match(DOC, /160 extensões/);
  assert.match(DOC, /Mali-G52 r1 MC1/);
  assert.match(DOC, /descriptorBindingPartiallyBound/);
  assert.match(DOC, /UpdateAfterBind/);
  assert.match(DOC, /shaderFloat16/);
  assert.match(DOC, /samplerFilterMinmax/);
  assert.match(DOC, /transformFeedback/);
  assert.match(DOC, /customBorderColorWithoutFormat/);
  assert.match(DOC, /ArrayNonUniformIndexing/);
  assert.match(DOC, /JS_FAULT|DATA_INVALID_FAULT/);
  // O histórico precisa apontar para o Mesa 26.3.3 e para o fork.
  assert.match(DOC, /Mesa 26\.3\.3/);
  assert.match(DOC, /arch == 7/);
  assert.match(DOC, /R35S/);
});

test("Mesa 26.3.3 com Wayland exige wayland-protocols >= 1.49 (e a 1.49 entra pelo override)", () => {
  // Mesa 26.3.3, meson.build:2275:
  //   dependency('wayland-protocols', version : '>= 1.49')
  // O Buildroot 2025.02 traz a 1.39, e o `-Dplatforms=...,wayland` só entra
  // quando BR2_PACKAGE_WAYLAND=y — que o config/compat.fragment liga
  // (cage/Xwayland, GIOCHI_WITH_COMPAT=1). Medido no CI de 27/12/2026
  // (run 52042308040): o mesa3d morreu no configure nos dois handhelds com
  // "Found 1.39 but need: '>= 1.49'".
  const m = OVERRIDES_MK.match(/^override WAYLAND_PROTOCOLS_VERSION\s*=\s*(\d+)\.(\d+)/m);
  assert.ok(
    m,
    "config/package-overrides.mk sem `override WAYLAND_PROTOCOLS_VERSION`: a receita do Buildroot fixa 1.39 e o Mesa 26.3.3 com Wayland não configura",
  );
  const [maj, min] = [Number(m[1]), Number(m[2])];
  assert.ok(
    maj > 1 || (maj === 1 && min >= 49),
    `WAYLAND_PROTOCOLS_VERSION=${maj}.${min} < 1.49 (Mesa 26.3.3 exige >= 1.49)`,
  );

  // O hash da versão sobrescrita mora no BR2_GLOBAL_PATCH_DIR: a pasta do
  // pacote no Buildroot só tem a 1.39, e o check-hash recusa o tarball novo
  // com "No hash found for wayland-protocols-1.49.tar.xz" se esta linha (ou o
  // arquivo) sumir.
  const hashPath = new URL(
    "../buildroot-external/patches/wayland-protocols/wayland-protocols.hash",
    import.meta.url,
  );
  assert.ok(existsSync(hashPath), "falta buildroot-external/patches/wayland-protocols/wayland-protocols.hash");
  const hash = readFileSync(hashPath, "utf8");
  assert.match(
    hash,
    new RegExp(`^sha256\\s+[0-9a-f]{64}\\s+wayland-protocols-${maj}\\.${min}\\.tar\\.xz$`, "m"),
    `o hash não tem a linha sha256 de wayland-protocols-${maj}.${min}.tar.xz`,
  );

  // A invariante de classe: quem liga Wayland no compat é o compat.fragment.
  const compat = readFileSync(new URL("../config/compat.fragment", import.meta.url), "utf8");
  assert.match(compat, /^BR2_PACKAGE_WLROOTS_XWAYLAND=y$/m);
  assert.match(compat, /^BR2_PACKAGE_MESA3D_OPENGL_GLX=y$/m);
});

test("o probe cobre os tres modos e o --help funciona", () => {
  assert.match(PROBE_C, /--enum/);
  assert.match(PROBE_C, /--clear-img/);
  assert.match(PROBE_C, /vkCmdClearColorImage/);
  assert.match(PROBE_C, /vkCmdCopyImageToBuffer/);
  assert.match(PROBE_C, /vkQueueSubmit/);
  assert.match(PROBE_C, /VkFence/);

  const saida = execFileSync("bash", [PROBE_SH, "--help"], { encoding: "utf8", timeout: 15000 });
  assert.match(saida, /--run/);
  assert.match(saida, /vulkan-probe\.sh/);
});
