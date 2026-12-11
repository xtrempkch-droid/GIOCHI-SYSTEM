#!/usr/bin/env node
// O analisador de captura do scanout — a ferramenta que responde "o que a tela
// mostrou?" quando nao ha' olho humano na frente do aparelho.
//
// Em 10/12/2026 a bancada precisou de duas perguntas e NAO tinha ferramenta
// versionada para nenhuma:
//
//   1. a imagem estava no buffer (retrato, 720x1280) ou na vista do usuario?
//      A rotacao foi derivada uma vez e refeita a mao a cada captura — o tipo
//      de conta que erra em silencio e manda a investigacao para o lado errado.
//   2. a imagem ANIMOU entre duas capturas? Foi essa medicao (0,00% de pixels
//      alterados) que separou "o jogo travou" de "a apresentacao travou"
//      (AGENTS 12.99-A), e ela foi feita com um script que se perdeu.
//
// O que este teste prende e' a MATEMATICA, com um PPM sintetico de posicao
// conhecida: um erro de sinal na rotacao produz uma imagem plausivel, espelhada,
// e ninguem percebe — exatamente a classe do 12.37.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const SCRIPT = path.join(ROOT, "scripts", "captura-analisar.py");

function ppm(largura, altura, pixelDe) {
  const cabecalho = Buffer.from(`P6\n${largura} ${altura}\n255\n`, "ascii");
  const corpo = Buffer.alloc(largura * altura * 3);
  for (let y = 0; y < altura; y++) {
    for (let x = 0; x < largura; x++) {
      const [r, g, b] = pixelDe(x, y);
      const i = (y * largura + x) * 3;
      corpo[i] = r;
      corpo[i + 1] = g;
      corpo[i + 2] = b;
    }
  }
  return Buffer.concat([cabecalho, corpo]);
}

// 3 colunas (bx) x 4 linhas (by): retrato, entao a vista sai 4x3.
const LARGURA = 3;
const ALTURA = 4;

const PRETO = [0, 0, 0];
const BRANCO = [255, 255, 255];
const MARCA = [255, 0, 0];

/// Buffer com um marcador num pixel escolhido e o resto branco.
function bufferComMarca(bx, by) {
  return ppm(LARGURA, ALTURA, (x, y) => (x === bx && y === by ? MARCA : BRANCO));
}

function analisar(argumentos) {
  return execFileSync("python3", [SCRIPT, ...argumentos], { encoding: "utf8" });
}

test("a rotacao leva o buffer para a vista do usuario com o sinal certo", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "captura-"));
  try {
    // A relacao medida (AGENTS 12.95): buffer (bx,by) -> vista (LW-1-by, bx),
    // com LW = altura do buffer. Para 3x4: (0,0) -> (3,0); (0,3) -> (0,0);
    // (2,1) -> (2,2).
    const casos = [
      { bx: 0, by: 0, vx: 3, vy: 0 },
      { bx: 0, by: 3, vx: 0, vy: 0 },
      { bx: 2, by: 1, vx: 2, vy: 2 },
    ];
    for (const c of casos) {
      const entrada = path.join(dir, `b${c.bx}${c.by}.ppm`);
      const saida = path.join(dir, `v${c.bx}${c.by}.ppm`);
      writeFileSync(entrada, bufferComMarca(c.bx, c.by));
      analisar([entrada, "--salvar-vista", saida]);

      const vista = readFileSync(saida);
      const quebra = vista.indexOf(Buffer.from("255\n", "ascii")) + 4;
      const vw = 4;
      const vh = 3;
      assert.equal(vista.subarray(0, quebra).toString("ascii"), `P6\n${vw} ${vh}\n255\n`);

      const pix = (x, y) => {
        const i = quebra + (y * vw + x) * 3;
        return [vista[i], vista[i + 1], vista[i + 2]];
      };
      assert.deepEqual(
        pix(c.vx, c.vy),
        MARCA,
        `buffer(${c.bx},${c.by}) tinha de cair em vista(${c.vx},${c.vy})`,
      );
      // O espelho (vx -> vw-1-vx) e' o erro que parece certo: prender o negativo.
      if (c.vx !== vw - 1 - c.vx) {
        assert.notDeepEqual(
          pix(vw - 1 - c.vx, c.vy),
          MARCA,
          "a marca apareceu na coluna espelhada — o sinal da rotacao esta' invertido",
        );
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buffer ja' paisagem nao e' girado", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "captura-"));
  try {
    const entrada = path.join(dir, "paisagem.ppm");
    const saida = path.join(dir, "vista.ppm");
    // 6x3 com marca em (4,1): se houvesse rotacao, a vista seria 3x6.
    writeFileSync(entrada, ppm(6, 3, (x, y) => (x === 4 && y === 1 ? MARCA : BRANCO)));
    const saidaTxt = analisar([entrada, "--salvar-vista", saida]);
    assert.match(saidaTxt, /paisagem no buffer/, "o relatorio tem de dizer que nao girou");
    assert.match(saidaTxt, /vista\s+: 6x3/, "a vista tem de ter o tamanho do buffer");

    const vista = readFileSync(saida);
    const quebra = vista.indexOf(Buffer.from("255\n", "ascii")) + 4;
    const i = quebra + (1 * 6 + 4) * 3;
    assert.deepEqual([vista[i], vista[i + 1], vista[i + 2]], MARCA);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("duas capturas iguais: CONGELADA — a medicao que separa jogo de apresentacao", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "captura-"));
  try {
    const a = path.join(dir, "a.ppm");
    const b = path.join(dir, "b.ppm");
    writeFileSync(a, bufferComMarca(1, 2));
    writeFileSync(b, bufferComMarca(1, 2));
    const saida = analisar([a, "--segunda", b]);
    assert.match(saida, /animou\s+: 0\.00% dos pixels mudaram/);
    assert.match(saida, /CONGELADA/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("capturas diferentes: a mudanca e' medida e localizada", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "captura-"));
  try {
    const a = path.join(dir, "a.ppm");
    const b = path.join(dir, "b.ppm");
    writeFileSync(a, bufferComMarca(0, 0));
    writeFileSync(b, bufferComMarca(2, 3));
    const saida = analisar([a, "--segunda", b]);
    const pct = saida.match(/animou\s+: ([\d.]+)%/);
    assert.ok(pct, "o relatorio tem de trazer o percentual");
    // 2 pixels de 12 = 16,67%.
    assert.ok(
      Math.abs(Number(pct[1]) - 100 * (2 / 12)) < 0.1,
      `percentual inesperado: ${pct[1]}`,
    );
    assert.doesNotMatch(saida, /CONGELADA/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tela preta e' dita como tal, e o verde do YUV tem contagem propria", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "captura-"));
  try {
    const preta = path.join(dir, "preta.ppm");
    writeFileSync(preta, ppm(4, 6, () => PRETO));
    const saidaPreta = analisar([preta]);
    assert.match(saidaPreta, /conteudo: NENHUM/);

    // O RGB(0,135,0) e' o que YUV(0,0,0) produz por BT.601 limitada (AGENTS 12.99).
    const verde = path.join(dir, "verde.ppm");
    writeFileSync(verde, ppm(4, 6, () => [0, 135, 0]));
    const saidaVerde = analisar([verde]);
    const pct = Number(saidaVerde.match(/verde-YUV ([\d.]+)%/)[1]);
    assert.equal(pct, 100, "tela toda verde-YUV tem de dar 100% — e' o teste do FFmpeg");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tarja fora de centro e' nomeada (o defeito do offset 0,25)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "captura-"));
  try {
    // 40x40 (quadrado: largura >= altura, nao gira). Conteudo so' nas 10
    // primeiras linhas: tarja de 30 px embaixo e nenhuma em cima. O limiar de
    // "fora de centro" e' em pixels de verdade (8), entao a imagem tem de ter
    // tamanho de verdade — imagem de 8 px nao exercita o aviso.
    const entrada = path.join(dir, "topo.ppm");
    writeFileSync(entrada, ppm(40, 40, (x, y) => (y < 10 ? BRANCO : PRETO)));
    const saida = analisar([entrada]);
    assert.match(saida, /tarja\s+: 0 px em cima, 30 px embaixo/);
    assert.match(saida, /FORA DE CENTRO/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("arquivo invalido sai com 2 e diz o motivo — nunca 0 em silencio", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "captura-"));
  try {
    const ruim = path.join(dir, "ruim.ppm");
    writeFileSync(ruim, "isto nao e' um ppm");
    let codigo = 0;
    let saida = "";
    try {
      execFileSync("python3", [SCRIPT, ruim], { encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      codigo = e.status;
      saida = String(e.stderr);
    }
    assert.equal(codigo, 2, "PPM invalido tem de sair 2, nao 0");
    assert.match(saida, /nao e' PPM P6/);

    const ausente = path.join(dir, "nao-existe.ppm");
    let codigo2 = 0;
    try {
      execFileSync("python3", [SCRIPT, ausente], { encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      codigo2 = e.status;
    }
    assert.equal(codigo2, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
