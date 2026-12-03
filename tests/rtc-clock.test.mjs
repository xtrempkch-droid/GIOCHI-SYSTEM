import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

// Contrato do RTC, levantado pela equipe do app em 06/11/2026:
//
//   "O relógio diz 2017, sem RTC e sem rádio. Isso quebrava a licença: emitida
//    em 2026, o veredito era 'não sei julgar'... fica a pergunta: tem como o
//    R35S guardar hora?"
//
// Medido no aparelho: **tem**. `rk808-rtc`, `/dev/rtc0`, e `hwclock -w`
// sobrevive a reboot (gravei 13:30:00, li 13:31:57 depois do ciclo de energia).
//
// O que faltava era o caminho de VOLTA: `CONFIG_RTC_HCTOSYS=y` faz o kernel ler
// o RTC e acertar o relógio do sistema no boot, mas ninguém gravava a hora
// acertada de volta. O `S50hwclock` fecha isso no `stop` do `rcK`.
//
// A guarda que estes testes protegem: um relógio de 1970 gravado no RTC é PIOR
// que um relógio que se perde — o aparelho nasce em 1970 para sempre, e nenhum
// piso de tempo (nem o do catálogo assinado do app) corrige para trás.

const SCRIPT = path.join(
  ROOT,
  "device/common/rootfs-overlay/etc/init.d/S50hwclock",
);

const ler = () => readFileSync(SCRIPT, "utf8");

// Monta uma raiz falsa com `hwclock` instrumentado, para exercitar a decisão
// sem RTC de verdade. O binário falsificado grava uma linha a cada chamada, e é
// isso que os testes leem: não basta o script sair com 0, tem de GRAVAR ou NÃO.
function monta({ piso = "2026", anoFalso = null, comRtc = true }) {
  const dir = mkdtempSync(path.join(tmpdir(), "hwclock-"));
  mkdirSync(path.join(dir, "etc/giochi"), { recursive: true });
  mkdirSync(path.join(dir, "bin"), { recursive: true });
  mkdirSync(path.join(dir, "dev"), { recursive: true });
  mkdirSync(path.join(dir, "sys/class/rtc/rtc0"), { recursive: true });

  writeFileSync(
    path.join(dir, "etc/giochi/build-info.txt"),
    `name=Giochi System\nbuilt_at_utc=${piso}-11-06T19:37:01Z\n`,
  );
  if (comRtc) writeFileSync(path.join(dir, "dev/rtc0"), "");
  writeFileSync(path.join(dir, "sys/class/rtc/rtc0/name"), "rk808-rtc\n");

  const marcas = path.join(dir, "marcas.txt");
  writeFileSync(marcas, "");
  // `date +%Y` devolve o ano pedido; `hwclock -w` registra "gravou".
  writeFileSync(
    path.join(dir, "bin/hwclock"),
    `#!/bin/sh\necho "gravou $*" >>"${marcas}"\nexit 0\n`,
  );
  chmodSync(path.join(dir, "bin/hwclock"), 0o755);

  const dateFalso = path.join(dir, "bin/date");
  if (anoFalso !== null) {
    writeFileSync(dateFalso, `#!/bin/sh\necho "${anoFalso}"\n`);
    chmodSync(dateFalso, 0o755);
  }

  // Cópia do script com os caminhos absolutos redirecionados para a raiz falsa.
  const texto = readFileSync(SCRIPT, "utf8")
    .replace(/\/etc\/giochi\/build-info\.txt/g, path.join(dir, "etc/giochi/build-info.txt"))
    .replace(/\/sys\/class\/rtc\/rtc0/g, path.join(dir, "sys/class/rtc/rtc0"))
    .replace(/\/dev\/rtc0/g, path.join(dir, "dev/rtc0"));
  const destino = path.join(dir, "S50hwclock");
  writeFileSync(destino, texto);
  chmodSync(destino, 0o755);

  return { dir, script: destino, marcas };
}

function roda(cenario, acao) {
  const env = {
    ...process.env,
    PATH: `${cenario.dir}/bin:${process.env.PATH}`,
    GIOCHI_RELOGIO_PISO_ANO: "",
  };
  // `log()` escreve em stderr de propósito (é diagnóstico, não dado). Capturar
  // só o stdout devolveria string vazia e o teste "passaria" sem testar nada —
  // exatamente o defeito que este repositório combate.
  const r = spawnSync("sh", [cenario.script, acao], { env, encoding: "utf8" });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

test("o piso vem do build-info.txt da imagem, não de um número escrito à mão", () => {
  const texto = ler();
  assert.match(texto, /built_at_utc/);
  assert.match(texto, /\/etc\/giochi\/build-info\.txt/);
  // O reserva existe para o caso de o arquivo faltar; não pode ser o caminho
  // principal, senão o piso envelhece a cada ano.
  assert.match(texto, /PISO_ANO="\$\{GIOCHI_RELOGIO_PISO_ANO:-\$\(sed[^)]*built_at_utc/s);
});

test("o build grava /etc/giochi/build-info.txt no TARGET (não só em out/)", () => {
  // O `out/<device>/build-info.txt` NÃO vai para a imagem — é o erro fácil de
  // cometer aqui, e o sintoma seria o piso caindo sempre no reserva.
  const postBuild = readFileSync(path.join(ROOT, "scripts/post-build.sh"), "utf8");
  assert.match(postBuild, /\/etc\/giochi\/build-info\.txt/);
  assert.match(postBuild, /GIOCHI_BUILD_INFO_LINHAS/);
  const build = readFileSync(path.join(ROOT, "scripts/build-device.sh"), "utf8");
  assert.match(build, /GIOCHI_BUILD_INFO_LINHAS=/, "build-device tem de exportar as linhas");
  assert.match(build, /export GIOCHI_BUILD_INFO_LINHAS/);
  // Sem senha: este arquivo vai para o cartão.
  const trecho = build.slice(build.indexOf("GIOCHI_BUILD_INFO_LINHAS="), build.indexOf("export GIOCHI_BUILD_INFO_LINHAS"));
  assert.ok(!/PASSWD|password/i.test(trecho), "build-info.txt na imagem não pode levar senha");
});

test("ano anterior ao piso NÃO é gravado no RTC", () => {
  // O caso real: bateria do RTC descarregada, relógio em 1970.
  const c = monta({ piso: "2026", anoFalso: "1970" });
  try {
    const saida = roda(c, "stop");
    assert.match(saida, /NÃO grava/, `deveria recusar; saída: ${saida}`);
    assert.equal(readFileSync(c.marcas, "utf8").trim(), "", "hwclock NÃO podia ser chamado");
  } finally {
    rmSync(c.dir, { recursive: true, force: true });
  }
});

test("ano igual ou posterior ao piso É gravado no RTC", () => {
  const c = monta({ piso: "2026", anoFalso: "2027" });
  try {
    const saida = roda(c, "stop");
    assert.match(readFileSync(c.marcas, "utf8"), /gravou -w/, `saída: ${saida}`);
    assert.match(saida, /RTC acertado/);
  } finally {
    rmSync(c.dir, { recursive: true, force: true });
  }
});

test("sem /dev/rtc0 não falha — desligamento não pode travar", () => {
  // A hora é o último item da lista. Um aparelho sem RTC tem de desligar.
  const c = monta({ piso: "2026", anoFalso: "2027", comRtc: false });
  try {
    const saida = roda(c, "stop");
    assert.match(saida, /sem .*rtc0, nada a gravar/);
    assert.equal(readFileSync(c.marcas, "utf8").trim(), "");
  } finally {
    rmSync(c.dir, { recursive: true, force: true });
  }
});

test("data ilegível não vira gravação às cegas", () => {
  // `date +%Y` vazio acontece quando o relógio está absurdo (ano negativo) ou
  // quando o busybox não tem o applet. Casar `[` com string vazia explodiria
  // com "integer expression expected" e derrubaria o rcK.
  const c = monta({ piso: "2026", anoFalso: "" });
  try {
    const saida = roda(c, "stop");
    assert.equal(readFileSync(c.marcas, "utf8").trim(), "", "não podia gravar");
    assert.match(saida, /ilegível|NÃO grava/);
  } finally {
    rmSync(c.dir, { recursive: true, force: true });
  }
});

test("o gancho é o `stop` do rcK, e o start não grava", () => {
  // No boot o relógio acabou de vir DO RTC: gravar de volta é escrita em NVRAM
  // sem ganho. A assimetria é o desenho, não descuido.
  const texto = ler();
  assert.match(texto, /^\s*stop\)/m);
  assert.match(texto, /^\s*start\)/m);
  const c = monta({ piso: "2026", anoFalso: "2027" });
  try {
    roda(c, "start");
    assert.equal(
      readFileSync(c.marcas, "utf8").trim(),
      "",
      "`start` não pode escrever no RTC",
    );
  } finally {
    rmSync(c.dir, { recursive: true, force: true });
  }
});

// ── o aparelho tem de CONSEGUIR responder ──────────────────────────────────
//
// A pergunta do app ("tem como guardar hora?") não pode depender de SSH nem de
// ler /sys à mão: no handheld o único canal é o que está na tela. O selftest é
// o que responde, e ele já vai para o cartão.

const SELFTEST = path.join(
  ROOT,
  "device/common/rootfs-overlay/usr/bin/giochi-selftest",
);

test("o selftest reporta o relógio, e usa o MESMO piso do S50hwclock", () => {
  const texto = readFileSync(SELFTEST, "utf8");
  assert.match(texto, /\/sys\/class\/rtc\/rtc0\/name/, "tem de reportar o nome do RTC");
  // Dois pisos diferentes seria a divergência que este repositório combate:
  // um diz "ok" e o outro recusa gravar, e ninguém sabe qual acreditar.
  assert.match(texto, /built_at_utc=/, "o piso tem de vir do build-info.txt também aqui");
  // Perguntar pela HORA, não pelo nó: /dev/rtc0 presente com data de 1970 é o
  // defeito que quebra licença com prazo, e um teste de existência daria PASS.
  assert.match(texto, /relógio em \$ANO, antes de \$PISO/);
});

test("o selftest distingue 'não tem RTC' de 'ninguém acertou o relógio'", () => {
  const texto = readFileSync(SELFTEST, "utf8");
  // Sem essa distinção o operador troca o hardware errado.
  assert.match(texto, /não é falta de RTC: ninguém acertou o relógio/);
});

// ── as duas falhas que este trabalho produziu, viradas em teste ────────────
//
// As duas foram medidas no build de 06/11/2026, as duas deixaram o build
// VERDE, e as duas são da mesma família: "funcionou na minha máquina" porque
// nada perguntou pela consequência.

const INITD = path.join(ROOT, "device/common/rootfs-overlay/etc/init.d");

test("todo script de /etc/init.d do overlay é executável", () => {
  // `S50hwclock` foi criado como 0644 e chegou assim ao `target/`: o `rcK`
  // chama `$script stop`, recebe `Permission denied`, e o RTC nunca é gravado.
  // O sintoma ("a hora não guarda") não aponta para modo de arquivo.
  //
  // O `post-build.sh` agora falha o build nisso, mas descobrir num build de
  // 40 min é caro: este teste pega em 10 ms, antes do commit.
  const scripts = readdirSync(INITD).filter((n) => /^S\d\d/.test(n));
  assert.ok(scripts.length > 0, "nenhum script de init encontrado");
  const semExec = scripts.filter((n) => {
    const m = statSync(path.join(INITD, n)).mode;
    return (m & 0o111) === 0;
  });
  assert.deepEqual(semExec, [], `sem bit +x: ${semExec.join(", ")}`);
});

test("o bloco do build-info vem ANTES do `exit 0` do inittab", () => {
  // Medido: o bloco ficou no fim do arquivo e não rodou em build RETOMADO —
  // o bloco do inittab sai com `exit 0` quando a linha já está lá, e tudo
  // depois dele é código morto. `/etc/giochi/build-info.txt` não apareceu na
  // imagem e o log não disse nada, porque o `echo` também nunca rodou.
  const texto = readFileSync(path.join(ROOT, "scripts/post-build.sh"), "utf8");
  const posBuildInfo = texto.indexOf("/etc/giochi/build-info.txt");
  const posExit = texto.indexOf('echo "post-build: inittab já chama giochi-init"');
  assert.ok(posBuildInfo > 0, "o bloco do build-info.txt sumiu");
  assert.ok(posExit > 0, "o early-exit do inittab sumiu (mudou de forma?)");
  assert.ok(
    posBuildInfo < posExit,
    "build-info.txt voltou para depois do `exit 0`: em build retomado ele não roda",
  );
});

// ── issue #16: o relógio em 2017 quebrava TODO download HTTPS ───────────────
//
// Medido no aparelho em 02/12/2026:
//
//   $ date
//   Sat Aug  5 09:47:41 UTC 2017
//   $ python3 -c 'urllib.request.urlopen("https://github.com/...")'
//   URLError: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed:
//     certificate is not yet valid
//
// Com `date -u -s "2026-12-02 18:05:00"`, o MESMO download funciona. O
// `S50hwclock` antigo só gravava no `stop` e nunca acertava — com o piso
// bloqueando a escrita de 2017, o aparelho ficava em 2017 para sempre.

/** Bancada com `date`/`ntpd`/`ip`/`timeout` instrumentados. */
function montaRelogio({
  anoFalso = "2017",
  arquivo = null,
  ntpOk = true,
  comRota = true,
  // O `ntpd` do BUSYBOX daemoniza SEM `-n`: devolve 0 na hora e acerta num
  // filho. O fake reproduz isso — só acerta na hora quando recebe `-n`.
  ntpdDaemoniza = false,
  // Copia do script com o `-n` removido, para provar que a correção importa.
  semN = false,
} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "relogio-"));
  mkdirSync(path.join(dir, "etc/giochi"), { recursive: true });
  mkdirSync(path.join(dir, "bin"), { recursive: true });
  mkdirSync(path.join(dir, "sys/class/rtc/rtc0"), { recursive: true });
  mkdirSync(path.join(dir, "caixa"), { recursive: true });
  writeFileSync(path.join(dir, "etc/giochi/build-info.txt"), "built_at_utc=2026-11-06T19:37:01Z\n");
  writeFileSync(path.join(dir, "sys/class/rtc/rtc0/name"), "rk808-rtc\n");

  const chamadas = path.join(dir, "chamadas.txt");
  writeFileSync(chamadas, "");

  // `date` falso: o ano vem do cenário, e `-s` aplica a data no arquivo de
  // "relógio do sistema" para podermos verificar a mudança.
  const relogio = path.join(dir, "agora.txt");
  writeFileSync(relogio, `${anoFalso}-08-05 09:47:41`);
  writeFileSync(
    path.join(dir, "bin/date"),
    `#!/bin/sh
echo "date $*" >>"${chamadas}"
case "$*" in
  "-u -s "*) printf '%s' "\${3}" >"${relogio}"; exit 0 ;;
  "+%Y") cut -c1-4 <"${relogio}"; exit 0 ;;
  "-u +%Y-%m-%d\\\\ %H:%M:%S"|"-u +%Y-%m-%d %H:%M:%S") cat "${relogio}"; exit 0 ;;
  "+%Y-%m-%dT%H:%M:%SZ"|"-u +%Y-%m-%dT%H:%M:%SZ") cat "${relogio}"; exit 0 ;;
esac
cat "${relogio}"
`,
  );
  chmodSync(path.join(dir, "bin/date"), 0o755);

  writeFileSync(
    path.join(dir, "bin/ntpd"),
    ntpdDaemoniza
      ? `#!/bin/sh
echo "ntpd $*" >>"${chamadas}"
[ "${ntpOk ? "1" : "0"}" = "1" ] || exit 1
case " $* " in
  *" -n "*) printf '2026-12-02 18:05:00' >"${relogio}"; exit 0 ;;
esac
# Sem -n: daemoniza. O filho acerta DEPOIS de o pai sair com 0.
( sleep 0.3; printf '2026-12-02 18:05:00' >"${relogio}" ) >/dev/null 2>&1 &
exit 0
`
      : `#!/bin/sh
echo "ntpd $*" >>"${chamadas}"
[ "${ntpOk ? "1" : "0"}" = "1" ] && printf '2026-12-02 18:05:00' >"${relogio}" && exit 0
exit 1
`,
  );
  chmodSync(path.join(dir, "bin/ntpd"), 0o755);
  writeFileSync(
    path.join(dir, "bin/timeout"),
    `#!/bin/sh
echo "timeout $1" >>"${chamadas}"
shift
exec "$@"
`,
  );
  chmodSync(path.join(dir, "bin/timeout"), 0o755);
  writeFileSync(
    path.join(dir, "bin/ip"),
    `#!/bin/sh
echo "ip $*" >>"${chamadas}"
[ "${comRota ? "1" : "0"}" = "1" ] && echo "default via 10.55.0.1 dev usb0"
exit 0
`,
  );
  chmodSync(path.join(dir, "bin/ip"), 0o755);
  writeFileSync(path.join(dir, "bin/hwclock"), `#!/bin/sh\necho "hwclock $*" >>"${chamadas}"\nexit 0\n`);
  chmodSync(path.join(dir, "bin/hwclock"), 0o755);

  const caixa = path.join(dir, "caixa");
  if (arquivo !== null) writeFileSync(path.join(caixa, "relogio"), arquivo + "\n");

  let texto = readFileSync(SCRIPT, "utf8")
    .replace(/\/etc\/giochi\/build-info\.txt/g, path.join(dir, "etc/giochi/build-info.txt"))
    .replace(/\/sys\/class\/rtc\/rtc0/g, path.join(dir, "sys/class/rtc/rtc0"))
    .replace(/\/dev\/rtc0/g, path.join(dir, "dev/rtc0"));
  // `replaceAll`: o cabeçalho do script TAMBÉM cita `ntpd -q -n -p`, e um
  // `replace` simples acertaria o comentário e deixaria a chamada intacta —
  // o teste passaria sem testar a regressão. (Aconteceu na primeira versão.)
  if (semN) texto = texto.replaceAll("ntpd -q -n -p", "ntpd -q -p");
  const destino = path.join(dir, "S50hwclock");
  writeFileSync(destino, texto);
  chmodSync(destino, 0o755);

  const env = {
    ...process.env,
    PATH: `${dir}/bin:${process.env.PATH}`,
    GIOCHI_RELOGIO_DIR: caixa,
    GIOCHI_RELOGIO_ESTADO: path.join(dir, "estado"),
    GIOCHI_RELOGIO_PISO_ANO: "",
  };
  return {
    dir,
    caixa,
    caixaArq: path.join(caixa, "relogio"),
    estado: path.join(dir, "estado"),
    chamadas: () => readFileSync(chamadas, "utf8"),
    agora: () => readFileSync(path.join(dir, "agora.txt"), "utf8"),
    roda: (acao) => {
      const r = spawnSync("sh", [destino, acao], { env, encoding: "utf8" });
      return `${r.stdout ?? ""}${r.stderr ?? ""}`;
    },
    limpar: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("o start ACRESCENTA o NTP ao applet do busybox, e ele é opt-in no fragmento", () => {
  // Sem o applet, `ntpd` não existe na imagem e o relógio só pode vir do
  // arquivo/RTC — o que continua funcionando, mas sem rede não há como acertar.
  const frag = readFileSync(path.join(ROOT, "config/common.busybox.fragment"), "utf8");
  assert.match(frag, /^CONFIG_NTPD=y$/m, "o applet ntpd tem de estar ligado no fragmento comum");
  const texto = ler();
  // `-q` = sincronização única; `-n` = primeiro plano, para o `-q` só sair
  // DEPOIS de acertar. Sem `-n` o busybox daemoniza e devolve 0 antes de
  // escrever a hora (issue #21, medido no aparelho em 03/12/2026).
  assert.match(texto, /ntpd -q -n -p/, "o start usa `-q -n`: sem `-n` o ntpd daemoniza");
});

test("start restaura do arquivo quando o RTC está velho, e prova a mudança", () => {
  // O caso real do aparelho: RTC em 2017, e o arquivo da sessão anterior em
  // 2026. É o único caminho que funciona SEM rede.
  const c = montaRelogio({ anoFalso: "2017", arquivo: "2026-12-01 22:30:00" });
  try {
    const saida = c.roda("start");
    assert.match(saida, /restaurado do arquivo: 2026-12-01 22:30:00/, `saída: ${saida}`);
    assert.match(c.agora(), /^2026-12-01 22:30:00/,
      `o relógio do sistema não foi alterado: ${c.agora()}`);
    // Arquivo já plausível → NTP nem é tentado (desperdício de boot).
    assert.doesNotMatch(c.chamadas(), /ntpd /, "sincronizou por NTP sem precisar");
  } finally {
    c.limpar();
  }
});

test("sem arquivo e sem RTC bom, o start tenta NTP — e ele é quem acerta", () => {
  const c = montaRelogio({ anoFalso: "2017" });
  try {
    const saida = c.roda("start");
    assert.match(c.chamadas(), /ntpd -q -n -p pool\.ntp\.org/, `saída: ${saida}`);
    assert.match(saida, /acertado por NTP/);
    assert.match(c.agora(), /^2026-12-02 18:05:00/);
  } finally {
    c.limpar();
  }
});

// ── issue #21: o `ntpd` do busybox daemoniza sem `-n` ──────────────────────
//
// Medido no aparelho em 03/12/2026:
//
//   # ntpd -q -p pool.ntp.org; echo "saiu com $?"; date -u
//   saiu com 0
//   Sat Aug  5 09:09:00 UTC 2017        ← ainda 2017, imediatamente depois
//   # sleep 15; date -u
//   Thu Dec  3 18:03:34 UTC 2026        ← o filho acertou, escondido
//
// A checagem `relogio_plausivel` rodava na janela e concluía "implausível".

test("com o ntpd que daemoniza sem -n, o script acerta porque passa -n", () => {
  const c = montaRelogio({ anoFalso: "2017", ntpdDaemoniza: true });
  try {
    const saida = c.roda("start");
    assert.match(c.chamadas(), /ntpd -q -n -p pool\.ntp\.org/, `chamadas: ${c.chamadas()}`);
    assert.match(saida, /acertado por NTP/, `saída: ${saida}`);
    assert.match(c.agora(), /^2026-12-02 18:05:00/);
  } finally {
    c.limpar();
  }
});

test("SEM -n o MESMO fake daemoniza e a checagem vê 2017 — a regressão", () => {
  // Prova que o teste acima não é decorativo: a única diferença é o `-n`.
  const c = montaRelogio({ anoFalso: "2017", ntpdDaemoniza: true, semN: true });
  try {
    const saida = c.roda("start");
    assert.match(saida, /ntpd disse ok e o ano continua implausível/, `saída: ${saida}`);
    assert.match(c.agora(), /^2017-/, "o filho do fake ainda não acertou quando a checagem roda");
  } finally {
    c.limpar();
  }
});

test("o prazo do ntpd passa da janela de 10 s do busybox (senão mata a tentativa boa)", () => {
  // Medido no busybox 1.37.0 — o mesmo da imagem — em container Alpine:
  //   ntpd -q -n -p <servidor bom>      -> exit 0 em 2,0 s
  //   ntpd -q -n -p <peer inalcançável> -> "Alarm clock", exit 142, em 10,0 s
  // O próprio busybox arma `alarm(10)` esperando a primeira resposta
  // (`networking/ntpd.c`). Um prazo menor que 10 s mata a tentativa na faixa
  // em que um servidor lento-mas-bom ainda acertaria — e o defeito seria
  // silencioso: o NTP "nunca funciona" e o estado fica `fonte=rtc`.
  const c = montaRelogio({ anoFalso: "2017" });
  try {
    const saida = c.roda("start");
    const linha = c.chamadas().split("\n").find((l) => l.startsWith("timeout "));
    assert.ok(linha, `o script tem de chamar o timeout; chamadas: ${c.chamadas()}`);
    const prazo = Number(linha.split(" ")[1]);
    assert.ok(
      prazo > 10,
      `prazo de ${prazo}s corta a janela de 10s do busybox — use 12; saída: ${saida}`,
    );
  } finally {
    c.limpar();
  }
});

test("sem rota default o NTP não é tentado (e o boot segue)", () => {
  const c = montaRelogio({ anoFalso: "2017", comRota: false });
  try {
    const saida = c.roda("start");
    assert.doesNotMatch(c.chamadas(), /ntpd /, "tentou NTP sem rota");
    assert.match(saida, /sem rota default/);
  } finally {
    c.limpar();
  }
});

test("arquivo de relógio ABSURDO (1970) é ignorado: o piso vale para ele também", () => {
  const c = montaRelogio({ anoFalso: "2017", arquivo: "1970-01-01 00:00:00", ntpOk: false });
  try {
    const saida = c.roda("start");
    assert.match(saida, /antes do piso 2026 — ignorado/, `saída: ${saida}`);
    assert.match(c.agora(), /^2017-/, "aceitou uma data abaixo do piso");
  } finally {
    c.limpar();
  }
});

test("arquivo mais VELHO que o relógio atual não é aplicado", () => {
  // Regressão de boot: o arquivo do dia anterior não pode fazer o aparelho
  // voltar no tempo depois de o NTP já ter acertado nesta sessão.
  // Relógio em 2026-08-05; o arquivo é de JANEIRO — mais velho.
  const c = montaRelogio({ anoFalso: "2026", arquivo: "2026-01-01 00:00:00" });
  try {
    const saida = c.roda("start");
    assert.match(saida, /não é mais novo que o relógio atual/, `saída: ${saida}`);
  } finally {
    c.limpar();
  }
});

test("stop grava o arquivo da sessão — é o que sobrevive ao reboot", () => {
  const c = montaRelogio({ anoFalso: "2026" });
  try {
    c.roda("stop");
    assert.match(readFileSync(c.caixaArq, "utf8"), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/m,
      "o arquivo tem de ter o formato que o `date -s` do busybox aceita");
  } finally {
    c.limpar();
  }
});

test("stop NÃO grava arquivo quando o relógio está abaixo do piso", () => {
  const c = montaRelogio({ anoFalso: "2017" });
  try {
    const saida = c.roda("stop");
    assert.match(saida, /NÃO gravo no arquivo/);
    assert.throws(() => statSync(c.caixaArq), "gravou 2017: o aparelho nasceria em 2017 para sempre");
  } finally {
    c.limpar();
  }
});

test("o estado diz se dá para confiar na hora (pedido 2 da issue)", () => {
  const velho = montaRelogio({ anoFalso: "2017", ntpOk: false });
  try {
    velho.roda("start");
    const t = readFileSync(velho.estado, "utf8");
    assert.match(t, /^confiavel=nao$/m, `estado: ${t}`);
    assert.match(t, /^ano=2017$/m);
    assert.match(t, /^piso=2026$/m);
  } finally {
    velho.limpar();
  }

  const bom = montaRelogio({ anoFalso: "2026" });
  try {
    bom.roda("start");
    const t = readFileSync(bom.estado, "utf8");
    assert.match(t, /^confiavel=sim$/m, `estado: ${t}`);
  } finally {
    bom.limpar();
  }
});
