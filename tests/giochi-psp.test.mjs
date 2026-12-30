import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, chmod, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const CLI = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-psp");
const RETRO = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-retro");
const ler = (p) => readFile(p, "utf8");
const exec = promisify(execFile);

// O `controls.ini` do PPSSPP aponta para o gamepad, e o número que ele usa **não
// é índice nenhum**: é o `InputDeviceID` lido com `atoi(parts[0])`
// (`Common/Input/InputState.cpp:96`). E esses ids não são contíguos
// (`Common/Input/InputState.h`):
//
//     0  DEVICE_ID_DEFAULT
//     1  DEVICE_ID_KEYBOARD      <- o `1-54` que vinha no pacote: teclado
//     10 DEVICE_ID_PAD_0         <- primeiro pad
//     11 DEVICE_ID_PAD_1         <- segundo
//
// Quem monta o id é `SDLJoystick.cpp`: `key.deviceId = DEVICE_ID_PAD_0 +
// getDeviceIndex(...)`. Ou seja **10 + índice do SDL** — nem o `jsN` do sysfs,
// nem um contador 1-based, nem o índice puro.
//
// Medido no X55 em 06/12/2026: `joysticks vistos pelo SDL: 2` — `[0]
// adc-joystick`, `[1] Giochi Gamepad`. O mapa tem de sair `11-…`.
//
// Sem esta trava, o sintoma volta inteiro e é invisível: o PPSSPP loga
// `found control pad: Giochi Gamepad`, carrega o `controls.ini` sem um erro, e
// **nenhum botão responde** — porque os keycodes estavam no device do teclado.

const NKCODE = {
  BTN_2: 189, // SDL A  (BTN_SOUTH)  -> `b:b0` no buttons.map
  BTN_3: 190, // SDL B  (BTN_EAST)   -> `a:b1`
  BTN_4: 191, // SDL X  (BTN_NORTH)  -> `x:b2`
  BTN_1: 188, // SDL Y  (BTN_WEST)   -> `y:b3`
  BTN_5: 192, // SDL RB (BTN_TR)     -> `rightshoulder:b5`
  BTN_6: 193, // SDL LB (BTN_TL)     -> `leftshoulder:b4`
  BTN_7: 197, // SDL START
  BTN_8: 196, // SDL BACK
};

// Bancada: sysfs falso com os `js*` do X55 — três nós, dos quais **um** é
// descartado pelo SDL por não ter botão... perdão, por não ter `ABS_X`+`ABS_Y`
// (`SDL_EVDEV_GuessDeviceClass`). É o `gpio-keys-control`, que tem 17 botões e
// zero eixos: ele **não** entra na lista do SDL, e por isso o índice não pode
// ser derivado do `jsN`.
async function bancada({ semGamepad = false, semAssets = false } = {}) {
  const raiz = await mkdtemp(path.join(os.tmpdir(), "psp-"));
  const sys = path.join(raiz, "sys");
  const pp = path.join(raiz, "pp");
  const jogos = path.join(pp, "jogos");

  // js0 = adc-joystick (eixos, zero botões)  -> índice 0 do SDL
  // js1 = gpio-keys-control (botões, zero eixos) -> DESCARTADO
  // js2 = Giochi Gamepad (os dois)          -> índice 1 do SDL
  const nos = [
    ["js0", "adc-joystick", "000000000000000f"],
    ["js1", "gpio-keys-control", "0000000000000000"],
    ...(semGamepad ? [] : [["js2", "Giochi Gamepad", "000000000000001f"]]),
  ];
  for (const [js, nome, abs] of nos) {
    const dir = path.join(sys, js, "device");
    await mkdir(path.join(dir, "capabilities"), { recursive: true });
    await writeFile(path.join(dir, "name"), nome + "\n");
    await writeFile(path.join(dir, "capabilities/abs"), abs + "\n");
  }

  await mkdir(jogos, { recursive: true });
  await mkdir(path.join(pp, "assets"), { recursive: true });
  await mkdir(path.join(pp, "bin"), { recursive: true });
  if (!semAssets) {
    await writeFile(path.join(pp, "assets/Roboto-Regular.ttf"), "x");
    await writeFile(path.join(pp, "assets/font_atlas.zim"), "x");
  }
  // ELF aarch64 de mentira: o `--rodar` confere `e_machine` no offset 18.
  const elf = Buffer.alloc(64);
  elf.write("\x7fELF", 0, "binary");
  elf[4] = 2; // ELFCLASS64
  elf[5] = 1; // little-endian
  elf.writeUInt16LE(0xb7, 18); // EM_AARCH64
  await writeFile(path.join(pp, "bin/PPSSPPSDL"), elf);
  await chmod(path.join(pp, "bin/PPSSPPSDL"), 0o755);

  await writeFile(path.join(jogos, "a.iso"), "");
  await writeFile(path.join(jogos, "b.cso"), "");
  await writeFile(path.join(jogos, "c.ISO"), "");

  const env = {
    ...process.env,
    GIOCHI_PSP_DIR: pp,
    GIOCHI_INPUT_SYSFS: sys,
    GIOCHI_PSP_ESTADO: path.join(raiz, "estado"),
    GIOCHI_PROC_DIR: path.join(raiz, "proc"),
  };
  return { raiz, pp, sys, jogos, env };
}

const rodar = async (env, args) => {
  try {
    const { stdout, stderr } = await exec("sh", [CLI, ...args], { env, timeout: 20000 });
    return { code: 0, out: stdout + stderr };
  } catch (e) {
    return { code: e.code ?? 1, out: (e.stdout || "") + (e.stderr || "") };
  }
};

const ini = async (pp) =>
  ler(path.join(pp, ".config/ppsspp/PSP/SYSTEM/controls.ini"));

test("o controls.ini usa o InputDeviceID (10 + índice do SDL), não um índice", async () => {
  const { pp, env } = await bancada();
  const r = await rodar(env, ["--controle"]);
  assert.equal(r.code, 0, r.out);
  const texto = await ini(pp);
  // O `Giochi Gamepad` é o [1] do SDL, então 10+1 = 11.
  assert.match(texto, /^Cross = 11-190$/m, `Cross errado:\n${texto}`);
  assert.match(texto, /^Circle = 11-189$/m);
  // E **nunca** 1: `DEVICE_ID_KEYBOARD = 1` transforma o mapa inteiro em teclado.
  assert.doesNotMatch(texto, /^Cross = 1-/m, "device 1 é DEVICE_ID_KEYBOARD — é o defeito original");
  assert.doesNotMatch(texto, /^Cross = 2-/m, "device 2 não existe na enumeração do PPSSPP");
});

test("o mapa usa NKCODE de gamepad (188..197) e não de teclado", async () => {
  const { pp, env } = await bancada();
  await rodar(env, ["--controle"]);
  const texto = await ini(pp);

  const valor = (nome) => {
    const m = texto.match(new RegExp(`^${nome.replace(/\./g, "\\.")} = \\d+-(\\d+)$`, "m"));
    return m ? Number(m[1]) : null;
  };

  // Os três que vinham errados no pacote: 54/52/29 são Z/X/A no teclado.
  assert.equal(valor("Cross"), NKCODE.BTN_3, "Cross = o `a` do projeto = BTN_EAST = SDL B = 190");
  assert.equal(valor("Circle"), NKCODE.BTN_2, "Circle = o `b` = BTN_SOUTH = SDL A = 189");
  assert.equal(valor("Square"), NKCODE.BTN_4);
  assert.equal(valor("Triangle"), NKCODE.BTN_1);
  assert.equal(valor("L"), NKCODE.BTN_6);
  assert.equal(valor("R"), NKCODE.BTN_5);
  assert.equal(valor("Start"), NKCODE.BTN_7);
  assert.equal(valor("Select"), NKCODE.BTN_8);

  for (const [nome, v] of Object.entries({
    Cross: valor("Cross"), Circle: valor("Circle"), Square: valor("Square"), Triangle: valor("Triangle"),
  })) {
    assert.ok(v >= 188 && v <= 197, `${nome} = ${v} não é NKCODE de gamepad (188..197)`);
    assert.ok(![29, 52, 54].includes(v), `${nome} = ${v} é teclado (A/X/Z), foi o defeito de 05/12`);
  }
});

test("os eixos do nub usam AXIS_BIND_NKCODE_START (4000 + axis*2 + dir)", async () => {
  const { pp, env } = await bancada();
  await rodar(env, ["--controle"]);
  const texto = await ini(pp);
  // Stick esquerdo: X = axis 0 -> 4000/4001, Y = axis 1 -> 4002/4003.
  // `An.Up` é o Y **negativo**, e o sinal mora no `+1` da fórmula.
  assert.match(texto, /^An\.Up = 11-4003$/m, texto);
  assert.match(texto, /^An\.Down = 11-4002$/m);
  assert.match(texto, /^An\.Left = 11-4001$/m);
  assert.match(texto, /^An\.Right = 11-4000$/m);
});

test("o índice pula o device sem ABS_X/ABS_Y (js1 não conta)", async () => {
  const { pp, env } = await bancada();
  await rodar(env, ["--controle"]);
  // Se o índice viesse do `jsN`, o `Giochi Gamepad` seria 2 (ou 12) — ele é o
  // `js2` do sysfs e o segundo da lista do SDL. O `gpio-keys-control` do `js1`
  // tem botões e **zero eixos**, e o `SDL_EVDEV_GuessDeviceClass` o descarta.
  const texto = await ini(pp);
  assert.match(texto, /^Cross = 11-190$/m, `o índice não pode vir do jsN:\n${texto}`);
});

test("sem o pad virtual, --controle falha ALTO e diz o serviço", async () => {
  const { env } = await bancada({ semGamepad: true });
  const r = await rodar(env, ["--controle"]);
  assert.notEqual(r.code, 0, "sem o Giochi Gamepad não pode sair 0");
  assert.match(r.out, /S52gamepad/, "tem de nomear o serviço que cria o pad");
  assert.match(r.out, /UINPUT/i, "e o símbolo do kernel, senão o operador procura no lugar errado");
});

test("--jogos numera, e --rodar <numero> resolve pelo MESMO criterio", async () => {
  const { env } = await bancada();
  const lista = await rodar(env, ["--jogos"]);
  assert.equal(lista.code, 0, lista.out);
  assert.match(lista.out, /^\s+1\s+a\.iso/m, lista.out);
  assert.match(lista.out, /^\s+2\s+b\.cso/m);
  assert.match(lista.out, /^\s+3\s+c\.ISO/m);
  assert.match(lista.out, /--rodar <numero>/, "a listagem tem de dizer como jogar");

  // A ordem tem de casar: se `--jogos` ordena por nome e o `--rodar` por
  // tamanho, `--rodar 2` abre outro jogo e ninguém percebe até o save errado.
  const r = await rodar(env, ["--rodar", "2"]);
  assert.match(r.out, /b\.cso/, `--rodar 2 não foi para o b.cso:\n${r.out}`);
  assert.doesNotMatch(r.out, /a\.iso/, "--rodar 2 abriu o primeiro da lista");
});

test("--rodar aceita número, nome e caminho — e recusa o que não existe", async () => {
  const { env, jogos } = await bancada();

  const porNome = await rodar(env, ["--rodar", "b.cso"]);
  assert.match(porNome.out, /b\.cso/, porNome.out);

  const porCaminho = await rodar(env, ["--rodar", path.join(jogos, "c.ISO")]);
  assert.match(porCaminho.out, /c\.ISO/, porCaminho.out);

  const fora = await rodar(env, ["--rodar", "9"]);
  assert.notEqual(fora.code, 0, "posição inexistente não pode sair 0");
  assert.match(fora.out, /posição 9/, fora.out.length > 500 ? fora.out.slice(0, 500) : fora.out);

  const inexistente = await rodar(env, ["--rodar", "nao-existe.iso"]);
  assert.notEqual(inexistente.code, 0);
  assert.match(inexistente.out, /não achei/);
});

test("aplicar_controle é idempotente e guarda o ini anterior", async () => {
  const { pp, env } = await bancada();
  const alvo = path.join(pp, ".config/ppsspp/PSP/SYSTEM/controls.ini");
  await mkdir(path.dirname(alvo), { recursive: true });
  await writeFile(alvo, "[ControlMapping]\nCross = 1-54\n");

  assert.equal((await rodar(env, ["--controle"])).code, 0);
  assert.match(await ini(pp), /^Cross = 11-190$/m);
  // O original NÃO pode sumir: é a única cópia do mapa que o usuário tinha.
  assert.match(await ler(alvo + ".antes-do-giochi"), /^Cross = 1-54$/m);

  // Rodar de novo não duplica nem cria um `.novo` órfão.
  assert.equal((await rodar(env, ["--controle"])).code, 0);
  const texto = await ini(pp);
  assert.equal(texto.match(/^Cross/gm).length, 1, "duas linhas Cross = o ini foi anexado");
  const sobras = (await readdir(path.dirname(alvo))).filter((f) => f.endsWith(".novo"));
  assert.deepEqual(sobras, [], "ficou um .novo para trás");
});

test("--status confere o mapa e nomeia a consequência quando ele está errado", async () => {
  const { pp, raiz, env } = await bancada();
  const alvo = path.join(pp, ".config/ppsspp/PSP/SYSTEM/controls.ini");
  await mkdir(path.dirname(alvo), { recursive: true });
  await writeFile(alvo, "[ControlMapping]\nCross = 11-190\n");

  const bom = await rodar(env, ["--status"]);
  assert.match(bom.out, /controle: Giochi Gamepad = device 11 do PPSSPP/, bom.out);
  assert.match(bom.out, /mapa do projeto aplicado/);

  // O caso do pacote: `1-54` — device do TECLADO com keycode de letra. O PPSSPP
  // carrega sem um erro, o jogo abre e nenhum botão responde; quem lê o status
  // tem de saber que o problema é esse e não "o gamepad quebrou".
  await writeFile(alvo, "[ControlMapping]\nCross = 1-54\n");
  const ruim = await rodar(env, ["--status"]);
  assert.notEqual(ruim.code, 0, "mapa apontando para teclado tem de reprovar o status");
  assert.match(ruim.out, /DEVICE_ID_KEYBOARD/, "tem de nomear o que o `1` significa");
  assert.match(ruim.out, /giochi-psp --controle/, "e dar o comando que conserta");
  assert.ok(raiz, "bancada");
});

test("o trap do --rodar manda TERM *e* KILL: o PPSSPP ignora SIGTERM", async () => {
  // Medido no X55 em 06/12/2026: `kill -TERM` num PPSSPPSDL vivo, 3 s depois ele
  // continua lá; só `kill -9` o tira. Um órfão segura o /dev/dri/card0, o
  // launcher não sobe e a tela fica congelada — o §12.78 pela terceira vez.
  for (const arquivo of [CLI, RETRO]) {
    const fonte = await ler(arquivo);
    assert.match(fonte, /kill -TERM "\$_pid"/, `${path.basename(arquivo)}: tem de tentar o jeito limpo`);
    assert.match(fonte, /kill -KILL "\$_pid"/, `${path.basename(arquivo)}: e tem de insistir — TERM é ignorado`);
    // A ordem importa: KILL sem TERM antes perde o shutdown limpo do app; TERM
    // sem KILL deixa o órfão. E a espera entre os dois é o que dá tempo.
    const iTerm = fonte.indexOf("kill -TERM \"$_pid\"");
    const iKill = fonte.indexOf("kill -KILL \"$_pid\"");
    assert.ok(iTerm < iKill, `${path.basename(arquivo)}: TERM antes de KILL`);
    assert.match(fonte.slice(iTerm, iKill), /kill -0 "\$_pid"/, "tem de ESPERAR o processo sair entre um e outro");
  }
});

test("a 2.0 força o pad 0: o VERSION do pacote decide o id, e o 1.x continua valendo", async () => {
  // Medido no fonte da 2.0, `SDL/SDLJoystick.cpp:226` e `:237`:
  //     const int padId = 0;  // for now we force all pads to pad0
  //     key.deviceId = DEVICE_ID_PAD_0 + padId;
  // Ou seja, no 2.x TODO pad é o device **10**, e o `11` que o 1.20.4 usava
  // neste aparelho deixa de casar — em silêncio, com o jogo abrindo e nenhum
  // botão respondendo. O `VERSION` que o build grava no pacote é o que separa
  // os dois casos; pacote sem ele (o que existe em aparelho hoje) é 1.x.
  const { pp, env } = await bancada();

  // 1.x: sem VERSION, o id é 10 + índice do SDL (o `Giochi Gamepad` é o [1]).
  await rodar(env, ["--controle"]);
  assert.match(await ini(pp), /^Cross = 11-190$/m, "sem VERSION: 1.x, 10+índice");

  // 2.x: o mesmo aparelho, agora com o VERSION que o pacote carrega.
  await writeFile(path.join(pp, "VERSION"), "2.0\n");
  const r = await rodar(env, ["--controle"]);
  assert.equal(r.code, 0, r.out);
  const texto = await ini(pp);
  assert.match(texto, /^Cross = 10-190$/m, `2.0 força DEVICE_ID_PAD_0:\n${texto}`);
  assert.doesNotMatch(texto, /^Cross = 11-/m, "11 é o índice do 1.x e não casa no 2.0");
  // O status tem de reportar os dois números, senão "js2" e "10" parecem erro.
  const st = await rodar(env, ["--status"]);
  assert.match(st.out, /versão: 2\.0/, "o status diz a versão instalada");
  assert.match(st.out, /device 10 do PPSSPP/, "e o id que foi para o ini");
});

test("o mapa traz Pause = Select + L1 — o único botão de menu que o PSP não tem", async () => {
  // O PSP não tem botão de menu; o PPSSPP abre o pause por um VIRTKEY
  // (`VIRTKEY_PAUSE`, Core/KeyMap.cpp:489) cujo default é a tecla ESC. E o
  // `LoadFromIni` APAGA o default de todo botão nomeado em `psp_button_names`
  // antes de ler o valor do ini (KeyMap.cpp:855-880): um controls.ini sem a
  // linha `Pause` deixa o menu sem NENHUM atalho no gamepad.
  //
  // O combo usa `:` (MultiInputMapping::FromConfigString, KeyMap.cpp:1064) e o
  // ControlMapper multiplica os valores (`product`): dispara só com os dois.
  // Escolha do dono do projeto: Select + L1, sem gastar o botão home (que é
  // OPCIONAL no mapa da X55, §12.22).
  const { pp, env } = await bancada();
  const r = await rodar(env, ["--controle"]);
  assert.equal(r.code, 0, r.out);
  const texto = await ini(pp);
  assert.match(texto, /^Pause = 11-196:11-193$/m, `sem o combo Select+L1:\n${texto}`);
  // Os dois lados do combo têm de ser botões de gamepad do projeto: Select é
  // 196 (BTN_SELECT) e L é 193 (BTN_TL). Nada de teclado (`1-…`).
  assert.doesNotMatch(texto, /^Pause = 1-/m, "Pause no teclado não abre nada no aparelho");
});

test("aplicar_controle reescreve um ini antigo que tem o Cross certo mas não tem Pause", async () => {
  // O Pause entrou DEPOIS do mapa base. Um controls.ini com `Cross = 11-190`
  // (gravado por uma imagem anterior, ou pelo próprio PPSSPP) passaria na
  // checagem antiga, que só olhava o Cross, e ficaria sem menu para sempre.
  const { pp, env } = await bancada();
  const alvo = path.join(pp, ".config/ppsspp/PSP/SYSTEM/controls.ini");
  await mkdir(path.dirname(alvo), { recursive: true });
  await writeFile(alvo, "[ControlMapping]\nCross = 11-190\nSelect = 11-196\nL = 11-193\n");

  const r = await rodar(env, ["--controle"]);
  assert.equal(r.code, 0, r.out);
  const texto = await ini(pp);
  assert.match(texto, /^Pause = 11-196:11-193$/m, `o ini velho não ganhou o Pause:\n${texto}`);
  // E o original continua guardado (não foi sobrescrito sem cópia).
  assert.match(await ler(alvo + ".antes-do-giochi"), /^Cross = 11-190$/m);
});

test("--status avisa quando falta o Pause, sem reprovar os botões que funcionam", async () => {
  const { pp, env } = await bancada();
  const alvo = path.join(pp, ".config/ppsspp/PSP/SYSTEM/controls.ini");
  await mkdir(path.dirname(alvo), { recursive: true });
  await writeFile(alvo, "[ControlMapping]\nCross = 11-190\n");

  const st = await rodar(env, ["--status"]);
  assert.match(st.out, /menu:.*sem Pause/, st.out);
  assert.match(st.out, /giochi-psp --controle/, "e dá o comando que conserta");
  // O jogo abre e os botões respondem; o menu sem atalho é aviso, não falha.
  assert.match(st.out, /controle: Giochi Gamepad = device 11 do PPSSPP/);
});

test("o mapa traz Exit App = Select + Start — o menu retrato não tem botão Exit", async () => {
  // O menu principal do PPSSPP no layout retrato (janela 720x1280 da X55)
  // NÃO desenha o botão Exit (MainScreen.cpp: "portrait: icon buttons only,
  // and no exit button"), e o VIRTKEY_EXIT_APP ("Exit App", KeyMap.cpp:532)
  // só era tratado no EmuScreen. Medido no X55 em 22/12/2026: com o PPSSPP
  // aberto nenhum botão fechava o app — só o gesto START+B do launcher ou
  // matar o processo por SSH.
  //
  // O patch 0002 leva o Exit App ao GlobalListener (fora do jogo) e passa o
  // combo ao mapper no menu. O combo é Select + Start: não colide com o
  // Pause = Select + L1.
  const { pp, env } = await bancada();
  const r = await rodar(env, ["--controle"]);
  assert.equal(r.code, 0, r.out);
  const texto = await ini(pp);
  assert.match(texto, /^Exit App = 11-196:11-197$/m, `sem o combo Select+Start:\n${texto}`);
  assert.doesNotMatch(texto, /^Exit App = 1-/m, "Exit App no teclado não sai nada no aparelho");
  assert.match(r.out, /saída: Select \+ Start \(Exit App = 11-196:11-197\)/);
});

test("aplicar_controle reescreve um ini com Cross e Pause certos mas sem Exit App", async () => {
  // O Exit App entrou DEPOIS do Pause. Um controls.ini com Cross e Pause certos
  // (imagem de 20/12) passaria na checagem anterior e ficaria SEM saída no menu.
  const { pp, env } = await bancada();
  const alvo = path.join(pp, ".config/ppsspp/PSP/SYSTEM/controls.ini");
  await mkdir(path.dirname(alvo), { recursive: true });
  await writeFile(alvo, "[ControlMapping]\nCross = 11-190\nPause = 11-196:11-193\n");

  const r = await rodar(env, ["--controle"]);
  assert.equal(r.code, 0, r.out);
  const texto = await ini(pp);
  assert.match(texto, /^Exit App = 11-196:11-197$/m, `o ini velho não ganhou o Exit App:\n${texto}`);
  assert.match(await ler(alvo + ".antes-do-giochi"), /^Cross = 11-190$/m);
});

test("--status avisa quando falta o Exit App, sem reprovar os botões", async () => {
  const { pp, env } = await bancada();
  const alvo = path.join(pp, ".config/ppsspp/PSP/SYSTEM/controls.ini");
  await mkdir(path.dirname(alvo), { recursive: true });
  await writeFile(alvo, "[ControlMapping]\nCross = 11-190\nPause = 11-196:11-193\n");

  const st = await rodar(env, ["--status"]);
  assert.match(st.out, /saída:.*sem Exit App/, st.out);
  assert.match(st.out, /giochi-psp --controle/, "e dá o comando que conserta");
  assert.match(st.out, /controle: Giochi Gamepad = device 11 do PPSSPP/);
  assert.doesNotMatch(st.out, /FAIL.*saída/i, "sem saída no menu é aviso, os botões funcionam");
});

test("--jogos e --rodar <numero> respeitam espaço no nome do jogo", async () => {
  // Medido no X55 em 20/12/2026: o único ISO tinha espaços no nome
  // ("Monster Hunter Portable 3rd (BR) ....iso"). O `for x in $(...)` sofria
  // word splitting: `--jogos` listava cada palavra como um jogo e `--rodar 1`
  // resolvia para `.../jogos/Monster` — "não achei o jogo" num jogo que está lá.
  const { pp, env, jogos } = await bancada();
  const nome = "Monster Hunter Portable 3rd (BR).iso";
  await writeFile(path.join(jogos, nome), "");

  const lista = await rodar(env, ["--jogos"]);
  assert.equal(lista.code, 0, lista.out);
  // A linha do jogo com espaços tem de sair inteira, e como UM item so'.
  const linha = lista.out.split("\n").find((l) => l.includes("Monster Hunter"));
  assert.ok(linha, `o jogo com espaços sumiu da lista:\n${lista.out}`);
  assert.match(linha, /Monster Hunter Portable 3rd \(BR\)\.iso\s/,
    `a linha saiu cortada (word splitting?): ${JSON.stringify(linha)}`);
  const n = (lista.out.match(/^\s+\d+\s+/gm) ?? []).length;
  assert.equal(n, 4, `esperava 4 jogos (a, b, c e o com espaços); saiu:\n${lista.out}`);
  const nomes = (lista.out.match(/^\s+(\d+)\s+/gm) ?? []).map((s) => s.trim());
  assert.deepEqual(nomes, ["1", "2", "3", "4"], `numeração quebrada:\n${lista.out}`);

  // Achar pelo número tem de chegar ao ARQUIVO INTEIRO — era aqui que
  // `.../jogos/Monster` aparecia como "não achei o jogo".
  const numero = linha.trim().split(/\s+/)[0];
  const r = await rodar(env, ["--rodar", numero]);
  assert.match(r.out, /Monster Hunter Portable 3rd \(BR\)\.iso/, r.out);
  assert.doesNotMatch(r.out, /não achei o jogo/, r.out);
});

test("--rodar põe o PPSSPP sob giochi-compat-filho (morre junto no START+B)", async () => {
  const { raiz, pp, env } = await bancada();
  const helper = path.join(raiz, "compat-filho");
  const log = path.join(raiz, "helper-args.txt");
  await writeFile(helper, `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}\nexit 0\n`);
  await chmod(helper, 0o755);

  const r = await rodar({ ...env, GIOCHI_PDEATHSIG_BIN: helper }, ["--rodar", "b.cso"]);
  assert.equal(r.code, 0, r.out);
  const args = (await ler(log)).trim().split("\n");
  assert.equal(args[0], path.join(pp, "bin/PPSSPPSDL"), "o alias tem de executar o BIN do PPSSPP");
  assert.match(args[1], /b\.cso$/);
  assert.match(await ler(CLI), /GIOCHI_PDEATHSIG_BIN-\/usr\/bin\/giochi-compat-filho/,
    "o helper padrão é o que o post-build instala");
});
