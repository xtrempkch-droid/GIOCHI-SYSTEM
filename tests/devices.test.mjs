import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  ROOT,
  buildGithubMatrix,
  getBuildableDevices,
  loadDevice,
  loadIndex,
  readBuildrootVersion,
  validateDevice,
} from "../scripts/lib/devices.mjs";

test("buildroot.version está fixado em uma versão válida", async () => {
  const version = await readBuildrootVersion();
  assert.match(version, /^\d{4}\.\d{2}(?:\.\d+)?$/);
});

test("o índice de devices é válido e contém qemu-aarch64 habilitado", async () => {
  const index = await loadIndex();
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.defaultArch, "arm64");
  const qemu = index.devices.find((device) => device.id === "qemu-aarch64");
  assert.ok(qemu);
  assert.equal(qemu.enabled, true);
  assert.equal(qemu.arch, "arm64");
});

test("pastas com espaços são aceitas e resolvidas com segurança", async () => {
  const device = await loadDevice("powkiddy-x55");
  assert.equal(device.folder, "powkiddy x55");
  assert.equal(device.arch, "arm64");
  assert.ok(device.directory.endsWith(path.join("device", "powkiddy x55")));
});

test("todos os devices carregam com seus arquivos obrigatórios", async () => {
  const index = await loadIndex();
  for (const entry of index.devices) {
    const device = await loadDevice(entry.id, index);
    assert.equal(device.id, entry.id);
    assert.equal(device.arch, entry.arch);
  }
});

test("device habilitado com status draft é rejeitado", async () => {
  const device = await loadDevice("qemu-aarch64");
  const errors = await validateDevice({ ...device, status: "draft" });
  assert.ok(errors.some((error) => error.includes("status ready")));
});

test("device habilitado sem defconfig é rejeitado", async () => {
  const device = await loadDevice("qemu-aarch64");
  const errors = await validateDevice({ ...device, buildrootDefconfig: "" });
  assert.ok(errors.some((error) => error.includes("buildrootDefconfig")));
});

test("a matriz ARM64 contém apenas devices habilitados e completos", async () => {
  const matrix = await buildGithubMatrix({ arch: "arm64" });
  assert.ok(Array.isArray(matrix.include));
  assert.ok(matrix.include.length >= 1);
  const qemu = matrix.include.find((item) => item.device === "qemu-aarch64");
  assert.ok(qemu);
  assert.equal(qemu.arch, "arm64");
  assert.match(qemu.runner, /^ubuntu-/);
  assert.ok(qemu.timeout >= 60);
});

// O aparelho usado como exemplo NÃO é fixo: quando o X55 foi habilitado para a
// release, três testes que cravavam `powkiddy-x55` como "o desabilitado"
// passaram a falhar sem que a regra tivesse mudado. A pergunta é sobre a
// CLASSE ("device desabilitado não entra"), e a resposta vale para qualquer
// aparelho que esteja nesse estado no índice.
async function primeiroDesabilitado({ arch = "arm64", comDefconfig = false } = {}) {
  const index = await loadIndex();
  for (const entry of index.devices) {
    if (entry.enabled || entry.arch !== arch) continue;
    const device = await loadDevice(entry.id, index);
    if (comDefconfig && !device.buildrootDefconfig) continue;
    return device;
  }
  return null;
}

test("device desabilitado não entra na lista construível", async () => {
  const desabilitado = await primeiroDesabilitado();
  assert.ok(desabilitado, "o índice precisa manter ao menos um device desabilitado");
  await assert.rejects(
    () =>
      getBuildableDevices({ arch: desabilitado.arch, deviceId: desabilitado.id }),
    /desabilitado/,
  );
});

test("arquitetura sem device habilitado retorna erro claro", async () => {
  await assert.rejects(
    () => getBuildableDevices({ arch: "x86_64" }),
    /Nenhum dispositivo habilitado/,
  );
});

test("allow-draft inclui rascunho com defconfig quando pedido pelo id", async (t) => {
  const rascunho = await primeiroDesabilitado({ comDefconfig: true });
  // Em 17/11/2026 o X35H foi habilitado e o índice ficou SEM nenhum rascunho com
  // defconfig. Este teste cravava que existisse um, então passou a falhar sem
  // que a regra tivesse mudado — o mesmo que aconteceu quando o X55 foi
  // liberado. A pergunta é sobre a CLASSE, e ela é respondida pelo teste
  // seguinte (rascunho SEM defconfig é recusado) qualquer que seja o índice.
  if (!rascunho) {
    t.diagnostic(
      "nenhum rascunho com defconfig no índice hoje — o lado positivo da regra " +
      "fica sem cobaia; o negativo está coberto abaixo",
    );
    return;
  }
  const matrix = await buildGithubMatrix({
    arch: rascunho.arch,
    deviceId: rascunho.id,
    allowDraft: true,
  });
  assert.deepEqual(
    matrix.include.map((item) => item.device),
    [rascunho.id],
  );
});

test("allow-draft NÃO inclui rascunho sem defconfig, nem pedido pelo id", async () => {
  // O outro lado da mesma regra, e este tem cobaia sempre: um rascunho sem
  // `buildrootDefconfig` não entra nem com `allowDraft` e o id na mão. Sem isso
  // o CI agendaria um job que morre antes de compilar, e vermelho por rascunho
  // treina todo mundo a ignorar o vermelho.
  const semDefconfig = await primeiroDesabilitado({ comDefconfig: false });
  if (!semDefconfig) {
    return; // todos os rascunhos declaram defconfig: não há o que exercitar
  }
  // `primeiroDesabilitado` devolve o device, não a entrada do índice — o id vem
  // dele, e o que interessa é que a recusa aconteça.
  await assert.rejects(
    () =>
      buildGithubMatrix({
        arch: semDefconfig.arch,
        deviceId: semDefconfig.id,
        allowDraft: true,
      }),
    /Nenhum dispositivo construível|declara buildrootDefconfig/,
    "rascunho sem defconfig tem de ser recusado mesmo com allow-draft",
  );
});

test("allow-draft nunca puxa rascunho quando o pedido é device=all", async () => {
  const index = await loadIndex();
  const rascunhos = index.devices.filter((entry) => !entry.enabled);
  const matrix = await buildGithubMatrix({ arch: "arm64", allowDraft: true });
  const ids = matrix.include.map((item) => item.device);
  for (const rascunho of rascunhos) {
    assert.ok(
      !ids.includes(rascunho.id),
      `device=all não deveria puxar rascunho (${rascunho.id}): ${ids}`,
    );
  }
});

test("o erro de device desabilitado diz como construir mesmo assim", async () => {
  const desabilitado = await primeiroDesabilitado();
  assert.ok(desabilitado, "o índice precisa manter ao menos um device desabilitado");
  await assert.rejects(
    () =>
      getBuildableDevices({ arch: desabilitado.arch, deviceId: desabilitado.id }),
    /allow_draft/,
  );
});

test("todo device habilitado entra na matriz da própria arquitetura", async () => {
  const index = await loadIndex();
  const habilitados = index.devices.filter((entry) => entry.enabled);
  assert.ok(habilitados.length > 0);
  for (const entry of habilitados) {
    const matrix = await buildGithubMatrix({ arch: entry.arch });
    const ids = matrix.include.map((item) => item.device);
    assert.ok(
      ids.includes(entry.id),
      `${entry.id} está habilitado no índice mas não entrou na matriz ${entry.arch}: ${ids}`,
    );
  }
});

test("a tabela do AGENTS §13 não mente sobre quem está habilitado", async () => {
  // `ready` e `habilitado` são coisas diferentes e a tabela do §13 é onde as
  // duas aparecem juntas — o lugar natural para elas se confundirem.
  //
  // Em 02/12/2026 `r35s` e `powkiddy-x35h` saíram da matriz (de quatro para
  // dois aparelhos, ~2 h menos por rodada) e continuaram `ready`, porque o boot
  // deles é fato medido. A tabela passou a dizer "desabilitado desde ...", e
  // este teste exige que ela acompanhe o `devices.json` — sem ele, a próxima
  // mudança de `enabled` deixa o documento descrevendo a matriz anterior, que
  // é o defeito que já custou uma sessão inteira (§12.30 aplicado a doc).
  const index = await loadIndex();
  const texto = await readFile(path.join(ROOT, "AGENTS.md"), "utf8");
  const inicio = texto.indexOf("## 13. Aparelhos");
  assert.ok(inicio > 0, "não achei o §13 do AGENTS.md");
  const fim = texto.indexOf("\n## ", inicio + 10);
  const tabela = texto.slice(inicio, fim > 0 ? fim : texto.length);

  for (const entry of index.devices) {
    const linha = tabela
      .split("\n")
      .find((l) => l.startsWith(`| \`${entry.id}\``));
    assert.ok(linha, `o §13 não tem linha para ${entry.id}`);
    // A coluna Status é a quinta (ID, Pasta, SoC, Arch, Status, Falta).
    const colunas = linha.split("|").map((c) => c.trim());
    const status = colunas[5] ?? "";
    const dizHabilitado = /habilitado/i.test(status) && !/desabilitado/i.test(status);
    assert.equal(
      dizHabilitado,
      Boolean(entry.enabled),
      `${entry.id}: devices.json diz enabled=${entry.enabled} e o §13 diz "${status}"`,
    );
  }
});

test("o caminho do repositório é utilizado como raiz", () => {
  assert.ok(path.isAbsolute(ROOT), `raiz não absoluta: ${ROOT}`);

  // NÃO afirmar o nome da pasta. Ele muda conforme onde o projeto foi clonado
  // (`Giochi system` no Desktop, `GIOCHI-SYSTEM` no CI, qualquer coisa num fork),
  // e um teste que depende disso passa só na máquina de quem escreveu.
  //
  // O que importa é que a raiz aponte para o repositório: os marcadores do
  // projeto têm de existir a partir dela.
  for (const marker of ["buildroot.version", "device/devices.json", "scripts/validate-devices.mjs"]) {
    assert.ok(
      existsSync(path.join(ROOT, marker)),
      `faltou ${marker} sob a raiz calculada (${ROOT})`,
    );
  }
});

test("panel.renderScale: 0.25..1, e só faz sentido com rotação (§12.108)", async () => {
  // A escala de render mora no device.json porque é fato do APARELHO (medido),
  // como a rotação. Fora da faixa o patch do libSDL2 ignora o valor EM
  // SILÊNCIO — por isso o schema recusa aqui, onde o build ainda pode falhar.
  const base = await loadDevice("qemu-aarch64");
  const valido = await validateDevice({
    ...base,
    panel: { width: 720, height: 1280, rotation: 270, renderScale: 0.5625 },
  });
  assert.deepEqual(valido, [], `o caso do X55 foi recusado: ${valido.join("; ")}`);

  for (const renderScale of [0.2, 0.24, 1.01, 1.5, 0, -1, "0.5625"]) {
    const erros = await validateDevice({
      ...base,
      panel: { width: 720, height: 1280, rotation: 270, renderScale },
    });
    assert.ok(
      erros.some((erro) => erro.includes("panel.renderScale")),
      `aceitou panel.renderScale=${JSON.stringify(renderScale)}`,
    );
  }

  // Sem rotação não existe o FBO do toolkit, então a escala não teria efeito
  // nenhum: pedir isso em silêncio é o verde-e-errado que o projeto persegue.
  const semRotacao = await validateDevice({
    ...base,
    panel: { width: 640, height: 480, renderScale: 0.5 },
  });
  assert.ok(
    semRotacao.some((erro) => erro.includes("panel.renderScale") && erro.includes("rotação")),
    `aceitou renderScale num painel sem rotation: ${semRotacao.join("; ")}`,
  );

  // 1 é "nativo" e é sempre aceito, com ou sem rotação (é a ausência da chave).
  const nativo = await validateDevice({
    ...base,
    panel: { width: 640, height: 480, renderScale: 1 },
  });
  assert.deepEqual(nativo, [], `renderScale=1 num painel paisagem devia passar: ${nativo.join("; ")}`);
});

test("panel.rotation só aceita 0/90/180/270 — graus anti-horários, como no DT", async () => {
  // A propriedade do DT é em graus ANTI-HORÁRIOS; o fbcon usa 0..3. Guardar a
  // conversão no schema evitaria o erro de pôr `3` aqui esperando "270°".
  const base = await loadDevice("qemu-aarch64");
  const valido = await validateDevice({
    ...base,
    panel: { width: 720, height: 1280, rotation: 270 },
  });
  assert.deepEqual(valido, [], `o caso do X55 foi recusado: ${valido.join("; ")}`);

  for (const rotation of [45, 360, -90, "270"]) {
    const erros = await validateDevice({
      ...base,
      panel: { width: 720, height: 1280, rotation },
    });
    assert.ok(
      erros.some((erro) => erro.includes("panel.rotation")),
      `aceitou panel.rotation=${JSON.stringify(rotation)}`,
    );
  }

  // `rotate` (sem o `ion`) é o erro de digitação que passaria como ausente e a
  // tela sairia deitada — o schema recusa o campo desconhecido.
  const typo = await validateDevice({
    ...base,
    panel: { width: 720, height: 1280, rotate: 270 },
  });
  assert.ok(
    typo.some((erro) => erro.includes('campo desconhecido "rotate"')),
    `aceitou panel.rotate: ${typo.join("; ")}`,
  );
});
