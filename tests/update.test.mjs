// OTA pelo próprio aparelho — `giochi-update` (27/12/2026).
//
// O aparelho baixa a próxima imagem e só grava no cartão quando o usuário
// confirma (`--instalar` ou o launcher). Os testes rodam o script DE VERDADE
// com `curl`/`mount`/`umount`/`sync`/`reboot`/`df` falsos no PATH e um disco de
// 256 KiB com MBR sintético — o mesmo caminho de bytes de um cartão real, sem
// precisar de hardware nem de 1,4 GiB de dados.
//
// O caso central (instalar) usa `dd` real: prova que a região copiada é
// [32 KiB, início da p3), que o primeiro bloco de 32 KiB (MBR + tabela de
// partições) fica intacto e que a p3 (dados do usuário) não é tocada.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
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
import zlib from "node:zlib";

import { ROOT } from "../scripts/lib/devices.mjs";

const UPDATE = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-update");
const S55 = path.join(ROOT, "device/common/rootfs-overlay/etc/init.d/S55update");
const NET = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-net");
const SELFTEST = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-selftest");
const INIT_DIR = path.join(ROOT, "device/common/rootfs-overlay/etc/init.d");

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function ambienteLimpo() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith("GIOCHI_")) continue;
    if (k === "FAKE_LOG" || k === "FAKE_HTTP") continue;
    env[k] = v;
  }
  return env;
}

function escreverBin(bin, nome, linhas) {
  const p = path.join(bin, nome);
  writeFileSync(p, `#!/bin/sh\n${linhas.join("\n")}\n`);
  chmodSync(p, 0o755);
  return p;
}

// ── geometria sintética do cartão (o layout real está em make-sd-image.sh) ──
// p1 128..255, p2 256..383, p3 384..511 (setores de 512 B) — múltiplos de 64
// como no cartão real (64 setores = 32 KiB = um bloco do dd).
const GEOM = { p1s: 128, p1n: 128, p2s: 256, p2n: 128, p3s: 384, p3n: 128 };

function mbrBuffer({
  id = 0x47494f43,
  p1s = GEOM.p1s,
  p1n = GEOM.p1n,
  p2s = GEOM.p2s,
  p2n = GEOM.p2n,
  p3s = GEOM.p3s,
  p3n = GEOM.p3n,
} = {}) {
  const b = Buffer.alloc(512);
  b.writeUInt32LE(id >>> 0, 440);
  const entrada = (off, tipo, start, size) => {
    b[off] = 0x00;
    b[off + 4] = tipo;
    b.writeUInt32LE(start >>> 0, off + 8);
    b.writeUInt32LE(size >>> 0, off + 12);
  };
  entrada(446, 0x0c, p1s, p1n);
  entrada(462, 0x83, p2s, p2n);
  entrada(478, 0x83, p3s, p3n);
  b[510] = 0x55;
  b[511] = 0xaa;
  return b;
}

function imagemCrua({ mbr = mbrBuffer(), p3s = GEOM.p3s } = {}) {
  const fim = p3s * 512;
  const raw = Buffer.alloc(fim);
  mbr.copy(raw, 0, 0, 512);
  // 512..32767 pertence ao primeiro bloco de 32 KiB: a imagem NÃO deve copiar.
  raw.fill(0xbb, 512, 32768);
  for (let i = 32768; i < fim; i++) raw[i] = (i * 7 + 3) & 0xff;
  return raw;
}

function discoCru({ mbr = mbrBuffer(), p3s = GEOM.p3s } = {}) {
  const total = (p3s + GEOM.p3n) * 512;
  const d = Buffer.alloc(total);
  mbr.copy(d, 0, 0, 512);
  d.fill(0x5a, 512, 32768); // prefixo que tem de ficar intacto
  d.fill(0x33, 32768, p3s * 512); // região p1+p2, a ser substituída
  d.fill(0xdd, p3s * 512, total); // dados do usuário (p3)
  return d;
}

function discoEsperado(raw, original, p3s = GEOM.p3s) {
  const d = Buffer.from(original);
  raw.copy(d, 32768, 32768, p3s * 512);
  return d;
}

function comprimirXz(buf) {
  return execFileSync("xz", ["-c", "-1"], { input: buf, maxBuffer: 64 * 1024 * 1024 });
}

function comprimirGz(buf) {
  return zlib.gzipSync(buf);
}

function releaseOs({ versao, image, sha, tamanho }) {
  return JSON.stringify(
    {
      schemaVersion: 2,
      product: "Giochi OS",
      device: { id: "powkiddy-x55", name: "Powkiddy X55" },
      system: {
        version: versao,
        buildroot: "2025.02",
        graphics: { mesa: "24.0.9", alpha: false, panvk: false },
        kind: "card",
        image,
        imageSha256: sha,
        sizeBytes: tamanho,
        kernel: null,
        artifacts: [{ role: "image", name: image, sha256: sha, sizeBytes: tamanho }],
      },
      // A versão dos apps embutidos é diferente de propósito: o parser tem de
      // pegar `system.version`, não a primeira `"version"` do arquivo.
      apps: { embedded: [{ id: "launcher", version: "9.9.9" }] },
      notes: ["nota qualquer"],
    },
    null,
    2,
  );
}

function buildInfo({ device = "powkiddy-x55", commit, builtAt = "2026-12-27T10:00:00Z" }) {
  return [
    "name=Giochi System",
    `device=${device}`,
    "arch=arm64",
    "buildroot=2025.02",
    "version=main-teste",
    `commit=${commit}`,
    `built_at_utc=${builtAt}`,
    "mesa=24.0.9",
    "mesa_alpha=0",
    "panvk=0",
    "",
  ].join("\n");
}

/**
 * Bancada do `giochi-update`: PATH com curl/mount/umount/mountpoint/sync/
 * reboot/df falsos. Nada aqui toca o disco nem a rede de verdade.
 */
function bancada(opcoes = {}) {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-update-"));
  const bin = path.join(raiz, "bin");
  const http = path.join(raiz, "http");
  const user = path.join(raiz, "user");
  const proc = path.join(raiz, "proc");
  const devFree = path.join(raiz, "run", "giochi", "dev-free-console");
  const sysrq = path.join(raiz, "sysrq-trigger");
  mkdirSync(bin, { recursive: true });
  mkdirSync(http, { recursive: true });
  mkdirSync(user, { recursive: true });
  mkdirSync(proc, { recursive: true });
  writeFileSync(sysrq, "");
  const log = path.join(raiz, "chamadas.log");
  writeFileSync(log, "");

  escreverBin(bin, "curl", [
    'out=""',
    'url=""',
    "while [ $# -gt 0 ]; do",
    '  case "$1" in',
    '    -o) shift; out="$1" ;;',
    "    --connect-timeout|--retry|--max-time) shift ;;",
    "    -*) ;;",
    '    *) url="$1" ;;',
    "  esac",
    "  shift",
    "done",
    'echo "curl $url $out" >> "$FAKE_LOG"',
    'case "$url" in',
    '  *github.com/robots.txt*) exit "${FAKE_PROBE_RC:-0}" ;;',
    "esac",
    'base="${url##*/}"',
    'src="$FAKE_HTTP/$base"',
    'if [ -f "$src" ]; then',
    '  if [ "$out" = "/dev/null" ]; then exit 0; fi',
    '  cp "$src" "$out" || exit 1',
    "  exit 0",
    "fi",
    "exit 22",
  ]);
  escreverBin(bin, "mount", [
    'echo "mount $*" >> "$FAKE_LOG"',
    // EBUSY simulado: enquanto o arquivo de "quem segura a raiz" existir, o
    // remount ro falha como o kernel faz com mmap writable-shared (o launcher).
    'if [ "$1" = "-o" ] && [ "$2" = "remount,ro" ] && [ -n "${FAKE_RAIZ_TRAVA:-}" ] && [ -e "$FAKE_RAIZ_TRAVA" ]; then exit 1; fi',
    'exit "${FAKE_MOUNT_RC:-0}"',
  ]);
  escreverBin(bin, "umount", [
    'echo "umount $*" >> "$FAKE_LOG"',
    'exit "${FAKE_UMOUNT_RC:-0}"',
  ]);
  escreverBin(bin, "mountpoint", [
    'echo "mountpoint $*" >> "$FAKE_LOG"',
    'exit "${FAKE_MOUNTPOINT_RC:-1}"',
  ]);
  escreverBin(bin, "sync", ['echo "sync $*" >> "$FAKE_LOG"', "exit 0"]);
  escreverBin(bin, "reboot", [
    'echo "reboot $*" >> "$FAKE_LOG"',
    // FAKE_REBOOT_SLEEP simula o `reboot -f` preso no kernel; FAKE_REBOOT_RC,
    // o reboot que falha na hora (applet ausente/permissão).
    'if [ -n "${FAKE_REBOOT_SLEEP:-}" ]; then sleep "$FAKE_REBOOT_SLEEP"; fi',
    'exit "${FAKE_REBOOT_RC:-0}"',
  ]);
  if (opcoes.ddFalha) {
    // dd que só falha na ESCRITA (tem `skip=1`); as leituras do MBR passam
    // para o dd de verdade (/usr/bin/dd no host).
    escreverBin(bin, "dd", [
      'echo "dd $*" >> "$FAKE_LOG"',
      'case " $* " in *" skip=1 "*) exit 1 ;; esac',
      'exec /usr/bin/dd "$@"',
    ]);
  }
  escreverBin(bin, "df", [
    'echo "df $*" >> "$FAKE_LOG"',
    'echo "Filesystem 1K-blocks Used Available Use% Mounted on"',
    'echo "fake 999999 0 ${FAKE_DF_LIVRE:-999999999} 1% /"',
  ]);

  const buildInfoPath = path.join(raiz, "build-info.txt");
  if (opcoes.buildInfo) writeFileSync(buildInfoPath, opcoes.buildInfo);
  const osVersionPath = path.join(raiz, "os-version");
  if (opcoes.osVersion !== undefined) writeFileSync(osVersionPath, opcoes.osVersion);
  const canalSistema = path.join(raiz, "canal-sistema");
  const shell = opcoes.shell ?? ["sh"];
  // `S50hwclock` falso (opcional): registra a chamada e, no `stop`, cria o
  // marcador que prova que o acerto de hora foi persistido antes do reboot.
  const hwclock = path.join(raiz, "S50hwclock-fake");
  if (opcoes.hwclock) {
    writeFileSync(
      hwclock,
      [
        "#!/bin/sh",
        'echo "hwclock $*" >> "$FAKE_LOG"',
        '[ "$1" = "stop" ] && : > "$FAKE_LOG.hwclock-stop"',
        "exit 0",
      ].join("\n"),
    );
    chmodSync(hwclock, 0o755);
  }

  const env = {
    ...ambienteLimpo(),
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_LOG: log,
    FAKE_HTTP: http,
    FAKE_PROBE_RC: opcoes.online === false ? "1" : "0",
    GIOCHI_UPDATE_DIR: user,
    GIOCHI_BUILD_INFO: buildInfoPath,
    GIOCHI_OS_VERSION_FILE: osVersionPath,
    GIOCHI_UPDATE_CANAL_SISTEMA: canalSistema,
    GIOCHI_HWCLOCK_INIT: opcoes.hwclock ? hwclock : path.join(raiz, "S50hwclock-inexistente"),
    GIOCHI_PROBE_URL: "https://github.com/robots.txt",
    GIOCHI_UPDATE_URL_OS: "https://example.test/GIOCHI-OS/latest",
    GIOCHI_UPDATE_URL_SYSTEM: "https://example.test/GIOCHI-SYSTEM/imagens",
    GIOCHI_UPDATE_DEVICE: "powkiddy-x55",
    GIOCHI_PROC_ROOT: proc,
    GIOCHI_DEV_FREE_FILE: devFree,
    // Nunca aponta para o /proc/sysrq-trigger de verdade: o teste escreve num
    // arquivo da bancada mesmo quando roda como root.
    GIOCHI_UPDATE_SYSRQ: sysrq,
  };

  return {
    raiz,
    bin,
    http,
    user,
    proc,
    devFree,
    sysrq,
    log,
    env,
    hwclock,
    buildInfoPath,
    osVersionPath,
    canalSistema,
    /** Cria `<proc>/<pid>/maps` com um mmap writable-shared na raiz. */
    escreverMaps(pid, caminho = "/.cache/mesa_shader_cache/index") {
      const dir = path.join(proc, String(pid));
      mkdirSync(dir, { recursive: true });
      const p = path.join(dir, "maps");
      writeFileSync(
        p,
        `ffff85bfe000-ffff85dff000 rw-s 00000000 b3:02 3160                       ${caminho}\n`,
      );
      return p;
    },
    escreverHttp(nome, conteudo) {
      writeFileSync(path.join(http, nome), conteudo);
    },
    lerEstado() {
      const p = path.join(user, "estado");
      if (!existsSync(p)) return {};
      const out = {};
      for (const linha of readFileSync(p, "utf8").split("\n")) {
        const i = linha.indexOf("=");
        if (i > 0) out[linha.slice(0, i)] = linha.slice(i + 1);
      }
      return out;
    },
    chamadas() {
      return readFileSync(log, "utf8");
    },
    rodar(args, extra = {}) {
      return spawnSync(shell[0], [...shell.slice(1), UPDATE, ...args], {
        env: { ...env, ...extra },
        encoding: "utf8",
        timeout: 30000,
      });
    },
    limpar() {
      rmSync(raiz, { recursive: true, force: true });
    },
  };
}

function esperarArquivo(arquivo, ms = 3000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (existsSync(arquivo)) return readFileSync(arquivo, "utf8");
    execFileSync("sleep", ["0.05"]);
  }
  throw new Error(`timeout esperando ${arquivo}`);
}

/**
 * Processo de verdade que "segura a raiz" como o launcher no X55: escreve o
 * próprio `<proc>/<pid>/maps` com um mmap writable-shared e, ao receber
 * SIGTERM, apaga o arquivo e sai — que é o que o kernel faz com o mmap do
 * processo morto. O `kill` do giochi-update é builtin do shell (não dá para
 * falsificar por PATH), então o teste observa o sinal de verdade.
 */
function processoQueSeguraRaiz(b, caminho = "/.cache/mesa_shader_cache/index") {
  const script = [
    `mkdir -p "${b.proc}/$$"`,
    `printf 'ffff85bfe000-ffff85dff000 rw-s 00000000 b3:02 3160                       ${caminho}\\n' > "${b.proc}/$$/maps"`,
    `trap 'rm -rf "${b.proc}/$$"; exit 0' TERM`,
    "while :; do sleep 0.05; done",
  ].join("; ");
  const filho = spawn("sh", ["-c", script], { stdio: "ignore" });
  const maps = path.join(b.proc, String(filho.pid), "maps");
  const fim = Date.now() + 3000;
  while (Date.now() < fim && !existsSync(maps)) execFileSync("sleep", ["0.05"]);
  if (!existsSync(maps)) throw new Error("o processo que segura a raiz não criou o maps");
  return {
    pid: filho.pid,
    maps,
    vivo() {
      return filho.exitCode === null && filho.signalCode === null;
    },
    matar() {
      try {
        filho.kill("SIGKILL");
      } catch {
        /* já morreu */
      }
    },
  };
}

/** Espera o PID deixar de existir de verdade (e o node colher o filho). */
async function esperarMorrer(pid, ms = 2000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code === "ESRCH") return true;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

// ── 1. canal e help ──────────────────────────────────────────────────────────
test("o canal padrão é giochi-os; --canal persiste e env/arquivo do sistema ordenam", () => {
  const b = bancada();
  try {
    let r = b.rodar(["--status", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).canal, "giochi-os");

    r = b.rodar(["--canal", "giochi-system"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(path.join(b.user, "canal"), "utf8").trim(), "giochi-system");

    r = b.rodar(["--status", "--json"]);
    assert.equal(JSON.parse(r.stdout).canal, "giochi-system");

    // A variável de ambiente vence o arquivo do usuário.
    r = b.rodar(["--status", "--json"], { GIOCHI_UPDATE_CANAL: "giochi-os" });
    assert.equal(JSON.parse(r.stdout).canal, "giochi-os");

    // Sem escolha no /user, vale o arquivo de configuração do sistema.
    rmSync(path.join(b.user, "canal"));
    writeFileSync(b.canalSistema, "giochi-system\n");
    r = b.rodar(["--status", "--json"]);
    assert.equal(JSON.parse(r.stdout).canal, "giochi-system");

    // Canal inválido é recusado, não cai no padrão em silêncio.
    r = b.rodar(["--canal", "qualquer"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /canal inválido/);
  } finally {
    b.limpar();
  }
});

test("o --help documenta as opções principais", () => {
  const r = spawnSync("sh", [UPDATE, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  for (const opcao of ["--check", "--baixar", "--instalar", "--auto", "--canal", "--limpar"]) {
    assert.ok(r.stdout.includes(opcao), `--help não cita ${opcao}`);
  }
  assert.ok(r.stdout.length < 1200, `--help com ${r.stdout.length} chars (teto do teste: 1200)`);
});

// ── 2. canal GIOCHI-OS: consulta ─────────────────────────────────────────────
test("GIOCHI-OS: --check compara a versão e só oferece quando a remota é maior", () => {
  const b = bancada({ online: true, osVersion: "0.1.7\n" });
  try {
    const imagem = Buffer.from("conteudo-de-teste-do-xz");
    const xz = comprimirXz(imagem);
    const sha = sha256(xz);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha, tamanho: xz.length }),
    );

    let r = b.rodar(["--check", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    let j = JSON.parse(r.stdout);
    assert.equal(j.ok, true);
    assert.equal(j.canal, "giochi-os");
    assert.equal(j.instalada, "0.1.7");
    assert.equal(j.versao, "0.1.7");
    assert.equal(j.disponivel, false, "instalada == remota: não há atualização");
    assert.equal(j.baixado, false, "--check sozinho não baixa (política: --auto/--baixar)");

    writeFileSync(b.osVersionPath, "0.1.6\n");
    r = b.rodar(["--check", "--json"]);
    j = JSON.parse(r.stdout);
    assert.equal(j.disponivel, true);
    assert.equal(j.instalada, "0.1.6");
    assert.equal(j.versao, "0.1.7");

    // Sem arquivo nem estado: desconhecida — oferece, para o usuário confirmar.
    rmSync(b.osVersionPath);
    r = b.rodar(["--check", "--json"]);
    j = JSON.parse(r.stdout);
    assert.equal(j.instalada, "desconhecida");
    assert.equal(j.disponivel, true);

    // Versão numérica, não lexicográfica: 0.1.10 > 0.1.9.
    writeFileSync(b.osVersionPath, "0.1.9\n");
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.10", image: nome, sha, tamanho: xz.length }),
    );
    r = b.rodar(["--check", "--json"]);
    assert.equal(JSON.parse(r.stdout).disponivel, true, "0.1.10 é maior que 0.1.9");

    writeFileSync(b.osVersionPath, "0.1.10\n");
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.9", image: nome, sha, tamanho: xz.length }),
    );
    r = b.rodar(["--check", "--json"]);
    assert.equal(JSON.parse(r.stdout).disponivel, false, "instalada mais nova que o canal");

    // Forma `version=0.1.7` também é aceita no arquivo de versão.
    writeFileSync(b.osVersionPath, "version=0.1.7\n");
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha, tamanho: xz.length }),
    );
    r = b.rodar(["--check", "--json"]);
    j = JSON.parse(r.stdout);
    assert.equal(j.instalada, "0.1.7");
    assert.equal(j.disponivel, false);

    // Saída humana nomeia a versão e o canal.
    writeFileSync(b.osVersionPath, "0.1.6\n");
    r = b.rodar(["--check"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /atualizacao disponivel: 0\.1\.7/);
    assert.match(r.stdout, /instalada: 0\.1\.6/);
    assert.match(r.stdout, /canal giochi-os/);
  } finally {
    b.limpar();
  }
});

test("GIOCHI-OS: --check sem internet sai 1, avisa e o --json traz erro sem-internet", () => {
  const b = bancada({ online: false });
  try {
    let r = b.rodar(["--check", "--json"]);
    assert.equal(r.status, 1);
    const j = JSON.parse(r.stdout);
    assert.equal(j.ok, false);
    assert.equal(j.erro, "sem-internet");
    assert.equal(j.disponivel, false);

    r = b.rodar(["--check"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sem internet/);
    assert.match(r.stderr, /giochi-net/);
  } finally {
    b.limpar();
  }

  // Relógio antes do piso do build: o erro nomeia a camada (não diz "sem
  // internet" quando a rede pode estar boa e o HTTPS é que recusa o
  // certificado, §12.80).
  const atrasado = bancada({
    online: false,
    buildInfo: buildInfo({
      commit: "a".repeat(40),
      builtAt: "2099-01-01T00:00:00Z",
    }),
  });
  try {
    const r = atrasado.rodar(["--check", "--json"]);
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout).erro, "relogio");
    const h = atrasado.rodar(["--check"]);
    assert.match(h.stderr, /CERTIFICATE_VERIFY_FAILED/);
    assert.match(h.stderr, /não é CA/);
  } finally {
    atrasado.limpar();
  }
});

// ── 3. canal GIOCHI-OS: download + sha ───────────────────────────────────────
test("GIOCHI-OS: --baixar grava, confere o sha256 do .xz e reusa o download no --check", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const cru = Buffer.from("conteudo-de-teste-do-xz-2");
    const xz = comprimirXz(cru);
    const sha = sha256(xz);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha, tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    let r = b.rodar(["--check", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).baixado, false);

    r = b.rodar(["--baixar"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /imagem baixada e conferida/);

    const dest = path.join(b.user, nome);
    assert.ok(existsSync(dest), "a imagem tem de estar em /user/.giochi/update");
    assert.ok(readFileSync(dest).equals(xz), "o arquivo baixado tem de ser o da release");
    let estado = b.lerEstado();
    assert.equal(estado.baixado, "1");
    assert.equal(estado.arquivo, dest);
    assert.equal(estado.image_sha256, sha);
    assert.ok(b.chamadas().includes(`curl https://example.test/GIOCHI-OS/latest/${nome}`));

    // Novo --check com a mesma imagem mantém o download (não apaga nem baixa de novo).
    r = b.rodar(["--check", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    let j = JSON.parse(r.stdout);
    assert.equal(j.disponivel, true);
    assert.equal(j.baixado, true);
    assert.ok(existsSync(dest));

    // Release nova (outra imagem/sha) limpa o download antigo.
    const nome8 = "giochi-powkiddy-x55-0.1.8.img.xz";
    const xz8 = comprimirXz(Buffer.from("outra-imagem"));
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.8", image: nome8, sha: sha256(xz8), tamanho: xz8.length }),
    );
    r = b.rodar(["--check", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    j = JSON.parse(r.stdout);
    assert.equal(j.disponivel, true);
    assert.equal(j.baixado, false, "release diferente invalida o download anterior");
    assert.equal(existsSync(dest), false, "a imagem velha não fica ocupando /user");
    estado = b.lerEstado();
    assert.equal(estado.image_nome, nome8);

    // Sha errado: o arquivo é descartado e sai 1.
    const nome9 = "giochi-powkiddy-x55-0.1.9.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.9", image: nome9, sha: "0".repeat(64), tamanho: xz.length }),
    );
    b.escreverHttp(nome9, xz);
    r = b.rodar(["--check"]);
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--baixar"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sha256 não confere/);
    assert.equal(existsSync(path.join(b.user, nome9)), false);
    assert.equal(existsSync(path.join(b.user, `${nome9}.parcial`)), false);
    estado = b.lerEstado();
    assert.equal(estado.baixado, "0");

    // --baixar sem consulta feita não inventa imagem.
    const vazio = bancada({ online: true });
    try {
      const rr = vazio.rodar(["--baixar"]);
      assert.equal(rr.status, 1);
      assert.match(rr.stderr, /nenhuma atualização conhecida/);
    } finally {
      vazio.limpar();
    }
  } finally {
    b.limpar();
  }
});

test("GIOCHI-OS: o download recusa quando falta espaço em /user", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const xz = comprimirXz(Buffer.from("x"));
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    // 10 MiB anunciados => precisa = 10240 KiB + 32768 KiB de folga = 43008 KiB.
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: 10 * 1024 * 1024 }),
    );
    b.escreverHttp(nome, xz);

    let r = b.rodar(["--check"], { FAKE_DF_LIVRE: "999999" });
    assert.equal(r.status, 0, r.stderr);

    r = b.rodar(["--baixar"], { FAKE_DF_LIVRE: "40000" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /espaço insuficiente/);
    assert.equal(existsSync(path.join(b.user, nome)), false);

    r = b.rodar(["--baixar"], { FAKE_DF_LIVRE: "50000" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(path.join(b.user, nome)));
  } finally {
    b.limpar();
  }
});

// ── 4. canal GIOCHI-SYSTEM: commit do build-info e hash do descomprimido ────
test("GIOCHI-SYSTEM: --check compara o commit e o sha256 é o do .img descomprimido", () => {
  const commitLocal = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const commitRemoto = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const b = bancada({ online: true, buildInfo: buildInfo({ commit: commitLocal }) });
  try {
    const raw = imagemCrua();
    const gz = comprimirGz(raw);
    const shaRaw = sha256(raw);
    const nome = "giochi-system-powkiddy-x55-sd.img.gz";
    b.escreverHttp(
      "giochi-system-powkiddy-x55-build-info.txt",
      buildInfo({ commit: commitRemoto, builtAt: "2026-12-28T08:00:00Z" }),
    );
    b.escreverHttp(
      "giochi-system-powkiddy-x55-sd.img.sha256",
      `${shaRaw}  giochi-system-powkiddy-x55-sd.img\n`,
    );
    b.escreverHttp(nome, gz);

    const env = { GIOCHI_UPDATE_CANAL: "giochi-system" };
    let r = b.rodar(["--check", "--json"], env);
    assert.equal(r.status, 0, r.stderr);
    let j = JSON.parse(r.stdout);
    assert.equal(j.canal, "giochi-system");
    assert.equal(j.disponivel, true);
    assert.equal(j.instalada, commitLocal.slice(0, 8));
    assert.equal(j.versao, "2026-12-28T08:00:00Z");
    assert.equal(j.commit, commitRemoto);
    let estado = b.lerEstado();
    assert.equal(estado.hash_tipo, "descomprimido");
    assert.equal(estado.image_nome, nome);
    assert.equal(estado.image_sha256, shaRaw);

    // Mesmo commit = em dia.
    b.escreverHttp(
      "giochi-system-powkiddy-x55-build-info.txt",
      buildInfo({ commit: commitLocal, builtAt: "2026-12-27T10:00:00Z" }),
    );
    r = b.rodar(["--check", "--json"], env);
    assert.equal(r.status, 0, r.stderr);
    j = JSON.parse(r.stdout);
    assert.equal(j.disponivel, false);

    // Volta a divergir e baixa: o hash conferido é o do conteúdo descomprimido.
    b.escreverHttp(
      "giochi-system-powkiddy-x55-build-info.txt",
      buildInfo({ commit: commitRemoto, builtAt: "2026-12-28T08:00:00Z" }),
    );
    r = b.rodar(["--check"], env);
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--baixar"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readFileSync(path.join(b.user, nome)).equals(gz));
    estado = b.lerEstado();
    assert.equal(estado.baixado, "1");

    // Hash não confere com o conteúdo descomprimido: descarta.
    const nome2 = "giochi-system-powkiddy-x55-sd.img.gz";
    b.escreverHttp(nome2, comprimirGz(Buffer.from("conteudo-errado")));
    b.escreverHttp(
      "giochi-system-powkiddy-x55-sd.img.sha256",
      `${shaRaw}  giochi-system-powkiddy-x55-sd.img\n`,
    );
    // Força baixar de novo limpando o estado de baixado.
    b.rodar(["--limpar"], env);
    b.rodar(["--check"], env);
    r = b.rodar(["--baixar"], env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sha256 não confere/);
  } finally {
    b.limpar();
  }
});

// ── 5. instalar: a gravação no cartão ────────────────────────────────────────
test("instalar (GIOCHI-OS .xz): copia [32 KiB, p3), preserva MBR e /user, remonta ro e reinicia", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);

    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    let r = b.rodar(["--check"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--baixar"]);
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--instalar"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /imagem gravada/);
    assert.match(r.stdout, /reiniciando/);

    const depois = readFileSync(disco);
    const esperado = discoEsperado(raw, original);
    assert.ok(depois.equals(esperado), "bytes gravados não são os esperados");
    assert.ok(depois.subarray(512, 32768).equals(Buffer.alloc(32768 - 512, 0x5a)),
      "o primeiro bloco de 32 KiB não pode ser tocado (imagem tem 0xbb ali)");
    assert.ok(depois.subarray(GEOM.p3s * 512).equals(Buffer.alloc(GEOM.p3n * 512, 0xdd)),
      "a partição de dados (p3) tem de ficar intacta");
    assert.equal(depois.length, original.length, "o dd não pode truncar o disco (conv=notrunc)");

    const log = b.chamadas();
    const iRemount = log.indexOf("mount -o remount,ro /");
    const iReboot = log.indexOf("reboot -f");
    assert.ok(iRemount >= 0, "tem de remontar / somente-leitura antes de gravar");
    assert.ok(iReboot > iRemount, "o reboot tem de vir depois da gravação/remontagem");
    assert.ok(log.includes("sync"), "sync antes/depois da gravação");

    const estado = b.lerEstado();
    assert.equal(estado.disponivel, "0");
    assert.equal(estado.baixado, "0");
    assert.equal(estado.arquivo, undefined, "o estado não pode apontar para imagem apagada");
    assert.equal(estado.versao_instalada, "0.1.7");
    assert.ok(estado.instalado_em, "registra quando instalou");
    assert.equal(existsSync(path.join(b.user, nome)), false, "a imagem baixada é apagada depois");

    // Depois da instalação (mesmo com o /etc/giochi/os-version antigo ainda no
    // rootfs em execução), a versão instalada vem do estado.
    r = b.rodar(["--check", "--json"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.instalada, "0.1.7");
    assert.equal(j.disponivel, false);
  } finally {
    b.limpar();
  }
});

test("--instalar guarda o relógio (S50hwclock stop) antes de reiniciar", () => {
  // Medido no X55 em 28/12/2026: o aparelho acertou a hora, o `--instalar`
  // reiniciou com `reboot -f` — que não passa pelo rcK nem pelo `S50hwclock
  // stop` — e o boot seguinte nasceu em 2017, com o `--check` respondendo
  // `erro: relogio`. O stop grava /user/.giochi/relogio (p3) e o RTC; o script
  // tem de chamá-lo entre a gravação e o reboot.
  const b = bancada({ online: true, hwclock: true, osVersion: "0.1.6\n" });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    writeFileSync(disco, discoCru());

    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    assert.equal(b.rodar(["--check"]).status, 0);
    assert.equal(b.rodar(["--baixar"]).status, 0);
    const r = b.rodar(["--instalar"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);

    const log = b.chamadas();
    const iRemount = log.indexOf("mount -o remount,ro /");
    const iStop = log.indexOf("hwclock stop");
    const iReboot = log.indexOf("reboot -f");
    assert.ok(iStop >= 0, "o S50hwclock stop não foi chamado — o acerto de hora se perde no boot");
    assert.ok(iStop > iRemount, "o relógio só é guardado depois de a raiz ir para ro (depois do dd)");
    assert.ok(iReboot > iStop, "o reboot vem depois de guardar o relógio");
    assert.ok(existsSync(`${b.log}.hwclock-stop`), "o stop tem de ter rodado de verdade");
  } finally {
    b.limpar();
  }
});

test("instalar (GIOCHI-SYSTEM .gz) desmonta /boot antes e grava a mesma região", () => {
  const commitLocal = "1111111111111111111111111111111111111111";
  const commitRemoto = "2222222222222222222222222222222222222222";
  const b = bancada({ online: true, buildInfo: buildInfo({ commit: commitLocal }) });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);

    const raw = imagemCrua();
    const gz = comprimirGz(raw);
    const nome = "giochi-system-powkiddy-x55-sd.img.gz";
    b.escreverHttp(
      "giochi-system-powkiddy-x55-build-info.txt",
      buildInfo({ commit: commitRemoto, builtAt: "2026-12-28T08:00:00Z" }),
    );
    b.escreverHttp(
      "giochi-system-powkiddy-x55-sd.img.sha256",
      `${sha256(raw)}  giochi-system-powkiddy-x55-sd.img\n`,
    );
    b.escreverHttp(nome, gz);

    const env = { GIOCHI_UPDATE_CANAL: "giochi-system", GIOCHI_UPDATE_DISCO: disco };
    let r = b.rodar(["--check"], env);
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--baixar"], env);
    assert.equal(r.status, 0, r.stderr);
    // /boot montado: tem de desmontar antes de gravar.
    r = b.rodar(["--instalar"], { ...env, FAKE_MOUNTPOINT_RC: "0" });
    assert.equal(r.status, 0, r.stderr);

    const depois = readFileSync(disco);
    assert.ok(depois.equals(discoEsperado(raw, original)), "gravação via .gz divergiu");

    const log = b.chamadas();
    const iUmount = log.indexOf("umount /boot");
    const iRemount = log.indexOf("mount -o remount,ro /");
    assert.ok(iUmount >= 0, "com /boot montado, tem de desmontar antes");
    assert.ok(iUmount < iRemount, "umount /boot vem antes do remount ro");
  } finally {
    b.limpar();
  }
});

test("funciona sob o busybox ash (a shell do alvo): check e baixar", (t) => {
  // Só check e baixar: sob busybox ash com shell standalone, `mount` resolve
  // para o applet REAL (ignorando o PATH falso) — e o teste não pode arriscar
  // um remount de verdade. O caminho de instalação roda sob o `sh` do host
  // (dash) com GNU dd; o `dd` do busybox é exercitado à parte, abaixo.
  const temBusybox = spawnSync("busybox", ["true"]).status === 0;
  if (!temBusybox) {
    t.skip("busybox ausente no host");
    return;
  }
  const b = bancada({ online: true, osVersion: "0.1.6\n", shell: ["busybox", "sh"] });
  try {
    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    let r = b.rodar(["--check", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).disponivel, true);
    r = b.rodar(["--baixar"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readFileSync(path.join(b.user, nome)).equals(xz));
    assert.equal(b.lerEstado().baixado, "1");
  } finally {
    b.limpar();
  }
});

test("o dd do busybox 1.37 grava o bloco certo com skip/seek/count iflag=fullblock", (t) => {
  if (spawnSync("busybox", ["true"]).status !== 0) {
    t.skip("busybox ausente no host");
    return;
  }
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-dd-bb-"));
  try {
    const src = Buffer.alloc(200 * 1024);
    for (let i = 0; i < src.length; i++) src[i] = (i * 13 + 7) & 0xff;
    const dst = path.join(raiz, "dst");
    writeFileSync(dst, Buffer.alloc(220 * 1024, 0xee));

    const r = spawnSync(
      "busybox",
      [
        "dd",
        `of=${dst}`,
        "bs=32768",
        "skip=1",
        "seek=1",
        "count=4",
        "iflag=fullblock",
        "conv=notrunc",
      ],
      { input: src },
    );
    assert.equal(r.status, 0, r.stderr?.toString());
    const depois = readFileSync(dst);
    assert.equal(depois.length, 220 * 1024, "conv=notrunc não pode truncar o destino");
    assert.ok(depois.subarray(0, 32768).equals(Buffer.alloc(32768, 0xee)),
      "o primeiro bloco (MBR) não pode ser tocado");
    assert.ok(depois.subarray(32768, 32768 + 4 * 32768).equals(src.subarray(32768, 32768 + 4 * 32768)),
      "os 4 blocos copiados não bateram com o trecho da imagem");
    assert.ok(depois.subarray(32768 + 4 * 32768).equals(Buffer.alloc(220 * 1024 - 32768 - 4 * 32768, 0xee)),
      "nada além do count pode ser escrito");
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

// ── 6. recusas: nada é gravado ───────────────────────────────────────────────
function prepararFluxoSystem(b, { raw, disco }) {
  const gz = comprimirGz(raw);
  const nome = "giochi-system-powkiddy-x55-sd.img.gz";
  b.escreverHttp(
    "giochi-system-powkiddy-x55-build-info.txt",
    buildInfo({ commit: "2222222222222222222222222222222222222222" }),
  );
  b.escreverHttp(
    "giochi-system-powkiddy-x55-sd.img.sha256",
    `${sha256(raw)}  giochi-system-powkiddy-x55-sd.img\n`,
  );
  b.escreverHttp(nome, gz);
  const env = { GIOCHI_UPDATE_CANAL: "giochi-system", GIOCHI_UPDATE_DISCO: disco };
  const c = b.rodar(["--check"], env);
  assert.equal(c.status, 0, c.stderr);
  const d = b.rodar(["--baixar"], env);
  assert.equal(d.status, 0, d.stderr);
  return env;
}

test("instalar recusa layout de partições diferente — a p3 seria destruída", () => {
  const b = bancada({
    online: true,
    buildInfo: buildInfo({ commit: "1111111111111111111111111111111111111111" }),
  });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    // Cartão com p2 menor e p3 começando antes: layout diferente da imagem.
    const mbrCartao = mbrBuffer({ p2n: 64, p3s: 320, p3n: 192 });
    const original = discoCru({ mbr: mbrCartao, p3s: 320 });
    writeFileSync(disco, original);

    const env = prepararFluxoSystem(b, { raw: imagemCrua(), disco });
    const r = b.rodar(["--instalar"], env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /layout da imagem não é o do cartão/);
    assert.ok(readFileSync(disco).equals(original), "o cartão não pode ser tocado");
    assert.doesNotMatch(b.chamadas(), /remount,ro/, "não pode nem remontar / se o layout diverge");
  } finally {
    b.limpar();
  }
});

test("instalar recusa quando /boot não desmonta, e nada é gravado", () => {
  const b = bancada({
    online: true,
    buildInfo: buildInfo({ commit: "1111111111111111111111111111111111111111" }),
  });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);
    const env = prepararFluxoSystem(b, { raw: imagemCrua(), disco });
    const r = b.rodar(["--instalar"], { ...env, FAKE_MOUNTPOINT_RC: "0", FAKE_UMOUNT_RC: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /desmontar \/boot/);
    assert.ok(readFileSync(disco).equals(original), "sem desmontar /boot, o cartão fica intacto");
    assert.match(b.chamadas(), /umount \/boot/);
    assert.doesNotMatch(b.chamadas(), /remount,ro/);
  } finally {
    b.limpar();
  }
});

test("instalar recusa imagem corrompida depois do download (sha256 refeito)", () => {
  const b = bancada({
    online: true,
    buildInfo: buildInfo({ commit: "1111111111111111111111111111111111111111" }),
  });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);
    const env = prepararFluxoSystem(b, { raw: imagemCrua(), disco });

    // Corrompe o arquivo baixado antes do --instalar.
    const baixado = path.join(b.user, "giochi-system-powkiddy-x55-sd.img.gz");
    writeFileSync(baixado, comprimirGz(Buffer.from("outra coisa qualquer")));
    const r = b.rodar(["--instalar"], env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sha256 da imagem baixada não confere/);
    assert.ok(readFileSync(disco).equals(original));
    assert.doesNotMatch(b.chamadas(), /remount,ro/);
  } finally {
    b.limpar();
  }
});

test("instalar recusa imagem sem MBR válido (não é imagem de cartão)", () => {
  const b = bancada({
    online: true,
    buildInfo: buildInfo({ commit: "1111111111111111111111111111111111111111" }),
  });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);
    const env = prepararFluxoSystem(b, { raw: Buffer.alloc(imagemCrua().length), disco });
    const r = b.rodar(["--instalar"], env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /MBR válido/);
    assert.ok(readFileSync(disco).equals(original));
    assert.doesNotMatch(b.chamadas(), /remount,ro/);
  } finally {
    b.limpar();
  }
});

// O `mount -o remount,ro /` devolve EBUSY quando alguém tem mmap
// writable-shared ou arquivo aberto para escrita na raiz. Medido no X55 em
// 27/12/2026: o launcher segura `/.cache/mesa_shader_cache/index` (o Mesa usa
// $HOME/.cache e o init do busybox entrega HOME=/). A primeira versão do
// `--instalar` parou ali, com o aparelho intacto.
test("instalar com a raiz ocupada (EBUSY): encerra o dono, marca dev-free e grava", async () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  let dono;
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);

    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    let r = b.rodar(["--check"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--baixar"]);
    assert.equal(r.status, 0, r.stderr);

    dono = processoQueSeguraRaiz(b);
    r = b.rodar(["--instalar"], { GIOCHI_UPDATE_DISCO: disco, FAKE_RAIZ_TRAVA: dono.maps });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /raiz ocupada por:/);
    assert.match(r.stderr, new RegExp(`${dono.pid} /`));

    // remontou duas vezes: a primeira deu EBUSY, a segunda depois de encerrar.
    const log = b.chamadas();
    assert.equal(
      (log.match(/mount -o remount,ro \//g) || []).length,
      2,
      "tem de tentar o remount de novo depois de encerrar quem segurava a raiz",
    );

    // O dono recebeu SIGTERM de verdade (o trap dele saiu e apagou o maps).
    assert.equal(existsSync(dono.maps), false, "o trap do TERM tinha de apagar o maps");
    assert.equal(await esperarMorrer(dono.pid), true, "o dono do mmap tem de ser encerrado");

    // O marcador que impede o giochi-init de reerguer o launcher fica com o
    // PID do próprio giochi-update (vivo até o reboot, que limpa o /run).
    assert.equal(existsSync(b.devFree), true, "o marcador dev-free é o que segura o giochi-init");
    assert.match(readFileSync(`${b.devFree}.pid`, "utf8").trim(), /^[0-9]+$/);

    assert.ok(readFileSync(disco).equals(discoEsperado(raw, original)), "gravação divergiu");
    assert.match(b.chamadas(), /reboot -f/);
  } finally {
    dono?.matar();
    b.limpar();
  }
});

test("instalar com EBUSY e nenhum dono identificável: recusa e não grava nada", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);

    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    let r = b.rodar(["--check"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--baixar"]);
    assert.equal(r.status, 0, r.stderr);

    // O arquivo só existe para o mount falso devolver EBUSY; $PROC_ROOT vazio.
    const trava = path.join(b.raiz, "trava");
    writeFileSync(trava, "");
    r = b.rodar(["--instalar"], { GIOCHI_UPDATE_DISCO: disco, FAKE_RAIZ_TRAVA: trava });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /nenhum processo identificado segurando a raiz/);
    assert.match(r.stderr, /nada foi gravado/);
    assert.ok(readFileSync(disco).equals(original), "o cartão fica intacto");
    const log = b.chamadas();
    assert.doesNotMatch(log, /reboot/);
    assert.equal(
      (log.match(/mount -o remount,ro \//g) || []).length,
      1,
      "sem dono identificado não há o que encerrar: não repete o remount",
    );
    assert.equal(existsSync(b.devFree), false, "não cria o marcador se não identificou dono");
  } finally {
    b.limpar();
  }
});

test("instalar com EBUSY que não cede: encerra o dono, desiste e devolve a interface (tira o marcador)", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  let dono;
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);

    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    let r = b.rodar(["--check"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);
    r = b.rodar(["--baixar"]);
    assert.equal(r.status, 0, r.stderr);

    dono = processoQueSeguraRaiz(b);
    // O dono sai com o TERM, mas o mount falso continua recusando (EBUSY
    // teimoso — algo que a varredura do /proc não explicou).
    r = b.rodar(["--instalar"], {
      GIOCHI_UPDATE_DISCO: disco,
      FAKE_RAIZ_TRAVA: dono.maps,
      FAKE_MOUNT_RC: "1",
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /nem depois de encerrar/);
    assert.match(r.stderr, /nada foi gravado/);
    assert.ok(readFileSync(disco).equals(original), "o cartão fica intacto");
    assert.doesNotMatch(b.chamadas(), /reboot/);
    assert.equal(
      existsSync(b.devFree),
      false,
      "sem gravação o marcador sai — senão o giochi-init ficaria sem subir o launcher",
    );
    assert.equal(existsSync(`${b.devFree}.pid`), false);
  } finally {
    dono?.matar();
    b.limpar();
  }
});

// ── 6-A. o reinício: `reboot -f` pode falhar ou ficar preso no kernel ────────
// Medido no X55 em 27/12/2026: `--instalar` gravou a imagem e o `reboot -f` não
// reiniciou (o USB nunca re-enumerou). O aparelho ficou com o kernel parado a
// meio do `device_shutdown`, o disco fora e o sshd recusando conexão
// (`MaxStartups 3` com os filhos de pré-autenticação presos). A reserva do
// sysrq 'b' é o que força o reset quando o `reboot -f` não volta.
function prepararFluxoOs(b, { disco }) {
  const original = discoCru();
  writeFileSync(disco, original);
  const raw = imagemCrua();
  const xz = comprimirXz(raw);
  const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
  b.escreverHttp(
    "powkiddy-x55-release.json",
    releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
  );
  b.escreverHttp(nome, xz);
  let r = b.rodar(["--check"], { GIOCHI_UPDATE_DISCO: disco });
  assert.equal(r.status, 0, r.stderr);
  r = b.rodar(["--baixar"]);
  assert.equal(r.status, 0, r.stderr);
  return { original, raw, xz, nome };
}

test("reboot que falha na hora: o sysrq 'b' é acionado como reserva e o script sai 0", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const { original, raw } = prepararFluxoOs(b, { disco });
    const r = b.rodar(["--instalar"], {
      GIOCHI_UPDATE_DISCO: disco,
      FAKE_REBOOT_RC: "1",
      GIOCHI_UPDATE_REBOOT_RESERVA: "60",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readFileSync(disco).equals(discoEsperado(raw, original)), "a gravação tem de ter acontecido");
    assert.equal(readFileSync(b.sysrq, "utf8"), "b\n", "com o reboot falhando na hora, o sysrq 'b' é a saída");
    assert.match(b.chamadas(), /reboot -f/);
  } finally {
    b.limpar();
  }
});

test("reboot que fica preso no kernel: a reserva arma o sysrq 'b' depois de REBOOT_RESERVA", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    prepararFluxoOs(b, { disco });
    const r = b.rodar(["--instalar"], {
      GIOCHI_UPDATE_DISCO: disco,
      FAKE_REBOOT_SLEEP: "4",
      GIOCHI_UPDATE_REBOOT_RESERVA: "1",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(b.sysrq, "utf8"),
      "b\n",
      "o reboot preso (4 s) tem de ser cortado pela reserva (1 s) via sysrq 'b'",
    );
  } finally {
    b.limpar();
  }
});

test("falha no dd depois de remontar / ro: volta para rw, avisa e não reinicia", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n", ddFalha: true });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);
    prepararFluxoOs(b, { disco });
    const r = b.rodar(["--instalar"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /falha ao gravar a imagem/);
    const log = b.chamadas();
    const iRo = log.indexOf("mount -o remount,ro /");
    const iRw = log.indexOf("mount -o remount,rw /");
    assert.ok(iRo >= 0, "tem de tentar remontar / ro antes de gravar");
    assert.ok(iRw > iRo, "se a gravação falha, / tem de voltar para rw (o sistema atual continua rodando)");
    assert.doesNotMatch(log, /reboot/);
  } finally {
    b.limpar();
  }
});

test("--instalar sem download consulta e baixa sozinho (online); offline recusa sem tocar no cartão", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const disco = path.join(b.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);
    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    const r = b.rodar(["--instalar"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(readFileSync(disco).equals(discoEsperado(raw, original)));
  } finally {
    b.limpar();
  }

  const off = bancada({ online: false, osVersion: "0.1.6\n" });
  try {
    const disco = path.join(off.raiz, "cartao.img");
    const original = discoCru();
    writeFileSync(disco, original);
    const r = off.rodar(["--instalar"], { GIOCHI_UPDATE_DISCO: disco });
    assert.equal(r.status, 1);
    assert.ok(readFileSync(disco).equals(original), "sem imagem, o cartão fica intacto");
    assert.doesNotMatch(off.chamadas(), /remount,ro/);
  } finally {
    off.limpar();
  }
});

// ── 7. --auto e --limpar ─────────────────────────────────────────────────────
test("--auto verifica e baixa sozinho, em silêncio, e não instala; offline sai 0", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const raw = imagemCrua();
    const xz = comprimirXz(raw);
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);

    const r = b.rodar(["--auto"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "", "--auto não fala no stdout (roda no boot/rede)");
    const estado = b.lerEstado();
    assert.equal(estado.disponivel, "1");
    assert.equal(estado.baixado, "1");
    assert.ok(existsSync(path.join(b.user, nome)));
    const logAuto = readFileSync(path.join(b.user, "auto.log"), "utf8");
    assert.match(logAuto, /disponivel=1/);
    assert.match(logAuto, /baixado=1/);
    assert.doesNotMatch(b.chamadas(), /mount|reboot/, "--auto não grava nem reinicia");
  } finally {
    b.limpar();
  }

  const off = bancada({ online: false });
  try {
    const r = off.rodar(["--auto"]);
    assert.equal(r.status, 0, "sem internet o --auto não é erro (roda no boot)");
    const logAuto = readFileSync(path.join(off.user, "auto.log"), "utf8");
    assert.match(logAuto, /sem internet/);
    assert.equal(existsSync(path.join(off.user, "estado")), false);
  } finally {
    off.limpar();
  }

  // Em dia: nada a baixar.
  const emDia = bancada({ online: true, osVersion: "0.1.7\n" });
  try {
    const xz = comprimirXz(Buffer.from("x"));
    emDia.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({
        versao: "0.1.7",
        image: "giochi-powkiddy-x55-0.1.7.img.xz",
        sha: sha256(xz),
        tamanho: xz.length,
      }),
    );
    const r = emDia.rodar(["--auto"]);
    assert.equal(r.status, 0, r.stderr);
    const estado = emDia.lerEstado();
    assert.equal(estado.disponivel, "0");
    assert.equal(estado.baixado, "0");
  } finally {
    emDia.limpar();
  }
});

test("--limpar apaga a imagem baixada e o pendente, preservando a versão instalada e o canal", () => {
  const b = bancada({ online: true, osVersion: "0.1.6\n" });
  try {
    const xz = comprimirXz(Buffer.from("limpar"));
    const nome = "giochi-powkiddy-x55-0.1.7.img.xz";
    b.escreverHttp(
      "powkiddy-x55-release.json",
      releaseOs({ versao: "0.1.7", image: nome, sha: sha256(xz), tamanho: xz.length }),
    );
    b.escreverHttp(nome, xz);
    assert.equal(b.rodar(["--check"]).status, 0);
    assert.equal(b.rodar(["--baixar"]).status, 0);
    assert.ok(existsSync(path.join(b.user, nome)));

    // Simula um estado com versão instalada registrada.
    const estadoPath = path.join(b.user, "estado");
    writeFileSync(estadoPath, `${readFileSync(estadoPath, "utf8")}versao_instalada=0.1.6\n`);

    const r = b.rodar(["--limpar"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(path.join(b.user, nome)), false);

    const estado = b.lerEstado();
    assert.equal(estado.disponivel, undefined);
    assert.equal(estado.baixado, undefined);
    assert.equal(estado.arquivo, undefined);
    assert.equal(estado.image_nome, undefined);
    assert.equal(estado.versao_instalada, "0.1.6");
    assert.equal(estado.canal, "giochi-os");

    const j = JSON.parse(b.rodar(["--status", "--json"]).stdout);
    assert.equal(j.disponivel, false);
    assert.equal(j.baixado, false);
    assert.equal(j.instalada, "0.1.6");
  } finally {
    b.limpar();
  }
});

// ── 8. gatilhos automáticos ──────────────────────────────────────────────────
test("S55update agenda o giochi-update --auto em segundo plano e não bloqueia o boot", () => {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-s55-"));
  try {
    const marcador = path.join(raiz, "chamado.txt");
    const fake = path.join(raiz, "giochi-update-falso");
    writeFileSync(fake, `#!/bin/sh\necho "$*" >> "${marcador}"\nexit 0\n`);
    chmodSync(fake, 0o755);

    const inicio = Date.now();
    const r = spawnSync("sh", [S55, "start"], {
      env: {
        ...ambienteLimpo(),
        GIOCHI_UPDATE_BIN: fake,
        GIOCHI_UPDATE_ATRASO: "0",
      },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /segundo plano/);
    assert.ok(Date.now() - inicio < 4000, "o init não pode esperar o download");

    const conteudo = esperarArquivo(marcador);
    assert.match(conteudo, /--auto/, "S55update tem de chamar giochi-update --auto");

    // Sem o binário: sai 0 dizendo que falta (não quebra o boot).
    const sem = spawnSync("sh", [S55, "start"], {
      env: { ...ambienteLimpo(), GIOCHI_UPDATE_BIN: path.join(raiz, "nao-existe") },
      encoding: "utf8",
    });
    assert.equal(sem.status, 0);
    assert.match(sem.stdout, /ausente/);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("S55update roda depois do S20userdata e do S50hwclock", () => {
  const nomes = readdirSync(INIT_DIR).filter((n) => /^S\d/.test(n)).sort();
  const iUser = nomes.indexOf("S20userdata");
  const iClock = nomes.indexOf("S50hwclock");
  const iUpd = nomes.indexOf("S55update");
  const iBootlog = nomes.indexOf("S96bootlog");
  assert.ok(iUpd >= 0, "S55update não está no overlay comum");
  assert.ok(iUser < iUpd, "S55update precisa rodar depois do S20userdata (/user montado)");
  assert.ok(iClock < iUpd, "S55update precisa rodar depois do S50hwclock (relógio)");
  assert.ok(iUpd < iBootlog, "S55update roda antes do S96bootlog");
});

test("o giochi-net dispara giochi-update --auto depois de provar a internet", () => {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-net-upd-"));
  try {
    const bin = path.join(raiz, "bin");
    mkdirSync(bin, { recursive: true });
    escreverBin(bin, "ip", [
      'case "$1" in',
      '  -4) echo "    inet 10.55.0.2/24 scope global usb0" ;;',
      "  *) exit 0 ;;",
      "esac",
      "exit 0",
    ]);
    escreverBin(bin, "wget", ["exit 0"]);
    escreverBin(bin, "nslookup", ["exit 0"]);

    const relogio = path.join(raiz, "relogio");
    const hwclock = escreverBin(bin, "hwclock-fake", [
      `printf 'confiavel=sim\\nfonte=ntp\\nano=2026\\npiso=2026\\n' > "${relogio}"`,
      "exit 0",
    ]);
    const marcador = path.join(raiz, "update-chamado.txt");
    const fakeUpdate = escreverBin(bin, "update-fake", [
      `echo "$*" >> "${marcador}"`,
      "exit 0",
    ]);
    const resolv = path.join(raiz, "resolv.conf");
    writeFileSync(resolv, "nameserver 192.0.2.1\n");

    const r = spawnSync("sh", [NET, "--usb"], {
      env: {
        ...ambienteLimpo(),
        PATH: `${bin}:${process.env.PATH}`,
        GIOCHI_RESOLV: resolv,
        GIOCHI_USB_IFACE: "usb0",
        GIOCHI_WPA_CONF: path.join(raiz, "wpa.conf"),
        GIOCHI_HWCLOCK_INIT: hwclock,
        GIOCHI_RELOGIO_ESTADO: relogio,
        GIOCHI_UPDATE_BIN: fakeUpdate,
      },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const conteudo = esperarArquivo(marcador);
    assert.match(conteudo, /--auto/, "giochi-net tem de disparar o update após provar internet");

    // O gatilho existe nos dois caminhos (usar_usb e configurar_wifi).
    const texto = readFileSync(NET, "utf8");
    const ocorrencias = texto.split("disparar_atualizacao").length - 1;
    assert.ok(ocorrencias >= 3,
      `esperava a definição + 2 chamadas (--usb e --wifi), achei ${ocorrencias}`);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

// ── 9. integração com o selftest e o +x ─────────────────────────────────────
test("o selftest tem o bloco de atualização e os scripts novos são executáveis", () => {
  const texto = readFileSync(SELFTEST, "utf8");
  assert.match(texto, /head2 "atualização do sistema"/);
  assert.match(texto, /UPDATE_BIN=\/usr\/bin\/giochi-update/);
  assert.ok(
    texto.indexOf('head2 "atualização do sistema"') < texto.indexOf("# ── resumo"),
    "o bloco de atualização vem antes do resumo",
  );
  assert.ok(statSync(UPDATE).mode & 0o111, "giochi-update sem +x");
  assert.ok(statSync(S55).mode & 0o111, "S55update sem +x");
});
