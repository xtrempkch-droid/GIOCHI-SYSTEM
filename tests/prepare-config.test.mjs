import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { ROOT } from "../scripts/lib/devices.mjs";

const run = promisify(execFile);

// Estes testes cobrem falhas medidas em build real do Powkiddy X55, todas na
// mesma classe: o Buildroot separa listas por ESPAÇO e o build morre com uma
// mensagem que não cita espaço nem aparelho.

async function prepareConfig(extraArgs, initialConfig = "BR2_CCACHE=y\n") {
  const work = await mkdtemp(path.join(tmpdir(), "giochi-prepare-"));
  const config = path.join(work, ".config");
  await writeFile(config, initialConfig, "utf8");
  const args = [
    path.join(ROOT, "scripts/prepare-config.mjs"),
    "--config",
    config,
    "--hostname",
    "test-host",
    "--issue",
    "issue de teste",
    "--root-password",
    "giochi-dev",
    "--dl-dir",
    path.join(work, "dl"),
    ...extraArgs,
  ];
  try {
    const { stdout } = await run(process.execPath, args);
    return { ok: true, config, stdout };
  } catch (error) {
    return { ok: false, stderr: `${error.stderr ?? ""}${error.message ?? ""}` };
  }
}

test("fragmento de kernel com espaço no caminho é recusado com mensagem útil", async () => {
  const fragment = path.join(ROOT, "device/powkiddy x55/linux.fragment");
  const result = await prepareConfig(["--kernel-fragment", fragment]);
  assert.equal(result.ok, false);
  assert.match(result.stderr, /espaço/i);
  assert.match(result.stderr, /Buildroot separa/i);
});

test("fragmento de busybox com espaço no caminho é recusado", async () => {
  const fragment = path.join(ROOT, "device/powkiddy x55/busybox.fragment");
  const result = await prepareConfig(["--busybox-fragment", fragment]);
  assert.equal(result.ok, false);
  assert.match(result.stderr, /busybox/i);
});

test("overlay com espaço no caminho é recusado", async () => {
  const result = await prepareConfig([
    "--overlay",
    path.join(ROOT, "device/powkiddy x55/rootfs-overlay"),
  ]);
  assert.equal(result.ok, false);
  assert.match(result.stderr, /Overlay/i);
});

test("fragmento de busybox em caminho sem espaço entra na configuração", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "giochi-bb-"));
  const staged = path.join(work, "busybox.fragment");
  await writeFile(staged, "# CONFIG_TC is not set\n", "utf8");
  const result = await prepareConfig(["--busybox-fragment", staged]);
  assert.equal(result.ok, true, result.stderr);
  const text = await readFile(result.config, "utf8");
  assert.match(text, /^BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES=".*busybox\.fragment"$/m);
});

test("override de pacote entra em BR2_PACKAGE_OVERRIDE_FILE", async () => {
  const override = path.join(ROOT, "config/package-overrides.mk");
  const result = await prepareConfig(["--package-override", override]);
  assert.equal(result.ok, true, result.stderr);
  const text = await readFile(result.config, "utf8");
  assert.match(text, /^BR2_PACKAGE_OVERRIDE_FILE=".*package-overrides\.mk"$/m);
});

test("patch de kernel em caminho sem espaço entra em BR2_LINUX_KERNEL_PATCH", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "giochi-kp-"));
  const staged = path.join(work, "0001-teste.patch");
  await writeFile(staged, "--- a/x\n+++ b/x\n", "utf8");
  const result = await prepareConfig(["--kernel-patch", staged]);
  assert.equal(result.ok, true, result.stderr);
  const text = await readFile(result.config, "utf8");
  assert.match(text, /^BR2_LINUX_KERNEL_PATCH=".*0001-teste\.patch"$/m);
});

test("patch de kernel com espaço no caminho é recusado", async () => {
  const result = await prepareConfig([
    "--kernel-patch",
    path.join(ROOT, "device/powkiddy x55/patches/0001-giochi-system-x55-dts.patch"),
  ]);
  assert.equal(result.ok, false);
  assert.match(result.stderr, /Patch de kernel/i);
});

test("o patch real do X55 existe e contém as quatro correções de DTS", async () => {
  const patch = await readFile(
    path.join(ROOT, "device/powkiddy x55/patches/0001-giochi-system-x55-dts.patch"),
    "utf8",
  );
  for (const marker of ["no-sd;", "sd-uhs-sdr50;", 'dma-names = "tx", "rx";', "&rng {"]) {
    assert.ok(patch.includes(marker), `patch sem ${marker}`);
  }
});

// ---------------------------------------------------------------------------
// Listas que o DEFCONFIG já declara: acrescenta, nunca substitui.
//
// Medido em 2025.02: 190 dos ~200 `configs/*_defconfig` do Buildroot declaram
// `BR2_GLOBAL_PATCH_DIR`; 125 declaram `BR2_ROOTFS_POST_BUILD_SCRIPT`; 64
// `BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES`; 47 `BR2_ROOTFS_OVERLAY`; 9
// `BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES`.
//
// O caso que doeu foi o qemu: `qemu_aarch64_virt_defconfig` traz
// `BR2_GLOBAL_PATCH_DIR="board/qemu/patches"`, e é LÁ que mora o hash do
// `linux-6.12.9.tar.xz` (o `linux/linux.hash` da árvore só tem o 6.12.19).
// Sobrescrever a lista apagou o hash e o build morreu em
// `ERROR: No hash found for linux-6.12.9.tar.xz` — com o x55 verde na mesma
// matriz, porque ele não declara a variável.
const LISTAS_DO_DEFCONFIG = [
  "BR2_ROOTFS_OVERLAY",
  "BR2_GLOBAL_PATCH_DIR",
  "BR2_ROOTFS_POST_BUILD_SCRIPT",
  "BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES",
  "BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES",
  "BR2_LINUX_KERNEL_PATCH",
];

test("toda lista que o defconfig declara é acrescentada, nunca substituída", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "giochi-listas-"));
  const overlay = path.join(work, "overlay");
  const patches = path.join(work, "patches");
  await mkdir(overlay, { recursive: true });
  await mkdir(patches, { recursive: true });
  const arquivos = {};
  for (const [nome, chave] of [
    ["post-build.sh", "BR2_ROOTFS_POST_BUILD_SCRIPT"],
    ["linux.fragment", "BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES"],
    ["busybox.fragment", "BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES"],
    ["0001-nosso.patch", "BR2_LINUX_KERNEL_PATCH"],
  ]) {
    arquivos[chave] = path.join(work, nome);
    await writeFile(arquivos[chave], "# nosso\n", "utf8");
  }

  // O que o defconfig da placa declarava — tem de sobreviver a cada uma.
  const DO_DEFCONFIG = {
    BR2_ROOTFS_OVERLAY: "board/placa/rootfs-overlay",
    BR2_GLOBAL_PATCH_DIR: "board/placa/patches",
    BR2_ROOTFS_POST_BUILD_SCRIPT: "board/placa/post-build.sh",
    BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES: "board/placa/linux.fragment",
    BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES: "board/placa/busybox.fragment",
    BR2_LINUX_KERNEL_PATCH: "board/placa/0001-placa.patch",
  };
  const inicial = Object.entries(DO_DEFCONFIG)
    .map(([chave, valor]) => `${chave}="${valor}"`)
    .join("\n");

  const result = await prepareConfig(
    [
      "--overlay", overlay,
      "--global-patch-dir", patches,
      "--post-build", arquivos.BR2_ROOTFS_POST_BUILD_SCRIPT,
      "--kernel-fragment", arquivos.BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES,
      "--busybox-fragment", arquivos.BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES,
      "--kernel-patch", arquivos.BR2_LINUX_KERNEL_PATCH,
    ],
    `${inicial}\n`,
  );
  assert.equal(result.ok, true, result.stderr);
  const texto = await readFile(result.config, "utf8");

  for (const chave of LISTAS_DO_DEFCONFIG) {
    const linha = texto.split("\n").find((l) => l.startsWith(`${chave}=`));
    assert.ok(linha, `${chave} sumiu do .config`);
    assert.ok(
      linha.includes(DO_DEFCONFIG[chave]),
      `${chave} perdeu o valor do defconfig (${DO_DEFCONFIG[chave]}): ${linha}\n` +
        "Sobrescrever a lista faz o build ficar verde sem o que a placa declarou " +
        "— no qemu isso significa perder o hash do kernel e morrer em " +
        "'No hash found for linux-6.12.9.tar.xz'.",
    );
  }
});

test("nenhuma variável de lista do Buildroot é inicializada do zero no script", async () => {
  // Invariante estática da classe acima: quem escreve uma lista tem de partir
  // do valor atual. Uma inicialização `= []` é o defeito em uma linha, e não
  // aparece em nenhum teste que só olhe o resultado de um `.config` vazio.
  const fonte = await readFile(path.join(ROOT, "scripts/prepare-config.mjs"), "utf8");
  for (const chave of LISTAS_DO_DEFCONFIG) {
    assert.ok(
      fonte.includes(`currentList(lines, "${chave}")`),
      `${chave} não parte de currentList() — a lista do defconfig seria ` +
        "substituída em silêncio (ver o caso do hash do kernel do qemu)",
    );
  }
});
