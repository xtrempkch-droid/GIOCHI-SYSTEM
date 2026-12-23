#!/usr/bin/env node
// Testes do contrato de rotação: o DTB é a fonte (§12.88, issue #22).
//
// Medido no X55 em 03/12/2026:
//
//   /proc/device-tree/dsi@fe060000/panel@0/rotation  ->  00 00 01 0e (270)
//   /sys/class/graphics/fbcon/rotate                 ->  3
//   /sys/class/graphics/fb0/rotate                   ->  0   ← NÃO é a rotação
//
// O `fbcon=rotate:3` da cmdline foi removido: era uma segunda fonte, e a que
// vencia. O kernel já entrega a propriedade do DT ao fbcon
// (`fbcon_rotate_hint`) e ao userspace (`panel orientation` do conector DRM).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ROOT, loadDevice } from "../scripts/lib/devices.mjs";
import { ambientePosix, shBin } from "./lib/posix.mjs";
import { buildFdt, dtbComPainel, u32Prop } from "./lib/fdt-fixture.mjs";

const ROTACAO = path.join(ROOT, "scripts/rotacao.mjs");
const S01 = path.join(ROOT, "device/common/rootfs-overlay/etc/init.d/S01splash");
const SELFTEST = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-selftest");
const POST_BUILD = path.join(ROOT, "scripts/post-build.sh");

function rodaRotacao(...args) {
  return spawnSync(process.execPath, [ROTACAO, ...args], { encoding: "utf8" });
}

function tmp(prefixo) {
  return mkdtempSync(path.join(tmpdir(), prefixo));
}

// ── a declaração no device.json e a fonte no DTB ───────────────────────────

test("o X55 declara rotation=270 e NÃO usa fbcon=rotate na cmdline", async () => {
  const device = await loadDevice("powkiddy-x55");
  assert.equal(device.panel.rotation, 270, "o DTB medido no aparelho diz 270");
  assert.equal(
    device.kernelCmdline?.fbconRotate,
    undefined,
    "a rotação não pode voltar para a cmdline: ela mascarava o DT",
  );
});

test("o X35H declara painel paisagem (rotation 0/ausente) e também sem cmdline", async () => {
  const device = await loadDevice("powkiddy-x35h");
  assert.ok(
    device.panel.rotation === undefined || device.panel.rotation === 0,
    `X35H tem painel 640x480 natural; rotation=${device.panel.rotation}`,
  );
  assert.equal(device.kernelCmdline?.fbconRotate, undefined);
});

test("o DTB compilado do X55 confirma a declaração (quando o artefato existe)", async (t) => {
  // Os artefatos de `out/` não são versionados; no CI eles não existem. O gate
  // que RODA sempre é o post-build, que compara os dois no build de verdade.
  const dtb = path.join(ROOT, "out/powkiddy-x55/rk3566-powkiddy-x55.dtb");
  if (!existsSync(dtb)) {
    t.skip("out/powkiddy-x55/*.dtb não existe nesta máquina — confira no build");
    return;
  }
  const r = rodaRotacao("dtb", dtb);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "270");
});

// ── o leitor do DTB (u32 BIG-ENDIAN) ───────────────────────────────────────

test("rotacao.mjs lê rotation em big-endian e recusa valor inválido", () => {
  const dir = tmp("rotacao-dtb-");
  try {
    const arquivo = path.join(dir, "aparelho.dtb");

    for (const graus of [0, 90, 180, 270]) {
      writeFileSync(arquivo, dtbComPainel(graus));
      const r = rodaRotacao("dtb", arquivo);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), String(graus), `não leu ${graus}°`);
    }

    // Sem a propriedade: 0, não erro. Um painel paisagem não precisa declará-la.
    writeFileSync(arquivo, dtbComPainel(0, { semRotation: true }));
    assert.equal(rodaRotacao("dtb", arquivo).stdout.trim(), "0");

    // 45° não é rotação de DRM (só 0/90/180/270); falhar alto é o certo.
    writeFileSync(
      arquivo,
      buildFdt({
        name: "",
        props: [],
        children: [{ name: "panel@0", props: [["rotation", u32Prop(45)]] }],
      }),
    );
    const invalido = rodaRotacao("dtb", arquivo);
    assert.equal(invalido.status, 2);
    assert.match(invalido.stderr, /rotation inválido/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotacao.mjs confere a declaração e acha o nome do DTB", () => {
  const dir = tmp("rotacao-decl-");
  try {
    const json = path.join(dir, "device.json");
    writeFileSync(
      json,
      JSON.stringify({
        panel: { width: 720, height: 1280, rotation: 270 },
        artifacts: ["Image", "rk3566-powkiddy-x55.dtb", "dtbs/*.dtb"],
      }),
    );
    assert.equal(rodaRotacao("declarada", json).stdout.trim(), "270");
    assert.equal(rodaRotacao("dtb-nome", json).stdout.trim(), "rk3566-powkiddy-x55.dtb");

    writeFileSync(json, JSON.stringify({ panel: { width: 720, height: 1280, rotation: 45 } }));
    const invalida = rodaRotacao("declarada", json);
    assert.equal(invalida.status, 2);
    assert.match(invalida.stderr, /panel\.rotation/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotacao.mjs escala: lê panel.renderScale, default 1, e recusa o que não vale", () => {
  const dir = tmp("rotacao-escala-");
  try {
    const json = path.join(dir, "device.json");
    writeFileSync(json, JSON.stringify({ panel: { width: 720, height: 1280, rotation: 270 } }));
    assert.equal(rodaRotacao("escala", json).stdout.trim(), "1", "sem a chave, 1 (nativo)");

    writeFileSync(
      json,
      JSON.stringify({ panel: { width: 720, height: 1280, rotation: 270, renderScale: 0.5625 } }),
    );
    assert.equal(rodaRotacao("escala", json).stdout.trim(), "0.5625");

    // Fora da faixa que o patch do SDL2 aceita: falhar aqui é o que impede o
    // build de gravar um `escala=` que o toolkit vai ignorar em silêncio.
    for (const renderScale of [0.2, 1.2, "0.5"]) {
      writeFileSync(
        json,
        JSON.stringify({ panel: { width: 720, height: 1280, rotation: 270, renderScale } }),
      );
      const r = rodaRotacao("escala", json);
      assert.equal(r.status, 2, `aceitou renderScale=${JSON.stringify(renderScale)}`);
      assert.match(r.stderr, /panel\.renderScale/);
    }

    // Sem rotação não há FBO, então a escala não teria efeito nenhum — pedir
    // isso em silêncio é o verde-e-errado que o projeto persegue.
    writeFileSync(
      json,
      JSON.stringify({ panel: { width: 640, height: 480, renderScale: 0.5 } }),
    );
    const semRot = rodaRotacao("escala", json);
    assert.equal(semRot.status, 2);
    assert.match(semRot.stderr, /sem panel\.rotation/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── S01splash: DT (graus anti-horários) → psplash (complemento) ────────────

function blocoRotacaoS01() {
  const texto = readFileSync(S01, "utf8");
  const ini = texto.indexOf("rotacao_do_dt()");
  const fim = texto.indexOf("PSPLASH_ANGLE=$(( (360 - ROT_DT) % 360 ))", ini);
  assert.ok(ini > 0, "S01splash não tem mais rotacao_do_dt()");
  assert.ok(fim > ini, "S01splash não tem mais o cálculo do PSPLASH_ANGLE");
  return texto.slice(ini, fim + "PSPLASH_ANGLE=$(( (360 - ROT_DT) % 360 ))".length);
}

test("S01splash traduz 270° do DT em 90° no psplash (e o resto)", (t) => {
  const sh = shBin();
  if (!sh) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  const dir = tmp("rotacao-s01-");
  try {
    const bloco = blocoRotacaoS01();
    const casos = [
      [0, 0],
      [90, 270],
      [180, 180],
      [270, 90], // o caso medido no X55: painel 270°, psplash -a 90
    ];
    for (const [graus, esperado] of casos) {
      const dt = path.join(dir, `dt-${graus}`);
      const painel = path.join(dt, "dsi@fe060000", "panel@0");
      mkdirSync(painel, { recursive: true });
      writeFileSync(path.join(painel, "rotation"), u32Prop(graus));

      const script =
        bloco.replaceAll("/proc/device-tree", dt) +
        '\nprintf "%s %s\\n" "$ROT_DT" "$PSPLASH_ANGLE"\n';
      const r = spawnSync(sh, ["-c", script], { encoding: "utf8", env: ambientePosix() });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), `${graus} ${esperado}`, `DT ${graus}°`);
    }

    // Sem nó de painel (R35S/X35S hoje): psplash 0, sem erro.
    const script =
      bloco.replaceAll("/proc/device-tree", path.join(dir, "sem-dt")) +
      '\nprintf "%s %s\\n" "$ROT_DT" "$PSPLASH_ANGLE"\n';
    const semDt = spawnSync(sh, ["-c", script], { encoding: "utf8", env: ambientePosix() });
    assert.equal(semDt.status, 0, semDt.stderr);
    assert.equal(semDt.stdout.trim(), "0 0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("o psplash recebe o ângulo calculado, e a cmdline não é mais fonte", () => {
  const texto = readFileSync(S01, "utf8");
  assert.match(texto, /psplash -n -a "\$PSPLASH_ANGLE"/);
  // Compara só o CÓDIGO: o cabeçalho cita `fbcon=rotate:` para explicar por que
  // ele saiu. A pergunta é se o script ainda LÊ a cmdline, não se a menciona.
  const codigo = texto
    .split("\n")
    .filter((linha) => !/^\s*#/.test(linha))
    .join("\n");
  assert.doesNotMatch(
    codigo,
    /fbcon=rotate:|cat\s+\/proc\/cmdline/,
    "a cmdline voltou a ser fonte de rotação: ela mascarava o DTB",
  );
});

// ── post-build: a declaração é CONFERIDA contra o DTB ──────────────────────

test("o post-build compara DTB × device.json e grava o contrato §12.88", () => {
  const texto = readFileSync(POST_BUILD, "utf8");
  assert.match(texto, /scripts\/rotacao\.mjs/, "tem de usar o leitor de DTB");
  assert.match(texto, /dtb-nome/, "tem de achar o DTB que o aparelho declara");
  assert.match(texto, /declarada/, "tem de ler panel.rotation");
  assert.match(texto, /a rotação do DTB não bate com a declaração/, "divergir tem de falhar");
  assert.match(texto, /\/etc\/giochi\/rotacao/, "o contrato para os apps tem de ser gravado");

  // §12.49: bloco independente não pode ficar depois de um `exit 0` de outro.
  const posRotacao = texto.indexOf("/etc/giochi/rotacao");
  const posExit = texto.indexOf('echo "post-build: inittab já chama giochi-init"');
  assert.ok(posRotacao > 0 && posExit > 0, "marcadores do post-build sumiram");
  assert.ok(
    posRotacao < posExit,
    "o bloco da rotação ficou depois do early-exit do inittab: em build retomado não roda",
  );
});

// ── giochi-selftest: o resultado, comparado com a fonte ────────────────────

function rodaBlocoSelftest({
  rotDt = null,
  rotate = 3,
  modo = "720x1280",
  rotArq = null,
  painelArq = null,
  sdlArq = null,
} = {}) {
  const sh = shBin();
  if (!sh) return null;

  const dir = tmp("rotacao-selftest-");
  const p = (relativo) => path.join(dir, relativo);

  mkdirSync(p("vtconsole/vtcon0"), { recursive: true });
  writeFileSync(p("vtconsole/vtcon0/name"), "(M) frame buffer device\n");
  mkdirSync(p("graphics/fbcon"), { recursive: true });
  writeFileSync(p("graphics/fbcon/rotate"), `${rotate}\n`);
  mkdirSync(p("graphics/fb0"), { recursive: true });
  writeFileSync(p("graphics/fb0/virtual_size"), "720,1280\n");
  writeFileSync(p("graphics/fb0/rotate"), "0\n");
  mkdirSync(p("drm/card0-DSI-1"), { recursive: true });
  writeFileSync(p("drm/card0-DSI-1/modes"), `${modo}\n`);

  if (rotDt !== null) {
    const painel = p("dt/dsi@fe060000/panel@0");
    mkdirSync(painel, { recursive: true });
    writeFileSync(path.join(painel, "rotation"), u32Prop(rotDt));
  }
  if (rotArq !== null) {
    mkdirSync(p("etc-giochi"), { recursive: true });
    // Formato novo: `graus` é o que o APP gira (0 quando o SDL gira) e
    // `painel_graus` é o hardware. Quando `painelArq` não é dado, `graus` faz
    // o papel de painel — que é o formato ANTIGO, e o teste cobre os dois.
    const painel = painelArq ?? rotArq;
    writeFileSync(
      p("etc-giochi/rotacao"),
      `graus=${rotArq}\n` +
        (sdlArq !== null ? `painel_graus=${painel}\nsdl=${sdlArq}\n` : "") +
        `fbcon=${rotArq / 90}\norigem=dtb\n`,
    );
  }

  const texto = readFileSync(SELFTEST, "utf8");
  const ini = texto.indexOf("FBCON_ROT=");
  const marcador = texto.indexOf("CONFIG_FRAMEBUFFER_CONSOLE_ROTATION desligado");
  const fim = texto.indexOf("\nfi", marcador) + 3;
  assert.ok(ini > 0 && marcador > ini && fim > marcador, "o bloco de rotação do selftest sumiu");

  const bloco = texto
    .slice(ini, fim)
    .replaceAll("/sys/class/vtconsole", p("vtconsole"))
    .replaceAll("/sys/class/graphics/fb0", p("graphics/fb0"))
    .replaceAll("/sys/class/graphics/fbcon", p("graphics/fbcon"))
    .replaceAll("/sys/class/drm", p("drm"))
    .replaceAll("/proc/device-tree", p("dt"))
    .replaceAll("/etc/giochi/rotacao", p("etc-giochi/rotacao"));

  const script = `
dmesg() { echo "[    1.1] Console: switching to colour frame buffer device 160x45"; }
pass() { echo "PASS $*"; }
warn() { echo "WARN $*"; }
say() { echo "SAY $*"; }
pidof() { return 1; }
${bloco}
`;
  const r = spawnSync(sh, ["-c", script], { encoding: "utf8", env: ambientePosix() });
  rmSync(dir, { recursive: true, force: true });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

test("o selftest compara fbcon/rotate com a rotação do DTB", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }

  const ok = rodaBlocoSelftest({ rotDt: 270, rotate: 3 });
  assert.match(ok, /PASS rotação do painel \(DTB\): 270° → fbcon 3/, `saída: ${ok}`);

  const divergente = rodaBlocoSelftest({ rotDt: 270, rotate: 0 });
  assert.match(
    divergente,
    /WARN rotação do painel \(DTB\) 270° pede fbcon 3, mas fbcon\/rotate=0/,
    `saída: ${divergente}`,
  );

  const paisagem = rodaBlocoSelftest({ rotDt: 0, rotate: 0, modo: "640x480" });
  assert.match(paisagem, /PASS rotação do painel \(DTB\): 0° → fbcon 0/, `saída: ${paisagem}`);

  // `/etc/giochi/rotacao` é gerado do DTB; se não casar, é build velho.
  // O caminho na saída é o da bancada (o script foi copiado com sed), então a
  // asserção olha o texto que importa — os dois valores — e não o prefixo.
  const velho = rodaBlocoSelftest({ rotDt: 270, rotate: 3, rotArq: 90 });
  assert.match(velho, /WARN .*rotacao diz painel 90° e o DTB diz 270°/, `saída: ${velho}`);
});

test("o selftest entende as DUAS rotações do contrato: painel e app", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }

  // (a) o estado do X55 com o patch do SDL2 (§12.95): o painel é 270° e o app
  // não gira nada. Comparar o DT com `graus` daria "contrato velho" num
  // aparelho correto — foi o defeito que este caso prende.
  const comPatch = rodaBlocoSelftest({ rotDt: 270, rotate: 3, rotArq: 0, painelArq: 270, sdlArq: 270 });
  assert.doesNotMatch(comPatch, /arquivo de build velho/, `saída: ${comPatch}`);
  assert.match(comPatch, /SDL2 apresenta girado 270°: os apps NÃO devem girar/,
    `saída: ${comPatch}`);

  // (b) o estado que seria 180° fora: o SDL gira e o arquivo ainda manda o app
  // girar. É o que aconteceria se alguém gravasse `graus=270` com o patch na
  // imagem, e o sintoma é a interface de cabeça para baixo.
  const duplo = rodaBlocoSelftest({ rotDt: 270, rotate: 3, rotArq: 270, painelArq: 270, sdlArq: 270 });
  assert.match(duplo, /os dois juntos dão 180° fora/, `saída: ${duplo}`);

  // (c) imagem antiga, sem as chaves novas: `graus` É a do painel, e o teste
  // não pode inventar divergência nem falar de SDL.
  const antigo = rodaBlocoSelftest({ rotDt: 270, rotate: 3, rotArq: 270 });
  assert.doesNotMatch(antigo, /180° fora/, `saída: ${antigo}`);
  assert.doesNotMatch(antigo, /SDL2 apresenta girado/, `saída: ${antigo}`);
});

test("sem DT, o selftest mantém o critério antigo (modo do conector)", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  const semDt = rodaBlocoSelftest({ rotDt: null, rotate: 0, modo: "720x1280" });
  assert.match(semDt, /WARN console sem rotação/, `saída: ${semDt}`);
});

test("o selftest explica a armadilha do fb0/rotate", () => {
  const texto = readFileSync(SELFTEST, "utf8");
  // A issue #22 mediu `fb0/rotate=0` com o console girado em 3. O selftest tem
  // de dizer que ele NÃO é a rotação do console, senão o próximo app escolhe o
  // arquivo errado de novo.
  assert.match(texto, /fb0\/rotate=\$FB0_ROT é o var do fbdev \(NÃO é a rotação do console\)/);
  assert.match(texto, /panel orientation/);
});

// ── o bloco do post-build, executado de verdade ────────────────────────────
//
// Texto sozinho não prova que o gate morde. Este teste extrai o bloco do
// `post-build.sh`, aponta para um TARGET/BINARIES sintéticos e um DTB de
// verdade (construído), e confere os dois desfechos: casa → grava o contrato;
// diverge → falha o build.

function blocoPostBuild() {
  const texto = readFileSync(POST_BUILD, "utf8");
  const ini = texto.indexOf("# ── rotação do painel");
  const marca = texto.indexOf('echo "post-build: /etc/giochi/rotacao — ', ini);
  const fim = texto.indexOf("\nfi", marca) + 3;
  assert.ok(ini > 0 && marca > ini && fim > marca, "o bloco da rotação sumiu do post-build");
  return texto.slice(ini, fim);
}

function rodaBlocoPostBuild({ declarada = 270, dtb = 270, dtbFaltando = false, sdlGira = false,
                              renderScale = undefined } = {}) {
  const sh = shBin();
  if (!sh) return null;

  const dir = tmp("rotacao-postbuild-");
  const target = path.join(dir, "target");
  const images = path.join(dir, "images");
  mkdirSync(target, { recursive: true });
  mkdirSync(images, { recursive: true });

  const deviceJson = path.join(dir, "device.json");
  writeFileSync(
    deviceJson,
    JSON.stringify({
      panel: {
        width: 720,
        height: 1280,
        rotation: declarada,
        ...(renderScale === undefined ? {} : { renderScale }),
      },
      artifacts: ["Image", "teste.dtb"],
    }),
  );
  if (!dtbFaltando) writeFileSync(path.join(images, "teste.dtb"), dtbComPainel(dtb));

  const q = (p) => `'${p}'`;
  const script =
    `set -eu\n` +
    `TARGET_DIR=${q(target)}\n` +
    `BINARIES_DIR=${q(images)}\n` +
    `GIOCHI_DEVICE_JSON=${q(deviceJson)}\n` +
    `POST_BUILD_DIR=${q(path.join(ROOT, "device/common"))}\n` +
    (sdlGira ? "SDL2_GIRA=1\n" : "") +
    blocoPostBuild();

  const r = spawnSync(sh, ["-c", script], { encoding: "utf8", env: ambientePosix() });
  const contrato = path.join(target, "etc/giochi/rotacao");
  const lido = existsSync(contrato) ? readFileSync(contrato, "utf8") : null;
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", contrato: lido };
}

test("post-build: DTB e declaração iguais gravam /etc/giochi/rotacao", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  const r = rodaBlocoPostBuild({ declarada: 270, dtb: 270 });
  assert.equal(r.status, 0, r.stderr);
  // Sem o patch do SDL2 na imagem, o app gira: `graus` é a do painel.
  assert.match(r.contrato ?? "", /^graus=270$/m);
  assert.match(r.contrato ?? "", /^painel_graus=270$/m);
  assert.match(r.contrato ?? "", /^sdl=0$/m);
  assert.match(r.contrato ?? "", /^fbcon=3$/m);
  assert.match(r.contrato ?? "", /^origem=dtb$/m);
});

test("post-build: grava `escala=` do panel.renderScale (ausente = 1, nativo)", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  // §12.108: a escala de render é dado do APARELHO e sai do device.json, como a
  // rotação. Ausente tem de significar 1 nas DUAS leituras — no arquivo e na
  // falta dele —, senão uma imagem sem a chave herdaria o valor de outro build.
  const sem = rodaBlocoPostBuild({ declarada: 270, dtb: 270 });
  assert.equal(sem.status, 0, sem.stderr);
  assert.match(sem.contrato ?? "", /^escala=1$/m, "sem renderScale, o contrato diz 1");

  const com = rodaBlocoPostBuild({ declarada: 270, dtb: 270, renderScale: 0.5625 });
  assert.equal(com.status, 0, com.stderr);
  assert.match(com.contrato ?? "", /^escala=0\.5625$/m, "o valor do device.json tem de chegar ao contrato");
  assert.match(com.stdout, /escala 0\.5625/, "e o log do build tem de dizer qual foi");
});

test("post-build: renderScale inválida FALHA o build, não grava contrato", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  for (const renderScale of [0.1, 1.5, "0.5"]) {
    const r = rodaBlocoPostBuild({ declarada: 270, dtb: 270, renderScale });
    assert.notEqual(r.status, 0, `aceitou panel.renderScale=${JSON.stringify(renderScale)}`);
    assert.match(r.stderr, /panel\.renderScale/, `mensagem errada para ${renderScale}: ${r.stderr}`);
    assert.equal(r.contrato, null, "não pode gravar contrato com valor inválido");
  }
});

test("post-build: com o patch do SDL2, `graus` vira 0 e o painel fica em painel_graus", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  // O estado do X55 a partir de 06/12/2026: o SDL2 apresenta girado e entrega
  // janela 1280x720. Um app que girasse de novo ficaria 180° fora — e todos os
  // apps leem `graus`/`GIOCHI_ROTATE`, então é aqui que eles são corrigidos
  // sem mudança de código.
  const r = rodaBlocoPostBuild({ declarada: 270, dtb: 270, sdlGira: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.contrato ?? "", /^graus=0$/m, "o app NÃO gira: o toolkit já gira");
  assert.match(r.contrato ?? "", /^painel_graus=270$/m, "o fato do hardware se mantém");
  assert.match(r.contrato ?? "", /^sdl=270$/m, "e o build diz quanto o SDL aplica");
  assert.match(r.contrato ?? "", /^fbcon=3$/m);
});

test("post-build: divergência entre DTB e device.json FALHA o build", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  const r = rodaBlocoPostBuild({ declarada: 90, dtb: 270 });
  assert.notEqual(r.status, 0, "aceitou uma declaração que não casa com o DTB");
  assert.match(r.stderr, /a rotação do DTB não bate com a declaração/);
  assert.equal(r.contrato, null, "não pode gravar contrato quando as duas divergem");
});

test("post-build: DTB declarado que não existe FALHA em vez de pular o contrato", (t) => {
  if (!shBin()) {
    t.skip("sh não encontrado nesta máquina");
    return;
  }
  // Sem esta guarda o bloco caía no laço de reserva, não achava nada e saía
  // com 0 — build verde, imagem sem `/etc/giochi/rotacao`. É a classe do
  // §12.59/1: o gate existe e não roda.
  const r = rodaBlocoPostBuild({ declarada: 270, dtbFaltando: true });
  assert.notEqual(r.status, 0, "pulou o contrato em silêncio");
  assert.match(r.stderr, /declara o DTB 'teste\.dtb'/);
  assert.equal(r.contrato, null);
});

test("quem compara com o DTB lê painel_graus, não a rotação do app", () => {
  // A classe do defeito que o patch do SDL2 criou: DUAS rotações no mesmo
  // arquivo. Quem comparasse com o device tree usando `graus` acusaria
  // "contrato velho" em todo aparelho com o patch — o oposto da verdade, num
  // aparelho que está certo. A invariante é simples: quem fala do DT lê a
  // chave do painel.
  for (const bin of ["giochi-orientacao", "giochi-selftest"]) {
    const fonte = readFileSync(
      path.join(ROOT, "device/common/rootfs-overlay/usr/bin", bin),
      "utf8",
    );
    assert.ok(
      fonte.includes("s/^painel_graus=//p"),
      `${bin} não lê painel_graus: compararia a rotação do APP com o device tree`,
    );
    assert.ok(
      fonte.includes("s/^sdl=//p"),
      `${bin} não lê sdl=: não consegue explicar graus=0 com painel_graus!=0`,
    );
  }
});
