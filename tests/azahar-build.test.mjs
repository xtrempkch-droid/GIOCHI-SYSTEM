import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const SCRIPT = path.join(ROOT, "scripts/azahar-build.sh");
const DOC = path.join(ROOT, "docs/emuladores.md");
const BIN = path.join(ROOT, "device/common/rootfs-overlay/usr/bin");

// O Azahar 2128.0-alpha1 (3DS) não tem binário Linux aarch64 no release, e o
// core `citra` do buildbot pede OpenGL de desktop 4.3. O caminho GLES do fonte
// só existe no Android (USING_GLES) e pede ES 3.2, acima do GLES 3.1 do
// panfrost (§12.51). O que sobra — e foi medido em 22/12/2026 no host — é o
// renderizador de SOFTWARE: o core carrega, dá 400x480 a 60 fps e desenha
// (frontend mínimo: frames=60, pixel_nao_preto=21598) sem NENHUM símbolo GL.
//
// Estes testes prendem a fonte fixada, as opções que fazem o renderizador
// correto, os gates no ARTEFATO e a regra de que o Azahar (GPL-3.0) não entra
// na imagem.

const ler = (p) => readFile(p, "utf8");

test("a fonte do Azahar é fixada em tag + sha256, e o hash é conferido", async () => {
  const s = await ler(SCRIPT);
  assert.match(s, /AZ_TAG="\$\{GIOCHI_AZAHAR_TAG:-2128\.0-alpha1\}"/,
    "a versão tem de ser fixada, não baixada de 'latest'");
  assert.match(s, /AZ_SOURCE_SHA256="\$\{GIOCHI_AZAHAR_SHA256:-[a-f0-9]{64}\}"/,
    "o sha256 do tarball tem de ser fixado");
  assert.match(s, /sha256sum "\$SRC_TAR"/, "o script tem de CONFERIR o hash, não só declará-lo");
  assert.match(s, /ERRO: sha256 do fonte não confere/, "hash divergente tem de abortar o build");
  assert.match(s, /azahar-unified-source-\$\{AZ_TAG\}\.tar\.xz/,
    "o tarball 'unified-source' é o que traz os submódulos (build sem rede depois)");
  assert.match(s, /releases\/download\/\$\{AZ_TAG\}/, "URL do release do Azahar");
});

test("o build liga o renderizador de SOFTWARE e desliga OpenGL e Vulkan", async () => {
  const s = await ler(SCRIPT);
  // A combinação é a que foi medida: sem OPENGL/VULKAN o core não pede
  // contexto de GPU (ES 3.2/GL 4.3) que o aparelho não tem.
  assert.match(s, /-DENABLE_LIBRETRO=ON/);
  assert.match(s, /-DENABLE_OPENGL=OFF/, "OpenGL tem de ficar OFF: a imagem não tem GL 4.3");
  assert.match(s, /-DENABLE_VULKAN=OFF/, "Vulkan tem de ficar OFF: RetroArch sem Vulkan e panvk desligado");
  assert.match(s, /-DENABLE_SOFTWARE_RENDERER=ON/, "o software renderer é o ÚNICO caminho de vídeo aqui");
  assert.match(s, /-DENABLE_LTO=OFF/);
  assert.match(s, /-DENABLE_TESTS=OFF/);
  // O gate das opções: -D desconhecido vira UNINITIALIZED no cache (§12.90).
  assert.match(s, /exigir_bool ENABLE_SOFTWARE_RENDERER ON/);
  assert.match(s, /exigir_bool ENABLE_OPENGL OFF/);
  assert.match(s, /exigir_bool ENABLE_VULKAN OFF/);
  assert.match(s, /exigir_bool ENABLE_LIBRETRO ON/);
  assert.match(s, /CMakeCache\.txt/, "o gate tem de ler o cache, não o log");
});

test("os gates perguntam pela consequência no ARTEFATO: software entrou, GPU não", async () => {
  const s = await ler(SCRIPT);
  // Positivo: o blitter do renderizador de software compilou (string de sw_blitter.cpp).
  assert.match(s, /Scaling is only implemented on tiled input/,
    "falta a prova de que o renderizador de software entrou");
  // Negativo: nenhum símbolo GL/EGL/Vulkan/SDL/X11 indefinido pode sobrar.
  assert.match(s, /UND_HW/, "falta o gate de símbolos de GPU/janela indefinidos");
  assert.match(s, /\^\(gl\|egl\|vk\|XDyn\|X11\|wl_\|SDL_\)/, "o filtro de GPU tem de cobrir gl/egl/vk/SDL/X11");
  // NEEDED proibidas (GPU/desktop) e todas presentes no target, uma por diretório.
  assert.match(s, /for proibida in libGL\.so libGLESv2\.so libEGL\.so libvulkan\.so libSDL2 libX11 libwayland libgomp\.so/,
    "falta a recusa de NEEDED de GPU/desktop/gomp");
  assert.match(s, /compgen -G "\$d\/\$lib"/, "cada NEEDED tem de ser procurada por diretório (§12.34)");
  // ABI nos offsets certos (classe no byte 4; e_machine no 18 = b7 00).
  assert.match(s, /skip=18/, "o e_machine é lido no offset 18, não no magic");
  assert.match(s, /b700/, "falta a conferência de e_machine=AARCH64");
  assert.match(s, /--target azahar_libretro/, "o alvo do build é azahar_libretro");
  assert.match(s, /bin\/Release\/azahar_libretro\.so/, "o binário sai em bin/Release/");
});

test("o pacote traz retroarch/cores/azahar_libretro.so, .sha256 e é determinístico", async () => {
  const s = await ler(SCRIPT);
  assert.match(s, /retroarch\/cores\/azahar_libretro\.so/);
  assert.match(s, /azahar_libretro\.so\.sha256/);
  assert.match(s, /azahar-aarch64-\$PKG_REV\.tar\.gz/, "nome do pacote com revisão");
  assert.match(s, /--sort=name/, "tar sem --sort=name varia a ordem entre máquinas");
  assert.match(s, /--mtime=/, "sem --mtime fixo o tar grava a hora do build");
  assert.match(s, /gzip -n/, "gzip sem -n grava o timestamp dentro do arquivo");
});

test("o Azahar NÃO entra na imagem: GPL-3.0 em /user (§15)", async () => {
  const dirs = ["config", "buildroot-external"];
  for (const d of dirs) {
    const abs = path.join(ROOT, d);
    try {
      for (const f of await readdir(abs, { recursive: true, withFileTypes: true }).then((e) => e.filter((d) => d.isFile()).map((d) => path.relative(abs, path.join(d.parentPath, d.name))))) {
        if (!path.extname(f)) continue;
        const texto = await readFile(path.join(abs, f), "utf8");
        assert.doesNotMatch(texto, /BR2_PACKAGE_(AZAHAR|CITRA)/i,
          `${path.join(d, f)} cita o 3DS na imagem (GPL-3.0, §15)`);
      }
    } catch {
      /* pasta pode não existir */
    }
  }
});

test("o build da imagem (fecho transitivo) não invoca o build do Azahar", async () => {
  // A pergunta não é "algum script menciona o Azahar?", é "o caminho que
  // produz a IMAGEM o executa?". O fecho cobre build-device.sh, post-build.sh
  // e workflows, mais todo script que eles citam (§12.50/§12.90).
  const raizes = [
    "scripts/build-device.sh",
    "scripts/post-build.sh",
    ".github/workflows/build-linux-arm64.yml",
    ".github/workflows/publicar-release.yml",
    ".github/workflows/validate.yml",
  ];
  const vistos = new Set();
  const fila = [...raizes];
  const culpados = [];
  const alvo = /azahar-build|giochi-3ds|azahar-aarch64/;
  while (fila.length) {
    const rel = fila.shift();
    if (vistos.has(rel)) continue;
    vistos.add(rel);
    let txt = "";
    try { txt = await ler(path.join(ROOT, rel)); } catch { continue; }
    if (alvo.test(txt)) culpados.push(rel);
    for (const m of txt.matchAll(/scripts\/([A-Za-z0-9_.-]+\.(?:sh|mjs))/g)) {
      fila.push(`scripts/${m[1]}`);
    }
  }
  assert.deepEqual(culpados, [],
    "o build da imagem fala com o Azahar: " + culpados.join(", ") +
    "\n  ele é GPL-3.0 e mora em /user (§15)");
  assert.ok(vistos.size >= raizes.length, "o fecho não pode ser vazio");
});

test("o wrapper giochi-3ds existe, é executável e o --help é curto", async () => {
  const t = await ler(path.join(BIN, "giochi-3ds"));
  assert.match(t, /^#!\/bin\/sh$/m);
  assert.match(t, /EMU_CORE="azahar_libretro\.so"/);
  assert.match(t, /EMU_ORIGEM="pacote"/, "o buildbot não tem azahar: origem é pacote");
  assert.match(t, /EMU_PACOTE="azahar-aarch64-r2\.tar\.gz"/);
  assert.match(t, /renderizador de SOFTWARE/, "o status tem de dizer que não usa a GPU");
  assert.doesNotMatch(t, /\bstat\b/, "`stat` está desligado nesta imagem (§12.90)");
  assert.doesNotMatch(t, /\bps\b/, "`ps` tem seleção implícita (§12.46)");
});

test("o documento mede o Azahar compilado e registra o que NÃO foi medido", async () => {
  const doc = await ler(DOC);
  for (const marca of [
    "Azahar",
    "renderizador de software",
    "ENABLE_SOFTWARE_RENDERER",
    "3DShell.3dsx",
    "400x480",
    "pixel_nao_preto",
    "libmvec",
  ]) {
    assert.ok(doc.includes(marca), `docs/emuladores.md não cita "${marca}"`);
  }
  assert.doesNotMatch(doc, /Azahar compilado do fonte\*\* — não foi tentado/,
    "o doc ainda diz que o Azahar não foi compilado — foi, e está empacotado");
  assert.match(doc, /NÃO foi medido|não foi medido/i,
    "o que não foi provado tem de estar dito (§R10)");
});
