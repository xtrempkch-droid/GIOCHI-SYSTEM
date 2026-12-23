import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { ROOT } from "../scripts/lib/devices.mjs";

// Contrato do `giochi-init` que o time do app levantou em 04/11/2026 (canal,
// mensagem das 20:10, itens 3, 4 e 5). Três defeitos reais, cada um com a
// mesma assinatura: o sistema não faz nada de errado *visivelmente*, e o
// sintoma aparece longe da causa.
//
//   1. `/user` não existe na imagem, e o init declara `GIOCHI_CONFIG_DIR` lá.
//      O app ficava sem onde gravar estado.
//   2. o sinalizador de setup era apagado mesmo quando o configurador FALHAVA,
//      deixando o usuário sem mapa e sem segunda chance.
//   3. o cabeçalho dizia `exec`; o launcher faz `fork`+`wait`. A premissa errada
//      muda o que `RESTART_MAX` significa.
//
// Os testes abaixo executam o script de verdade num diretório temporário — não
// só leem o texto. Ler o texto não pega off-by-one nem código de saída.

const INIT = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-init");
const execFileAsync = promisify(execFile);

async function montaRaiz({ comLauncher = true, saidaLauncher = 0, comConfigurador = false,
                           saidaConfigurador = 0, comFlag = false, corpoLauncher = null } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "giochi-init-"));
  const bin = path.join(dir, "opt/giochi/apps");
  await mkdir(path.join(bin, "launcher/bin"), { recursive: true });
  await mkdir(path.join(bin, "controllers/bin"), { recursive: true });
  await mkdir(path.join(dir, ".config/giochi"), { recursive: true });

  if (comLauncher) {
    const p = path.join(bin, "launcher/bin/giochi-launcher");
    await writeFile(p, corpoLauncher ?? `#!/bin/sh\nexit ${saidaLauncher}\n`);
    await chmod(p, 0o755);
  }
  if (comConfigurador) {
    const p = path.join(bin, "controllers/bin/giochi-controllers");
    await writeFile(p, `#!/bin/sh\nexit ${saidaConfigurador}\n`);
    await chmod(p, 0o755);
  }
  if (comFlag) {
    await writeFile(path.join(dir, ".config/giochi/controller-setup"), "");
  }
  return dir;
}

async function roda(dir, timeoutMs = 4000, extraEnv = {}) {
  const env = {
    ...process.env,
    GIOCHI_LAUNCHER: path.join(dir, "opt/giochi/apps/launcher/bin/giochi-launcher"),
    GIOCHI_CONTROLLERS: path.join(dir, "opt/giochi/apps/controllers/bin/giochi-controllers"),
    GIOCHI_CONFIG_DIR: path.join(dir, ".config/giochi"),
    GIOCHI_LAUNCHER_WAIT: "1",
    GIOCHI_PARADA_FILE: path.join(dir, "run/giochi/launcher-parado"),
    // O log do init mora na partição de dados desde a issue #12; no teste ele
    // vai para o tmp, e a espera pelo DRM fica em zero: esta máquina tem
    // /dev/dri/card0 e o desktop o segura, o que faria cada tentativa esperar
    // 2 s e estourar o timeout do teste.
    GIOCHI_INIT_LOG: path.join(dir, "run/giochi/init.log"),
    GIOCHI_DRM_WAIT_TENTATIVAS: "0",
    ...extraEnv,
  };
  try {
    const { stderr } = await execFileAsync("sh", [INIT], { env, timeout: timeoutMs });
    return stderr;
  } catch (error) {
    // timeout mata o processo; o stderr ate ali e o que interessa
    return error.stderr ?? "";
  }
}

const existe = async (p) => {
  try {
    await readFile(p);
    return true;
  } catch {
    return false;
  }
};

test("o init cria o diretório de configuração, que a imagem não tem", async () => {  // Medido no rootfs.ext4 de 04/11: `/user` não existia. O launcher grava
  // brilho, volume e rotação ali, então sem o diretório ele fica sem estado.
  const dir = await montaRaiz({ comLauncher: true });
  const config = path.join(dir, ".config/giochi");
  await rm(config, { recursive: true, force: true });

  const stderr = await roda(dir);
  assert.match(stderr, /diretório de configuração pronto/);
  // `stat`, nao `readFile`: ler um diretorio falha com EISDIR.
  const criado = await stat(config).then(
    (info) => info.isDirectory(),
    () => false,
  );
  assert.ok(criado, `${config} deveria existir como diretório`);
  await rm(dir, { recursive: true, force: true });
});

test("com configurador FALHANDO, o sinalizador sobrevive", async () => {
  // Era o bug: `rm -f` incondicional. Num aparelho sem SSH, apagar o pedido de
  // socorro deixa o usuário com o mapa errado e sem como pedir de novo.
  const dir = await montaRaiz({
    comConfigurador: true,
    saidaConfigurador: 1,
    comFlag: true,
  });
  await roda(dir);
  assert.ok(
    await existe(path.join(dir, ".config/giochi/controller-setup")),
    "o sinalizador tem de permanecer para nova tentativa",
  );
  await rm(dir, { recursive: true, force: true });
});

test("com configurador OK, o sinalizador é removido", async () => {
  const dir = await montaRaiz({
    comConfigurador: true,
    saidaConfigurador: 0,
    comFlag: true,
  });
  await roda(dir);
  assert.ok(
    !(await existe(path.join(dir, ".config/giochi/controller-setup"))),
    "sucesso apaga o sinalizador",
  );
  await rm(dir, { recursive: true, force: true });
});

test("RESTART_MAX=5 significa cinco tentativas, não seis", async () => {
  // Medido antes da correção: o log dizia "reinício 6 de 5", porque a contagem
  // era incrementada e só então comparada com `-gt`.
  //
  // A janela é fixada em 1 h (`GIOCHI_RESTART_WINDOW`): com os 60 s de fábrica a
  // contagem depende do relógio da máquina, e o teste ficou intermitente no CI
  // (passou num run e deu "esperado 5, veio 9" em outro, mesmo commit). Com a
  // janela fora de alcance, a ÚNICA coisa que pode zerar `restarts` é a própria
  // cota — que é o que este teste existe para medir.
  const dir = await montaRaiz({ comLauncher: true, saidaLauncher: 7 });
  const stderr = await roda(dir, 12000, { GIOCHI_RESTART_WINDOW: "3600" });
  const tentativas = (stderr.match(/launcher saiu com 7/g) ?? []).length;
  assert.equal(
    tentativas,
    5,
    `esperado 5 tentativas, veio ${tentativas}\n--- stderr capturado ---\n${stderr}`,
  );
  assert.match(stderr, /já caiu 5 vezes/);
  await rm(dir, { recursive: true, force: true });
});

test("uptime ilegível NÃO zera a cota: a tela não volta a piscar", async () => {
  // Medido no CI em 08/11/2026: o mesmo commit passou num run e falhou no outro
  // com "esperado 5 tentativas, veio 9". A causa não era a cota — era a leitura
  // do uptime. Com `now` vazio valendo 0, na volta seguinte `now - 0` passava de
  // 60 s, a janela reiniciava e a cota de 5 era derrotada. No aparelho isso é a
  // tela piscando para sempre, que é o que a cota existe para impedir.
  const dir = await montaRaiz({ comLauncher: true, saidaLauncher: 7 });
  const vazio = path.join(dir, "uptime-vazio");
  await writeFile(vazio, "");
  const stderr = await roda(dir, 12000, {
    GIOCHI_UPTIME_FILE: vazio,
    GIOCHI_RESTART_WINDOW: "1",
  });
  const tentativas = (stderr.match(/launcher saiu com 7/g) ?? []).length;
  assert.equal(tentativas, 5, `uptime ilegível não pode zerar a cota, veio ${tentativas}`);
  await rm(dir, { recursive: true, force: true });
});

test("um salto real de uptime ZERA a cota, de propósito", async () => {
  // O outro lado: a janela existe para "se passou tempo suficiente desde a
  // primeira falha, comece a contar de novo". Saltar de 100 para 10 000 tem de
  // zerar — senão a cota puniria quedas espaçadas por horas.
  const dir = await montaRaiz({ comLauncher: true, saidaLauncher: 7 });
  const relogio = path.join(dir, "uptime");
  await writeFile(relogio, "00100.00 00099.00\n");
  // O launcher move o relógio a cada queda: 100 -> 10000 (bem além da janela).
  const corpo = `#!/bin/sh
echo "10000.00 00099.00" > ${relogio}
exit 7
`;
  await writeFile(
    path.join(dir, "opt/giochi/apps/launcher/bin/giochi-launcher"),
    corpo,
  );
  const stderr = await roda(dir, 9000, {
    GIOCHI_UPTIME_FILE: relogio,
    GIOCHI_RESTART_WINDOW: "60",
  });
  const tentativas = (stderr.match(/launcher saiu com 7/g) ?? []).length;
  assert.ok(tentativas > 5, `o salto deveria zerar a cota, mas parou em ${tentativas}`);
  assert.match(stderr, /queda 1 de 5/);
  await rm(dir, { recursive: true, force: true });
});

// ── encerramento deliberado (relato da equipe do app, 06/11/2026) ──────────
//
// Medido no R35S: cada `verificar` da ferramenta deles derruba o launcher uma
// vez (o KMSDRM é exclusivo; não há como ler o framebuffer com ele vivo). Em
// duas horas de bancada as cinco quedas da cota se esgotaram e o `giochi-init`
// parou de reiniciar — a tela ficou parada, sem erro visível.
//
// A cota existe para o DEFEITO; a ferramenta de diagnóstico não pode consumi-la.

test("SIGTERM no launcher ZERA a cota em vez de consumi-la", async () => {
  // Mata a si mesmo com SIGTERM: é o que acontece quando o app derruba o
  // launcher para capturar o quadro. O shell devolve 143 (128+15).
  const dir = await montaRaiz({
    corpoLauncher: "#!/bin/sh\nkill -TERM $$\nsleep 1\n",
  });
  const stderr = await roda(dir, 8000);
  assert.match(stderr, /encerramento deliberado/, "não reconheceu a morte por SIGTERM");
  // Nenhuma linha pode chamar isso de queda; se chamar, a cota é consumida.
  assert.doesNotMatch(stderr, /queda \d+ de 5/);
  assert.doesNotMatch(stderr, /já caiu 5 vezes/);
  await rm(dir, { recursive: true, force: true });
});

test("exit 0 do launcher é saída normal, não queda", async () => {
  const dir = await montaRaiz({ saidaLauncher: 0 });
  const stderr = await roda(dir, 4000);
  assert.match(stderr, /encerramento deliberado/);
  assert.doesNotMatch(stderr, /já caiu 5 vezes/);
  await rm(dir, { recursive: true, force: true });
});

test("crash de verdade CONTINUA consumindo a cota", async () => {
  // O espelho do teste acima: afrouxar a proteção contra laço de crash seria
  // trocar um problema visível por um pior. Segfault = 139.
  const dir = await montaRaiz({ saidaLauncher: 139 });
  const stderr = await roda(dir, 12000);
  assert.match(stderr, /já caiu 5 vezes/, "crash deixou de consumir a cota");
  assert.doesNotMatch(stderr, /encerramento deliberado/);
  assert.equal((stderr.match(/launcher saiu com 139/g) ?? []).length, 5);
  await rm(dir, { recursive: true, force: true });
});

test("a desistência deixa rastro em arquivo, não só no console", async () => {
  // "Tela parada" num handheld é indistinguível de "não ligou". A equipe do app
  // pediu explicitamente um lugar visível; o console serial não é visível para
  // quem só tem o aparelho na mão.
  const dir = await montaRaiz({ saidaLauncher: 7 });
  await roda(dir, 12000);
  const marca = path.join(dir, "run/giochi/launcher-parado");
  const texto = await readFile(marca, "utf8");
  assert.match(texto, /^motivo=quedas_repetidas$/m);
  assert.match(texto, /^quedas=5$/m);
  assert.match(texto, /^ultimo_status=7$/m);
  assert.match(texto, /^launcher=\/.*giochi-launcher$/m);
  await rm(dir, { recursive: true, force: true });
});

test("uma arrancada nova apaga o rastro da desistência anterior", async () => {
  // Medido no R35S em 20/11/2026: matei o launcher à mão para pegar o DRM
  // master, o supervisor desistiu e gravou o marcador. Depois de subir o
  // `giochi-init` de novo, com o launcher rodando e a tela desenhando, o
  // `giochi-selftest` continuava dizendo
  //   [FAIL] giochi-init DESISTIU de reiniciar o launcher
  // — um FAIL falso, e um FAIL falso ensina o operador a ignorar o bloco
  // inteiro (§12.34, §12.22).
  //
  // Se o launcher continuar quebrado, a desistência é regravada depois das
  // $RESTART_MAX quedas: o teste do caso anterior prende esse lado.
  const dir = await montaRaiz({ saidaLauncher: 0 });
  const marca = path.join(dir, "run/giochi/launcher-parado");
  await mkdir(path.dirname(marca), { recursive: true });
  await writeFile(marca, "motivo=quedas_repetidas\nquedas=5\n");

  await roda(dir, 4000);

  await assert.rejects(
    () => stat(marca),
    "o marcador da desistência anterior sobreviveu a uma arrancada nova",
  );
  await rm(dir, { recursive: true, force: true });
});

test("o cabeçalho descreve fork+wait, não exec", async () => {  // A premissa errada é perigosa: com `exec`, `RESTART_MAX` contaria o fim
  // normal de cada jogo; com `fork`+`wait`, toda saída é anormal. Um watchdog
  // escrito sobre a premissa errada mata launcher saudável no meio da partida.
  const texto = await readFile(INIT, "utf8");
  // O cabecalho usa markdown no meio da frase: "**não** faz `exec`" e
  // "`fork` + `wait`". O regex tolera asteriscos e crases entre as palavras.
  assert.match(texto, /fork`?\s*\+\s*`?wait/i);
  assert.match(texto, /n[ãa]o\*?\*? faz `exec`/i);
  assert.match(texto, /toda saída do launcher vista aqui é anormal/i);
  // O diagrama antigo (exec) não pode voltar.
  assert.doesNotMatch(texto, /launcher ──exec──▶ jogo/);
});

test("o contrato do giochi-controllers está escrito", async () => {
  // O binário é do app; sem o contrato escrito, cada lado implementa uma
  // leitura e a divergência aparece só no aparelho.
  const texto = await readFile(INIT, "utf8");
  assert.match(texto, /argv\s+nenhum/);
  assert.match(texto, /saída 0/);
  assert.match(texto, /saída ≠0|saída diferente/);
});

test("marcador de console livre ÓRFÃO é removido: o aparelho volta a ter interface", async () => {
  // Medido no R35S em 20/11/2026: o `giochi-ports` marca
  // `/run/giochi/dev-free-console` para pegar o DRM, e grava o próprio PID ao
  // lado. Matando o wrapper com `kill -9`, o trap não roda, o marcador fica — e
  // o `giochi-init` respeita o arquivo e NÃO sobe o launcher. Resultado: tela
  // parada, sem nada dizendo por quê.
  //
  // A cura é o PID: arquivo de estado sem dono não pode ser definitivo.
  const dir = await montaRaiz({ saidaLauncher: 0 });
  const marcador = path.join(dir, "run/giochi/dev-free-console");
  await mkdir(path.dirname(marcador), { recursive: true });
  await writeFile(marcador, "");
  // PID que com certeza não existe (acima do pid_max comum).
  await writeFile(`${marcador}.pid`, "4194303\n");

  // O caminho do marcador é do AMBIENTE, não do script: sem esta variável o
  // init olharia o `/run/giochi` real e o teste não testaria nada.
  await roda(dir, 8000, { GIOCHI_DEV_FREE_FILE: marcador });

  await assert.rejects(
    () => stat(marcador),
    "o marcador órfão sobreviveu: o aparelho ficaria sem interface para sempre",
  );
  await rm(dir, { recursive: true, force: true });
});

test("marcador com dono VIVO é respeitado", async () => {
  // O outro lado, e é o que impede a cura de virar um `rm` sempre-verde: com o
  // wrapper vivo, o marcador tem de continuar valendo — senão o launcher sobe
  // por cima do port e os dois brigam pelo DRM.
  const dir = await montaRaiz({ saidaLauncher: 0 });
  const marcador = path.join(dir, "run/giochi/dev-free-console");
  await mkdir(path.dirname(marcador), { recursive: true });
  await writeFile(marcador, "");
  await writeFile(`${marcador}.pid`, `${process.pid}\n`);

  await roda(dir, 6000, { GIOCHI_DEV_FREE_FILE: marcador });

  const still = await stat(marcador).then(() => true, () => false);
  assert.ok(still, "marcador com dono vivo foi removido — o launcher subiria por cima do port");
  await rm(dir, { recursive: true, force: true });
});

// ── issue #12: o diagnóstico que só ia para a serial ─────────────────────────
//
// Medido em 02/12/2026: a tela ficou preta, o launcher caía com "No available
// video device" e **nada** em lugar legível — `/var/log/messages` só tinha o
// "starting pid ... giochi-init". Num handheld sem cabo serial, o usuário
// conclui "não ligou". Três perguntas, três testes.

test("o log do init vai também para ARQUIVO, não só para a serial", async () => {
  const dir = await montaRaiz({ saidaLauncher: 0 });
  const log = path.join(dir, "run/giochi/init.log");
  await roda(dir, 4000);
  const texto = await readFile(log, "utf8");
  // Tem de ter o que o console mostrou, e com carimbo de hora: "quando" é a
  // primeira pergunta de quem lê um log de boot.
  assert.match(texto, /giochi-init: diretório de configuração pronto/);
  assert.match(texto, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d giochi-init:/m,
    "a linha do arquivo tem de ter o carimbo de hora");
  await rm(dir, { recursive: true, force: true });
});

test("o marcador da desistência tem hora, estado do vídeo e sobrevive ao reboot", async () => {
  // `/run` é tmpfs: o marcador morria junto com o boot, e o boot seguinte não
  // tinha o que ler. O destino agora é a partição de dados; o teste aponta
  // GIOCHI_PARADA_FILE para o tmp por causa do sandbox, mas exige os campos
  // novos, que são os que tornam a próxima ocorrência diagnosticável.
  const dir = await montaRaiz({ saidaLauncher: 7 });
  await roda(dir, 12000);
  const texto = await readFile(path.join(dir, "run/giochi/launcher-parado"), "utf8");
  assert.match(texto, /^quando=\d{4}-\d\d-\d\dT/m, "sem hora, 'quando caiu' fica sem resposta");
  assert.match(texto, /^video=/m, "sem o estado do vídeo, 'No available video device' volta a ser adivinhação");
  assert.match(texto, /^sdl_video_driver=/m, "o driver pedido ao SDL explica qual caminho falhou");
  // O padrão do script tem de ser a partição de dados — o `/run` é só reserva.
  const fonte = await readFile(INIT, "utf8");
  assert.match(fonte, /PARADA_FILE="\$\{GIOCHI_PARADA_FILE:-\$PARADA_DIR\/launcher-parado\}"/);
  assert.match(fonte, /PARADA_DIR="\$\{GIOCHI_PARADA_DIR:-\/user\/\.giochi\}"/);
  await rm(dir, { recursive: true, force: true });
});

test("a arrancada nova preserva o marcador anterior como `.anterior`", async () => {
  // Apagar era o certo contra o FAIL falso (§12.34), e errado contra o
  // diagnóstico: o marcador é a ÚNICA evidência do boot que falhou. Renomear
  // resolve os dois — o selftest ignora o `.anterior` para não reprovar, mas
  // o mostra como informação.
  const dir = await montaRaiz({ saidaLauncher: 0 });
  const marca = path.join(dir, "run/giochi/launcher-parado");
  await mkdir(path.dirname(marca), { recursive: true });
  await writeFile(marca, "motivo=quedas_repetidas\nquedas=5\n");

  await roda(dir, 4000);

  await assert.rejects(() => stat(marca), "o marcador atual tinha de sair do caminho");
  const anterior = await readFile(`${marca}.anterior`, "utf8");
  assert.match(anterior, /quedas=5/, "a evidência da arrancada que falhou foi apagada");
  await rm(dir, { recursive: true, force: true });
});

test("antes de lançar, o init confere quem segura o /dev/dri/card0", async () => {
  // "O processo do splash sumiu" não é "o DRM master está livre" (§12.45).
  // É esta checagem que transforma a mensagem genérica do SDL em causa.
  const fonte = await readFile(INIT, "utf8");
  assert.match(fonte, /dono_do_drm\(\)/);
  assert.match(fonte, /esperar_drm_livre/);
  // A chamada tem de estar ANTES do lançamento, não depois da queda.
  const iEspera = fonte.indexOf("\n        if ! esperar_drm_livre; then");
  const iLanca = fonte.indexOf('\n        "$LAUNCHER"\n');
  assert.ok(iEspera > 0 && iLanca > 0, "os dois pontos têm de existir");
  assert.ok(iEspera < iLanca,
    "a espera pelo DRM roda DEPOIS do launcher — a falha já aconteceu");

  // E a leitura é de /proc, nunca de `ps` (§12.46).
  const bloco = fonte.slice(fonte.indexOf("dono_do_drm()"), fonte.indexOf("log() {"));
  assert.match(bloco, /\/proc\/\[0-9\]\*\/fd\/\*/);
  assert.doesNotMatch(bloco, /\bps\b/);
});

test("o init exporta a rotação do DTB para o launcher (§12.88)", async () => {
  // Com o launcher no ar o fbcon NÃO assume (DEFERRED_TAKEOVER), então
  // `fbcon/rotate` fica 0; e o `fbcon=rotate:` da cmdline saiu. Sem o
  // `GIOCHI_ROTATE`, o launcher dependeria de deduzir o formato — que acerta
  // no X55 de hoje e erra num painel retrato montado ao contrário.
  const dir = await montaRaiz({
    comLauncher: true,
    corpoLauncher:
      '#!/bin/sh\nprintf "%s" "${GIOCHI_ROTATE:-vazio}" >"$(dirname "$0")/rot.txt"\nexit 0\n',
  });
  const rotacao = path.join(dir, "rotacao");
  await writeFile(rotacao, "graus=270\nfbcon=3\norigem=dtb\n");

  await roda(dir, 4000, { GIOCHI_ROTACAO_FILE: rotacao });

  const lida = (
    await readFile(path.join(dir, "opt/giochi/apps/launcher/bin/rot.txt"), "utf8")
  ).trim();
  assert.equal(lida, "270", "o launcher recebeu GIOCHI_ROTATE errado");
  await rm(dir, { recursive: true, force: true });
});

test("com o patch do SDL2, o init exporta GIOCHI_ROTATE=0 (§12.95)", async () => {
  // É a metade que faz a frota de hoje funcionar sem recompilar app nenhum.
  // O `libSDL2` desta imagem apresenta girado e entrega janela 1280x720; um
  // app que girasse de novo ficaria 180° fora. Todos os apps leem
  // `GIOCHI_ROTATE` (ou o `graus=` de onde ele sai), então o 0 chega neles.
  const dir = await montaRaiz({
    comLauncher: true,
    corpoLauncher:
      '#!/bin/sh\nprintf "%s" "${GIOCHI_ROTATE:-vazio}" >"$(dirname "$0")/rot.txt"\nexit 0\n',
  });
  const rotacao = path.join(dir, "rotacao");
  await writeFile(rotacao, "graus=0\npainel_graus=270\nsdl=270\nfbcon=3\norigem=dtb\n");

  await roda(dir, 4000, { GIOCHI_ROTACAO_FILE: rotacao });

  const lida = (
    await readFile(path.join(dir, "opt/giochi/apps/launcher/bin/rot.txt"), "utf8")
  ).trim();
  assert.equal(lida, "0", "o launcher tem de saber que não precisa girar");
  await rm(dir, { recursive: true, force: true });
});

test("o init exporta a escala de render do contrato para o toolkit (§12.108)", async () => {
  // `escala=` em /etc/giochi/rotacao é a fração do alvo lógico em que o patch
  // do libSDL2 desenha o FBO (medido no X55: 0.5625 = 720x405, 57,9 fps contra
  // 36,8 fps a 1280x720). Quem lê a variável é o patch; o init só a entrega.
  const dir = await montaRaiz({
    comLauncher: true,
    corpoLauncher:
      '#!/bin/sh\nprintf "%s" "${SDL_VIDEO_KMSDRM_ROTATE_SCALE:-vazio}" >"$(dirname "$0")/esc.txt"\nexit 0\n',
  });
  const rotacao = path.join(dir, "rotacao");
  await writeFile(
    rotacao,
    "graus=0\npainel_graus=270\nsdl=270\nfbcon=3\nescala=0.5625\norigem=dtb\n",
  );

  await roda(dir, 4000, {
    GIOCHI_ROTACAO_FILE: rotacao,
    SDL_VIDEO_KMSDRM_ROTATE_SCALE: "",
  });

  const lida = (
    await readFile(path.join(dir, "opt/giochi/apps/launcher/bin/esc.txt"), "utf8")
  ).trim();
  assert.equal(lida, "0.5625", "o launcher (e os filhos) têm de receber a escala do contrato");
  await rm(dir, { recursive: true, force: true });
});

test("escala ausente (ou inválida) não exporta nada, e a do ambiente vence", async () => {
  // Três casos que o `:-` e o `case` protegem: contrato de imagem antiga (sem
  // a chave) não pode inventar escala; valor quebrado no arquivo não pode
  // chegar ao toolkit; e quem definiu a sua (A/B, um jogo específico) continua
  // mandando — a mesma regra do GIOCHI_ROTATE e do SDL_VIDEODRIVER.
  for (const [contrato, ambiente, esperado] of [
    ["graus=0\npainel_graus=270\nsdl=270\nfbcon=3\norigem=dtb\n", "", "vazio"],
    ["graus=0\npainel_graus=270\nsdl=270\nfbcon=3\nescala=abc\norigem=dtb\n", "", "vazio"],
    ["graus=0\npainel_graus=270\nsdl=270\nfbcon=3\nescala=0.5625\norigem=dtb\n", "0.75", "0.75"],
  ]) {
    const dir = await montaRaiz({
      comLauncher: true,
      corpoLauncher:
        '#!/bin/sh\nprintf "%s" "${SDL_VIDEO_KMSDRM_ROTATE_SCALE:-vazio}" >"$(dirname "$0")/esc.txt"\nexit 0\n',
    });
    const rotacao = path.join(dir, "rotacao");
    await writeFile(rotacao, contrato);
    await roda(dir, 4000, {
      GIOCHI_ROTACAO_FILE: rotacao,
      SDL_VIDEO_KMSDRM_ROTATE_SCALE: ambiente,
    });
    const lida = (
      await readFile(path.join(dir, "opt/giochi/apps/launcher/bin/esc.txt"), "utf8")
    ).trim();
    assert.equal(lida, esperado, `contrato=${JSON.stringify(contrato)} ambiente=${JSON.stringify(ambiente)}`);
    await rm(dir, { recursive: true, force: true });
  }
});

test("o arquivo de rotação do USUÁRIO vence o do sistema", async () => {
  // O launcher lê `GIOCHI_ROTATE` antes do arquivo do usuário; se o init
  // exportasse sempre, a escolha do usuário seria ignorada no arranque.
  const dir = await montaRaiz({
    comLauncher: true,
    corpoLauncher:
      '#!/bin/sh\nprintf "%s" "${GIOCHI_ROTATE:-vazio}" >"$(dirname "$0")/rot.txt"\nexit 0\n',
  });
  const rotacao = path.join(dir, "rotacao");
  await writeFile(rotacao, "graus=270\nfbcon=3\norigem=dtb\n");
  await writeFile(path.join(dir, ".config/giochi/rotation"), "0\n");

  await roda(dir, 4000, { GIOCHI_ROTACAO_FILE: rotacao });

  const lida = (
    await readFile(path.join(dir, "opt/giochi/apps/launcher/bin/rot.txt"), "utf8")
  ).trim();
  assert.equal(lida, "vazio", "o init sobrescreveu a escolha do usuário");
  await rm(dir, { recursive: true, force: true });
});
