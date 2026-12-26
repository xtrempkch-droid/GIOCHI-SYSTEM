#!/usr/bin/env node
// A sonda de suporte OpenGL ES (`scripts/opengl-probe.c` -> `/usr/bin/giochi-opengl`).
//
// O contrato que este teste prende:
//   - cada tecnologia tem um teste FUNCIONAL (shader + FBO + leitura de volta),
//     não uma consulta a GL_EXTENSIONS; toda função `teste_*` definida é chamada
//     pelo `executa_testes` e registra resultado com `regista()`;
//   - o probe compila limpo e responde `--json` bem formado, com coerência entre
//     o exit code e o resumo (exit 0 = zero FAIL; exit 1 = há FAIL; exit 2 = sem
//     contexto EGL/GLES);
//   - o post-build compila o `giochi-opengl` só onde há EGL/GLES (qemu-aarch64
//     não tem Mesa) e FALHA o build se a compilação falhar onde o stack existe;
//   - o selftest chama `giochi-opengl --resumo`, usa WARN (não FAIL) quando uma
//     tecnologia falha e SKIP quando o binário não está na imagem.
//
// A execução real no host só roda quando há gcc + headers EGL/GLES; no CI sem
// Mesa o teste avisa e segue (R10: não finge que mediu).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "scripts/opengl-probe.c");
const SH = join(ROOT, "scripts/opengl-probe.sh");
const POST_BUILD = join(ROOT, "scripts/post-build.sh");
const SELFTEST = join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-selftest");

const fonte = () => readFileSync(SRC, "utf8");

function compilaNoHost(destino) {
  const r = spawnSync(
    "gcc",
    ["-O2", "-Wall", "-Wextra", "-o", destino, SRC, "-lEGL", "-lGLESv2"],
    { encoding: "utf8" },
  );
  return r;
}

const HEX_HEADERS = "/usr/include/EGL/egl.h";
const temGcc = spawnSync("gcc", ["--version"], { encoding: "utf8" }).status === 0;

test("toda tecnologia tem teste funcional e é chamada pelo executa_testes", () => {
  const s = fonte();
  const HELPERS = new Set(["teste_basico"]);
  const definidas = [...s.matchAll(/^static\s+void\s+(teste_[a-z0-9_]+)\s*\(/gm)]
    .map((m) => m[1])
    .filter((f) => !HELPERS.has(f));
  assert.ok(definidas.length >= 40, `esperava >= 40 testes funcionais, achei ${definidas.length}`);

  const corpoMain = s.slice(s.indexOf("static void executa_testes"), s.indexOf("int main"));
  const chamadas = [...corpoMain.matchAll(/\b(teste_[a-z0-9_]+)\s*\(/g)].map((m) => m[1]);
  const setChamadas = new Set(chamadas);
  const faltandoNoMain = definidas.filter((f) => !setChamadas.has(f));
  assert.deepEqual(faltandoNoMain, [], `funções teste_* definidas e não chamadas: ${faltandoNoMain}`);
  const semDefinicao = [...setChamadas].filter((f) => !definidas.includes(f) && !HELPERS.has(f));
  assert.deepEqual(semDefinicao, [], `executa_testes chama função inexistente: ${semDefinicao}`);

  // Cada função de teste registra resultado (PASS/FAIL/SKIP) via regista().
  const corpo = s.slice(s.indexOf("static void teste_"), s.indexOf("static void executa_testes"));
  const partes = corpo.split(/^static\s+void\s+(teste_[a-z0-9_]+)\s*\(/m).slice(1);
  const semRegista = [];
  for (let i = 0; i < partes.length; i += 2) {
    if (!/\bregista\s*\(/.test(partes[i + 1] ?? "")) semRegista.push(partes[i]);
  }
  assert.deepEqual(semRegista, [], `teste(s) que nunca chamam regista(): ${semRegista}`);
});

test("o probe exercita GL de verdade (shader, draw, leitura) e não executa shell", () => {
  const s = fonte();
  for (const primitiva of [
    "glCompileShader",
    "glLinkProgram",
    "glDrawArrays",
    "glReadPixels",
    "glGenFramebuffers",
    "glDispatchCompute",
    "glBindImageTexture",
    "glTransformFeedbackVaryings",
    "glDrawArraysIndirect",
    "glFenceSync",
    "glTexStorage2D",
    "glCopyImageSubData",
    "glGetUniformBlockIndex",
    "glBindSampler",
  ]) {
    assert.ok(s.includes(primitiva), `faltou ${primitiva} — o teste tem de exercitar a tecnologia, não só listar extensão`);
  }
  // Um teste funcional de todas as famílias que o usuário pediu para medir.
  for (const nome of [
    "Instanced drawing / gl_InstanceID",
    "MRT (glDrawBuffers)",
    "Textura 3D",
    "Textura array 2D",
    "Compute shader",
    "SSBO em shader grafico",
    "Draw indirect",
    "Shader image load/store",
    "Geometry shader",
    "Tessellation shader",
    "MSAA renderbuffer + resolve",
    "Transform feedback",
    "Occlusion query (ANY_SAMPLES_PASSED)",
    "Timer query",
    "Floating point color buffer (RGBA16F)",
    "ASTC (textura comprimida)",
    "ETC2 (textura comprimida)",
    "Filtro anisotropico",
    "Depth clamp",
  ]) {
    assert.ok(s.includes(nome), `tecnologia esperada ausente da sonda: ${nome}`);
  }
  assert.doesNotMatch(s, /\b(system|popen|execl|execv)\s*\(/, "a sonda não pode executar processos");
  assert.doesNotMatch(s, /#include\s*<SDL|\bSDL_[A-Za-z0-9_]+\s*\(/,
    "a sonda fala EGL/GLES direto — não depende de SDL");
  // Medido no X55 (Mesa 24.0.9, panfrost) em 26/12/2026: o SSBO do compute
  // shader sem `std430` explícito deixa o layout no default (shared) e só o
  // valor[0] é escrito — FAIL falso num compute que funciona.
  assert.match(s, /layout\(std430, binding = 0\) buffer Saida/,
    "o SSBO do compute precisa de `layout(std430, binding = 0)` explícito (panfrost)");
  assert.match(s, /layout\(std430, binding = 0\) buffer Cor/,
    "o SSBO do shader gráfico também precisa de std430 explícito");
});

test("o probe aceita --json, --resumo, --extensoes e --help", () => {
  const s = fonte();
  for (const flag of ["--json", "--resumo", "--extensoes", "--verbose", "--help"]) {
    assert.ok(s.includes(`"${flag}"`), `opção ${flag} não implementada`);
  }
  assert.ok(s.includes("glGetIntegerv(GL_NUM_EXTENSIONS") && s.includes("glGetStringi(GL_EXTENSIONS"),
    "a lista de extensões deve vir do driver (glGetStringi), não de tabela fixa");
});

test("o post-build compila o giochi-opengl só com EGL/GLES e falha alto se a compilação falhar", () => {
  const s = readFileSync(POST_BUILD, "utf8");
  const i = s.indexOf("giochi-opengl");
  assert.ok(i >= 0, "post-build não menciona giochi-opengl");
  const bloco = s.slice(s.lastIndexOf("# ──", i), s.indexOf("# ──", i));
  assert.match(bloco, /scripts\/opengl-probe\.c/, "post-build deve compilar o fonte versionado");
  assert.match(bloco, /STAGING_DIR.*EGL\/egl\.h/, "deve checar o header EGL antes de compilar");
  assert.match(bloco, /STAGING_DIR.*libGLESv2\.so/, "deve checar a biblioteca GLES antes de compilar");
  assert.match(bloco, /-lEGL\s+-lGLESv2/, "linka EGL e GLESv2");
  assert.match(bloco, /giochi-opengl/, "instala como giochi-opengl");
  assert.match(bloco, /225|0755/, "o binário precisa de +x");
  assert.match(bloco, /FALHOU compilar o giochi-opengl[\s\S]*exit 1/, "compilação falha deve derrubar o build");
});

test("o selftest usa o giochi-opengl como WARN e SKIP (nunca FAIL falso)", () => {
  const s = readFileSync(SELFTEST, "utf8");
  assert.ok(s.includes("giochi-opengl --resumo"), "selftest deve chamar o resumo de uma linha");
  const i = s.indexOf("giochi-opengl --resumo");
  const bloco = s.slice(Math.max(0, i - 900), i + 700);
  assert.match(bloco, /command -v giochi-opengl/, "ausência do binário é SKIP");
  assert.match(bloco, /OPGL_RC.*"2"/, "sem contexto EGL/GLES é WARN com causa");
  assert.match(bloco, /warn "giochi-opengl/, "tecnologia declarada que falhou é WARN, não FAIL");
  assert.doesNotMatch(bloco, /fail "giochi-opengl/, "não pode transformar falha de feature em FAIL do aparelho");
});

test("o wrapper scripts/opengl-probe.sh existe, é executável e tem sentinelas de ajuda", () => {
  const s = readFileSync(SH, "utf8");
  assert.ok(existsSync(SH));
  assert.match(s, /^#!\/bin\/sh/);
  assert.match(s, /# giochi-system:help:begin/);
  assert.match(s, /# giochi-system:help:end/);
  const r = spawnSync("sh", [SH, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0, `--help deveria sair 0: ${r.stderr}`);
  assert.match(r.stdout, /opengl-probe|OpenGL/i);
  assert.ok(r.stdout.length <= 1200, "ajuda longa demais para o contrato de help");
});

test("o probe compila no host e o --json é coerente (quando há gcc + EGL/GLES)", (t) => {
  if (!temGcc || !existsSync(HEX_HEADERS)) {
    t.diagnostic("host sem gcc ou sem headers EGL/GLES — compilação/execução não medidas aqui");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "giochi-opengl-"));
  try {
    const bin = join(dir, "opengl-probe");
    const c = compilaNoHost(bin);
    assert.equal(c.status, 0, `compilação falhou:\n${c.stderr}`);
    assert.equal(c.stderr.trim(), "", "compila limpo com -Wall -Wextra");

    const r = spawnSync(bin, ["--json"], { encoding: "utf8" });
    if (r.status === 2) {
      t.diagnostic(`host sem contexto EGL/GLES (esperado em CI sem GPU): ${r.stderr.trim()}`);
      return;
    }
    assert.ok(r.status === 0 || r.status === 1, `exit inesperado ${r.status}: ${r.stderr}`);
    let j;
    assert.doesNotThrow(() => { j = JSON.parse(r.stdout); }, "--json deve produzir JSON válido");
    assert.match(j.driver.version ?? "", /OpenGL ES \d+\.\d+/);
    assert.ok(typeof j.driver.renderer === "string" && j.driver.renderer.length > 0);
    assert.ok(j.summary.total >= 40, `esperava >= 40 tecnologias, veio ${j.summary.total}`);
    assert.equal(j.technologies.length, j.summary.total);
    assert.equal(j.summary.pass + j.summary.fail + j.summary.skip, j.summary.total);
    for (const tec of j.technologies) {
      assert.ok(tec.name && tec.requirement, "tecnologia sem nome/requisito");
      assert.ok(["PASS", "FAIL", "SKIP"].includes(tec.status), `status inválido: ${tec.status}`);
      assert.ok(tec.detail !== undefined, "tecnologia sem detalhe");
    }
    // Coerência exit code × resumo.
    if (r.status === 0) assert.equal(j.summary.fail, 0, "exit 0 com FAIL no resumo");
    else assert.ok(j.summary.fail > 0, "exit 1 sem FAIL no resumo");

    // O básico tem de passar em qualquer driver que crie contexto: shader e FBO.
    const porNome = Object.fromEntries(j.technologies.map((x) => [x.name, x]));
    assert.equal(porNome["Shaders GLSL ES"]?.status, "PASS");
    assert.equal(porNome["FBO / render-to-texture RGBA8"]?.status, "PASS");

    // Coerência versão × SKIP: abaixo de 3.1 compute é SKIP; em 3.2 geometry/tessellation
    // não podem ser SKIP por versão (podem PASS ou FAIL).
    const m = /OpenGL ES (\d+)\.(\d+)/.exec(j.driver.version);
    if (m) {
      const [maj, min] = [Number(m[1]), Number(m[2])];
      const abaixo = (a, b) => maj < a || (maj === a && min < b);
      if (abaixo(3, 1)) assert.equal(porNome["Compute shader"]?.status, "SKIP");
      if (abaixo(3, 2)) {
        assert.equal(porNome["Geometry shader"]?.status, "SKIP");
        assert.equal(porNome["Tessellation shader"]?.status, "SKIP");
      }
    }

    const resumo = spawnSync(bin, ["--resumo"], { encoding: "utf8" });
    assert.ok(resumo.status === 0 || resumo.status === 1);
    const linhas = resumo.stdout.trim().split("\n");
    assert.equal(linhas.length, 1, "--resumo deve ser UMA linha");
    assert.match(linhas[0], /OpenGL ES \d+\.\d+/);
    assert.match(linhas[0], /\d+ PASS/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
