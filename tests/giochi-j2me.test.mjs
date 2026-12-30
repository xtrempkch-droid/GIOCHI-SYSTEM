// O suporte a Java ME (J2ME / MIDlet): `.jar` e `.jad` pelo FreeJ2ME.
//
// O FreeJ2ME não está no buildbot do libretro (404 medido em 29/12/2026) e é
// GPL-3.0-or-later: o pacote é próprio (`scripts/j2me-build.sh`) e mora em
// `/user`, como o RetroArch, o PPSSPP e o melonDS (§15). O core libretro é só
// a metade C — ele sobe o `freej2me-lr.jar` num JRE embutido e fala por pipe.
//
// O `.jad` é texto do MIDlet (`MIDlet-Jar-URL`) e o core NÃO o lê (o
// `freej2me_libretro.c` declara `valid_extensions = "jar"` e o Java carrega o
// caminho com `new File(path).toURI().toURL()`). Quem resolve o `.jad` para o
// `.jar` é o `giochi-j2me`, no hook `jogo_efetivo` da `core-libretro.sh`.
//
// Estes testes prendem o que foi medido e decidido:
//
//   - `--jogos` e `--rodar <numero>` usam a MESMA ordenação (§12.94);
//   - par `jogo.jar` + `jogo.jad` não duplica na lista, e um `.jad` que aponta
//     outro `.jar` funciona;
//   - caminho com ESPAÇO chega inteiro ao `giochi-retro` (§12.101);
//   - `MIDlet-Jar-URL` remota é recusada (o aparelho não baixa o jar);
//   - as 5 chaves do `.opt` são geridas, o resto do arquivo é preservado;
//   - o pacote leva core + jar + JRE, e o `--instalar` reextrai se faltar peça;
//   - o build fixa fonte/JRE com sha256, compila o jar determinístico e não
//     põe nada de GPL na imagem.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync,
  existsSync, statSync, readdirSync, symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const BIN = path.join(ROOT, "device/common/rootfs-overlay/usr/bin");
const LIB = path.join(ROOT, "device/common/rootfs-overlay/usr/lib/giochi/core-libretro.sh");
const J2ME = path.join(BIN, "giochi-j2me");
const RETRO = path.join(BIN, "giochi-retro");
const BUILD = path.join(ROOT, "scripts/j2me-build.sh");
const DOC = path.join(ROOT, "docs/j2me.md");

function elfAarch64() {
  const b = Buffer.alloc(64);
  b.write("\x7fELF", 0, "latin1");
  b[4] = 2; // EI_CLASS = ELFCLASS64
  b[18] = 0xb7; // e_machine = EM_AARCH64 (little-endian)
  b[19] = 0x00;
  return b;
}

/**
 * Bancada: `/user` e `/user/retroarch` falsos, um `giochi-retro` que só
 * registra a linha de comando, um `Giochi Gamepad` no sysfs sintético e jogos
 * com `.jar`/`.jad` — incluindo os casos que decidem o parser.
 */
function bancada({ comCore = true, comJar = true, comJre = true, jogos = true } = {}) {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-j2me-"));
  const user = path.join(raiz, "user");
  const ra = path.join(user, "retroarch");
  const estado = path.join(raiz, "estado");
  const sys = path.join(raiz, "sys");
  const bin = path.join(raiz, "bin");
  const registro = path.join(raiz, "retro-args.txt");
  const sysdir = path.join(ra, ".config/retroarch/system");
  mkdirSync(path.join(ra, "bin"), { recursive: true });
  mkdirSync(path.join(ra, "cores"), { recursive: true });
  mkdirSync(estado, { recursive: true });
  mkdirSync(path.join(sys, "event4/device"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(sys, "event4/device/name"), "Giochi Gamepad\n");

  writeFileSync(path.join(ra, "bin/retroarch"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(ra, "bin/retroarch"), 0o755);

  if (comCore) {
    writeFileSync(path.join(ra, "cores/freej2me_libretro.so"), elfAarch64());
  }
  if (comJar) {
    mkdirSync(sysdir, { recursive: true });
    writeFileSync(path.join(sysdir, "freej2me-lr.jar"), "jar");
  }
  if (comJre) {
    mkdirSync(path.join(sysdir, "freej2me_system"), { recursive: true });
    writeFileSync(path.join(sysdir, "freej2me_system/jre.tar.gz"), "jre");
  }

  const games = path.join(raiz, "jogos");
  if (jogos) {
    mkdirSync(games, { recursive: true });
    // Par `.jar` + `.jad`: só o `.jar` aparece na lista (mesmo basename).
    writeFileSync(path.join(games, "par.jar"), "par jar");
    writeFileSync(path.join(games, "par.jad"), "MIDlet-Jar-URL: par.jar\n");

    // `.jad` que aponta um `.jar` de nome diferente, com `%20` no meio.
    // Os dois aparecem na lista (o `.jar` solto e o descritor).
    writeFileSync(path.join(games, "Sonic Kombinado.jar"), "sonic jar");
    writeFileSync(path.join(games, "Sonic.jad"), "MIDlet-Jar-URL: Sonic%20Kombinado.jar\n");

    writeFileSync(path.join(games, "Aventura.jar"), "aventura jar");
    writeFileSync(path.join(games, "Jogo com espaco.jar"), "espaco jar");

    // `.jad` que aponta caminho absoluto via `file://`.
    const alvoAbs = path.join(games, "Alvo Absoluto.jar");
    writeFileSync(alvoAbs, "abs jar");
    writeFileSync(path.join(games, "absoluto.jad"), `MIDlet-Jar-URL: file://${alvoAbs}\n`);

    // `.jad` com problemas: cada um tem de falhar com a sua mensagem.
    writeFileSync(path.join(games, "remoto.jad"), "MIDlet-Jar-URL: http://exemplo.invalid/a.jar\n");
    writeFileSync(path.join(games, "sem_url.jad"), "MIDlet-Name: Sem URL\n");
    writeFileSync(path.join(games, "faltando.jad"), "MIDlet-Jar-URL: nao-existe.jar\n");
    writeFileSync(path.join(games, "nao_jar.jad"), "MIDlet-Jar-URL: notas.txt\n");
    writeFileSync(path.join(games, "notas.txt"), "texto");

    // Subpasta com espaço no nome (o pack real do X55).
    mkdirSync(path.join(games, "pasta com espaco"), { recursive: true });
    writeFileSync(path.join(games, "pasta com espaco/Outro jogo.jar"), "outro jar");
  }

  // `giochi-retro` falso: registra argv e sai 0.
  const retro = path.join(bin, "giochi-retro");
  writeFileSync(retro, `#!/bin/sh\nprintf '%s\\n' "$@" > "${registro}"\nexit 0\n`);
  chmodSync(retro, 0o755);

  const env = {
    ...process.env,
    GIOCHI_CORE_LIB: LIB,
    GIOCHI_RETROARCH_DIR: ra,
    GIOCHI_RETROARCH_ESTADO: estado,
    GIOCHI_RETRO_BIN: retro,
    GIOCHI_EMU_JOGOS: games,
    GIOCHI_INPUT_SYSFS: sys,
    GIOCHI_USER_DIR: user,
    PATH: bin + ":" + (process.env.PATH ?? ""),
  };

  return {
    raiz, user, ra, estado, sys, bin, games, registro, env,
    sysdir,
    opt: path.join(ra, ".config/retroarch/config/FreeJ2ME/FreeJ2ME.opt"),
    rodar: (args = []) =>
      spawnSync("sh", [J2ME, ...args], { encoding: "utf8", env, timeout: 30000 }),
    limpar: () => rmSync(raiz, { recursive: true, force: true }),
  };
}

/**
 * Um PATH com só o que o `--status` usa e SEM `java`. O runner do CI tem um
 * JDK no PATH (`/usr/bin/java`), então um teste que espera "runtime Java
 * AUSENTE" sem neutralizar o PATH passa localmente e falha no CI — a lição do
 * §12.34 aplicada ao ambiente do teste.
 */
function envSemJava(env, raiz) {
  const dir = path.join(raiz, "bin-sem-java");
  mkdirSync(dir, { recursive: true });
  const comandos = ["sed", "grep", "head", "cat", "dd", "od", "tr", "wc", "dirname", "mkdir", "awk"];
  for (const cmd of comandos) {
    for (const d of (process.env.PATH ?? "").split(":")) {
      const p = path.join(d, cmd);
      if (!existsSync(p)) continue;
      try { symlinkSync(p, path.join(dir, cmd)); } catch { /* já existe */ }
      break;
    }
  }
  return { ...env, PATH: dir };
}

/** Lê o `.opt` para um objeto `chave -> valor` (as linhas do formato do RetroArch). */
function lerOpt(arquivo) {
  const out = {};
  for (const linha of readFileSync(arquivo, "utf8").split("\n")) {
    const m = linha.match(/^([A-Za-z0-9_]+)\s*=\s*"([^"]*)"\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Cria um pacote mínimo no layout que o core/RetroArch procuram. */
function pacoteJ2me(raiz, { rev = "r1" } = {}) {
  const pkg = path.join(raiz, "pkg");
  const sysdir = path.join(pkg, "retroarch/.config/retroarch/system");
  mkdirSync(path.join(pkg, "retroarch/cores"), { recursive: true });
  mkdirSync(path.join(sysdir, "freej2me_system"), { recursive: true });
  writeFileSync(path.join(pkg, "retroarch/cores/freej2me_libretro.so"), elfAarch64());
  writeFileSync(path.join(sysdir, "freej2me-lr.jar"), "jar do pacote");
  writeFileSync(path.join(sysdir, "freej2me_system/jre.tar.gz"), "jre do pacote");
  const tgz = path.join(raiz, `freej2me-aarch64-${rev}.tar.gz`);
  const t = spawnSync("tar", ["czf", tgz, "-C", pkg, "retroarch"], { encoding: "utf8" });
  assert.equal(t.status, 0, `tar falhou: ${t.stderr}`);
  const sha = createHash("sha256").update(readFileSync(tgz)).digest("hex");
  writeFileSync(`${tgz}.sha256`, `${sha}  ${path.basename(tgz)}\n`);
  return tgz;
}

test("o wrapper existe, é executável, usa sentinelas e o --help é curto", () => {
  assert.ok(existsSync(J2ME), "falta o wrapper giochi-j2me");
  const st = statSync(J2ME);
  assert.ok((st.mode & 0o111) !== 0, "giochi-j2me precisa do bit de execução");
  const t = readFileSync(J2ME, "utf8");
  assert.match(t, /^#!\/bin\/sh$/m, "tem de rodar no busybox ash");
  assert.match(t, /^# giochi-system:help:begin$/m, "falta a sentinela begin");
  assert.match(t, /^# giochi-system:help:end$/m, "falta a sentinela end");
  assert.match(t, /EMU_CORE="freej2me_libretro\.so"/);
  assert.match(t, /EMU_ORIGEM="pacote"/, "o buildbot não tem freej2me: origem é pacote");
  assert.match(t, /EMU_PACOTE="freej2me-aarch64-r3\.tar\.gz"/);
  // `stat` está desligado nesta imagem e `ps` sem argumento só vê a TTY
  // (§12.90, §12.46).
  assert.doesNotMatch(t, /\bstat\b/, "'stat' não existe nesta imagem");
  assert.doesNotMatch(t, /\bps\b/, "'ps' tem seleção implícita; use /proc");
  // O `.opt` segue o `library_name` do core (`FreeJ2ME`), não um nome inventado.
  assert.match(t, /config\/FreeJ2ME\/FreeJ2ME\.opt/,
    "o caminho do .opt tem de usar o library_name do core (FreeJ2ME)");

  const r = spawnSync("sh", [J2ME, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.length < 1200, `--help com ${r.stdout.length} chars`);
  assert.doesNotMatch(r.stdout, /^## /m, "--help imprime título de seção");
  assert.match(r.stdout, /\.jar e \.jad/, "o --help tem de dizer que aceita .jar e .jad");
});

test("--status mostra core, app Java, JRE e as opções padrão", () => {
  const b = bancada();
  try {
    const r = b.rodar(["--status"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /core: .*freej2me_libretro\.so/);
    assert.match(r.stdout, /app Java: .*freej2me-lr\.jar/);
    assert.match(r.stdout, /runtime Java: embutido .*freej2me_system\/jre\.tar\.gz/);
    assert.match(r.stdout, /controle: Giochi Gamepad presente/);
    assert.match(r.stdout, /tela:\s+240x320/);
    assert.match(r.stdout, /fps:\s+60/);
    assert.match(r.stdout, /teclado:\s+Standard/);
    assert.match(r.stdout, /som:\s+on/);
    assert.match(r.stdout, /rotação:\s+off/);
    assert.match(r.stdout, /FreeJ2ME\/FreeJ2ME\.opt/);
  } finally {
    b.limpar();
  }
});

test("--status sem jar/JRE avisa o que falta e não finge que está pronto", () => {
  const b = bancada({ comJar: false, comJre: false });
  try {
    // PATH sem java: no CI o runner tem JDK, no aparelho não há JVM nenhuma.
    const r = spawnSync("/bin/sh", [J2ME, "--status"], {
      encoding: "utf8", env: envSemJava(b.env, b.raiz), timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /app Java: AUSENTE/);
    assert.match(r.stderr, /runtime Java: AUSENTE/);
    assert.match(r.stderr, /giochi-j2me --instalar/);
  } finally {
    b.limpar();
  }
});

test("--jogos lista .jar e .jad sem duplicar o par de mesmo nome", () => {
  const b = bancada();
  try {
    const r = b.rodar(["--jogos"]);
    assert.equal(r.status, 0, r.stderr);
    const saida = r.stdout;
    assert.match(saida, /Aventura\.jar/);
    assert.match(saida, /Jogo com espaco\.jar/);
    assert.match(saida, /Sonic Kombinado\.jar/);
    assert.match(saida, /Sonic\.jad/, "o .jad que aponta outro jar tem de aparecer");
    assert.match(saida, /absoluto\.jad/);
    assert.match(saida, /Outro jogo\.jar/, "subpasta com espaço tem de ser varrida");
    // O par `par.jar` + `par.jad` não pode aparecer duas vezes.
    const linhas = saida.split("\n").filter((l) => /^\s+\d+\s/.test(l));
    const par = linhas.filter((l) => /par\.(jar|jad)/.test(l));
    assert.equal(par.length, 1, `par.jad duplicou:\n${saida}`);
    assert.match(par[0], /par\.jar/);
  } finally {
    b.limpar();
  }
});

test("--rodar <numero> usa a MESMA ordenação do --jogos, e caminho com espaço chega inteiro", () => {
  const b = bancada();
  try {
    const lista = b.rodar(["--jogos"]);
    assert.equal(lista.status, 0, lista.stderr);
    const itens = new Map();
    for (const linha of lista.stdout.split("\n")) {
      const m = linha.match(/^\s+(\d+)\s+(.*?)\s+\(\d+ bytes\)$/);
      if (m) itens.set(m[2], Number(m[1]));
    }
    assert.ok(itens.has(path.join(b.games, "Jogo com espaco.jar")));
    assert.ok(itens.has(path.join(b.games, "pasta com espaco/Outro jogo.jar")));

    // O item com ESPAÇO no nome chega como UM argumento ao giochi-retro.
    const num = itens.get(path.join(b.games, "pasta com espaco/Outro jogo.jar"));
    const r = b.rodar(["--rodar", String(num)]);
    assert.equal(r.status, 0, r.stderr);
    const args = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(args[0], "--rodar");
    assert.match(args[1], /freej2me_libretro\.so$/);
    assert.equal(args[2], path.join(b.games, "pasta com espaco/Outro jogo.jar"));
    assert.equal(args.length, 3, "o caminho virou mais de um argumento: " + args.join(" | "));

    const r2 = b.rodar(["--rodar", String(itens.get(path.join(b.games, "Jogo com espaco.jar")))]);
    assert.equal(r2.status, 0, r2.stderr);
    const args2 = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(args2[2], path.join(b.games, "Jogo com espaco.jar"));

    // Um `.jad` listado, escolhido pelo número, também resolve para o `.jar`.
    const numJad = itens.get(path.join(b.games, "Sonic.jad"));
    assert.ok(numJad, "o Sonic.jad deveria estar listado");
    const r3 = b.rodar(["--rodar", String(numJad)]);
    assert.equal(r3.status, 0, r3.stderr);
    const args3 = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(args3[2], path.join(b.games, "Sonic Kombinado.jar"));
  } finally {
    b.limpar();
  }
});

test("--rodar de um .jad passa o .jar resolvido — relativo, %20, file:// e absoluto", () => {
  const b = bancada();
  try {
    // `.jad` que aponta `.jar` de outro nome (com `%20`).
    const r = b.rodar(["--rodar", path.join(b.games, "Sonic.jad")]);
    assert.equal(r.status, 0, r.stderr);
    const args = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(args[2], path.join(b.games, "Sonic Kombinado.jar"));
    assert.equal(args.length, 3);

    // `file://` com caminho absoluto.
    const rAbs = b.rodar(["--rodar", path.join(b.games, "absoluto.jad")]);
    assert.equal(rAbs.status, 0, rAbs.stderr);
    const argsAbs = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(argsAbs[2], path.join(b.games, "Alvo Absoluto.jar"));

    // Um `.jar` direto continua indo como está.
    const rJar = b.rodar(["--rodar", path.join(b.games, "Aventura.jar")]);
    assert.equal(rJar.status, 0, rJar.stderr);
    const argsJar = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(argsJar[2], path.join(b.games, "Aventura.jar"));
  } finally {
    b.limpar();
  }
});

test("--rodar recusa .jad remoto, sem MIDlet-Jar-URL, com jar ausente ou não-jar", () => {
  const b = bancada();
  try {
    const casos = [
      ["remoto.jad", /MIDlet-Jar-URL remota/],
      ["sem_url.jad", /sem linha MIDlet-Jar-URL/],
      ["faltando.jad", /aponta para .*nao-existe\.jar, que NÃO existe/],
      ["nao_jar.jad", /não aponta um \.jar/],
    ];
    for (const [arquivo, motivo] of casos) {
      rmSync(b.registro, { force: true });
      const r = b.rodar(["--rodar", path.join(b.games, arquivo)]);
      assert.equal(r.status, 1, `${arquivo} devia falhar (stdout: ${r.stdout})`);
      assert.match(r.stderr, motivo, `${arquivo}: ${r.stderr}`);
      assert.ok(!existsSync(b.registro),
        `${arquivo}: chamou o giochi-retro mesmo com o .jad inválido`);
    }
  } finally {
    b.limpar();
  }
});

test("--rodar sem core ou sem jar/JRE diz o que instalar em vez de chamar o RetroArch", () => {
  const b = bancada({ comCore: false });
  try {
    const r = b.rodar(["--rodar", path.join(b.games, "Aventura.jar")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sem o core freej2me_libretro\.so — rode: giochi-j2me --instalar/);
    assert.ok(!existsSync(b.registro), "chamou o giochi-retro sem core");
  } finally {
    b.limpar();
  }

  const b2 = bancada({ comCore: true, comJar: false, comJre: false });
  try {
    const r = b2.rodar(["--rodar", path.join(b2.games, "Aventura.jar")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /falta o freej2me-lr\.jar/);
    assert.ok(!existsSync(b2.registro), "chamou o giochi-retro sem o jar");
  } finally {
    b2.limpar();
  }
});

test("as opções escrevem as 5 chaves no .opt e preservam o resto do arquivo", () => {
  const b = bancada();
  try {
    assert.equal(b.rodar(["--tela", "176x220"]).status, 0);
    assert.deepEqual(lerOpt(b.opt), {
      freej2me_resolution: "176x220",
      freej2me_fps: "60",
      freej2me_phone: "Standard",
      freej2me_sound: "on",
      freej2me_rotate: "off",
    });

    // Chave de outro recurso (ex.: pointertype) não pode ser apagada.
    writeFileSync(b.opt, readFileSync(b.opt, "utf8") + 'freej2me_pointertype = "Pointer"\n');
    assert.equal(b.rodar(["--fps", "30"]).status, 0);
    assert.equal(b.rodar(["--teclado", "Nokia"]).status, 0);
    assert.equal(b.rodar(["--som", "off"]).status, 0);
    assert.equal(b.rodar(["--rotacao", "on"]).status, 0);
    const v = lerOpt(b.opt);
    assert.equal(v.freej2me_resolution, "176x220");
    assert.equal(v.freej2me_fps, "30");
    assert.equal(v.freej2me_phone, "Nokia");
    assert.equal(v.freej2me_sound, "off");
    assert.equal(v.freej2me_rotate, "on");
    assert.equal(v.freej2me_pointertype, "Pointer", "uma chave não gerida foi perdida");

    assert.equal(b.rodar(["--reset"]).status, 0);
    assert.deepEqual(lerOpt(b.opt), {
      freej2me_pointertype: "Pointer",
      freej2me_resolution: "240x320",
      freej2me_fps: "60",
      freej2me_phone: "Standard",
      freej2me_sound: "on",
      freej2me_rotate: "off",
    });
  } finally {
    b.limpar();
  }
});

test("opção inválida sai 2 sem tocar no .opt", () => {
  const b = bancada();
  try {
    const casos = [
      [["--tela", "999x999"], /resolução inválida/],
      [["--tela"], /uso: giochi-j2me --tela 240x320/],
      [["--fps", "45"], /fps inválido/],
      [["--teclado", "Foo"], /teclado inválido/],
      [["--som", "talvez"], /som inválido/],
      [["--rotacao", "talvez"], /rotação inválida/],
    ];
    for (const [args, motivo] of casos) {
      const r = b.rodar(args);
      assert.equal(r.status, 2, `${args.join(" ")} devia sair 2: ${r.stderr}`);
      assert.match(r.stderr, motivo);
    }
    assert.ok(!existsSync(b.opt), "opção inválida criou o .opt");
  } finally {
    b.limpar();
  }
});

test("--rodar recusa .jar Java SE (desktop) antes de chamar o RetroArch", () => {
  // Medido no R35S em 30/12/2026: o ShatteredPD desktop (Main-Class, sem
  // MIDlet-1) faz o MIDletLoader lançar NPE e o core segfaultar (rc 139).
  // O wrapper lê o META-INF/MANIFEST.MF com unzip e recusa com a consequência.
  const b = bancada();
  try {
    const unzip = path.join(b.bin, "unzip");
    writeFileSync(unzip, `#!/bin/sh
case "$2" in
  *desktop*) printf 'Manifest-Version: 1.0\nMain-Class: com.exemplo.DesktopLauncher\n\n' ;;
  *) printf 'Manifest-Version: 1.0\nMIDlet-1: TestMidlet, , TestMidlet\nMIDlet-Name: TestMidlet\nMicroEdition-Profile: MIDP-2.0\n' ;;
esac
`);
    chmodSync(unzip, 0o755);
    writeFileSync(path.join(b.games, "jogo-desktop.jar"), "zip falso");

    const r = b.rodar(["--rodar", path.join(b.games, "jogo-desktop.jar")]);
    assert.equal(r.status, 1, `esperava recusa, veio ${r.status}: ${r.stdout}`);
    assert.match(r.stderr, /NÃO é um MIDlet/);
    assert.match(r.stderr, /Main-Class: com\.exemplo\.DesktopLauncher/);
    assert.match(r.stderr, /Java SE de desktop/);
    assert.ok(!existsSync(b.registro), "não pode chamar o giochi-retro para um jar Java SE");

    // O MIDlet passa (EAVentura.jar no harness é texto, mas o unzip falso responde MIDlet)
    const ok = b.rodar(["--rodar", path.join(b.games, "Aventura.jar")]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(readFileSync(b.registro, "utf8"), /Aventura\.jar/);
  } finally {
    b.limpar();
  }
});

test("--rodar grava o .opt com os padrões antes de abrir o jogo", () => {
  const b = bancada();
  try {
    const r = b.rodar(["--rodar", path.join(b.games, "Aventura.jar")]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lerOpt(b.opt), {
      freej2me_resolution: "240x320",
      freej2me_fps: "60",
      freej2me_phone: "Standard",
      freej2me_sound: "on",
      freej2me_rotate: "off",
    });
  } finally {
    b.limpar();
  }
});

test("--instalar sem argumento aponta o pacote próprio e não baixa do buildbot", () => {
  const b = bancada({ comCore: false, comJar: false, comJre: false });
  try {
    const r = b.rodar(["--instalar"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /não vem do buildbot/);
    assert.match(r.stderr, /freej2me-aarch64-r3\.tar\.gz/);
    assert.match(r.stderr, /giochi-j2me --instalar <arquivo\.tar\.gz>/);
    assert.ok(!existsSync(path.join(b.ra, "cores/freej2me_libretro.so")));
  } finally {
    b.limpar();
  }
});

test("--instalar extrai core + jar + JRE, confere o sha256 e escreve o .opt", () => {
  const b = bancada({ comCore: false, comJar: false, comJre: false });
  try {
    const tgz = pacoteJ2me(b.raiz);
    const r = b.rodar(["--instalar", tgz]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /sha256 confere/);
    assert.match(r.stdout, /core instalado/);
    assert.ok(existsSync(path.join(b.ra, "cores/freej2me_libretro.so")));
    assert.ok(existsSync(path.join(b.sysdir, "freej2me-lr.jar")));
    assert.ok(existsSync(path.join(b.sysdir, "freej2me_system/jre.tar.gz")));
    assert.equal(lerOpt(b.opt).freej2me_resolution, "240x320");

    const st = b.rodar(["--status"]);
    assert.equal(st.status, 0, st.stderr);
    assert.match(st.stdout, /core: .*freej2me_libretro\.so/);
    assert.match(st.stdout, /app Java: .*freej2me-lr\.jar/);
  } finally {
    b.limpar();
  }
});

test("--instalar com sha256 errado recusa ANTES de extrair", () => {
  const b = bancada({ comCore: false, comJar: false, comJre: false });
  try {
    const tgz = pacoteJ2me(b.raiz);
    writeFileSync(`${tgz}.sha256`, `${"0".repeat(64)}  ${path.basename(tgz)}\n`);
    const r = b.rodar(["--instalar", tgz]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sha256 NÃO confere/);
    assert.ok(!existsSync(path.join(b.ra, "cores/freej2me_libretro.so")));
    assert.ok(!existsSync(path.join(b.sysdir, "freej2me-lr.jar")));
  } finally {
    b.limpar();
  }
});

test("core presente mas jar/JRE ausentes: --instalar reextrai em vez de dizer 'já instalado'", () => {
  const b = bancada({ comCore: true, comJar: false, comJre: false });
  try {
    const tgz = pacoteJ2me(b.raiz);
    const r = b.rodar(["--instalar", tgz]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /sha256 confere/);
    assert.ok(existsSync(path.join(b.sysdir, "freej2me-lr.jar")),
      "o core já existia e o --instalar não extraiu o jar");
    assert.ok(existsSync(path.join(b.sysdir, "freej2me_system/jre.tar.gz")));
  } finally {
    b.limpar();
  }
});

test("o giochi-retro recusa o freej2me do buildbot e aponta o pacote nosso", () => {
  const t = readFileSync(RETRO, "utf8");
  assert.match(t, /\*freej2me_libretro\.so\*\)\s+echo "       use: giochi-j2me --rodar/,
    "o --instalar-core de um .tar.gz nosso tem de apontar o wrapper giochi-j2me");
  assert.match(t, /freej2me\)/);
  assert.match(t, /NÃO tem core freej2me \(404/);
  assert.match(t, /giochi-j2me --instalar \/caminho\/freej2me-aarch64-r3\.tar\.gz/);
});

test("o build fixa fonte e JRE em commit/sha256, e confere os hashes", () => {
  assert.ok(existsSync(BUILD));
  assert.ok((statSync(BUILD).mode & 0o111) !== 0, "j2me-build.sh precisa do bit de execução");
  const s = readFileSync(BUILD, "utf8");
  assert.match(s, /FJ_COMMIT="\$\{GIOCHI_FJ2ME_COMMIT:-[a-f0-9]{40}\}"/,
    "o commit do FreeJ2ME tem de ser fixado (40 hex)");
  assert.match(s, /FJ_SOURCE_SHA256="\$\{GIOCHI_FJ2ME_SHA256:-[a-f0-9]{64}\}"/);
  assert.match(s, /JRE_VERSION="\$\{GIOCHI_JRE_VERSION:-17\.0\.21\.1\+2\}"/);
  assert.match(s, /JRE_SHA256="\$\{GIOCHI_JRE_SHA256:-[a-f0-9]{64}\}"/);
  assert.match(s, /sha256sum "\$destino"/, "o script tem de CONFERIR o hash, não só declará-lo");
  assert.match(s, /ERRO: sha256 do fonte de \$rotulo não confere/,
    "hash divergente tem de abortar o build");
  assert.match(s, /baixa_e_confere "\$FJ_URL"/);
  assert.match(s, /baixa_e_confere "\$JRE_URL"/);
});

test("o build do jar é determinístico e compila com --release 17", () => {
  const s = readFileSync(BUILD, "utf8");
  // JDK 17 não põe timestamp fixo sem `--date`; sem ele, dois builds mudam o
  // sha256 do jar (e do pacote). A lista ordenada + `-C` por arquivo evitam
  // que a ordem do diretório mude as entradas.
  assert.match(s, /javac --release 17/);
  assert.match(s, /--date\\n2026-01-01T00:00:00Z/,
    "o jar tem de usar --date fixo (JDK 17+ suporta)");
  assert.match(s, /LC_ALL=C sort/, "a lista de entradas do jar tem de ser ordenada");
  assert.match(s, /--sort=name/, "tar sem --sort=name varia a ordem entre máquinas");
  assert.match(s, /--mtime=/, "sem --mtime fixo o tar grava a hora do build");
  assert.match(s, /gzip -n/, "gzip sem -n grava o timestamp dentro do arquivo");
  assert.match(s, /JAVAC_MAJOR.*-ge 17|JAVAC_MAJOR" -ge 17/s,
    "o build tem de exigir JDK 17+");
});

test("o pacote leva core + jar + JRE no layout que o core procura", () => {
  const s = readFileSync(BUILD, "utf8");
  assert.match(s, /retroarch\/cores\/freej2me_libretro\.so/);
  assert.match(s, /retroarch\/\.config\/retroarch\/system\/freej2me-lr\.jar/);
  assert.match(s, /retroarch\/\.config\/retroarch\/system\/freej2me_system\/jre\.tar\.gz/);
  assert.match(s, /LICENSE-FreeJ2ME\.txt/, "a licença GPL tem de ir no pacote");
  assert.match(s, /freej2me-aarch64-\$PKG_REV\.tar\.gz/);
  assert.match(s, /sha256sum freej2me_libretro\.so > freej2me_libretro\.so\.sha256/);
});

test("o JRE do pacote vai SEM symlink/hardlink (exFAT não aceita) e o gate prende", () => {
  // Medido no R35S em 29/12/2026: `/user` é exFAT, e o tar do busybox aborta
  // no primeiro symlink do Temurin ("can't create symlink ... to
  // '../java.base/LICENSE'") — o core responde "Could not unpack ... (is tar
  // available?)" e o J2ME não abre. O `--dereference` sozinho não resolve os
  // 148 hardlinks do tarball; tem de ser `--dereference --hard-dereference`.
  const s = readFileSync(BUILD, "utf8");
  assert.match(s, /--dereference --hard-dereference/,
    "o build tem de repacotar o JRE com --dereference --hard-dereference");
  assert.match(s, /JRE_LINKS_TAR/, "falta o tarball do JRE sem links");
  assert.match(s, /cp "\$JRE_LINKS_TAR" "\$PKG_DIR\/retroarch\/\.config\/retroarch\/system\/freej2me_system\/jre\.tar\.gz"/,
    "o pacote tem de levar o JRE sem links (não o original com symlinks)");
  assert.match(s, /substr\(\$1,1,1\) ~ \/\[lh\]\//,
    "falta o gate que conta symlink/hardlink no JRE empacotado");
  assert.match(s, /JRE_LINKS:-0.*-eq 0|\[ "\$\{JRE_LINKS:-0\}" -eq 0 \]/s,
    "o gate tem de RECUSAR o pacote com link");
});

test("o JRE embutido leva lib/fontconfig.properties (AWT sem libfontconfig)", () => {
  // Medido no R35S em 29/12/2026: o Temurin aarch64 não tem libfontconfig e a
  // imagem não tem /etc/fonts; o AWT do FreeJ2ME (Graphics2D.drawString) morre
  // em "Fontconfig head is null, check your fonts or fonts configuration" —
  // o JDK cai no caminho (2), o arquivo $JAVA_HOME/lib/fontconfig.properties.
  const s = readFileSync(BUILD, "utf8");
  assert.match(s, /patches\/j2me\/fontconfig\.properties/,
    "o build tem de pegar patches/j2me/fontconfig.properties");
  assert.match(s, /lib\/fontconfig\.properties/,
    "o fontconfig.properties tem de ir para lib/ do JRE extraído");
  assert.match(s, /\/\\\/lib\\\/fontconfig\\\.properties\$/,
    "falta o gate que exige o fontconfig.properties no JRE empacotado");
  const fc = readFileSync(path.join(ROOT, "patches/j2me/fontconfig.properties"), "utf8");
  assert.match(fc, /^version=1$/m, "fontconfig.properties sem version=1");
  assert.match(fc, /^sequence\.allfonts=latin-1$/m);
  assert.match(fc, /^sansserif\.plain\.latin-1=DejaVu Sans$/m);
  assert.match(fc, /^filename\.DejaVu_Sans=\/usr\/share\/fonts\/dejavu\/DejaVuSans\.ttf$/m,
    "o caminho da fonte tem de ser o que a imagem tem (/usr/share/fonts/dejavu)");
  for (const fam of ["sansserif", "serif", "monospaced", "dialog", "dialoginput"]) {
    for (const st of ["plain", "bold", "italic", "bolditalic"]) {
      assert.ok(fc.includes(`${fam}.${st}.latin-1=`), `parece faltar ${fam}.${st}.latin-1`);
    }
  }
});

test("os gates do build perguntam pela consequência no ARTEFATO (core, jar, JRE, NEEDED, ABI)", () => {
  const s = readFileSync(BUILD, "utf8");
  // 1. strings do core: são os dois caminhos que o core pede ao sistema.
  for (const marca of ["freej2me-lr.jar", "freej2me_system"]) {
    assert.ok(s.includes(`"${marca}"`), `falta o gate da string ${marca} no .so`);
  }
  // 2. o jar tem de conter a classe do modo libretro.
  assert.ok(s.includes(String.raw`org\/recompile\/freej2me\/Libretro\.class`),
    "falta o gate da classe Libretro no jar");
  // 3. o JRE embutido tem de ter bin/java.
  assert.ok(s.includes(String.raw`/\/bin\/java$/`),
    "falta o gate de bin/java no JRE embutido");
  // 4. NEEDED presente no target, uma por diretório (§12.34).
  assert.match(s, /compgen -G "\$d\/\$lib"/, "cada NEEDED tem de ser procurada por diretório");
  assert.doesNotMatch(s, /ls "\$TARGET\/lib\/\$lib" "\$TARGET\/usr\/lib\/\$lib"/,
    "dois globs no mesmo `ls` (§12.34)");
  // 5. ABI nos offsets certos: classe no byte 4, e_machine no 18 (b7 00).
  assert.match(s, /7f454c4602/);
  assert.match(s, /skip=18/, "o e_machine é lido no offset 18, não no magic");
  assert.match(s, /b700/, "falta a conferência de e_machine=AARCH64");
});

test("FreeJ2ME (GPL) não entra na imagem: nem em fragmento/defconfig nem no build", async () => {
  // Regra do §15: GPL/AGPL/LGPL fora da imagem assinada.
  const dirs = ["config", "buildroot-external"];
  for (const d of dirs) {
    const abs = path.join(ROOT, d);
    let arquivos = [];
    try {
      arquivos = readdirSync(abs, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(abs, path.join(e.parentPath, e.name)))
        .filter((f) => path.extname(f));
    } catch {
      /* pasta pode não existir */
    }
    for (const f of arquivos) {
      const texto = readFileSync(path.join(abs, f), "utf8");
      assert.doesNotMatch(texto, /BR2_PACKAGE_(FREEJ2ME|OPENJDK|TEMURIN|J2ME)/i,
        `${path.join(d, f)} cita Java/FreeJ2ME na imagem (GPL, §15)`);
    }
  }

  // O fecho transitivo do build da imagem não pode invocar o build do J2ME.
  const raizes = [
    "scripts/build-device.sh",
    "scripts/post-build.sh",
    ".github/workflows/build-linux-arm64.yml",
    ".github/workflows/publicar-release.yml",
    ".github/workflows/validate.yml",
  ];
  const vistos = new Set();
  const fila = [...raizes];
  const culpados = [];
  const alvo = /j2me-build|giochi-j2me|freej2me|OpenJDK17U-jre|temurin/i;
  while (fila.length) {
    const rel = fila.shift();
    if (vistos.has(rel)) continue;
    vistos.add(rel);
    let txt = "";
    try { txt = readFileSync(path.join(ROOT, rel), "utf8"); } catch { continue; }
    if (alvo.test(txt)) culpados.push(rel);
    for (const m of txt.matchAll(/scripts\/([A-Za-z0-9_.-]+\.(?:sh|mjs))/g)) {
      fila.push(`scripts/${m[1]}`);
    }
  }
  assert.deepEqual(culpados, [],
    "o build da imagem fala com o J2ME: " + culpados.join(", ") +
    "\n  o FreeJ2ME é GPL-3.0 e o JRE é GPL-2.0+CE: tudo mora em /user (§15)");
  assert.ok(vistos.size >= raizes.length, "o fecho não pode ser vazio");
});

test("a core-libretro.sh chama o hook jogo_efetivo antes de rodar", () => {
  const lib = readFileSync(LIB, "utf8");
  assert.match(lib, /_jogo="\$\(jogo_efetivo "\$_jogo"\)" \|\| return 1/,
    "o hook jogo_efetivo tem de resolver .jad→.jar antes do RetroArch");
  assert.match(lib, /pacote_incompleto/,
    "o hook pacote_incompleto tem de existir para o pacote de 3 peças");
});

test("o documento mede o que foi provado no host e registra o que NÃO foi medido", () => {
  assert.ok(existsSync(DOC), "falta docs/j2me.md");
  const doc = readFileSync(DOC, "utf8");
  for (const marca of [
    "FreeJ2ME",
    "GPL-3.0-or-later",
    ".jar",
    ".jad",
    "MIDlet-Jar-URL",
    "freej2me-lr.jar",
    "jre.tar.gz",
    "240x320",
    "FreeJ2ME.opt",
    "17",
  ]) {
    assert.ok(doc.includes(marca), `docs/j2me.md não cita "${marca}"`);
  }
  assert.match(doc, /NÃO foi medido|não foi medido/i,
    "o doc tem de declarar o que não foi medido");
  assert.match(doc, /76703|76 703/, "o doc tem de registrar a medição do MIDlet no host");
  assert.match(doc, /--release 8|Java 8|Java 17/, "o doc tem de registrar a armadilha do ASM");
  assert.doesNotMatch(doc, /\*\*não foi medido no aparelho\*\*\s*\.?\s*$/m);
});

test("docs/emuladores.md e docs/README.md apontam para o J2ME", () => {
  const emu = readFileSync(path.join(ROOT, "docs/emuladores.md"), "utf8");
  assert.match(emu, /giochi-j2me/, "docs/emuladores.md não cita giochi-j2me");
  assert.match(emu, /docs\/j2me\.md|j2me\.md/, "docs/emuladores.md não aponta docs/j2me.md");
  const idx = readFileSync(path.join(ROOT, "docs/README.md"), "utf8");
  assert.match(idx, /j2me/i, "docs/README.md não indexa docs/j2me.md");
});
