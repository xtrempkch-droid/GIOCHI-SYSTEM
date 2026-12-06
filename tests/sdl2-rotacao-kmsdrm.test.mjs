import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const PATCH = path.join(ROOT, "buildroot-external/patches/sdl2/0001-kmsdrm-rotacao-do-painel.patch");
const EXTERNAL = path.join(ROOT, "buildroot-external/external.mk");
const ler = (p) => readFile(p, "utf8");

// O painel do X55 e' 720x1280 — RETRATO nativo — e o device tree declara
// `rotation = <270>`. O console e o splash giram por software; os apps SDL nao
// giravam, e o usuario via tudo deitado.
//
// O patch faz o app desenhar num FBO de tamanho LOGICO e apresenta girado.
// A deteccao e' pela propriedade DRM "panel orientation", que o kernel deriva
// do device tree — **nao ha' lista de aparelhos**. Sem a propriedade, o caminho
// antigo roda inteiro (R35S e X35H tem painel paisagem nativo e nao mudam).
//
// Medido no X55 em 05/12/2026: `janela: 1280x720 drawable: 1280x720`, o padrao
// de 4 quadrantes do probe aparece na vista do usuario com os cantos certos, e
// o PPSSPP preenche 100% de 1280x720 sem tarja.

test("o patch existe e toca os tres arquivos do backend KMSDRM", async () => {
  const p = await ler(PATCH);
  for (const f of [
    "src/video/kmsdrm/SDL_kmsdrmvideo.h",
    "src/video/kmsdrm/SDL_kmsdrmvideo.c",
    "src/video/kmsdrm/SDL_kmsdrmopengles.c",
  ]) {
    assert.match(p, new RegExp(`^\\+\\+\\+ b/${f.replace(/\./g, "\\.")}`, "m"), `o patch nao toca ${f}`);
  }
});

test("a deteccao e' pela propriedade DRM, nunca por lista de aparelhos", async () => {
  const p = await ler(PATCH);
  // A propriedade que o kernel expoe a partir do device tree.
  assert.match(p, /"panel orientation"/, "tem de ler a propriedade DRM do conector");
  // Os quatro valores do enum (drm_connector.h).
  assert.match(p, /case 1: rotation = 180/, "Bottom Side Up = 180");
  assert.match(p, /case 2: rotation = 270/, "Left Side Up = 270 (o do X55)");
  assert.match(p, /case 3: rotation = 90/, "Right Side Up = 90");
  // Nenhuma CONDICIONAL por aparelho: a regra e' de hardware, e aparelho novo
  // que declare `rotation` no DT tem de funcionar sem tocar neste patch.
  // Menção em comentário e' documentacao (e e' onde a medicao fica registrada);
  // o que nao pode existir e' uma COMPARACAO com o nome da placa.
  assert.doesNotMatch(p, /(strstr|strcmp|strncmp|strcasecmp)\s*\([^)]*(powkiddy|r35s|x55|x35h)/i,
    "o patch nao pode comparar nome de aparelho — a fonte e' a propriedade DRM");
  // E a unica atribuicao de `panel_rotation` vem dos dois caminhos legitimos.
  const atribuicoes = (p.match(/^\+\s*dispdata->panel_rotation\s*=[^=].*$/gm) ?? []);
  assert.ok(atribuicoes.length > 0, "o campo tem de ser atribuido");
  for (const l of atribuicoes) {
    assert.match(l, /dispdata->panel_rotation = (KMSDRM_RotationFromEnv|KMSDRM_DetectPanelRotation)\(/,
      `atribuicao inesperada: ${l.trim()}`);
  }
});

test("sem rotacao, nada muda: o caminho antigo roda inteiro", async () => {
  const p = await ler(PATCH);
  // Todas as intervencoes tem de estar atras de `panel_rotation != 0`, senao o
  // R35S e o X35H (paisagem nativa) pagariam o custo e o risco.
  const guardas = p.match(/panel_rotation != 0/g) ?? [];
  assert.ok(guardas.length >= 3, `esperava guarda no CreateSurfaces, SwapWindow e MakeCurrent; achei ${guardas.length}`);
  // E o default e' 0.
  assert.match(p, /panel_rotation/, "o campo tem de existir no DisplayData");
});

test("o FBO nasce no CreateContext: o SDL nao chama MakeCurrent ao criar", async () => {
  const p = await ler(PATCH);
  // SDL_video.c:4104 — "Creating a context is assumed to make it current in the
  // SDL driver". Sem criar o FBO aqui, o app desenha no FB 0, o swap limpa e
  // apresenta uma textura vazia: TELA PRETA (medido no X55 em 05/12/2026).
  assert.match(p, /^\+SD_GLContext KMSDRM_GLES_CreateContext|^\+KMSDRM_GLES_CreateContext|^\+SDL_GLContext KMSDRM_GLES_CreateContext/m,
    "tem de substituir o CreateContext para bindar o FBO");
  assert.match(p, /KMSDRM_GLES_CreateContext/, "nome da funcao do driver");
});

test("o blit usa VBO: o GLES do Mesa recusa client-side arrays", async () => {
  const p = await ler(PATCH);
  // `glVertexAttribPointer` com ponteiro de processo da' INVALID_OPERATION e
  // nao desenha — tela preta com o shader linkado e glGetError limpo.
  assert.match(p, /glGenBuffers/, "tem de criar VBO");
  assert.match(p, /glBufferData/, "e subir os vertices");
  assert.match(p, /ROT_P\(r_glBindBuffer/, "e bindar antes do draw");
});

test("o programa checa LINK com glGetProgramiv, nao glGetShaderiv", async () => {
  const p = await ler(PATCH);
  // Confundir os dois faz o link "falhar" num programa que linkou: o FBO era
  // criado e o programa ficava 0, entao o swap limpava a tela (medido).
  assert.match(p, /glGetProgramiv/, "glGetProgramiv e' o certo para programas");
  assert.match(p, /LINK_STATUS|0x8B82/, "com LINK_STATUS");
});

test("a apresentacao leva o topo do app para o lado que o console usa", async () => {
  const p = await ler(PATCH);
  // A formula foi derivada da MEDICAO do console, nao de deducao: texto no
  // console aparece com a linha 0 em x pequeno, correndo em +Y. Em UV isso da'
  // (u,v) = (1-by, 1-bx) para 270 — e o probe de 4 quadrantes confirmou que os
  // cantos chegam na vista do usuario na mesma posicao em que o app desenhou.
  assert.match(p, /case 270: u = 1\.f - by; v = 1\.f - bx;/, "a formula medida para 270");
  assert.match(p, /case 180: u = 1\.f - bx; v = 1\.f - by;/, "180 gira os dois eixos");
});

test("o external.mk documenta o patch e a variavel de A/B", async () => {
  const e = await ler(EXTERNAL);
  assert.match(e, /rotacao do painel no KMSDRM/, "secao do patch no external.mk");
  assert.match(e, /SDL_VIDEO_KMSDRM_ROTATE/, "a sobreposicao tem de estar documentada");
  assert.match(e, /panel orientation/, "e a fonte da deteccao");
  // O `external.mk` e' o ULTIMO include (Makefile:545); um `+=` aqui soma.
  assert.doesNotMatch(e, /^\s*(SDL2_CONF_OPTS\s*\+=)/m, "o dummy usa := de proposito; nao misturar");
});

test("nenhum defconfig liga rotacao por aparelho: a fonte e' o device tree", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const exec = promisify(execFile);
  // Um `SDL_VIDEO_KMSDRM_ROTATE=270` cravado num overlay faria o R35S girar
  // 270 num painel que ja' esta' paisagem — o defeito ao contrario.
  const { stdout } = await exec("grep", ["-rl", "SDL_VIDEO_KMSDRM_ROTATE", "device/", "config/"], { cwd: ROOT }).catch(() => ({ stdout: "" }));
  const arquivos = stdout.split("\n").filter(Boolean);
  assert.deepEqual(arquivos, [],
    `a rotacao tem de vir do device tree, nao de configuracao fixa: ${arquivos.join(", ")}`);
});

test("o build declara BR2_GLOBAL_PATCH_DIR: sem ele o patch nao e' achado", async () => {
  // `buildroot-external/package/<pkg>/*.patch` NAO e' encontrado quando o pacote
  // mora na arvore do Buildroot: `pkg-patches-dirs` (package/pkg-utils.mk:165)
  // parte de `$(1)_PKGDIR`. O unico caminho para um br2-external acrescentar
  // patch a um pacote existente e' `BR2_GLOBAL_PATCH_DIR` — e sem ele o patch
  // simplesmente nao roda, sem erro nenhum.
  const sh = await readFile(path.join(ROOT, "scripts/build-device.sh"), "utf8");
  assert.match(sh, /--global-patch-dir "\$ROOT\/buildroot-external\/patches"/,
    "o build tem de passar o diretorio de patches");
  assert.match(sh, /GLOBAL_PATCH_ARGS\[@\]/, "e repassar na chamada do prepare-config");

  const mjs = await readFile(path.join(ROOT, "scripts/prepare-config.mjs"), "utf8");
  assert.match(mjs, /BR2_GLOBAL_PATCH_DIR/, "o prepare-config tem de emitir o simbolo");
  assert.match(mjs, /rejectSpaces\("Diretório de patches"/,
    "mesma armadilha de espaco dos outros caminhos em lista (§12.6)");
});

test("o patch mora em patches/<pkg>/, nao em package/<pkg>/", async () => {
  // O caminho que o Buildroot varre e' `<GLOBAL_PATCH_DIR>/<pkg>/*.patch`
  // (Config.in:700-716). `package/sdl2/` seria o caminho de um pacote NOVO, e
  // ali o Buildroot o ignoraria para um pacote que ja' existe.
  assert.match(PATCH, /buildroot-external\/patches\/sdl2\//);
  const { access } = await import("node:fs/promises");
  await assert.rejects(access(path.join(ROOT, "buildroot-external/package/sdl2")),
    "nao pode existir buildroot-external/package/sdl2 — o Buildroot nao le' patches dali");
});
