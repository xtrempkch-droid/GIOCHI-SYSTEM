// O `giochi-retro` — instalar, mapear o controle e ver o log do RetroArch.
//
// ## O defeito que este arquivo prende
//
// Medido no X55 em 03/12/2026, com o runtime do `retroarch-build.sh` instalado
// e o port `2048` rodando:
//
//   input_player1_a_btn = "nul"     ← nenhum botão de joypad vinculado
//
// A causa é o X55 ter TRÊS joypads no kernel:
//
//   /sys/class/input/js0 -> adc-joystick       (só eixos, zero botões)
//   /sys/class/input/js1 -> gpio-keys-control  (só botões, zero eixos)
//   /sys/class/input/js2 -> Giochi Gamepad     (os dois — o nosso, §29)
//
// O SDL enumera na ordem do `js*`, o RetroArch dá o joypad 0 ao jogador 1, e o
// jogador 1 fica num device sem botão. Não há mensagem de erro: o jogo abre,
// desenha, e o controle não responde.
//
// A correção é `input_player1_joypad_index`, e o valor tem de ser DESCOBERTO no
// sysfs — cravar "2" acerta num aparelho e mente no seguinte (§12.24), e o
// índice muda quando um dongle entra ou quando o `giochi-gamepad` não sobe.
//
// ## Os valores de `_btn` são enums do SDL, não códigos evdev
//
// `input/drivers_joypad/sdl_joypad.c:74` chama
// `SDL_GameControllerGetButton(ctrl, (SDL_GameControllerButton)n)`. Então
// `a_btn = "0"` é `SDL_CONTROLLER_BUTTON_A`, e quem traduz para o botão físico é
// o `gamecontrollerdb.txt` do projeto (`a:b1` = `BTN_EAST`, §12.74). Por isso o
// mapa é igual em todo aparelho — o que muda por placa é o DB do SDL.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const RETRO = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-retro");

/**
 * Bancada: sysfs sintético com os três pads do X55, um runtime falso e um cfg
 * como o `retroarch-build.sh` gera.
 *
 * `padsSemVirtual` reproduz a imagem anterior ao §29 (sem o `Giochi Gamepad`) —
 * o caso em que o script tem de DIZER que não há pad, e não inventar índice.
 */
function bancada({ padsSemVirtual = false, cfgExtra = "", comRuntime = true, aBtn = null } = {}) {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-retro-"));
  const sys = path.join(raiz, "sys");
  const ra = path.join(raiz, "ra");
  const estado = path.join(raiz, "estado");
  const shim = path.join(raiz, "shim");
  mkdirSync(path.join(ra, "bin"), { recursive: true });
  mkdirSync(estado, { recursive: true });

  // Valores de `capabilities/abs` medidos no X55 (03/12/2026), no formato do
  // sysfs: palavras da mais alta para a mais baixa, e a palavra 0 é a última.
  // `0 1b` = ABS_X|ABS_Y|ABS_RX|ABS_RY. O `gpio-keys-control` não tem eixo,
  // e é por isso que o SDL o descarta e a numeração pula o `js1`.
  const pads = [
    ["js0", "adc-joystick", "0 1b"],
    ["js1", "gpio-keys-control", "0"],
  ];
  if (!padsSemVirtual) pads.push(["js2", "Giochi Gamepad", "0 1b"]);
  for (const [nome, rotulo, abs] of pads) {
    mkdirSync(path.join(sys, nome, "device/capabilities"), { recursive: true });
    writeFileSync(path.join(sys, nome, "device/name"), rotulo);
    writeFileSync(path.join(sys, nome, "device/capabilities/abs"), abs + "\n");
  }

  if (comRuntime) {
    writeFileSync(
      path.join(ra, "bin/retroarch"),
      '#!/bin/sh\necho "Version: 1.22.2"\n',
    );
    chmodSync(path.join(ra, "bin/retroarch"), 0o755);
  }

  // O cfg de uma instalação BOA: as quatro chaves que o `--status` cobra
  // (cores em /user, URL do buildbot, menu sem assets) e o driver de vídeo.
  // Sem elas o status reprova — e é isso que os casos de defeito exercitam.
  // `cfgExtra` SUBSTITUI: se fosse acrescentado, o `sed | head -n 1` do script
  // leria a primeira ocorrência e o teste mediria a chave boa — passando no
  // caso que existe para reprovar.
  const base = [
    'input_driver = "sdl2"',
    'input_joypad_driver = "sdl2"',
    'video_driver = "glcore"',
    // O r5 fixa o contexto vazio: o cfg do usuário guarda `gl_sdl` quando um
    // cartão do launcher abriu (overlay gl+gl_sdl), e o glcore o herdava —
    // `GLSL 0.00 is not supported` → o core não abre (§12.104).
    'video_context_driver = ""',
    `libretro_directory = "${path.join(ra, "cores")}"`,
    'core_updater_buildbot_url = "https://buildbot.libretro.com/nightly/linux/aarch64/latest/"',
    'menu_driver = "rgui"',
  ];
  const trocadas = cfgExtra
    ? cfgExtra
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("=")[0].trim())
    : [];
  const linhas = [
    ...base.filter((l) => !trocadas.includes(l.split("=")[0].trim())),
    cfgExtra,
  ].filter(Boolean);
  if (aBtn !== null) linhas.push(`input_player1_a_btn = "${aBtn}"`);
  writeFileSync(path.join(ra, "bin/retroarch.cfg"), linhas.join("\n") + "\n");

  writeFileSync(shim, "#!/bin/sh\nexit 0\n");
  chmodSync(shim, 0o755);

  const env = {
    ...process.env,
    GIOCHI_INPUT_SYSFS: sys,
    GIOCHI_RETROARCH_DIR: ra,
    GIOCHI_RETROARCH_ESTADO: estado,
    GIOCHI_RETROARCH_SHIM: shim,
    // O DB real está em /etc/giochi, que não existe no host do teste.
    GIOCHI_GAMECONTROLLER_DB: path.join(ROOT, "device/common/giochi-gamepad/gamecontrollerdb.txt"),
  };
  const cfg = path.join(ra, "bin/retroarch.cfg");

  return {
    raiz,
    sys,
    ra,
    cfg,
    log: path.join(estado, "retroarch.log"),
    rodar: (args) => spawnSync("sh", [RETRO, ...args], { env, encoding: "utf8" }),
    rodarComPorts: (args, ports) =>
      spawnSync("sh", [RETRO, ...args], {
        env: { ...env, GIOCHI_PORTS_DIR: ports },
        encoding: "utf8",
      }),
    rodarComUser: (args, userDir) =>
      spawnSync("sh", [RETRO, ...args], {
        env: { ...env, GIOCHI_USER_DIR: userDir },
        encoding: "utf8",
      }),
    cfgTexto: () => readFileSync(cfg, "utf8"),
    env: () => env,
    limpar: () => rmSync(raiz, { recursive: true, force: true }),
  };
}

test("o script existe, é executável e tem ajuda com sentinelas", () => {
  const t = readFileSync(RETRO, "utf8");
  assert.match(t, /^# giochi-system:help:begin$/m);
  assert.match(t, /^# giochi-system:help:end$/m);
  const r = spawnSync("sh", [RETRO, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /giochi-retro --controle/);
  assert.match(r.stdout, /giochi-retro --instalar/);
  // A ajuda não pode vazar shell: é o defeito que o `--help` por número de
  // linha produzia (§12.60).
  assert.doesNotMatch(r.stdout, /^\s*(set -u|case )/m);
});

test("--status NOMEIA o problema quando o controle não está mapeado", () => {
  const b = bancada({ aBtn: "nul" });
  try {
    const r = b.rodar(["--status"]);
    assert.equal(r.status, 1, "controle sem mapa não pode passar por 'pronto'");
    // A consequência nomeada, e a causa (joypad 0 é o sem botão).
    assert.match(r.stderr + r.stdout, /controle NÃO mapeado/);
    assert.match(r.stdout, /adc-joystick/, "tem de dizer QUAL device o jogador 1 recebeu");
    assert.match(r.stdout, /giochi-retro --controle/, "e qual é a correção");
    assert.doesNotMatch(r.stdout, /estado: pronto/);
  } finally {
    b.limpar();
  }
});

test("--controle descobre o índice do pad no sysfs e escreve o mapa", () => {
  const b = bancada({ aBtn: "nul" });
  try {
    const r = b.rodar(["--controle"]);
    assert.equal(r.status, 0, r.stderr);
    const cfg = b.cfgTexto();
    // O índice é o do `jsN` do NOSSO pad, não 0 e não um literal fixo.
    // `js2` NÃO é o índice: medido no X55 em 03/12/2026, o RetroArch deu
    // #1 ao nosso pad. O `sort_entries` do SDL ordena pelo jsN, mas o
    // `IsJoystick` descarta o `js1 gpio-keys-control` (sem ABS_X/ABS_Y), e a
    // numeração pula ele. Cravar "2" dava "joypad #2 não existe" e
    // `input_player1_a_btn = "nul"` — botão nenhum no jogador 1.
    assert.match(cfg, /^input_player1_joypad_index = "1"$/m,
      "o índice do SDL não é o número do jsN: o device sem eixos sai da lista");
    // Um binding por botão do layout canônico (o mesmo dos três aparelhos, §29).
    for (const chave of [
      "a", "b", "x", "y", "select", "start", "l3", "r3", "l", "r",
      "up", "down", "left", "right",
    ]) {
      assert.match(cfg, new RegExp(`^input_player1_${chave}_btn = "\\d+"$`, "m"),
        `falta input_player1_${chave}_btn`);
    }
    // Eixos: os quatro sticks e os dois gatilhos.
    for (const chave of ["l_x", "l_y", "r_x", "r_y", "l2", "r2"]) {
      assert.match(cfg, new RegExp(`^input_player1_${chave}_axis = "[+-]\\d+"$`, "m"),
        `falta input_player1_${chave}_axis`);
    }
  } finally {
    b.limpar();
  }
});

test("os valores de _btn são enums do SDL — não códigos evdev", () => {
  // `SDL_CONTROLLER_BUTTON_A=0 B=1 X=2 Y=3 BACK=4 GUIDE=5 START=6 ...`.
  // Se alguém trocar por código evdev (BTN_EAST=305), o RetroArch procura o
  // botão 305 na enumeração do SDL e o controle para de responder — sem erro.
  const b = bancada({ aBtn: "nul" });
  try {
    b.rodar(["--controle"]);
    const cfg = b.cfgTexto();
    const valor = (chave) => cfg.match(new RegExp(`^input_player1_${chave}_btn = "(\\d+)"$`, "m"))?.[1];
    assert.equal(valor("a"), "0", "A = SDL 0");
    assert.equal(valor("b"), "1", "B = SDL 1");
    assert.equal(valor("x"), "2", "X = SDL 2");
    assert.equal(valor("y"), "3", "Y = SDL 3");
    assert.equal(valor("start"), "6", "START = SDL 6");
    assert.equal(valor("r"), "10", "RIGHTSHOULDER = SDL 10");
    assert.equal(valor("up"), "11", "DPAD_UP = SDL 11");
    assert.equal(valor("right"), "14", "DPAD_RIGHT = SDL 14");
  } finally {
    b.limpar();
  }
});

test("--controle é IDEMPOTENTE: rodar duas vezes não duplica chave", () => {
  // Duas cópias fariam o RetroArch ler a última — funcionaria, e o arquivo
  // viraria um histórico ilegível. O bloco é delimitado para ser substituído.
  const b = bancada({ aBtn: "nul" });
  try {
    b.rodar(["--controle"]);
    b.rodar(["--controle"]);
    const cfg = b.cfgTexto();
    assert.equal((cfg.match(/giochi-system:controle:begin/g) ?? []).length, 1);
    assert.equal((cfg.match(/^input_player1_joypad_index/gm) ?? []).length, 1);
    assert.equal((cfg.match(/^input_player1_a_btn/gm) ?? []).length, 1);
    // E o que já estava no arquivo sobrevive (video_driver, input_driver).
    assert.match(cfg, /^video_driver = "glcore"$/m);
    assert.match(cfg, /^input_driver = "sdl2"$/m);
  } finally {
    b.limpar();
  }
});

test("sem o pad virtual, --controle RECUSA em vez de inventar índice", () => {
  // Imagem anterior ao §29: não há `Giochi Gamepad`. Cravar um índice ali
  // entregaria ao jogador 1 outro device — o mesmo defeito com outra roupa.
  const b = bancada({ padsSemVirtual: true, aBtn: "nul" });
  try {
    const r = b.rodar(["--controle"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /não achei o pad 'Giochi Gamepad'/);
    assert.doesNotMatch(b.cfgTexto(), /input_player1_joypad_index/,
      "escreveu índice sem saber qual device é o pad");
  } finally {
    b.limpar();
  }
});

test("--status APONTA índice que não casa com o sysfs", () => {
  // O índice muda quando um dongle entra ou quando o pad virtual sobe depois.
  // Um mapa que aponta para o lugar errado é pior que mapa nenhum: o
  // `a_btn` está preenchido, então um teste ingênuo diria "mapeado".
  const b = bancada({ aBtn: "0", cfgExtra: 'input_player1_joypad_index = "0"' });
  try {
    const r = b.rodar(["--status"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /mapeado para o joypad '0', mas o pad está em '1'/);
  } finally {
    b.limpar();
  }
});

test("--status recusa driver de vídeo que não existe neste build", () => {
  // `kms` e `kmsdrm` não existem: o log responde
  // `Could not find any video driver named "..."` e o RetroArch cai no primeiro
  // da lista — funcionava por acaso, com ERROR em todo start (medido 03/12/2026).
  const b = bancada({ aBtn: "0", cfgExtra: 'input_player1_joypad_index = "1"' });
  try {
    writeFileSync(b.cfg, 'input_driver = "sdl2"\nvideo_driver = "kms"\n');
    const r = b.rodar(["--status"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /driver de vídeo 'kms' NÃO existe neste build/);
    assert.match(r.stderr, /glcore/);
  } finally {
    b.limpar();
  }
});

test("--status sem runtime diz o que fazer, e não 'pronto'", () => {
  const b = bancada({ comRuntime: false });
  try {
    const r = b.rodar(["--status"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /runtime AUSENTE/);
    assert.match(r.stdout, /giochi-retro --instalar/);
  } finally {
    b.limpar();
  }
});

test("--log agrupa repetição e preserva o que apareceu uma vez", () => {
  // O mesmo remédio do `giochi-bootlog` (§12.62): o `rk817-charger` encheu 1203
  // das 1260 linhas de um dmesg. Aqui o ruído é outro, a regra é a mesma.
  const b = bancada();
  try {
    const linhas = [];
    for (let i = 0; i < 40; i++) linhas.push(`[INFO] [GLCore] frame ${i} drawn`);
    linhas.push("[ERROR] [Video] Cannot open video driver. Exiting...");
    linhas.push("[INFO] [Core] Unloading core...");
    writeFileSync(b.log, linhas.join("\n") + "\n");
    const r = b.rodar(["--log"]);
    assert.equal(r.status, 0);
    const saida = r.stdout;
    assert.ok(saida.split("\n").length < 12, `não agrupou: ${saida}`);
    assert.match(saida, /no mesmo padrao/);
    // O que apareceu UMA vez não pode ser engolido — é o sinal no meio do ruído.
    assert.match(saida, /Cannot open video driver/);
    assert.match(saida, /Unloading core/);
  } finally {
    b.limpar();
  }
});

test("--instalar confere o sha256 e recusa pacote trocado", () => {
  const b = bancada({ comRuntime: false });
  try {
    const pacote = path.join(b.raiz, "retroarch.tar.gz");
    writeFileSync(pacote, "conteudo qualquer");
    writeFileSync(`${pacote}.sha256`, `${"0".repeat(64)}  retroarch.tar.gz\n`);
    const r = b.rodar(["--instalar", pacote]);
    assert.equal(r.status, 1, "aceitou pacote com hash errado");
    assert.match(r.stderr, /sha256 NÃO confere/);
    assert.ok(!existsSync(path.join(b.ra, "bin/retroarch")), "extraiu mesmo com hash errado");
  } finally {
    b.limpar();
  }
});

test("--rodar exporta o mapa do SDL quando o chamador não é filho do init", () => {
  // Quem chama o `giochi-retro` por SSH não herda o `SDL_GAMECONTROLLERCONFIG`
  // que o `giochi-init` exporta — e sem ele o SDL usa o mapa automático, que
  // troca A/B (§12.74). O script reexporta.
  const b = bancada();
  try {
    const args = path.join(b.raiz, "args.txt");
    writeFileSync(b.raiz + "/shim", `#!/bin/sh\nprintf '%s\\n' "$SDL_GAMECONTROLLERCONFIG" > ${args}\nexit 0\n`);
    chmodSync(b.raiz + "/shim", 0o755);
    const r = b.rodar(["--rodar", "qualquer.so"]);
    assert.equal(r.status, 0, r.stderr);
    const env = readFileSync(args, "utf8");
    assert.match(env, /Giochi Gamepad,a:b1/, "o mapa do projeto tem de ir junto");
  } finally {
    b.limpar();
  }
});

test("--rodar acha o core nos DOIS layouts do PortMaster", () => {
  // Medido no X55 em 03/12/2026: o port `2048` põe o core em
  //   /user/ports/2048/2048/2048_libretro.so.aarch64   ← subpasta com o nome
  // e há ports que põem o core ao lado do `.sh`. Procurar só no primeiro faz o
  // script achar "não existe", passar o NOME ao RetroArch, e ele tentar
  // carregar "2048" como se fosse conteúdo — o jogo não abre e o log não diz
  // por quê.
  const b = bancada();
  try {
    const ports = path.join(b.raiz, "ports");
    const aninhado = path.join(ports, "2048", "2048");
    const plano = path.join(ports, "outro");
    mkdirSync(aninhado, { recursive: true });
    mkdirSync(plano, { recursive: true });
    writeFileSync(path.join(aninhado, "2048_libretro.so.aarch64"), "core");
    writeFileSync(path.join(plano, "outro_libretro.so.aarch64"), "core");

    const registro = path.join(b.raiz, "args.txt");
    writeFileSync(
      b.raiz + "/shim",
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${registro}\nexit 0\n`,
    );
    chmodSync(b.raiz + "/shim", 0o755);

    // O script procura em /user/ports (caminho fixo do aparelho); o teste
    // aponta GIOCHI_PORTS_DIR para a bancada.
    const r = b.rodarComPorts(["--rodar", "2048"], ports);
    assert.equal(r.status, 0, r.stderr);
    const args = readFileSync(registro, "utf8");
    assert.match(args, /2048_libretro\.so\.aarch64/,
      "passou o NOME ao RetroArch em vez do caminho do core");
    // O nome do core não pode ir como argumento de conteúdo: `-L <core> <core>`.
    // O certo são DOIS argumentos, `-L` e o caminho — sem terceiro.
    // `--verbose` é fixo do script (é o que faz o log servir); o que se afere
    // aqui é o que vem DEPOIS dele.
    const linhas = args
      .trim()
      .split("\n")
      .filter((l) => l !== "--verbose" && !l.startsWith("--log-file="));
    assert.deepEqual(linhas.slice(0, 2), ["-L", linhas[1]]);
    assert.equal(linhas.length, 2,
      "o nome do core foi repassado como argumento extra: " + linhas.join(" "));

    const r2 = b.rodarComPorts(["--rodar", "outro"], ports);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(readFileSync(registro, "utf8"), /outro_libretro\.so\.aarch64/);
  } finally {
    b.limpar();
  }
});

test("--status separa o nó (jsN) do índice do SDL", () => {
  // O operador lê "js2" no sysfs e "1" no cfg; a mensagem tem de mostrar os
  // dois, senão ele conclui que o script errou quando acertou. Medido no X55:
  // `js2 Giochi Gamepad` → `input_player1_joypad_index = "1"`.
  const b = bancada({ aBtn: "0" });
  try {
    assert.equal(b.rodar(["--controle"]).status, 0);
    const st = b.rodar(["--status"]).stdout;
    assert.match(st, /pad 'Giochi Gamepad' em js2/, st);
    assert.match(st, /índice do SDL: 1/, st);
    assert.match(st, /estado: pronto/, st);
  } finally {
    b.limpar();
  }
});

test("--rodar NOMEIA quem segura o card0 antes de tentar", () => {
  // Medido em 03/12/2026: um RetroArch órfão segurava o card0, e a execução
  // seguinte falhou com `[ERROR] [KMS] Error when switching mode` — que aponta
  // para o modo de vídeo, não para o processo. O aviso tem de vir ANTES, com o
  // PID, e o script continua (o DRM pode estar com o launcher de propósito).
  const b = bancada();
  try {
    // `GIOCHI_PROC_DIR` deixa o teste apontar um /proc sintético; o holder é a
    // bancada com um fd simbólico para /dev/dri/card0.
    const procdir = path.join(b.raiz, "proc");
    const pid = path.join(procdir, "4242", "fd");
    mkdirSync(pid, { recursive: true });
    symlinkSync("/dev/dri/card0", path.join(pid, "7"));
    writeFileSync(path.join(procdir, "4242", "cmdline"), "retroarch\0");
    mkdirSync(path.join(procdir, "self", "fd"), { recursive: true });

    const r = spawnSync("sh", [RETRO, "--rodar", "/tmp/x.so"], {
      env: { ...b.env(), GIOCHI_PROC_DIR: procdir },
      encoding: "utf8",
    });
    assert.match(r.stderr, /card0 já está aberto por: 4242/, r.stderr);
    assert.match(r.stderr, /Error when switching mode/, "e a consequência, não o código");

    // Sem ninguém segurando, não pode haver aviso: um WARN sempre-verde ensina
    // o operador a ignorar o bloco (§12.34).
    const limpo = path.join(b.raiz, "proc-limpo");
    mkdirSync(path.join(limpo, "self", "fd"), { recursive: true });
    const r2 = spawnSync("sh", [RETRO, "--rodar", "/tmp/x.so"], {
      env: { ...b.env(), GIOCHI_PROC_DIR: limpo },
      encoding: "utf8",
    });
    assert.doesNotMatch(r2.stderr, /já está aberto/, r2.stderr);
  } finally {
    b.limpar();
  }
});

test("--rodar não trata SIGTERM como falha, e devolve o código", () => {
  // `timeout 25 giochi-retro --rodar ...` é o uso normal num handheld sem
  // interface para fechar o jogo. Despejar 15 linhas de log a cada Ctrl-C
  // ensina o operador a ignorar a cauda — §12.45 aplicado ao log.
  const b = bancada();
  try {
    writeFileSync(b.raiz + "/shim", "#!/bin/sh\nexit 143\n");
    chmodSync(b.raiz + "/shim", 0o755);
    const r = b.rodar(["--rodar", "/tmp/x.so"]);
    assert.equal(r.status, 143, "o código de saída é preservado");
    assert.doesNotMatch(r.stderr, /saiu com 143/, "sem 'saiu com 143' no stderr");

    writeFileSync(b.raiz + "/shim", "#!/bin/sh\nexit 7\n");
    chmodSync(b.raiz + "/shim", 0o755);
    const r2 = b.rodar(["--rodar", "/tmp/x.so"]);
    assert.equal(r2.status, 7);
    assert.match(r2.stderr, /saiu com 7/, "falha de verdade continua falando");
  } finally {
    b.limpar();
  }
});

test("--status nomeia as TRÊS causas do Core Downloader vazio", () => {
  // Medido no X55 em 03/12/2026: a lista de cores vem vazia por três motivos
  // diferentes, e cada um manda consertar outra coisa. O mais caro é o
  // primeiro: o binário aarch64 do RetroArch 1.22.2 sai com
  // `DEFAULT_BUILDBOT_SERVER_URL ""` (o `#else` de `__linux__` no
  // config.def.h), e o servidor TEM `linux/aarch64` — verificado, responde
  // 200. Sem URL, nem internet resolve.

  // (1) sem URL, com cores em /user: FAIL nomeando o servidor
  {
    const b = bancada({ cfgExtra: 'core_updater_buildbot_url = ""' });
    try {
      const r = b.rodar(["--status"]);
      assert.equal(r.status, 1, "sem URL é problema, não aviso");
      assert.match(r.stderr, /Core Downloader SEM servidor/, r.stderr);
      assert.match(r.stderr, /giochi-retro --cores/, "e o comando que conserta");
      assert.match(r.stderr, /linux\/aarch64, medido/,
        "com a medição: o servidor tem o path, o binário é que não sabe");
    } finally { b.limpar(); }
  }

  // (2) cores fora do runtime: FAIL — o core some quando a imagem é regravada
  {
    const b = bancada({ cfgExtra: 'libretro_directory = "~/.config/retroarch/cores"' });
    try {
      const r = b.rodar(["--status"]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /somem ao regravar/, r.stderr);
    } finally { b.limpar(); }
  }

  // (3) menu ozone sem assets: FAIL — a tela sai cinza
  {
    const b = bancada();
    try {
      writeFileSync(b.cfg, b.cfgTexto().replace(/^menu_driver = "rgui"$/m, 'menu_driver = "ozone"'));
      const r = b.rodar(["--status"]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /tela sai cinza/, r.stderr);
      assert.match(r.stderr, /--menu rgui/, "e a saída");
    } finally { b.limpar(); }
  }
});

test("--cores e --menu escrevem as chaves sem duplicar", () => {
  const b = bancada();
  try {
    assert.equal(b.rodar(["--cores"]).status, 0);
    const cfg = b.cfgTexto();
    // Idempotente: rodar de novo não pode deixar duas linhas da mesma chave
    // (o RetroArch leria a última, mas o arquivo viraria histórico ilegível).
    assert.equal(b.rodar(["--cores"]).status, 0);
    const c2 = b.cfgTexto();
    for (const chave of [
      "libretro_directory",
      "libretro_info_path",
      "core_assets_directory",
      "assets_directory",
      "core_updater_buildbot_url",
    ]) {
      assert.equal(
        (c2.match(new RegExp(`^${chave} *=`, "gm")) ?? []).length,
        1,
        `${chave} duplicada`,
      );
    }
    assert.match(c2, /^libretro_directory = ".*\/cores"$/m);
    // `ozone` sem assets é recusado; `rgui` sempre passa.
    assert.equal(b.rodar(["--menu", "ozone"]).status, 1);
    assert.equal(b.rodar(["--menu", "rgui"]).status, 0);
    assert.match(b.cfgTexto(), /^menu_driver = "rgui"$/m);
  } finally {
    b.limpar();
  }
});

test("--status recusa cfg sem video_context_driver — o gl_sdl do usuário vaza para o glcore", () => {
  // Medido no X55 em 22/12/2026 com o core ScummVM: o RetroArch abria e morria
  // em `GLSL 0.00 is not supported` → `Cannot open video driver. Exiting...`.
  // O cfg do usuário (que o RetroArch regrava no exit) tinha `video_driver =
  // gl` + `video_context_driver = gl_sdl`, gravados quando um cartão do
  // launcher abriu com o overlay gl+gl_sdl. O `video_driver = glcore` do
  // nosso cfg vencia, mas o contexto não — e glcore + gl_sdl não abre.
  const b = bancada({ aBtn: "0", cfgExtra: 'input_player1_joypad_index = "1"' });
  try {
    const sem = b.cfgTexto()
      .split("\n")
      .filter((l) => !l.startsWith("video_context_driver"))
      .join("\n");
    writeFileSync(b.cfg, sem);
    const r = b.rodar(["--status"]);
    assert.equal(r.status, 1, "cfg sem a chave não pode passar por pronto");
    assert.match(r.stderr, /cfg sem video_context_driver/);
    assert.match(r.stderr, /GLSL 0\.00/, "a consequência medida tem de estar na mensagem");
    assert.match(r.stderr, /giochi-retro --cores/, "e o comando que conserta");

    // O conserto é o --cores: ele escreve a chave vazia (idempotente) e o
    // status volta a passar — sem reinstalar o runtime.
    assert.equal(b.rodar(["--cores"]).status, 0);
    assert.match(b.cfgTexto(), /^video_context_driver = ""$/m);
    const r2 = b.rodar(["--status"]);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /video_context_driver vazio/);
  } finally {
    b.limpar();
  }
});

test("--status recusa video_context_driver não vazio no cfg do sistema", () => {
  const b = bancada({ cfgExtra: 'video_context_driver = "gl_sdl"' });
  try {
    const r = b.rodar(["--status"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /video_context_driver = 'gl_sdl'/);
    assert.match(r.stderr, /corrija com: giochi-retro --cores/);
  } finally {
    b.limpar();
  }
});

test("--instalar-core recusa os cores que esta imagem NÃO consegue rodar, e diz por quê", () => {
  // Cada recusa é uma medição (docs/emuladores.md): baixar o core e deixá-lo
  // no lugar "verde" faria o aparelho mostrar o arquivo e o jogo não abrir
  // (§12.15). Nenhum deles pode deixar `.so` em cores/.
  const b = bancada();
  try {
    const casos = [
      ["flycast", /GL de desktop/],
      ["vita3k", /Vulkan ou OpenGL 4\.4/],
      ["cemu", /Vulkan ou OpenGL 4\.5/],
      ["citra", /OpenGL de desktop 4\.3|3DS/],
      ["azahar", /GLES 3\.2|3DS/],
      ["freej2me", /404|freej2me-aarch64-r3/],
    ];
    for (const [nome, motivo] of casos) {
      const r = b.rodar(["--instalar-core", nome]);
      assert.equal(r.status, 1, `${nome} devia recusar (stdout: ${r.stdout})`);
      assert.match(r.stderr, motivo, `${nome}: ${r.stderr}`);
      assert.ok(
        !existsSync(path.join(b.ra, "cores", `${nome}_libretro.so`)),
        `${nome}: deixou arquivo em cores/ depois de recusar`,
      );
    }
  } finally {
    b.limpar();
  }
});

test("--instalar-core extrai um .tar.gz local, confere sha256 e recusa hash trocado", () => {
  const b = bancada();
  try {
    // ELF64 aarch64 mínimo: byte 4 = EI_CLASS (02), e_machine no 18 (b7 00).
    const elf = Buffer.alloc(64);
    elf.write("\x7fELF", 0, "latin1");
    elf[4] = 2;
    elf[18] = 0xb7;
    elf[19] = 0x00;

    const pkg = path.join(b.raiz, "pkg");
    mkdirSync(path.join(pkg, "retroarch/cores"), { recursive: true });
    writeFileSync(path.join(pkg, "retroarch/cores/flycast_gles_libretro.so"), elf);

    const tgz = path.join(b.raiz, "flycast-gles-aarch64-r2.tar.gz");
    const tar = spawnSync("tar", ["czf", tgz, "-C", pkg, "retroarch"], { encoding: "utf8" });
    assert.equal(tar.status, 0, tar.stderr);

    const sha = createHash("sha256").update(readFileSync(tgz)).digest("hex");
    writeFileSync(`${tgz}.sha256`, `${sha}  flycast-gles-aarch64-r2.tar.gz\n`);

    // hash trocado: recusa antes de extrair
    writeFileSync(`${tgz}.sha256`, `${"0".repeat(64)}  flycast-gles-aarch64-r2.tar.gz\n`);
    const rErr = b.rodarComUser(["--instalar-core", tgz], b.raiz);
    assert.equal(rErr.status, 1);
    assert.match(rErr.stderr, /sha256 NÃO confere/);
    assert.ok(!existsSync(path.join(b.raiz, "retroarch/cores/flycast_gles_libretro.so")));

    // hash certo: extrai em GIOCHI_USER_DIR (o /user do teste)
    writeFileSync(`${tgz}.sha256`, `${sha}  flycast-gles-aarch64-r2.tar.gz\n`);
    const rOk = b.rodarComUser(["--instalar-core", tgz], b.raiz);
    assert.equal(rOk.status, 0, rOk.stderr + rOk.stdout);
    assert.match(rOk.stdout, /sha256 confere/);
    assert.ok(existsSync(path.join(b.raiz, "retroarch/cores/flycast_gles_libretro.so")));
  } finally {
    b.limpar();
  }
});

test("--instalar-core extrai um .zip local em cores/", () => {
  const b = bancada();
  try {
    const elf = Buffer.alloc(64);
    elf.write("\x7fELF", 0, "latin1");
    elf[4] = 2;
    elf[18] = 0xb7;
    elf[19] = 0x00;
    const dir = path.join(b.raiz, "zipdir");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "scummvm_libretro.so"), elf);
    const zip = path.join(b.raiz, "scummvm_libretro.so.zip");
    const z = spawnSync("zip", ["-q", zip, "scummvm_libretro.so"], { cwd: dir, encoding: "utf8" });
    assert.equal(z.status, 0, z.stderr);

    const r = b.rodar(["--instalar-core", zip]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(existsSync(path.join(b.ra, "cores/scummvm_libretro.so")));
  } finally {
    b.limpar();
  }
});

test("--instalar-core recusa core com biblioteca AUSENTE (ELF presente não é core que carrega)", () => {
  const b = bancada();
  try {
    const elf = Buffer.alloc(64);
    elf.write("\x7fELF", 0, "latin1");
    elf[4] = 2;
    elf[18] = 0xb7;
    elf[19] = 0x00;
    const dir = path.join(b.raiz, "zipdir");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "flycast_libretro.so"), elf);
    const zip = path.join(b.raiz, "flycast_libretro.so.zip");
    const z = spawnSync("zip", ["-q", zip, "flycast_libretro.so"], { cwd: dir, encoding: "utf8" });
    assert.equal(z.status, 0, z.stderr);

    // `ldd` falso respondendo o mesmo que o do aparelho respondia para o core
    // do buildbot: libgomp.so.1 => not found.
    const fakebin = path.join(b.raiz, "fakebin");
    mkdirSync(fakebin, { recursive: true });
    writeFileSync(path.join(fakebin, "ldd"),
      "#!/bin/sh\necho '\tlibgomp.so.1 => not found'\nexit 0\n");
    chmodSync(path.join(fakebin, "ldd"), 0o755);

    const r = spawnSync("sh", [RETRO, "--instalar-core", zip], {
      encoding: "utf8",
      env: { ...b.env(), PATH: fakebin + ":" + b.env().PATH },
    });
    assert.equal(r.status, 1, "faltou biblioteca e o instalador passou");
    assert.match(r.stderr, /AUSENTE\(S\): libgomp\.so\.1/);
    assert.match(r.stderr, /é pior que ausente/);
  } finally {
    b.limpar();
  }
});

test("--rodar escolhe o overlay de rotação pelo painel (video_rotation no glcore)", () => {
  // Medido no X55 em 30/12/2026: o menu do launcher girava (gl+gl_sdl), mas o
  // jogo aberto pelo `--rodar` saía deitado — o glcore só gira quando
  // `video_rotation` está setado. O valor vem do DTB (`/etc/giochi/rotacao`),
  // e vai como listas `cfg|overlay` ao dispatcher.
  const b = bancada();
  try {
    const rot = path.join(b.raiz, "rotacao");
    const dir = path.join(b.raiz, "rotcfg");
    mkdirSync(dir);
    const origem = path.join(ROOT, "device/common/rootfs-overlay/usr/share/giochi/retroarch");
    for (const g of [0, 90, 180, 270]) {
      writeFileSync(path.join(dir, `rotacao-${g}.cfg`), readFileSync(path.join(origem, `rotacao-${g}.cfg`)));
    }
    writeFileSync(rot, "graus=0\npainel_graus=270\nsdl=270\n");
    const envf = path.join(b.raiz, "env-rot.txt");
    writeFileSync(b.raiz + "/shim", `#!/bin/sh\nprintf '%s' "$GIOCHI_RETROARCH_CFG" > ${envf}\nexit 0\n`);
    chmodSync(b.raiz + "/shim", 0o755);
    const r = spawnSync("sh", [RETRO, "--rodar", "/tmp/x.so"], {
      env: { ...b.env(), GIOCHI_ROTACAO_ARQ: rot, GIOCHI_RETROARCH_ROTACAO_DIR: dir },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(envf, "utf8"), `${b.cfg}|${path.join(dir, "rotacao-270.cfg")}`,
      "o overlay tem de ser aplicado depois do cfg do sistema");

    // Painel 0° também força rotação 0 (cfg de usuário antigo não deixa deitado).
    writeFileSync(rot, "graus=0\npainel_graus=0\n");
    const r0 = spawnSync("sh", [RETRO, "--rodar", "/tmp/x.so"], {
      env: { ...b.env(), GIOCHI_ROTACAO_ARQ: rot, GIOCHI_RETROARCH_ROTACAO_DIR: dir },
      encoding: "utf8",
    });
    assert.equal(r0.status, 0, r0.stderr);
    assert.equal(readFileSync(envf, "utf8"), `${b.cfg}|${path.join(dir, "rotacao-0.cfg")}`);
  } finally {
    b.limpar();
  }
});

test("os overlays de rotação mapeiam painel -> video_rotation do glcore", () => {
  const dir = path.join(ROOT, "device/common/rootfs-overlay/usr/share/giochi/retroarch");
  for (const [graus, idx] of [[0, "0"], [90, "3"], [180, "2"], [270, "1"]]) {
    const t = readFileSync(path.join(dir, `rotacao-${graus}.cfg`), "utf8");
    assert.match(t, new RegExp(`^video_rotation = "${idx}"$`, "m"),
      `painel ${graus}° deveria usar video_rotation ${idx} (gl->rotation = 270 * rotation)`);
    assert.match(t, /^video_allow_rotate = "true"$/m);
    // Sem isto o RetroArch grava o `video_rotation` no cfg do usuário no exit,
    // e a rotação do jogo vaza para o menu do launcher (`gl` + `gl_sdl`).
    assert.match(t, /^config_save_on_exit = "false"$/m);
  }
});

test("--rodar põe o RetroArch sob giochi-compat-filho (morre junto no START+B)", () => {
  const b = bancada();
  try {
    const helper = path.join(b.raiz, "compat-filho");
    const hargs = path.join(b.raiz, "helper-args.txt");
    const sargs = path.join(b.raiz, "shim-args.txt");
    writeFileSync(helper, `#!/bin/sh\nprintf '%s\\n' "$@" > ${hargs}\nexec "$@"\n`);
    chmodSync(helper, 0o755);
    writeFileSync(b.raiz + "/shim", `#!/bin/sh\nprintf '%s\\n' "$@" > ${sargs}\nexit 0\n`);
    chmodSync(b.raiz + "/shim", 0o755);

    const r = spawnSync("sh", [RETRO, "--rodar", "/tmp/x.so"], {
      env: { ...b.env(), GIOCHI_PDEATHSIG_BIN: helper },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const h = readFileSync(hargs, "utf8").trim().split("\n");
    assert.equal(h[0], path.join(b.raiz, "shim"), "o alias pdeathsig tem de executar o dispatcher");
    const s = readFileSync(sargs, "utf8").trim().split("\n");
    assert.match(s.join(" "), /-L \/tmp\/x\.so/, `os argumentos do RetroArch mudaram: ${s.join(" ")}`);
    assert.match(readFileSync(RETRO, "utf8"), /GIOCHI_PDEATHSIG_BIN-\/usr\/bin\/giochi-compat-filho/,
      "o helper padrão tem de ser o já instalado pelo post-build");
  } finally {
    b.limpar();
  }
});

test("--rodar sem o giochi-compat-filho continua chamando o shim direto", () => {
  const b = bancada();
  try {
    const sargs = path.join(b.raiz, "shim-args.txt");
    writeFileSync(b.raiz + "/shim", `#!/bin/sh\nprintf '%s\\n' "$@" > ${sargs}\nexit 0\n`);
    chmodSync(b.raiz + "/shim", 0o755);
    const r = spawnSync("sh", [RETRO, "--rodar", "/tmp/x.so"], {
      env: { ...b.env(), GIOCHI_PDEATHSIG_BIN: "" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(sargs, "utf8"), /-L\n\/tmp\/x\.so/);
  } finally {
    b.limpar();
  }
});
