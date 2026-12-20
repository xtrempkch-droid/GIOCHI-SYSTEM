#!/usr/bin/env node
// O panvk do Mesa 24.0.9 não é conformante e **não** entra na imagem.
//
// Medido no X55 em 21/12/2026 (ver `docs/avaliacao-panvk.md`): sem
// `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1` o driver responde
// VK_ERROR_INCOMPATIBLE_DRIVER e o enumerador vê zero devices; com a variável
// ele mesmo imprime "not a conformant Vulkan implementation, testing use only".
// Além disso o PPSSPP 2.0.1 não tem WSI Vulkan no KMSDRM, e o Buildroot 2025.02
// não oferece símbolo de Kconfig para o panvk.
//
// Este teste existe para que habilitar o panvk seja uma decisão explícita
// (rever o doc e este teste), não uma linha de fragmento que ninguém viu.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const DOC = readFileSync(new URL("../docs/avaliacao-panvk.md", import.meta.url), "utf8");
const PROBE_C = readFileSync(new URL("../scripts/vulkan-probe.c", import.meta.url), "utf8");
const PROBE_SH = fileURLToPath(new URL("../scripts/vulkan-probe.sh", import.meta.url));

function listFiles(dir) {
  const out = [];
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = `${path}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out;
}

function arquivosDeImagem() {
  const out = [];
  for (const sub of ["config", "device", "buildroot-external"]) {
    const root = fileURLToPath(new URL(`../${sub}/`, import.meta.url));
    for (const file of listFiles(root)) {
      const nome = file.split("/").pop();
      if (/\.(fragment|mk|json|sh|conf)$/.test(file) || nome === "defconfig") out.push(file);
    }
  }
  for (const file of listFiles(fileURLToPath(new URL("../scripts/", import.meta.url)))) {
    if (!file.endsWith(".sh")) continue;
    // O próprio probe cita os passos que constroem o panvk no work — ele não
    // faz parte da imagem.
    if (file.endsWith("/vulkan-probe.sh")) continue;
    out.push(file);
  }
  return out;
}

test("nenhuma configuracao da imagem liga o panvk (nem o loader vulkan)", () => {
  const ofensores = [];
  for (const file of arquivosDeImagem()) {
    const texto = readFileSync(file, "utf8");
    const rel = file.split("/GIOCHI-SYSTEM/").pop() || file;
    if (/^\s*BR2_PACKAGE_VULKAN_(LOADER|HEADERS|TOOLS)\s*=\s*y/m.test(texto)) {
      ofensores.push(`${rel}: liga pacote vulkan (BR2_PACKAGE_VULKAN_*)`);
    }
    if (/vulkan-drivers\s*=\s*[^\n]*panfrost/i.test(texto)) {
      ofensores.push(`${rel}: pede vulkan-drivers=panfrost`);
    }
    if (/\blibvulkan_panfrost\b|\bpanfrost_icd\b/.test(texto)) {
      ofensores.push(`${rel}: cita o ICD panvk`);
    }
  }
  assert.deepEqual(
    ofensores,
    [],
    "o panvk não entra na imagem (docs/avaliacao-panvk.md):\n  " + ofensores.join("\n  "),
  );
});

test("o documento registra a recusa do driver e o override", () => {
  assert.match(DOC, /PAN_I_WANT_A_BROKEN_VULKAN_DRIVER/);
  assert.match(DOC, /not a conformant/i);
  assert.match(DOC, /VK_ERROR_INCOMPATIBLE_DRIVER/);
  assert.match(DOC, /api 1\.0\.274|api=1\.0\.274|1\.0\.274/);
  assert.match(DOC, /Mali-G52 r1 \(Panfrost\)/);
  assert.match(DOC, /0 devices|devices: 0/i);
});

test("o documento registra o que funciona e o que NAO funciona no clear", () => {
  // A separação é o ponto: a GPU executa (clear-img PASS) e o render pass sem
  // draw não gera job (FAIL). Sem as duas metades o doc vira panfleto.
  assert.match(DOC, /vkCmdClearColorImage/);
  assert.match(DOC, /64,128,191,255/);
  assert.match(DOC, /loadOp = CLEAR/);
  assert.match(DOC, /0,0,0,0/);
  assert.match(DOC, /cmd_close_batch/);
});

test("o documento registra o limite do PPSSPP no KMSDRM", () => {
  // Era o motivo prático da pergunta: habilitar panvk não ajuda o PPSSPP se
  // ele não tem caminho Vulkan ate' o KMS.
  assert.match(DOC, /DetermineVulkanWindowSystem/);
  assert.match(DOC, /X11, Wayland e Metal|X11.*Wayland.*Metal/);
  assert.match(DOC, /Unable to determine Vulkan window system/);
});

test("o documento registra que o Buildroot 2025.02 nao tem simbolo para o panvk", () => {
  assert.match(DOC, /BR2_PACKAGE_MESA3D_VULKAN_DRIVER/);
  assert.match(DOC, /broadcom.*intel.*swrast.*virtio/is);
  assert.match(DOC, /BR2_PACKAGE_VULKAN_LOADER/);
});

test("o documento traz os tamanhos e o que nao foi medido", () => {
  assert.match(DOC, /7 916 744/);
  assert.match(DOC, /661 064/);
  assert.match(DOC, /NÃO foi medido|não foi medido/);
  assert.match(DOC, /app Vulkan de verdade/i);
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
