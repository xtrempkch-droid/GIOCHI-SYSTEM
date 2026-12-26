#!/usr/bin/env node
// O driver experimental libmali: o padrão continua panfrost, e o modo
// experimental só existe atrás de GIOCHI_WITH_LIBMALI=1.
//
// O que este teste prende, em ordem:
//   - o manifesto config/libmali.json tem hashes/URLs bem formados e cobre os
//     aparelhos declarados (e SÓ eles têm entrada);
//   - os patches de kernel e do mali_kbase aplicam estritamente (quando o
//     tarball está no cache — em CI sem cache, avisa e passa, não finge);
//   - o fragmento opt-in desliga CONFIG_DRM_PANFROST, e o build só o aplica
//     DEPOIS do fragmento do aparelho (o `is not set` vence o `=y`);
//   - o assert-kernel-config entende `is not set` (senão o fragmento libmali
//     seria descartado em silêncio ou reprovaria o build correto);
//   - o post-build só instala libmali com a flag, e `--desligar` restaura o
//     Mesa guardado em /usr/lib/mesa-compat;
//   - S16mali é executável, usa `insmod` (não `modprobe`, por causa do softdep
//     `memory_group_manager`) e não toca em nada no build padrão;
//   - o giochi-selftest reconhece o modo (marcador + /dev/mali0 + libmali.so.1).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { loadLibmaliConfig, libmaliDeviceInfo, supportedDevices } from "../scripts/lib/libmali.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONFIG = JSON.parse(readFileSync(join(ROOT, "config/libmali.json"), "utf8"));
const SCRIPT_BUILD = readFileSync(join(ROOT, "scripts/build-device.sh"), "utf8");
const SCRIPT_POST = readFileSync(join(ROOT, "scripts/post-build.sh"), "utf8");
const SELFTEST = readFileSync(join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-selftest"), "utf8");

function cacheTarball(nome) {
  const candidatos = [
    process.env.GIOCHI_TEST_LIBMALI_DL,
    join(process.env.HOME ?? "", ".cache/giochi-system/dl/libmali"),
    join(ROOT, "work"),
  ].filter(Boolean);
  for (const dir of candidatos) {
    const p = join(dir, nome);
    if (existsSync(p)) return p;
  }
  return null;
}

test("o manifesto libmali está bem formado e só lista aparelhos reais", () => {
  const cfg = loadLibmaliConfig(join(ROOT, "config/libmali.json"));
  const devices = cfg.devices ?? {};
  const ids = Object.keys(devices);
  assert.ok(ids.length >= 3, `esperava os três handhelds; veio ${ids.join(", ")}`);

  const indice = JSON.parse(readFileSync(join(ROOT, "device/devices.json"), "utf8"));
  const reais = new Set((indice.devices ?? indice).map((d) => d.id));
  for (const id of ids) {
    assert.ok(reais.has(id), `libmali declara aparelho inexistente: ${id}`);
    const d = libmaliDeviceInfo(id, cfg);
    assert.match(d.sha256, /^[0-9a-f]{64}$/);
    assert.match(d.eulaSha256, /^[0-9a-f]{64}$/);
    assert.match(d.kbaseSha256, /^[0-9a-f]{64}$/);
    assert.match(d.kbaseCommit, /^[0-9a-f]{40}$/);
    assert.match(d.glVersion, /OpenGL ES 3\.2/);
    assert.match(d.blobUrl, /^https:\/\//);
    assert.equal(d.blob, `libmali-${d.family}-${d.driverVersion.split("-")[0]}.so`);
    // O SoC tem de ter patches de kernel e de mali_kbase — senão a flag
    // instalaria um blob que o kernel não consegue carregar.
    assert.ok(
      existsSync(join(ROOT, "config/libmali/kernel-patches", d.soc)),
      `${id}: sem config/libmali/kernel-patches/${d.soc}`,
    );
    assert.ok(
      readdirSync(join(ROOT, "config/libmali/kernel-patches", d.soc)).some((f) => f.endsWith(".patch")),
      `${id}: nenhum patch de kernel para ${d.soc}`,
    );
    assert.ok(
      readdirSync(join(ROOT, "config/libmali/mali-kbase-patches", d.soc)).some((f) => f.endsWith(".patch")),
      `${id}: nenhum patch de mali_kbase para ${d.soc}`,
    );
  }

  assert.deepEqual(
    supportedDevices(cfg).sort(),
    ids.sort(),
    "supportedDevices tem de casar com as chaves do manifesto",
  );
  assert.equal(CONFIG.license, "LES-PRE-20769");
});

test("o CLI libmali-info resolve os campos e recusa aparelho sem suporte", () => {
  const saida = execFileSync(
    "node",
    [join(ROOT, "scripts/libmali-info.mjs"), "powkiddy-x55", "blob"],
    { encoding: "utf8" },
  ).trim();
  assert.equal(saida, "libmali-bifrost-g52-g29p1.so");

  const lista = execFileSync(
    "node",
    [join(ROOT, "scripts/libmali-info.mjs"), "--supported"],
    { encoding: "utf8" },
  );
  assert.match(lista, /powkiddy-x55/);
  assert.match(lista, /r35s/);

  assert.throws(
    () =>
      execFileSync(
        "node",
        [join(ROOT, "scripts/libmali-info.mjs"), "qemu-aarch64", "blob"],
        { encoding: "utf8", stdio: "pipe" },
      ),
    /Command failed|1/,
  );
});

test("o fragmento libmali desliga o panfrost e os aparelhos continuam com ele =y", () => {
  const frag = readFileSync(join(ROOT, "config/libmali-kernel.fragment"), "utf8");
  assert.match(frag, /^#\s*CONFIG_DRM_PANFROST\s+is\s+not\s+set\s*$/m);

  for (const pasta of ["powkiddy x55", "powkiddy x35h", "r35s"]) {
    const deviceFrag = readFileSync(join(ROOT, "device", pasta, "linux.fragment"), "utf8");
    assert.match(deviceFrag, /^CONFIG_DRM_PANFROST=y$/m,
      `${pasta}: o fragmento padrão do aparelho tem de continuar pedindo panfrost`);
  }
  const comum = readFileSync(join(ROOT, "config/common.fragment"), "utf8");
  assert.ok(!/libmali|MALI_BIFROST/i.test(comum), "libmali não pode entrar no fragmento comum");
});

test("assert-kernel-config entende `is not set` e a última linha vence", () => {
  const tmp = mkdtempSync(join(tmpdir(), "giochi-libmali-assert-"));
  try {
    const fragAparelho = join(tmp, "linux.fragment");
    const fragLibmali = join(tmp, "libmali.fragment");
    const cfgOff = join(tmp, "config-off");
    const cfgOn = join(tmp, "config-on");
    writeFileSync(fragAparelho, "CONFIG_DRM_PANFROST=y\nCONFIG_DRM_ROCKCHIP=y\n");
    writeFileSync(fragLibmali, "# CONFIG_DRM_PANFROST is not set\n");
    writeFileSync(cfgOff, "# CONFIG_DRM_PANFROST is not set\nCONFIG_DRM_ROCKCHIP=y\n");
    writeFileSync(cfgOn, "CONFIG_DRM_PANFROST=y\nCONFIG_DRM_ROCKCHIP=y\n");

    const cli = [join(ROOT, "scripts/assert-kernel-config.mjs"), "--config", cfgOff];
    execFileSync("node", [...cli, "--fragment", fragAparelho, "--fragment", fragLibmali], {
      encoding: "utf8",
    });

    // O caso que importa: se o kernel continuar com panfrost=y no modo libmali,
    // o gate tem de reprovar (os dois drivers disputam o nó gpu@...).
    assert.throws(() =>
      execFileSync(
        "node",
        [
          join(ROOT, "scripts/assert-kernel-config.mjs"),
          "--config",
          cfgOn,
          "--fragment",
          fragAparelho,
          "--fragment",
          fragLibmali,
        ],
        { encoding: "utf8", stdio: "pipe" },
      ),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("os patches de kernel do libmali aplicam sem fuzz na fonte do 6.12", () => {
  const fonte = join(process.env.HOME ?? "", ".cache/giochi-system/dl/linux/linux-6.12.tar.xz");
  if (!existsSync(fonte)) {
    console.warn(`  (pulado: ${fonte} não existe)`);
    return;
  }
  const tmp = mkdtempSync(join(tmpdir(), "giochi-libmali-kernel-"));
  try {
    const listas = new Map();
    for (const soc of ["rk3566", "rk3326"]) {
      const dir = join(ROOT, "config/libmali/kernel-patches", soc);
      for (const nome of readdirSync(dir).filter((f) => f.endsWith(".patch")).sort()) {
        const texto = readFileSync(join(dir, nome), "utf8");
        for (const m of texto.matchAll(/^\+\+\+ b\/(\S+)/gm)) {
          const caminho = m[1];
          listas.set(caminho, `linux-6.12/${caminho}`);
        }
      }
    }
    execFileSync("tar", [
      "-xJf",
      fonte,
      "--strip-components=1",
      "-C",
      tmp,
      ...listas.values(),
    ]);
    for (const soc of ["rk3566", "rk3326"]) {
      const dir = join(ROOT, "config/libmali/kernel-patches", soc);
      for (const nome of readdirSync(dir).filter((f) => f.endsWith(".patch")).sort()) {
        const out = execFileSync(
          "patch",
          ["-p1", "--dry-run", "-F0", "-g0", "-i", join(dir, nome)],
          { cwd: tmp, encoding: "utf8" },
        );
        assert.ok(!/FAILED|fuzz/i.test(out), `${soc}/${nome}:\n${out}`);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("os patches do mali_kbase aplicam estritamente no tarball pinado", () => {
  const commit = CONFIG.maliKbase.commit;
  const nome = `mali_kbase-${commit}.tar.gz`;
  const fonte = cacheTarball(nome);
  if (!fonte) {
    console.warn(`  (pulado: ${nome} não está no cache)`);
    return;
  }
  const tmp = mkdtempSync(join(tmpdir(), "giochi-libmali-kbase-"));
  try {
    execFileSync("tar", ["-xzf", fonte, "--strip-components=1", "-C", tmp]);
    for (const soc of ["rk3566", "rk3326"]) {
      const dir = join(ROOT, "config/libmali/mali-kbase-patches", soc);
      for (const patch of readdirSync(dir).filter((f) => f.endsWith(".patch")).sort()) {
        const out = execFileSync(
          "patch",
          ["-d", tmp, "-p1", "--dry-run", "-F0", "-g0", "-i", join(dir, patch)],
          { encoding: "utf8" },
        );
        assert.ok(!/FAILED|fuzz/i.test(out), `${soc}/${patch}:\n${out}`);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("o build-device só liga o modo com a flag, aplica o fragmento depois e recusa aparelho sem suporte", () => {
  assert.match(SCRIPT_BUILD, /GIOCHI_WITH_LIBMALI/);
  assert.match(SCRIPT_BUILD, /libmali-info\.mjs/);
  assert.match(SCRIPT_BUILD, /libmali-fetch\.sh/);
  assert.match(SCRIPT_BUILD, /libmali\/kernel-patches/);
  assert.match(SCRIPT_BUILD, /config\/libmali-kernel\.fragment/);
  assert.match(SCRIPT_BUILD, /^export GIOCHI_WITH_LIBMALI$/m);

  const iFragmentoAparelho = SCRIPT_BUILD.indexOf("KERNEL_FRAGMENT_ARGS=(--kernel-fragment");
  const iFragmentoLibmali = SCRIPT_BUILD.indexOf("KERNEL_FRAGMENT_ARGS+=(--kernel-fragment");
  assert.ok(iFragmentoAparelho > 0 && iFragmentoLibmali > iFragmentoAparelho,
    "o fragmento libmali tem de entrar DEPOIS do aparelho (o `is not set` vence o `=y`)");

  assert.match(SCRIPT_BUILD, /LIBMALI_KERNEL_FRAGMENT_STAGED.*--fragment|--fragment.*LIBMALI_KERNEL_FRAGMENT_STAGED/s,
    "o assert-kernel-config tem de conferir o fragmento libmali também");
});

test("o post-build só instala libmali com a flag e `--desligar` restaura o Mesa", () => {
  assert.match(SCRIPT_POST, /scripts\/libmali-install\.sh/);
  assert.match(SCRIPT_POST, /GIOCHI_WITH_LIBMALI:-0/);

  const tmp = mkdtempSync(join(tmpdir(), "giochi-libmali-off-"));
  try {
    const lib = join(tmp, "usr/lib");
    const backup = join(lib, "mesa-compat");
    mkdirSync(join(tmp, "etc/giochi"), { recursive: true });
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, "libEGL.so.1"), "mesa-egl");
    writeFileSync(join(lib, "libmali.so.1"), "blob");
    symlinkSync("libmali.so.1", join(lib, "libEGL.so.1"));
    writeFileSync(join(tmp, "etc/giochi/gpu-libmali"), "driver=libmali\n");

    execFileSync(
      "bash",
      [join(ROOT, "scripts/libmali-install.sh"), "--desligar"],
      { env: { ...process.env, TARGET_DIR: tmp, HOST_DIR: "" }, encoding: "utf8" },
    );

    assert.equal(readFileSync(join(lib, "libEGL.so.1"), "utf8"), "mesa-egl",
      "o link do libmali tem de ser trocado de volta pela biblioteca do Mesa");
    assert.ok(!existsSync(join(lib, "libmali.so.1")));
    assert.ok(!existsSync(join(tmp, "etc/giochi/gpu-libmali")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("S16mali é executável, usa insmod e não age sem o marcador", () => {
  const caminho = join(ROOT, "device/common/rootfs-overlay/etc/init.d/S16mali");
  assert.ok((statSync(caminho).mode & 0o111) !== 0, "S16mali sem +x: o rcS não roda (§12.50)");
  const texto = readFileSync(caminho, "utf8");
  assert.match(texto, /insmod "\$MOD"/);
  const codigo = texto
    .split("\n")
    .filter((linha) => !/^\s*#/.test(linha))
    .join("\n");
  assert.doesNotMatch(codigo, /\bmodprobe\b/, "modprobe reclamaria do softdep memory_group_manager");
  assert.match(texto, /gpu-libmali|GIOCHI_LIBMALI_MARKER/);

  // Sem marcador o script tem de sair zero sem tocar em nada — o build padrão
  // (panfrost) carrega este mesmo S16mali no rootfs comum.
  const tmp = mkdtempSync(join(tmpdir(), "giochi-libmali-init-"));
  try {
    const saida = execFileSync(
      "sh",
      [caminho, "start"],
      {
        env: {
          ...process.env,
          GIOCHI_LIBMALI_MARKER: join(tmp, "nao-existe"),
          GIOCHI_MODULOS_DIR: tmp,
          GIOCHI_LIBMALI_DEV: join(tmp, "mali0"),
        },
        encoding: "utf8",
      },
    );
    assert.equal(saida.trim(), "", "sem marcador não imprime nada nem carrega módulo");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("o giochi-selftest reconhece o modo libmali sem cobrar renderD128", () => {
  assert.match(SELFTEST, /\/etc\/giochi\/gpu-libmali/);
  assert.match(SELFTEST, /\/dev\/mali0/);
  assert.match(SELFTEST, /LIBMALI_ATIVO/);
  assert.match(SELFTEST, /libmali\.so\.1/);
  assert.match(SELFTEST, /mali_kbase/);
});
