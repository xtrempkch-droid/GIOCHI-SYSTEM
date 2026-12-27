// Compatibilidade X11/Wayland: o fragmento opt-in, o `giochi-compat` e os
// ajudantes em C (`giochi-elf-needs`, `giochi-compat-filho`).
//
// ## Por que este teste existe
//
// Jogos arm64 publicados fora da loja (Godot 3, itch.io, builds X11/GLX) falam
// X11 ou Wayland; a imagem só tem KMSDRM. O caminho para rodá-los é o
// `config/compat.fragment` (cage + Xwayland + Mesa GLX + libs X11), opt-in por
// `GIOCHI_WITH_COMPAT=1`, e o wrapper `giochi-compat`, que decide pelo ELF do
// jogo se ele vai para o cage ou direto no KMSDRM.
//
// As três coisas que este teste impede de voltar:
//
//   1. `BR2_PACKAGE_XORG7` / `CAGE` / `MESA3D_OPENGL_GLX` no `common.fragment`
//      ou num defconfig — quebra o QEMU em silêncio (§12.1);
//   2. o `giochi-compat` rodando todo jogo direto no KMSDRM (um jogo X11 morre
//      em "cannot open display" sem explicar nada);
//   3. o `giochi-elf-needs` respondendo errado (o ELF64 é lido à mão: e_phoff,
//      DT_NEEDED, DT_STRTAB em vaddr).

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const COMPAT_SH = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-compat");
const COMPAT_FRAG = path.join(ROOT, "config/compat.fragment");
const GODOT_FRAG = path.join(ROOT, "config/godot.fragment");
const COMMON_FRAG = path.join(ROOT, "config/common.fragment");
const BUILD = readFileSync(path.join(ROOT, "scripts/build-device.sh"), "utf8");
const POST_BUILD = readFileSync(path.join(ROOT, "scripts/post-build.sh"), "utf8");
const SELFTEST = readFileSync(
  path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-selftest"),
  "utf8",
);
const ELF_SRC = path.join(ROOT, "device/common/compat/giochi-elf-needs.c");
const FILHO_SRC = path.join(ROOT, "device/common/compat/giochi-compat-filho.c");
const CAGE_PATCH = path.join(
  ROOT,
  "buildroot-external/patches/cage/0001-respeitar-orientacao-do-painel.patch",
);

const ler = (p) => readFileSync(p, "utf8");

function temGcc() {
  const r = spawnSync("gcc", ["--version"], { stdio: "ignore" });
  return r.status === 0;
}

function compila(src, saida) {
  execFileSync("gcc", ["-O2", "-Wall", "-Wextra", "-o", saida, src], { stdio: "pipe" });
  return saida;
}

function executavel(p, corpo) {
  writeFileSync(p, corpo);
  execFileSync("chmod", ["+x", p]);
  return p;
}

function cenario() {
  const raiz = mkdtempSync(path.join(tmpdir(), "giochi-compat-"));
  const proc = path.join(raiz, "proc");
  const rt = path.join(raiz, "runtime");
  mkdirSync(proc);
  const bin = path.join(raiz, "bin");
  mkdirSync(bin);

  const jogo = executavel(
    path.join(bin, "jogo"),
    '#!/bin/sh\necho "JOGO $*"\n',
  );
  const filho = executavel(
    path.join(bin, "filho"),
    '#!/bin/sh\necho "FILHO $*"\n',
  );
  const cage = executavel(
    path.join(bin, "cage"),
    [
      "#!/bin/sh",
      'echo "CAGE $*"',
      'echo "XDG=$XDG_RUNTIME_DIR"',
      'echo "DISPLAY=${DISPLAY:-vazio}"',
      'echo "SDL=${SDL_VIDEODRIVER:-vazio}"',
      "",
    ].join("\n"),
  );
  const elf = (nome, libs) =>
    executavel(
      path.join(bin, `elf-${nome}`),
      `#!/bin/sh\nprintf '%s\\n' ${libs.map((l) => `'${l}'`).join(" ")}\n`,
    );

  return {
    raiz,
    proc,
    rt,
    bin,
    jogo,
    filho,
    cage,
    elf,
    limpar: () => rmSync(raiz, { recursive: true, force: true }),
  };
}

function rodaCompat(c, { args = [c.jogo], env = {}, cage = c.cage, filho = c.filho } = {}) {
  const ambiente = {
    ...process.env,
    GIOCHI_ELF_NEEDS: env.GIOCHI_ELF_NEEDS || c.elf("none", ["libc.so.6"]),
    GIOCHI_CAGE_BIN: cage,
    GIOCHI_COMPAT_FILHO: filho,
    GIOCHI_PROC_DIR: c.proc,
    GIOCHI_DRM_CARD: "/dev/null",
    GIOCHI_WAYLAND_RUNTIME_DIR: c.rt,
    ...env,
  };
  // `SDL_VIDEODRIVER` faz parte do ambiente real do launcher; aqui simula o
  // que o `giochi-init` exporta, para o teste pegar se o wrapper deixar a
  // variável vazar para o jogo dentro do cage.
  ambiente.SDL_VIDEODRIVER ||= "kmsdrm";
  return spawnSync("sh", [COMPAT_SH, ...args], {
    encoding: "utf8",
    env: ambiente,
    timeout: 15000,
  });
}

// ── fragmento e build ───────────────────────────────────────────────────────

test("o fragmento do compat existe e traz Xwayland, GLX e as libs X11", () => {
  assert.ok(existsSync(COMPAT_FRAG), "config/compat.fragment não existe");
  const texto = ler(COMPAT_FRAG);
  const simbolos = [...texto.matchAll(/^(BR2_[A-Z0-9_]+)=y$/gm)].map((m) => m[1]);
  for (const obrigatorio of [
    "BR2_PACKAGE_XORG7",
    "BR2_PACKAGE_WLROOTS_XWAYLAND",
    "BR2_PACKAGE_XWAYLAND",
    "BR2_PACKAGE_MESA3D_OPENGL_GLX",
    "BR2_PACKAGE_LIBEPOXY",
    "BR2_PACKAGE_XLIB_LIBX11",
    "BR2_PACKAGE_XLIB_LIBXEXT",
    "BR2_PACKAGE_XLIB_LIBXCURSOR",
    "BR2_PACKAGE_XLIB_LIBXINERAMA",
    "BR2_PACKAGE_XLIB_LIBXRANDR",
    "BR2_PACKAGE_XLIB_LIBXRENDER",
    "BR2_PACKAGE_XLIB_LIBXI",
    "BR2_PACKAGE_XLIB_LIBXXF86VM",
    "BR2_PACKAGE_XLIB_LIBXCOMPOSITE",
    "BR2_PACKAGE_XLIB_LIBXDAMAGE",
    "BR2_PACKAGE_XLIB_LIBXFIXES",
    "BR2_PACKAGE_LIBXCB",
    "BR2_PACKAGE_XCB_UTIL_WM",
    "BR2_PACKAGE_XLIB_LIBXSHMFENCE",
    "BR2_PACKAGE_XORGPROTO",
  ]) {
    assert.ok(simbolos.includes(obrigatorio), `compat.fragment sem ${obrigatorio}=y`);
  }
});

test("o X11/Wayland NÃO entra no common.fragment nem nos defconfigs", () => {
  const comum = ler(COMMON_FRAG);
  for (const proibido of [
    "BR2_PACKAGE_XORG7",
    "BR2_PACKAGE_XWAYLAND",
    "BR2_PACKAGE_CAGE",
    "BR2_PACKAGE_MESA3D_OPENGL_GLX",
  ]) {
    assert.ok(!comum.includes(proibido), `${proibido} não pode estar no common.fragment`);
  }
  // O gate já existe para X11/Wayland em graphics-stack.test.mjs; aqui a
  // âncora é o fragmento NOVO (GLX e Xwayland).
  for (const arquivo of ["powkiddy x55", "powkiddy x35h", "r35s", "qemu-aarch64"]) {
    const p = path.join(ROOT, "device", arquivo, "defconfig");
    if (!existsSync(p)) continue;
    const d = ler(p);
    assert.ok(!/^BR2_PACKAGE_XWAYLAND=y$/m.test(d), `${arquivo}: XWAYLAND no defconfig`);
    assert.ok(!/^BR2_PACKAGE_MESA3D_OPENGL_GLX=y$/m.test(d), `${arquivo}: GLX no defconfig`);
  }
});

test("GIOCHI_WITH_COMPAT liga o godot.fragment e recusa build retomado", () => {
  assert.match(BUILD, /GIOCHI_WITH_COMPAT/, "build-device.sh não conhece GIOCHI_WITH_COMPAT");
  assert.match(BUILD, /compat\.fragment/, "build-device.sh não entrega o compat.fragment");

  const i = BUILD.indexOf('WITH_COMPAT="${GIOCHI_WITH_COMPAT');
  assert.ok(i > 0, "o parsing de GIOCHI_WITH_COMPAT sumiu");
  const bloco = BUILD.slice(i, i + 2200);
  // O compat depende do cage/eudev/Wayland: o build liga WITH_GODOT sozinho.
  assert.match(bloco, /if \(\(WITH_COMPAT\)\); then\s*\n\s*WITH_GODOT=1/,
    "GIOCHI_WITH_COMPAT tem de forçar WITH_GODOT=1 (cage + eudev + Wayland)");
  assert.match(bloco, /GIOCHI_COMPAT=1 troca mdev por eudev[\s\S]*?KEEP_WORK|KEEP_WORK[\s\S]*?GIOCHI_WITH_COMPAT/);
  assert.match(bloco, /GIOCHI_WITH_COMPAT=1 troca mdev por eudev/,
    "a recusa por KEEP_WORK tem de nomear GIOCHI_WITH_COMPAT");
  assert.match(bloco, /exit 2/, "não sai com código explícito na recusa");
});

test("build-device.sh recusa GIOCHI_WITH_COMPAT com KEEP_WORK, rodando de verdade", () => {
  // Troca mdev por eudev no meio de um target/ já construído é o §12.27.
  // A recusa tem de nomear a flag que a pessoa ligou.
  const r = spawnSync("bash", [path.join(ROOT, "scripts/build-device.sh"), "powkiddy-x55"], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIOCHI_WITH_COMPAT: "1",
      GIOCHI_SYSTEM_KEEP_WORK: "1",
      GIOCHI_SYSTEM_WORK_DIR: path.join(tmpdir(), "giochi-compat-work-nao-usado"),
      GIOCHI_SYSTEM_OUT_DIR: path.join(tmpdir(), "giochi-compat-out-nao-usado"),
    },
    timeout: 30000,
  });
  assert.equal(r.status, 2, `esperava recusa (2), veio ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /GIOCHI_WITH_COMPAT=1 troca mdev por eudev/);
  assert.match(r.stderr, /GIOCHI_SYSTEM_KEEP_WORK=1/);
});

test("o compat.fragment chega ao prepare-config E ao assert-config", () => {
  // A invariante do portmaster-runtime: todo *_FRAGMENT_ARGS que vai para o
  // prepare-config tem de ir para o assert-config — senão um símbolo com typo é
  // descartado em silêncio e o build fica verde (§12.59/1).
  const prep = BUILD.slice(
    BUILD.indexOf('node "$ROOT/scripts/prepare-config.mjs"'),
    BUILD.indexOf("make -C", BUILD.indexOf('node "$ROOT/scripts/prepare-config.mjs"')),
  );
  assert.ok(prep.includes("COMPAT_FRAGMENT_ARGS"), "prepare-config não recebe o compat.fragment");
  const assertBloco = BUILD.slice(
    BUILD.indexOf("ASSERT_FRAGMENTS=("),
    BUILD.indexOf("ERRO: símbolos pedidos"),
  );
  assert.ok(assertBloco.includes("COMPAT_FRAGMENT_ARGS"), "assert-config não verifica o compat.fragment");
});

test("o post-build compila os dois ajudantes do compat e falha alto", () => {
  assert.match(POST_BUILD, /giochi-elf-needs\.c/);
  assert.match(POST_BUILD, /giochi-compat-filho\.c/);
  assert.match(POST_BUILD, /giochi-elf-needs/, "não instala giochi-elf-needs");
  assert.match(POST_BUILD, /giochi-compat-filho/, "não instala giochi-compat-filho");
  const bloco = POST_BUILD.slice(POST_BUILD.indexOf("COMPAT_DIR="), POST_BUILD.indexOf("giochi-opengl: suporte"));
  assert.ok(bloco.length > 0, "bloco do compat sumiu do post-build");
  assert.match(bloco, /exit 1/, "compilação falha tem de derrubar o build");
});

test("o wrapper giochi-compat existe, é executável e tem sentinelas de ajuda", () => {
  assert.ok(existsSync(COMPAT_SH), "giochi-compat não existe");
  assert.ok(statSync(COMPAT_SH).mode & 0o111, "giochi-compat não é executável");
  const texto = ler(COMPAT_SH);
  assert.ok(texto.includes("# giochi-system:help:begin"));
  assert.ok(texto.includes("# giochi-system:help:end"));
  const ajuda = execFileSync("sh", [COMPAT_SH, "--help"], { encoding: "utf8" });
  assert.match(ajuda, /--check/);
  assert.match(ajuda, /--forcar-visual/);
  assert.match(ajuda, /--forcar-kmsdrm/);
});

// ── decisão do wrapper ──────────────────────────────────────────────────────

test("jogo X11/GLX (como o satryn) vai para o cage com o caminho absoluto", () => {
  const c = cenario();
  try {
    const elf = c.elf("x11", ["libXcursor.so.1", "libX11.so.6", "libGL.so.1", "libc.so.6"]);
    const r = rodaCompat(c, { args: [c.jogo, "--fullscreen"], env: { GIOCHI_ELF_NEEDS: elf } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`CAGE -- ${c.filho} ${c.jogo} --fullscreen`));
    assert.match(r.stdout, new RegExp(`XDG=${c.rt}`));
    assert.match(r.stdout, /DISPLAY=vazio/, "DISPLAY herdado não pode vazar para o cage");
  } finally {
    c.limpar();
  }
});

test("jogo Wayland (libwayland-client) também vai para o cage", () => {
  const c = cenario();
  try {
    const elf = c.elf("wayland", ["libwayland-client.so.0", "libc.so.6"]);
    const r = rodaCompat(c, { env: { GIOCHI_ELF_NEEDS: elf } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /CAGE -- /);
  } finally {
    c.limpar();
  }
});

test("jogo com libSDL2 do aparelho roda direto (o SDL2 só tem KMSDRM)", () => {
  const c = cenario();
  try {
    const elf = c.elf("sdl", ["libSDL2-2.0.so.0", "libc.so.6"]);
    const r = rodaCompat(c, { args: [c.jogo, "oi"], env: { GIOCHI_ELF_NEEDS: elf } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /JOGO oi/);
    assert.doesNotMatch(r.stdout, /CAGE/);
  } finally {
    c.limpar();
  }
});

test("binário nativo (sem X11/Wayland) roda direto", () => {
  const c = cenario();
  try {
    const elf = c.elf("static", ["libc.so.6", "libm.so.6"]);
    const r = rodaCompat(c, { env: { GIOCHI_ELF_NEEDS: elf } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /JOGO/);
    assert.doesNotMatch(r.stdout, /CAGE/);
  } finally {
    c.limpar();
  }
});

test("--forcar-visual, --forcar-kmsdrm e GIOCHI_COMPAT_MODO mudam a decisão", () => {
  const c = cenario();
  try {
    const nativo = c.elf("nat", ["libc.so.6"]);
    const r1 = rodaCompat(c, { args: ["--forcar-visual", c.jogo], env: { GIOCHI_ELF_NEEDS: nativo } });
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /CAGE -- /);

    const x11 = c.elf("x11", ["libX11.so.6"]);
    const r2 = rodaCompat(c, { args: ["--forcar-kmsdrm", c.jogo, "arg"], env: { GIOCHI_ELF_NEEDS: x11 } });
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /JOGO arg/);
    assert.doesNotMatch(r2.stdout, /CAGE/);

    const r3 = rodaCompat(c, { env: { GIOCHI_ELF_NEEDS: nativo, GIOCHI_COMPAT_MODO: "visual" } });
    assert.equal(r3.status, 0, r3.stderr);
    assert.match(r3.stdout, /CAGE -- /);
  } finally {
    c.limpar();
  }
});

test("sem cage, o jogo X11 sai 2 com a causa e a correção escritas", () => {
  const c = cenario();
  try {
    const x11 = c.elf("x11", ["libX11.so.6"]);
    const r = rodaCompat(c, { env: { GIOCHI_ELF_NEEDS: x11 }, cage: path.join(c.raiz, "nao-existe") });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /GIOCHI_WITH_COMPAT=1/);
    assert.match(r.stderr, /cage/);
  } finally {
    c.limpar();
  }
});

test("jogo ausente sai 3 e DRM ocupado sai 4 antes de subir o cage", () => {
  const c = cenario();
  try {
    const semJogo = rodaCompat(c, { args: [path.join(c.raiz, "nao-existe")] });
    assert.equal(semJogo.status, 3);

    // Um "processo" falso com um fd apontando para o card0.
    const pid = path.join(c.proc, "4321");
    mkdirSync(path.join(pid, "fd"), { recursive: true });
    writeFileSync(path.join(pid, "comm"), "launcher\n");
    execFileSync("ln", ["-s", "/dev/dri/card0", path.join(pid, "fd", "7")]);
    const x11 = c.elf("x11", ["libX11.so.6"]);
    const r = rodaCompat(c, {
      env: { GIOCHI_ELF_NEEDS: x11, GIOCHI_DRM_CARD: "/dev/dri/card0" },
    });
    assert.equal(r.status, 4, r.stdout + r.stderr);
    assert.match(r.stderr, /4321:launcher/);
    assert.doesNotMatch(r.stdout, /CAGE/);
  } finally {
    c.limpar();
  }
});

test("--check diagnostica cage, Xwayland, GLX, rotação e DRM", () => {
  const c = cenario();
  try {
    const libs = path.join(c.raiz, "usr-lib");
    mkdirSync(libs);
    writeFileSync(path.join(libs, "libX11.so.6"), "");
    writeFileSync(path.join(libs, "libGL.so.1"), "");
    writeFileSync(path.join(libs, "libwayland-client.so.0"), "");
    const x11 = c.elf("x11", ["libX11.so.6"]);
    const ok = spawnSync("sh", [COMPAT_SH, "--check", c.jogo], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIOCHI_ELF_NEEDS: x11,
        GIOCHI_CAGE_BIN: c.cage,
        GIOCHI_PROC_DIR: c.proc,
        GIOCHI_DRM_CARD: "/dev/null",
        GIOCHI_LIB_DIRS: libs,
        GIOCHI_WAYLAND_RUNTIME_DIR: c.rt,
      },
    });
    assert.equal(ok.status, 0);
    for (const esperado of [/cage:/, /Xwayland:.*presente/, /GLX:.*presente/, /rotacao:/, /DRM master:.*livre/]) {
      assert.match(ok.stdout, esperado, `--check não reporta ${esperado}`);
    }

    const semCage = spawnSync("sh", [COMPAT_SH, "--check"], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIOCHI_CAGE_BIN: path.join(c.raiz, "sem-cage"),
        GIOCHI_PROC_DIR: c.proc,
        GIOCHI_DRM_CARD: "/dev/null",
        GIOCHI_LIB_DIRS: path.join(c.raiz, "vazio"),
      },
    });
    assert.equal(semCage.status, 0);
    assert.match(semCage.stdout, /cage:.*AUSENTE/);
    assert.match(semCage.stdout, /GIOCHI_WITH_COMPAT=1/);
  } finally {
    c.limpar();
  }
});

// ── giochi-elf-needs (ELF64 lido à mão) ────────────────────────────────────

/** Monta um ELF64 little-endian mínimo com DT_NEEDED (e PT_DYNAMIC opcional). */
function montarElf({ needed = [], comDinamico = true } = {}) {
  const strtab = Buffer.from("\0" + needed.map((n) => n + "\0").join(""), "latin1");
  const phnum = comDinamico ? 2 : 1;
  const offDyn = 64 + 56 * phnum;
  const entradas = comDinamico ? needed.length + 3 : 0; // NEEDED + STRTAB + STRSZ + NULL
  const offStr = offDyn + entradas * 16;
  const total = offStr + strtab.length;

  const buf = Buffer.alloc(total);
  // ELF header
  buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46;
  buf[4] = 2; // ELFCLASS64
  buf[5] = 1; // ELFDATA2LSB
  buf[6] = 1; // EV_CURRENT
  buf.writeUInt16LE(3, 16); // ET_DYN
  buf.writeUInt16LE(183, 18); // EM_AARCH64
  buf.writeUInt32LE(1, 20);
  buf.writeBigUInt64LE(64n, 32); // e_phoff
  buf.writeUInt16LE(64, 52); // e_ehsize
  buf.writeUInt16LE(56, 54); // e_phentsize
  buf.writeUInt16LE(phnum, 56); // e_phnum

  const escrevePhdr = (idx, tipo, flags, offset, tamanho) => {
    const p = 64 + 56 * idx;
    buf.writeUInt32LE(tipo, p);
    buf.writeUInt32LE(flags, p + 4);
    buf.writeBigUInt64LE(BigInt(offset), p + 8);
    buf.writeBigUInt64LE(BigInt(offset), p + 16);
    buf.writeBigUInt64LE(BigInt(offset), p + 24);
    buf.writeBigUInt64LE(BigInt(tamanho), p + 32);
    buf.writeBigUInt64LE(BigInt(tamanho), p + 40);
    buf.writeBigUInt64LE(0x1000n, p + 48);
  };
  escrevePhdr(0, 1, 5, 0, total); // PT_LOAD, R|X — p_vaddr = p_offset
  if (comDinamico) {
    escrevePhdr(1, 2, 6, offDyn, entradas * 16); // PT_DYNAMIC, RW
    let o = offDyn;
    let offStrName = 1; // depois do '\0' inicial
    for (const nome of needed) {
      buf.writeBigUInt64LE(1n, o); // DT_NEEDED
      buf.writeBigUInt64LE(BigInt(offStrName), o + 8);
      o += 16;
      offStrName += Buffer.byteLength(nome, "latin1") + 1;
    }
    buf.writeBigUInt64LE(5n, o); // DT_STRTAB
    buf.writeBigUInt64LE(BigInt(offStr), o + 8);
    o += 16;
    buf.writeBigUInt64LE(10n, o); // DT_STRSZ
    buf.writeBigUInt64LE(BigInt(strtab.length), o + 8);
    o += 16;
    buf.writeBigUInt64LE(0n, o); // DT_NULL
    strtab.copy(buf, offStr);
  }
  return buf;
}

test("giochi-elf-needs lê DT_NEEDED, ELF estático e recusa não-ELF", (t) => {
  if (!temGcc()) return t.skip("sem gcc");
  const dir = mkdtempSync(path.join(tmpdir(), "giochi-elf-"));
  try {
    const bin = compila(ELF_SRC, path.join(dir, "elf-needs"));

    const comNeeded = path.join(dir, "com-needed.elf");
    writeFileSync(comNeeded, montarElf({ needed: ["libX11.so.6", "libc.so.6"] }));
    const r1 = spawnSync(bin, [comNeeded], { encoding: "utf8" });
    assert.equal(r1.status, 0, r1.stderr);
    assert.deepEqual(r1.stdout.trim().split("\n"), ["libX11.so.6", "libc.so.6"]);

    const estatico = path.join(dir, "estatico.elf");
    writeFileSync(estatico, montarElf({ comDinamico: false }));
    const r2 = spawnSync(bin, [estatico], { encoding: "utf8" });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout.trim(), "");

    const texto = path.join(dir, "script.sh");
    writeFileSync(texto, "#!/bin/sh\n" + "echo oi; ".repeat(20) + "\n");
    const r3 = spawnSync(bin, [texto], { encoding: "utf8" });
    assert.equal(r3.status, 1);
    assert.match(r3.stderr, /nao e ELF/);

    const truncado = path.join(dir, "trunc.el");
    writeFileSync(truncado, Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    const r4 = spawnSync(bin, [truncado], { encoding: "utf8" });
    assert.equal(r4.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("giochi-elf-needs lê o binário real do aparelho (sem readelf)", (t) => {
  if (!temGcc()) return t.skip("sem gcc");
  // O ELF do host tem DT_NEEDED de verdade (libc, dynamic loader...). O teste
  // não afirma nomes de lib do host: afirma que o parser achou ≥1.
  const dir = mkdtempSync(path.join(tmpdir(), "giochi-elf-real-"));
  try {
    const bin = compila(ELF_SRC, path.join(dir, "elf-needs"));
    const r = spawnSync(bin, ["/bin/sh"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.trim().split("\n").length >= 1, "não achou DT_NEEDED em /bin/sh");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── giochi-compat-filho (PR_SET_PDEATHSIG) ──────────────────────────────────

test("giochi-compat-filho morre quando o pai (o cage) é morto com SIGKILL", async (t) => {
  if (!temGcc()) return t.skip("sem gcc");
  const dir = mkdtempSync(path.join(tmpdir(), "giochi-filho-"));
  const filhoBin = compila(FILHO_SRC, path.join(dir, "filho"));
  let pid = 0;
  try {
    const sh = spawn("/bin/sh", ["-c", `"${filhoBin}" sleep 30 & echo $!; wait`], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    pid = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("o filho não imprimiu o pid")), 5000);
      sh.stdout.on("data", (d) => {
        buf += d.toString();
        const m = buf.match(/(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
    });
    assert.ok(pid > 0);

    // O pai (`sh`) é o "cage": mata com SIGKILL, o mesmo que o launcher faz em
    // START+B. Sem PR_SET_PDEATHSIG o `sleep` ficaria órfão segurando o DRM.
    process.kill(sh.pid, "SIGKILL");
    let vivo = true;
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(pid, 0);
      } catch (e) {
        if (e.code === "ESRCH") {
          vivo = false;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(vivo, false, "o filho ficou órfão depois de o pai morrer — falta PR_SET_PDEATHSIG");
  } finally {
    if (pid > 0) {
      try { process.kill(pid, "SIGKILL"); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── patch do cage (rotação do painel) ───────────────────────────────────────

test("o patch do cage aplica a orientação do painel no output do DRM", () => {
  assert.ok(existsSync(CAGE_PATCH), "patch do cage não existe");
  const p = ler(CAGE_PATCH);
  assert.match(p, /^\+\+\+ b\/output\.c$/m, "o patch não é contra output.c");
  assert.match(p, /wlr_drm_connector_get_panel_orientation/, "não consulta a propriedade DRM");
  assert.match(p, /wlr_output_state_set_transform/, "não aplica a transformação no output");
  assert.match(p, /wlr_output_is_drm/, "aplica a transformação também fora do backend DRM");
  assert.match(p, /GIOCHI_CAGE_ROTATE/, "não tem o override de A/B");
  assert.match(p, /#if WLR_HAS_DRM_BACKEND/, "não protege o include pelo macro do wlroots");
  // Cabeçalho ASCII puro: patch de pacote não deve carregar encoding que
  // ferramenta de build possa interpretar errado.
  const cabecalho = p.slice(0, p.indexOf("--- a/output.c"));
  assert.equal(/[^\x00-\x7f]/.test(cabecalho), false, "o cabeçalho do patch tem caractere não-ASCII");
});

test("o patch do cage põe o `#if WLR_HAS_DRM_BACKEND` DEPOIS de <wlr/config.h>", () => {
  // Medido no CI em 27/12/2026 (run 52053546389, powkiddy-x55 e x35h): o macro
  // WLR_HAS_DRM_BACKEND mora em <wlr/config.h>. A primeira versão do patch
  // punha o `#if` depois de <wlr/backend.h> — ANTES do config.h — e o cage
  // 0.2.0, que compila com `-Werror` e `-Wundef`, morreu em:
  //
  //   output.c:20:5: error: "WLR_HAS_DRM_BACKEND" is not defined, evaluates to 0
  //   output.c:80:13: error: implicit declaration of function 'wlr_output_is_drm'
  //   output.c:81:24: error: implicit declaration of function
  //                        'wlr_drm_connector_get_panel_orientation'
  //
  // O `#if` valia 0 → <wlr/backend/drm.h> nunca era incluído; o segundo `#if`
  // (já depois do config.h, dentro de rotacao_do_painel) entrava e chamava as
  // duas funções não declaradas. Reproduzido com os headers reais do wlroots
  // 0.18.2: a ordem errada dá os três erros; a ordem certa compila limpo.
  const p = ler(CAGE_PATCH);
  const iHunk = p.indexOf("@@ -13,");
  assert.ok(iHunk > 0, "não achei o hunk dos includes do output.c");
  const iFim = p.indexOf("\n@@ -", iHunk + 1);
  const linhas = p
    .slice(iHunk, iFim > 0 ? iFim : undefined)
    .split("\n")
    .slice(1)
    .filter((l) => l.startsWith(" ") || l.startsWith("+"))
    .map((l) => l.slice(1));

  const iConfig = linhas.indexOf("#include <wlr/config.h>");
  const iIf = linhas.indexOf("#if WLR_HAS_DRM_BACKEND");
  const iDrm = linhas.indexOf("#include <wlr/backend/drm.h>");
  assert.ok(iConfig >= 0, "o hunk não inclui <wlr/config.h> (o arquivo original tem)");
  assert.ok(iIf >= 0, "o hunk não tem o `#if WLR_HAS_DRM_BACKEND`");
  assert.ok(iDrm > iIf, "o <wlr/backend/drm.h> tem de estar dentro do `#if`");
  assert.ok(
    iIf > iConfig,
    "o `#if WLR_HAS_DRM_BACKEND` tem de vir DEPOIS de `#include <wlr/config.h>` — " +
      "antes dele o macro não está definido, o -Wundef do cage reprova e o drm.h não é incluído",
  );
});

// ── selftest: o bloco do compat ─────────────────────────────────────────────

test("o selftest trata o compat como SKIP sem cage e PASS/WARN com ele", () => {
  const inicio = SELFTEST.indexOf("# ── compatibilidade X11/Wayland");
  const fim = SELFTEST.indexOf("if [ -r /proc/meminfo ]; then", inicio);
  assert.ok(inicio > 0 && fim > inicio, "bloco do compat sumiu do selftest");
  // Troca o caminho absoluto do wrapper pelo do cenario para o bloco rodar no host.
  const bloco = SELFTEST.slice(inicio, fim).replaceAll("/usr/bin/giochi-compat", "$COMPAT_FAKE");

  const dir = mkdtempSync(path.join(tmpdir(), "giochi-selftest-compat-"));
  try {
    const libs = path.join(dir, "libs");
    mkdirSync(libs);
    const cage = path.join(dir, "cage");
    executavel(cage, "#!/bin/sh\nexit 0\n");
    const compatFake = path.join(dir, "giochi-compat");
    executavel(compatFake, "#!/bin/sh\nexit 0\n");

    const harness = [
      'pass() { echo "PASS $*"; }',
      'warn() { echo "WARN $*"; }',
      'fail() { echo "FAIL $*"; }',
      'skip() { echo "SKIP $*"; }',
      `COMPAT_FAKE="${compatFake}"`,
      `LIBS_FAKE="${libs}"`,
      'lib_existe() { [ -e "$LIBS_FAKE/$1.so.6" ] || [ -e "$LIBS_FAKE/$1.so.1" ] || [ -e "$LIBS_FAKE/$1.so.0" ]; }',
    ].join("\n");
    const script = path.join(dir, "t.sh");
    writeFileSync(script, `${harness}\n${bloco}\n`);

    const roda = (envExtra) =>
      spawnSync("sh", [script], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", ...envExtra },
      }).stdout;

    // Sem cage: SKIP (imagem não prometeu o compat).
    const semCage = roda({});
    assert.match(semCage, /^SKIP/m, `sem cage tinha de ser SKIP, veio: ${semCage}`);

    // Com cage e as libs: PASS.
    writeFileSync(path.join(libs, "libX11.so.6"), "");
    writeFileSync(path.join(libs, "libGL.so.1"), "");
    writeFileSync(path.join(libs, "libwayland-client.so.0"), "");
    const ok = roda({ PATH: `${dir}:/usr/bin:/bin` });
    assert.match(ok, /^PASS.*compat X11\/Wayland/m, `com as peças tinha de ser PASS: ${ok}`);

    // Com cage e sem libGL: WARN (não FAIL — o jogo X11 simples falha, mas a
    // imagem existe e o resto funciona).
    rmSync(path.join(libs, "libGL.so.1"));
    const incompleto = roda({ PATH: `${dir}:/usr/bin:/bin` });
    assert.match(incompleto, /^WARN.*libGL/m, `faltando libGL tinha de ser WARN: ${incompleto}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
