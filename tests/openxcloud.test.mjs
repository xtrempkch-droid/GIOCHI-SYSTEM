#!/usr/bin/env node
// O OpenXCloud (Xbox Cloud Gaming, `shyim/openxcloud`) é GPL-3.0-only e mora
// em `/user` — nunca na imagem (§15). Dois bugs do upstream foram medidos no
// host em 22/12/2026 e estão em `docs/avaliacao-openxcloud.md`:
//   - o present mode default `Immediate` derruba a janela (pânico do wgpu);
//   - o backend GL pede `downlevel_webgl2_defaults()` (storage textures e
//     compute = 0) e o renderer de vídeo é compute com storage texture.
// Este teste prende as duas coisas que decidem o lugar dele: nada de
// OpenXCloud em configuração de imagem, e o documento conserva os números
// medidos, o patch e o que NÃO foi medido.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const DOC = readFileSync(new URL("../docs/avaliacao-openxcloud.md", import.meta.url), "utf8");
// Mensagens de pânico longas quebram linha no markdown: compara com o espaço colapsado.
const FLAT = DOC.replace(/\s+/g, " ");
const GODOT = readFileSync(new URL("../config/godot.fragment", import.meta.url), "utf8");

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

test("nenhuma configuracao da imagem embarca o OpenXCloud (GPL-3.0)", () => {
  const ofensores = [];
  for (const sub of ["config", "device", "buildroot-external"]) {
    const root = fileURLToPath(new URL(`../${sub}/`, import.meta.url));
    for (const file of listFiles(root)) {
      const nome = file.split("/").pop();
      if (!/\.(fragment|mk|json|sh|conf)$/.test(file) && nome !== "defconfig") continue;
      const texto = readFileSync(file, "utf8");
      const rel = file.split("/GIOCHI-SYSTEM/").pop() || file;
      if (/BR2_PACKAGE_OPENXCLOUD/i.test(texto)) ofensores.push(`${rel}: BR2_PACKAGE_OPENXCLOUD`);
      if (/openxcloud/i.test(texto) && sub !== "device") ofensores.push(`${rel}: cita openxcloud`);
    }
  }
  assert.deepEqual(
    ofensores,
    [],
    "OpenXCloud é GPL-3.0-only — vai para /user como app de loja (docs/avaliacao-openxcloud.md):\n  " +
      ofensores.join("\n  "),
  );
});

test("o documento registra licenca, release so amd64 e os SONAMEs medidos", () => {
  assert.match(DOC, /GPL-3\.0-only/);
  assert.match(DOC, /OpenXCloud-linux-amd64\.deb/);
  assert.match(DOC, /55 729 814/);
  assert.match(DOC, /62 368 096/);
  assert.match(DOC, /libavcodec\.so\.60/);
  assert.match(DOC, /libavutil\.so\.58/);
  assert.match(DOC, /libswscale\.so\.7/);
  assert.match(DOC, /libudev\.so\.1/);
  assert.match(DOC, /sem aarch64|só \*\*amd64\*\*|só\*\* amd64/i);
});

test("o documento registra os dois bugs medidos e o patch de uma linha", () => {
  assert.match(FLAT, /present mode Immediate is not in the list of supported present modes/);
  assert.match(DOC, /--present fifo/);
  assert.match(DOC, /render\/presentMode/);
  assert.match(FLAT, /Too many bindings of type StorageTextures in Stage ShaderStages\(COMPUTE\), limit is 0, count was 1/);
  assert.match(DOC, /downlevel_webgl2_defaults/);
  assert.match(DOC, /^-\s+wgpu::Limits::downlevel_webgl2_defaults\(\)$/m);
  assert.match(DOC, /^\+\s+wgpu::Limits::downlevel_defaults\(\)$/m);
  assert.match(DOC, /smoke: 0 failure\(s\)/);
  assert.match(DOC, /video\.nv12_to_rgba/);
});

test("o documento nao repete a promessa de rkmpp: o app so tem software e VAAPI", () => {
  assert.match(DOC, /não tem.*rkmpp|não tem\*\* esse caminho/);
  assert.match(DOC, /libva-v4l2-request/);
  assert.match(DOC, /Hwaccel::Vaapi/);
  assert.match(DOC, /OPENXCLOUD_SOFTWARE_VIDEO|Hwaccel::None/);
});

test("o documento aponta o cage/eudev que a imagem de fato tem (config/godot.fragment)", () => {
  assert.match(DOC, /GIOCHI_WITH_GODOT/);
  assert.match(DOC, /config\/godot\.fragment/);
  assert.match(GODOT, /^BR2_PACKAGE_CAGE=y$/m);
  assert.match(GODOT, /^BR2_PACKAGE_WAYLAND=y$/m);
  assert.match(GODOT, /^BR2_ROOTFS_DEVICE_CREATION_DYNAMIC_EUDEV=y$/m);
});

test("o documento registra o keyring sem D-Bus e a saida, e o swapAB do controle", () => {
  assert.match(DOC, /OPENXCLOUD_MEMORY_TOKENS=1/);
  assert.match(DOC, /swapAB/);
  assert.match(DOC, /device code/i);
});

test("o documento marca o que NAO foi medido (sem execucao do app no X55, sem build aarch64)", () => {
  assert.match(DOC, /## 8\. O que NÃO foi medido/);
  assert.match(DOC, /Nada do app rodando no X55/);
  assert.match(DOC, /Build aarch64.*não foi feito/i);
});

test("o documento registra os limites do GLES 3.1 do panfrost medidos no X55", () => {
  // Medido em 22/12/2026 com probe EGL+GLES no X55 (Mesa 24.0.9, Mali-G52):
  // os valores que o wgpu-hal 30 le para montar adapter.limits[] e validar
  // o required_limits de downlevel_defaults().
  assert.match(DOC, /### 2\.3 A pergunta que decidia/);
  assert.match(DOC, /GL_MAX_FRAGMENT_SHADER_STORAGE_BLOCKS/);
  assert.match(DOC, /GL_MAX_FRAGMENT_IMAGE_UNIFORMS/);
  assert.match(DOC, /GL_MAX_COMPUTE_WORK_GROUP_INVOCATIONS/);
  assert.match(DOC, /GL_MAX_COMPUTE_SHARED_MEMORY_SIZE/);
  assert.match(DOC, /256 × 256 × 256/);
  assert.match(DOC, /65 535/);
  assert.match(DOC, /32 768/);
  assert.match(DOC, /atendem `downlevel_defaults\(\)` com folga/);
  assert.match(DOC, /rodou no host \*\*em OpenGL 4\.6\*\*, não em GLES/);
});
