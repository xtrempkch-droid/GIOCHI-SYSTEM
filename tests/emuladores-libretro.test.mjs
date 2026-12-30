// Os wrappers de core libretro: giochi-dc (Flycast GLES3), giochi-scummvm,
// giochi-ps2 (LRPS2/PCSX2) e giochi-3ds (Azahar em renderizador de SOFTWARE).
//
// Eles existem para que Flycast, ScummVM e PS2 tenham, no aparelho, o mesmo
// contrato que o `giochi-ds` dá ao Nintendo DS: `--status`, `--instalar`,
// `--jogos`, `--rodar`, `--log` — e a lógica comum mora em UM lugar
// (`usr/lib/giochi/core-libretro.sh`), porque três cópias divergem na primeira
// correção (§12.49).
//
// A medição que decidiu cada um está em `docs/emuladores.md` e no cabeçalho de
// cada script. O que estes testes prendem:
//
//   - `--rodar <numero>` usa a MESMA ordenação do `--jogos` (§12.94): se
//     divergissem, `--rodar 2` abriria outro jogo sem ninguém perceber;
//   - caminhos com ESPAÇO (`Crazy Taxi 2 (USA).gdi`) chegam inteiros ao
//     `giochi-retro` — a lição do `for in $(...)` do PPSSPP (§12.101);
//   - o PS2 se recusa a abrir sem BIOS, em vez de falhar dentro do core;
//   - o `giochi-dc` não deixa instalar o core do buildbot, que não roda aqui;
//   - nenhum deles usa `stat`/`ps` (applets desligados/sem seleção, §12.90).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync,
  existsSync, readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const BIN = path.join(ROOT, "device/common/rootfs-overlay/usr/bin");
const LIB = path.join(ROOT, "device/common/rootfs-overlay/usr/lib/giochi/core-libretro.sh");
const DC = path.join(BIN, "giochi-dc");
const SCUMMVM = path.join(BIN, "giochi-scummvm");
const PS2 = path.join(BIN, "giochi-ps2");
const TDS = path.join(BIN, "giochi-3ds");

const WRAPPERS = [DC, SCUMMVM, PS2, TDS];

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
 * com ESPAÇO no nome (o layout real do pack do X55).
 */
function bancada({
  comCore = true,
  comBios = true,
  soCoreDc = "flycast_gles_libretro.so",
  jogos = true,
} = {}) {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-emu-"));
  const user = path.join(raiz, "user");
  const ra = path.join(user, "retroarch");
  const estado = path.join(raiz, "estado");
  const sys = path.join(raiz, "sys");
  const bin = path.join(raiz, "bin");
  const registro = path.join(raiz, "retro-args.txt");
  mkdirSync(path.join(ra, "bin"), { recursive: true });
  mkdirSync(path.join(ra, "cores"), { recursive: true });
  mkdirSync(estado, { recursive: true });
  mkdirSync(path.join(sys, "event4/device"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(sys, "event4/device/name"), "Giochi Gamepad\n");

  writeFileSync(path.join(ra, "bin/retroarch"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(ra, "bin/retroarch"), 0o755);

  if (comCore) {
    writeFileSync(path.join(ra, "cores", soCoreDc), elfAarch64());
    writeFileSync(path.join(ra, "cores/scummvm_libretro.so"), elfAarch64());
    writeFileSync(path.join(ra, "cores/pcsx2_libretro.so"), elfAarch64());
    writeFileSync(path.join(ra, "cores/azahar_libretro.so"), elfAarch64());
  }

  const biosDir = path.join(ra, ".config/retroarch/system/pcsx2/bios");
  if (comBios) {
    mkdirSync(biosDir, { recursive: true });
    writeFileSync(path.join(biosDir, "SCPH-70004.bin"), "bios");
  }

  const games = path.join(raiz, "jogos");
  if (jogos) {
    mkdirSync(path.join(games, "Crazy Taxi 2 (USA)"), { recursive: true });
    writeFileSync(path.join(games, "Crazy Taxi 2 (USA)/Crazy Taxi 2 (USA).gdi"), "gdi");
    writeFileSync(path.join(games, "Crazy Taxi 2 (USA)/Crazy Taxi 2 (USA).cue"), "cue");
    writeFileSync(path.join(games, "Crazy Taxi 2 (USA)/track 1.bin"), "bin");
    mkdirSync(path.join(games, "bass"), { recursive: true });
    writeFileSync(path.join(games, "bass/sky.dsk"), "dsk");
    writeFileSync(path.join(games, "tekken.iso"), "iso");
    writeFileSync(path.join(games, "3DShell.3dsx"), "3dsx");
  }

  // `giochi-retro` falso: registra argv e sai 0.
  const retro = path.join(bin, "giochi-retro");
  writeFileSync(
    retro,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${registro}"\nexit 0\n`,
  );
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
    rodar: (script, args = []) =>
      spawnSync("sh", [script, ...args], { encoding: "utf8", env, timeout: 30000 }),
    limpar: () => rmSync(raiz, { recursive: true, force: true }),
  };
}

test("os wrappers existem, são executáveis, usam sentinelas e o --help é curto", () => {
  const lib = readFileSync(LIB, "utf8");
  assert.match(lib, /^#!\/bin\/sh$/m, "a biblioteca tem de rodar no busybox ash");
  for (const script of WRAPPERS) {
    const nome = path.basename(script);
    const t = readFileSync(script, "utf8");
    assert.match(t, /^#!\/bin\/sh$/m, `${nome}: tem de rodar no busybox ash`);
    assert.match(t, /^# giochi-system:help:begin$/m, `${nome}: falta a sentinela begin`);
    assert.match(t, /^# giochi-system:help:end$/m, `${nome}: falta a sentinela end`);
    // `stat` está desligado nesta imagem e `ps` sem argumento só vê a TTY
    // (§12.90, §12.46). O wrapper não pode depender de nenhum dos dois.
    assert.doesNotMatch(t, /\bstat\b/, `${nome}: 'stat' não existe nesta imagem`);
    assert.doesNotMatch(t, /\bps\b/, `${nome}: 'ps' tem seleção implícita; use /proc`);
    const r = spawnSync("sh", [script, "--help"], { encoding: "utf8" });
    assert.equal(r.status, 0, `${nome} --help saiu ${r.status}: ${r.stderr}`);
    assert.ok(r.stdout.length < 1200, `${nome}: --help com ${r.stdout.length} chars`);
    assert.doesNotMatch(r.stdout, /^## /m, `${nome}: --help imprime título de seção`);
  }
});

test("--status mostra core, runtime, controle e o que cada sistema exige", () => {
  const b = bancada();
  try {
    const dc = b.rodar(DC, ["--status"]);
    assert.equal(dc.status, 0, dc.stderr);
    assert.match(dc.stdout, /core: .*flycast_gles_libretro\.so/);
    assert.match(dc.stdout, /runtime: .*bin\/retroarch/);
    assert.match(dc.stdout, /controle: Giochi Gamepad presente/);
    assert.match(dc.stdout, /BIOS: ausente|info BIOS: ausente/);

    const sc = b.rodar(SCUMMVM, ["--status"]);
    assert.equal(sc.status, 0, sc.stderr);
    assert.match(sc.stdout, /core: .*scummvm_libretro\.so/);
    assert.match(sc.stdout, /~150 MB/);

    const ps = b.rodar(PS2, ["--status"]);
    assert.equal(ps.status, 0, ps.stderr);
    assert.match(ps.stdout, /core: .*pcsx2_libretro\.so/);
    assert.match(ps.stdout, /BIOS de PS2: presente/);
    assert.match(ps.stdout, /RetroArch r5/);

    const td = b.rodar(TDS, ["--status"]);
    assert.equal(td.status, 0, td.stderr);
    assert.match(td.stdout, /core: .*azahar_libretro\.so/);
    assert.match(td.stdout, /renderizador de SOFTWARE/);
    assert.match(td.stdout, /GLES 3\.2/);
    assert.match(td.stdout, /NÃO foi medido|renderizador de SOFTWARE/);
  } finally {
    b.limpar();
  }
});

test("--status do PS2 nomeia a BIOS AUSENTE e a consequência", () => {
  const b = bancada({ comBios: false });
  try {
    const r = b.rodar(PS2, ["--status"]);
    assert.match(r.stderr, /BIOS de PS2: AUSENTE/);
    assert.match(r.stderr, /Could not find any valid PS2 BIOS File/);
    assert.match(r.stderr, /dump legal/);
  } finally {
    b.limpar();
  }
});

test("--status do giochi-dc avisa que o flycast do buildbot não roda aqui", () => {
  const b = bancada({ comCore: false });
  try {
    // Só o core do buildbot no lugar: o status não pode parecer "tem core".
    writeFileSync(path.join(b.ra, "cores/flycast_libretro.so"), elfAarch64());
    const r = b.rodar(DC, ["--status"]);
    assert.match(r.stderr, /core: ausente/);
    assert.match(r.stderr, /flycast_libretro\.so do buildbot/);
    assert.match(r.stderr, /NÃO roda nesta imagem/);
    assert.match(r.stderr, /GL de desktop \+ libgomp/);
  } finally {
    b.limpar();
  }
});

test("--rodar <numero> usa a MESMA ordenação do --jogos, e o caminho com ESPAÇO chega inteiro", () => {
  const b = bancada();
  try {
    const lista = b.rodar(DC, ["--jogos"]);
    assert.equal(lista.status, 0, lista.stderr);
    const linhas = lista.stdout.split("\n").filter((l) => /^\s+\d+\s/.test(l));
    // Crazy Taxi 2 tem .cue e .gdi; o `sort -u` põe o .cue antes do .gdi.
    assert.equal(linhas.length, 2, `esperava 2 entradas do Dreamcast:\n${lista.stdout}`);
    assert.match(linhas[0], /Crazy Taxi 2 \(USA\)\.cue/);
    assert.match(linhas[1], /Crazy Taxi 2 \(USA\)\.gdi/);

    const r = b.rodar(DC, ["--rodar", "2"]);
    assert.equal(r.status, 0, r.stderr);
    const args = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(args[0], "--rodar");
    assert.match(args[1], /flycast_gles_libretro\.so$/);
    // Um caminho só, com o espaço preservado: `for in $(...)` partiria em 3.
    assert.equal(args[2], path.join(b.games, "Crazy Taxi 2 (USA)/Crazy Taxi 2 (USA).gdi"));
    assert.equal(args.length, 3, "o caminho virou mais de um argumento: " + args.join(" | "));
  } finally {
    b.limpar();
  }
});

test("--rodar aceita o caminho direto e recusa numero inexistente", () => {
  const b = bancada();
  try {
    const iso = path.join(b.games, "tekken.iso");
    assert.equal(b.rodar(PS2, ["--rodar", iso]).status, 0);
    assert.match(readFileSync(b.registro, "utf8"), /pcsx2_libretro\.so/);

    const r = b.rodar(PS2, ["--rodar", "99"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /não há jogo número '99'/);
  } finally {
    b.limpar();
  }
});

test("--jogos do ScummVM acha a pasta com dados (bass/sky.dsk) e o PS2 acha o .iso", () => {
  const b = bancada();
  try {
    const sc = b.rodar(SCUMMVM, ["--jogos"]);
    assert.equal(sc.status, 0, sc.stderr);
    assert.match(sc.stdout, /bass\/  \(pasta\)/);
    const num = sc.stdout.match(/^\s+(\d+)\s+.*bass\/  \(pasta\)$/m)?.[1];
    assert.ok(num, `o bass não foi numerado:\n${sc.stdout}`);

    const r = b.rodar(SCUMMVM, ["--rodar", num]);
    assert.equal(r.status, 0, r.stderr);
    const args = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(args[2], path.join(b.games, "bass"));

    const ps = b.rodar(PS2, ["--jogos"]);
    assert.equal(ps.status, 0, ps.stderr);
    assert.match(ps.stdout, /tekken\.iso/);
    // O .bin do Crazy Taxi (Dreamcast) não pode ser listado como jogo de PS2.
    assert.doesNotMatch(ps.stdout, /\.bin/);
  } finally {
    b.limpar();
  }
});

test("--rodar sem core diz o que instalar em vez de chamar o RetroArch", () => {
  const b = bancada({ comCore: false });
  try {
    const r = b.rodar(SCUMMVM, ["--rodar", path.join(b.games, "bass")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sem o core scummvm_libretro\.so — rode: giochi-scummvm --instalar/);
    assert.ok(!existsSync(b.registro), "chamou o giochi-retro sem core");
  } finally {
    b.limpar();
  }
});

test("o PS2 RECUSA abrir jogo sem BIOS — a mensagem aponta a pasta", () => {
  const b = bancada({ comBios: false });
  try {
    const r = b.rodar(PS2, ["--rodar", path.join(b.games, "tekken.iso")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sem BIOS de PS2 em .*system\/pcsx2\/bios/);
    assert.match(r.stderr, /não abre nenhum jogo sem ela/);
    assert.ok(!existsSync(b.registro), "chamou o giochi-retro sem BIOS");
  } finally {
    b.limpar();
  }
});

test("--instalar do giochi-dc sem argumento aponta o pacote GLES3 e não baixa o buildbot", () => {
  const b = bancada({ comCore: false });
  try {
    const r = b.rodar(DC, ["--instalar"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /não vem do buildbot/);
    assert.match(r.stderr, /flycast-gles-aarch64-r2\.tar\.gz/);
    assert.match(r.stderr, /giochi-dc --instalar <arquivo\.tar\.gz>/);
    assert.ok(!existsSync(path.join(b.ra, "cores/flycast_gles_libretro.so")));
  } finally {
    b.limpar();
  }
});

test("--instalar do giochi-scummvm baixa do buildbot aarch64, extrai e confere o ELF", () => {
  const b = bancada({ comCore: false });
  try {
    // Zip de mentira e um `wget` que serve o zip no `-O`: prova o caminho e a URL.
    const zipdir = path.join(b.raiz, "zipfix");
    mkdirSync(zipdir, { recursive: true });
    writeFileSync(path.join(zipdir, "scummvm_libretro.so"), elfAarch64());
    const zip = path.join(b.raiz, "scummvm_libretro.so.zip");
    const z = spawnSync("zip", ["-q", zip, "scummvm_libretro.so"], { cwd: zipdir, encoding: "utf8" });
    assert.equal(z.status, 0, z.stderr);

    const wget = path.join(b.bin, "wget");
    writeFileSync(
      wget,
      `#!/bin/sh
# consome as opções; o destino vem depois de -O e a URL é o último arg
while [ "$#" -gt 1 ]; do
    case "$1" in
        -O) _out="$2"; shift 2 ;;
        *) shift ;;
    esac
done
printf '%s\\n' "$1" > "${b.raiz}/wget-url.txt"
cp "${zip}" "$_out"
exit 0
`,
    );
    chmodSync(wget, 0o755);

    const r = b.rodar(SCUMMVM, ["--instalar"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /core instalado: .*scummvm_libretro\.so/);
    assert.match(readFileSync(path.join(b.raiz, "wget-url.txt"), "utf8"),
      /buildbot\.libretro\.com\/nightly\/linux\/aarch64\/latest\/scummvm_libretro\.so\.zip/);
    assert.ok(existsSync(path.join(b.ra, "cores/scummvm_libretro.so")));
  } finally {
    b.limpar();
  }
});

test("--instalar do giochi-dc extrai o pacote GLES3 local e confere o sha256", () => {
  const b = bancada({ comCore: false });
  try {
    const pkg = path.join(b.raiz, "pkg");
    mkdirSync(path.join(pkg, "retroarch/cores"), { recursive: true });
    writeFileSync(path.join(pkg, "retroarch/cores/flycast_gles_libretro.so"), elfAarch64());
    const tgz = path.join(b.raiz, "flycast-gles-aarch64-r2.tar.gz");
    const t = spawnSync("tar", ["czf", tgz, "-C", pkg, "retroarch"], { encoding: "utf8" });
    assert.equal(t.status, 0, t.stderr);
    const sha = createHash("sha256").update(readFileSync(tgz)).digest("hex");
    writeFileSync(`${tgz}.sha256`, `${sha}  flycast-gles-aarch64-r2.tar.gz\n`);

    const r = b.rodar(DC, ["--instalar", tgz]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /sha256 confere/);
    assert.match(r.stdout, /core instalado/);
    assert.ok(existsSync(path.join(b.ra, "cores/flycast_gles_libretro.so")));
    assert.match(r.stdout, /gdi/);

    // hash trocado: recusa antes de extrair
    const b2 = bancada({ comCore: false });
    try {
      writeFileSync(`${tgz}.sha256`, `${"0".repeat(64)}  flycast-gles-aarch64-r2.tar.gz\n`);
      const rErr = b2.rodar(DC, ["--instalar", tgz]);
      assert.equal(rErr.status, 1);
      assert.match(rErr.stderr, /sha256 NÃO confere/);
      assert.ok(!existsSync(path.join(b2.ra, "cores/flycast_gles_libretro.so")));
    } finally {
      b2.limpar();
    }
  } finally {
    b.limpar();
  }
});

test("--status do giochi-3ds avisa que o citra do buildbot não roda aqui", () => {
  const b = bancada({ comCore: false });
  try {
    writeFileSync(path.join(b.ra, "cores/citra_libretro.so"), elfAarch64());
    const r = b.rodar(TDS, ["--status"]);
    assert.match(r.stderr, /core: ausente/);
    assert.match(r.stderr, /citra_libretro\.so do buildbot/);
    assert.match(r.stderr, /NÃO roda nesta imagem/);
    assert.match(r.stderr, /OpenGL de desktop 4\.3/);
  } finally {
    b.limpar();
  }
});

test("--jogos e --rodar do giochi-3ds acham o .3dsx e preservam o caminho inteiro", () => {
  const b = bancada();
  try {
    const lista = b.rodar(TDS, ["--jogos"]);
    assert.equal(lista.status, 0, lista.stderr);
    assert.match(lista.stdout, /3DShell\.3dsx/);
    const num = lista.stdout.match(/^\s+(\d+)\s+.*3DShell\.3dsx\s+\(/m)?.[1];
    assert.ok(num, `o 3dsx não foi numerado:\n${lista.stdout}`);

    const r = b.rodar(TDS, ["--rodar", num]);
    assert.equal(r.status, 0, r.stderr);
    const args = readFileSync(b.registro, "utf8").trim().split("\n");
    assert.equal(args[0], "--rodar");
    assert.match(args[1], /azahar_libretro\.so$/);
    assert.equal(args[2], path.join(b.games, "3DShell.3dsx"));
    assert.equal(args.length, 3, "o caminho virou mais de um argumento: " + args.join(" | "));
  } finally {
    b.limpar();
  }
});

test("--rodar do giochi-3ds sem core diz o que instalar em vez de chamar o RetroArch", () => {
  const b = bancada({ comCore: false });
  try {
    const r = b.rodar(TDS, ["--rodar", path.join(b.games, "3DShell.3dsx")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sem o core azahar_libretro\.so — rode: giochi-3ds --instalar/);
    assert.ok(!existsSync(b.registro), "chamou o giochi-retro sem core");
  } finally {
    b.limpar();
  }
});

test("--instalar do giochi-3ds sem argumento aponta o pacote do Azahar e não baixa do buildbot", () => {
  const b = bancada({ comCore: false });
  try {
    const r = b.rodar(TDS, ["--instalar"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /não vem do buildbot/);
    assert.match(r.stderr, /azahar-aarch64-r2\.tar\.gz/);
    assert.ok(!existsSync(path.join(b.ra, "cores/azahar_libretro.so")));
  } finally {
    b.limpar();
  }
});

test("--instalar com pacote explícito SUBSTITUI o core existente (atualização r1 → r2)", () => {
  // Medido em 30/12/2026 instalando o azahar r2 no R35S: o core r1 já estava
  // como ELF64 aarch64, o `instalar()` respondia "core já instalado" e pulava a
  // extração do arquivo que o usuário passou — a atualização de pacote era
  // silenciosamente ignorada. Com argumento explícito, o arquivo é a intenção.
  const b = bancada({ comCore: true });
  try {
    const core = path.join(b.ra, "cores/azahar_libretro.so");
    writeFileSync(core, elfAarch64());

    const novo = elfAarch64();
    novo[60] = 0x99;
    const pkg = path.join(b.raiz, "pkg-r2");
    mkdirSync(path.join(pkg, "retroarch/cores"), { recursive: true });
    writeFileSync(path.join(pkg, "retroarch/cores/azahar_libretro.so"), novo);
    const tgz = path.join(b.raiz, "azahar-aarch64-r2.tar.gz");
    const t = spawnSync("tar", ["czf", tgz, "-C", pkg, "retroarch"], { encoding: "utf8" });
    assert.equal(t.status, 0, t.stderr);
    const sha = createHash("sha256").update(readFileSync(tgz)).digest("hex");
    writeFileSync(`${tgz}.sha256`, `${sha}  azahar-aarch64-r2.tar.gz\n`);

    const r = b.rodar(TDS, ["--instalar", tgz]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.doesNotMatch(r.stdout, /core já instalado/, "com pacote explícito não pode pular a extração");
    assert.match(r.stdout, /core instalado/);
    assert.equal(readFileSync(core)[60], 0x99, "o core instalado tem de ser o do pacote novo");
  } finally {
    b.limpar();
  }
});

test("--instalar sem argumento com core presente continua rápido: 'core já instalado'", () => {
  const b = bancada({ comCore: true });
  try {
    const r = b.rodar(TDS, ["--instalar"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /core já instalado/);
  } finally {
    b.limpar();
  }
});
