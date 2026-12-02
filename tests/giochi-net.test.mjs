// A saída para a internet (issue #13), medida em 02/12/2026.
//
// O aparelho não sai para a internet sozinho, de propósito: o `udhcpd` do
// `usb0` não anuncia gateway porque o console não encaminha pacote (§12.66). O
// custo apareceu no PortMaster: ele abre em «offline mode», «atualizar» não
// baixa a lista e «instalar» não baixa port — e a mensagem fala de conexão,
// então o usuário conclui que **o PortMaster está quebrado**.
//
// O `giochi-net` responde "o aparelho alcança a internet?" e oferece os dois
// caminhos. Estes testes rodam o script de verdade, com `ip`/`nc`/`ping`/
// `wpa_passphrase` falsos no PATH — porque o modo de falha aqui é o comando
// relatar intenção em vez de consequência (§12.30).

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const NET = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-net");
const PORTS = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-ports");
const SELFTEST = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-selftest");

/**
 * Bancada: PATH com `ip`, `nc`, `ping` e `wpa_passphrase` falsos.
 *
 * `online` decide o que o `nc -z` responde — é a CONSEQUÊNCIA, não a config.
 */
function bancada({
  online = false,
  usbUp = true,
  rotas = "",
  resolvOk = true,
  registros = true,
} = {}) {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-net-"));
  const bin = path.join(raiz, "bin");
  mkdirSync(bin, { recursive: true });
  const log = path.join(raiz, "chamadas.log");
  // Interpolado FORA do template literal: aspas dentro de `${...}` num
  // template quebra o parser do Node (foi o que aconteceu aqui).
  const USB_UP = usbUp ? "1" : "0";
  const ONLINE = online ? 0 : 1;
  const RESOLV_OK = resolvOk ? 0 : 1;

  const scripts = {
    ip: `#!/bin/sh
echo "ip $*" >> ${log}
case "$1" in
  route)
    if [ "$2" = "replace" ] || [ "$2" = "add" ] || [ "$2" = "del" ]; then exit 0; fi
    printf '%s\\n' "${rotas}"
    exit 0 ;;
  -4)
    # ip -4 addr show dev <iface> — só o usb0 tem endereço na bancada
    if [ "${USB_UP}" = "1" ] && [ "$5" = "usb0" ]; then
      echo "    inet 10.55.0.2/24 scope global usb0"
    fi
    exit 0 ;;
esac
exit 0
`,
    nc: `#!/bin/sh
echo "nc $*" >> ${log}
exit ${ONLINE}
`,
    // A sonda primária desde a issue #15: `wget -q -T 5 -O /dev/null URL`.
    wget: `#!/bin/sh
echo "wget $*" >> ${log}
exit ${ONLINE}
`,
    // `nslookup` do busybox usa getaddrinfo — o mesmo caminho do PortMaster.
    nslookup: `#!/bin/sh
echo "nslookup $*" >> ${log}
exit ${RESOLV_OK}
`,
    // `python3` é o degrau alternativo; não deve ser usado quando há wget.
    python3: `#!/bin/sh
echo "python3 $*" >> ${log}
exit ${ONLINE}
`,
    ping: `#!/bin/sh
echo "ping $*" >> ${log}
exit ${ONLINE}
`,
    wpa_passphrase: `#!/bin/sh
echo "wpa_passphrase $*" >> ${log}
printf 'network={\\n\\tssid="%s"\\n\\tpsk=0000\\n}\\n' "$1"
`,
  };
  for (const [nome, corpo] of Object.entries(scripts)) {
    const p = path.join(bin, nome);
    writeFileSync(p, corpo);
    chmodSync(p, 0o755);
  }

  const resolv = path.join(raiz, "resolv.conf");
  writeFileSync(resolv, "nameserver 192.0.2.1\n");

  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GIOCHI_RESOLV: resolv,
    GIOCHI_USB_IFACE: "usb0",
    GIOCHI_WPA_CONF: path.join(raiz, "wpa_supplicant.conf"),
  };

  return {
    raiz,
    bin,
    resolv,
    env,
    chamadas: () => (registros ? readFileSync(log, "utf8") : ""),
    rodar: (args, extra = {}) =>
      execFileSync("sh", [NET, ...args], {
        env: { ...env, ...extra },
        encoding: "utf8",
        stdio: "pipe",
      }),
    rodarErro: (args) => {
      try {
        const saida = execFileSync("sh", [NET, ...args], { env, encoding: "utf8", stdio: "pipe" });
        return { status: 0, stdout: saida, stderr: "" };
      } catch (e) {
        return { status: e.status, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
      }
    },
    limpar: () => rmSync(raiz, { recursive: true, force: true }),
  };
}

test("o giochi-net existe, é executável e tem ajuda com sentinelas", () => {
  const t = readFileSync(NET, "utf8");
  assert.match(t, /^# giochi-system:help:begin$/m);
  assert.match(t, /^# giochi-system:help:end$/m);
  const ajuda = execFileSync("sh", [NET, "--help"], { encoding: "utf8" });
  assert.match(ajuda, /giochi-net --usb/);
  assert.match(ajuda, /giochi-net --wifi/);
  assert.doesNotMatch(ajuda, /^\s*(set -u|case )/, "a ajuda não pode vazar shell");
});

test("--status SEM internet nomeia o que quebra — e não culpa o PortMaster", () => {
  const b = bancada({ online: false });
  try {
    const r = b.rodarErro(["--status"]);
    assert.equal(r.status, 1, "sem internet o exit tem de ser diferente de zero");
    assert.match(r.stdout, /NAO ALCANCA/);
    // A frase que evita o diagnóstico errado, que é o pedido 3 da issue.
    assert.match(r.stdout, /não é o PortMaster estar quebrado/);
    assert.match(r.stdout, /«instalar» não baixa port nenhum/);
    // E as duas saídas, nomeando qual não precisa de PC.
    assert.match(r.stdout, /giochi-net --wifi/);
    assert.match(r.stdout, /giochi-net --usb/);
  } finally {
    b.limpar();
  }
});

test("--status COM internet diz por onde sai", () => {
  const b = bancada({
    online: true,
    rotas: "default via 10.55.0.1 dev usb0",
  });
  try {
    const saida = b.rodar(["--status"]);
    assert.match(saida, /internet:\s+ALCANCA/);
    assert.match(saida, /rota default: default via 10\.55\.0\.1 dev usb0/);
    assert.doesNotMatch(saida, /não é o PortMaster estar quebrado/);
  } finally {
    b.limpar();
  }
});

test("--usb aponta rota e DNS e PROVA antes de ficar", () => {
  const b = bancada({ online: true });
  try {
    const saida = b.rodar(["--usb"]);
    assert.match(saida, /ALCANCA pelo PC/);
    assert.match(b.chamadas(), /ip route replace default via 10\.55\.0\.1 dev usb0/);
    assert.match(readFileSync(b.resolv, "utf8"), /^nameserver 10\.55\.0\.1$/m);
  } finally {
    b.limpar();
  }
});

test("--usb que NÃO funciona desfaz a rota: rota morta é pior que nenhuma", () => {
  // Rota default configurada não prova que o pacote sai. Se o PC não faz NAT,
  // a rota tem de sair de cena — senão o `connect()` espera timeout e o app
  // parece lento em vez de offline.
  const b = bancada({ online: false });
  try {
    const r = b.rodarErro(["--usb"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /rota e DNS desfeitos/);
    // O comando que falta no PC, nos dois sistemas.
    assert.match(r.stderr, /ip_forward=1/);
    assert.match(r.stderr, /New-NetNat/, "o Windows é a máquina de desenvolvimento do projeto");
    // E o caminho que não depende do PC.
    assert.match(r.stderr, /giochi-net --wifi/);
    // O rollback tem de ter acontecido de verdade.
    assert.match(b.chamadas(), /ip route del default via 10\.55\.0\.1 dev usb0/);
    assert.equal(readFileSync(b.resolv, "utf8"), "nameserver 192.0.2.1\n",
      "o resolv.conf original não foi restaurado");
  } finally {
    b.limpar();
  }
});

test("sem endereço no usb0, --usb recusa antes de mexer na rota", () => {
  const b = bancada({ usbUp: false });
  try {
    const r = b.rodarErro(["--usb"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sem endereco|sem endereço/);
    assert.doesNotMatch(b.chamadas(), /ip route replace/,
      "mexeu na rota de um link sem endereço");
  } finally {
    b.limpar();
  }
});

test("--wifi grava a rede com wpa_passphrase e confere a consequência", () => {
  const b = bancada({ online: true });
  try {
    // O script escreve em /etc/wpa_supplicant.conf; no host isso não é do
    // teste. Aqui o que importa é a CHAMADA e a prova — o arquivo real é
    // responsabilidade do aparelho.
    const r = b.rodarErro(["--wifi", "MinhaRede", "segredo"]);
    const chamadas = b.chamadas();
    assert.match(chamadas, /wpa_passphrase MinhaRede segredo/);
    assert.match(r.stdout ?? "", /ALCANCA pelo Wi-Fi|gravou a rede/);
  } finally {
    b.limpar();
  }
});

test("o giochi-ports avisa SEM internet antes de abrir a GUI", () => {
  // O aviso é do sistema, não do app: é o wrapper que sabe que o caminho de
  // rede não existe, e a saída (`giochi-net`) é deste repositório.
  const t = readFileSync(PORTS, "utf8");
  assert.match(t, /SEM INTERNET: o PortMaster vai abrir em modo offline/);
  assert.match(t, /nao e defeito do PortMaster/);
  // E o estado aparece no `--status`, que é onde alguém procura antes do jogo.
  assert.match(t, /rede:\s+SEM internet/);
  // O aviso não pode bloquear: port já instalado roda offline.
  assert.doesNotMatch(t, /SEM INTERNET[\s\S]{0,400}exit 1/,
    "o aviso de rede virou bloqueio — jogo instalado tem de rodar offline");
});

test("o giochi-selftest reporta a rede como WARN, nunca FAIL", () => {
  // FAIL num aparelho de bancada sem rede ensinaria a ignorar o bloco
  // (§12.34), e o aparelho funciona offline.
  const t = readFileSync(SELFTEST, "utf8");
  assert.match(t, /warn "sem internet — o PortMaster abre em modo offline/);
  assert.match(t, /giochi-net --wifi/);
  assert.doesNotMatch(t, /fail "sem internet/);
});

// ── issue #15: a sonda mentia ───────────────────────────────────────────────
//
// Medido no aparelho em 02/12/2026, com a internet FUNCIONANDO:
//
//   $ nc -z 1.1.1.1 443
//   nc: invalid option -- 'z'
//   $ giochi-net
//   internet:    NAO ALCANCA
//
// O `nc` da imagem é o do busybox 1.37, sem `-z`. E o `ping` de reserva é ICMP,
// bloqueado em rede de hotel/café — dois falsos negativos empilhados. Quem lê
// "NÃO ALCANÇA" vai mexer em rota e DNS que já estão certos.

test("o código NÃO usa `nc -z`: este busybox não tem a opção", () => {
  // A invariante direta. `nc -z` no código é falso negativo garantido — o
  // `command -v nc` acha o applet, o `-z` responde `invalid option`, e o `&&`
  // lê isso como "não conecta".
  const t = readFileSync(NET, "utf8");
  const codigo = t
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  assert.doesNotMatch(codigo, /\bnc\s+[^\n]*-z\b/,
    "`nc -z` voltou: o busybox 1.37 da imagem não tem essa opção (issue #15)");
  // E o comentário que explica por que ele não está pode ficar.
  assert.match(t, /invalid option|não tem `-z`|nao tem `-z`/);
});

test("a sonda primária baixa de verdade, e não só testa TCP", () => {
  // `wget -q -T 5 -O /dev/null <url>` é a consequência: rota + DNS + TCP +
  // TLS/HTTP. É o que o PortMaster faz ao buscar version.json.
  // Rota presente: sem ela o veredito para na camada anterior e o wget nem roda.
  const b = bancada({ online: true, rotas: "default via 10.55.0.1 dev usb0" });
  try {
    const saida = b.rodar(["--status"]);
    assert.match(saida, /internet:\s+ALCANCA/);
    const chamadas = b.chamadas();
    assert.match(chamadas, /wget .*-q .*-O \/dev\/null/, "a sonda primária não foi o wget");
    assert.doesNotMatch(chamadas, /nc .*-z/, "ainda chama nc -z");
    // `-T` é o timeout: sem ele, uma rede que engole pacote trava o comando.
    assert.match(chamadas, /wget [^\n]*-T \d+/);
  } finally {
    b.limpar();
  }
});

test("DNS é parte do veredito: rota sem DNS é offline para o PortMaster", () => {
  // O PortMaster baixa de github.com. Rota que funciona e nome que não resolve
  // dá o mesmo "offline" para ele — e a mensagem tem de dizer qual é.
  // Com rota default presente: sem ela o veredito para na camada anterior, e
  // o teste estaria medindo outra coisa.
  const b = bancada({
    online: true,
    resolvOk: false,
    rotas: "default via 10.55.0.1 dev usb0",
  });
  try {
    const r = b.rodarErro(["--status"]);
    assert.equal(r.status, 1, "com DNS quebrado o veredito não pode ser 'alcança'");
    assert.match(r.stdout, /ROTA OK, DNS FALHOU/);
    assert.match(r.stdout, /github\.com/, "a mensagem nomeia o host que o PortMaster usa");
  } finally {
    b.limpar();
  }
});

test("o veredito NOMEIA a camada que falhou (rota × DNS × conexão)", () => {
  // Três respostas diferentes, e a diferença muda o conserto: mexer na rota,
  // no resolv.conf, ou procurar portal de captiveira.
  const semRota = bancada({ online: false, rotas: "" });
  try {
    const r = semRota.rodarErro(["--status"]);
    assert.match(r.stdout, /SEM ROTA DEFAULT/);
  } finally {
    semRota.limpar();
  }

  const comRotaSemDns = bancada({
    online: false,
    resolvOk: false,
    rotas: "default via 10.55.0.1 dev usb0",
  });
  try {
    const r = comRotaSemDns.rodarErro(["--status"]);
    assert.match(r.stdout, /ROTA OK, DNS FALHOU/);
  } finally {
    comRotaSemDns.limpar();
  }

  const rotaDnsOkSemBaixar = bancada({
    online: false,
    resolvOk: true,
    rotas: "default via 10.55.0.1 dev usb0",
  });
  try {
    const r = rotaDnsOkSemBaixar.rodarErro(["--status"]);
    assert.match(r.stdout, /ROTA E DNS OK, MAS NAO BAIXOU/,
      "rota e DNS bons com download falhando é o caso do portal de captiveira");
  } finally {
    rotaDnsOkSemBaixar.limpar();
  }
});

test("sem wget a sonda cai para nc SEM -z, e sem ping bloqueado", () => {
  // A imagem do app sempre tem wget, mas o degrau tem de ser coerente: um
  // `nc` chamado errado é pior que nenhum (era o defeito).
  const t = readFileSync(NET, "utf8");
  const bloco = t.slice(t.indexOf("baixa()"), t.indexOf("tem_internet()"));
  // O nc aparece DEPOIS do wget e do python3, e com `</dev/null` e `-w`.
  const iWget = bloco.indexOf("wget -q");
  const iPy = bloco.indexOf("create_connection");
  const iNc = bloco.indexOf("nc -w");
  assert.ok(iWget > 0 && iPy > 0 && iNc > 0, "os três degraus têm de existir");
  assert.ok(iWget < iPy && iPy < iNc, "a ordem de fidelidade é wget → python3 → nc");
  assert.match(bloco, /nc -w \d+ "\$PROBE_HOST" "\$PROBE_PORT" <\/dev\/null/,
    "o nc precisa de </dev/null (para ver EOF) e de -w (timeout)");
  assert.match(bloco, /ping -c 1 -W 3/,
    "o ping continua como último recurso — mas declarado como fraco");
});
