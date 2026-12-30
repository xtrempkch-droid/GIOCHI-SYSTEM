// O gate de ARMv8.0 dos pacotes de emulador (§12.114).
//
// Medido no R35S em 29-30/12/2026: os binários construídos com o toolchain do
// X55 (Cortex-A55, ARMv8.1) têm instruções LSE/RCpc (`ldapr`, `ldaddal`,
// `swpal`, `casal`) que o Cortex-A35 (ARMv8.0) não executa — `undefined
// instruction`, SIGILL, exit 132. O `scripts/lib/verifica-lse.mjs` lê o
// desassembly e reprova o que não for IFUNC `__aarch64_*` do libgcc/glibc
// (as que o kernel escolhe por HWCAP).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const GATE = path.join(ROOT, "scripts/lib/verifica-lse.mjs");
const SCRIPTS = [
  "retroarch-build.sh",
  "parallel-n64-gles-build.sh",
  "flycast-gles-build.sh",
  "azahar-build.sh",
  "j2me-build.sh",
  "ppsspp-build.sh",
  "ppsspp-deps.sh",
];

function bancada(disassembly, simbolos) {
  const dir = mkdtempSync(path.join(tmpdir(), "giochi-lse-"));
  const bin = path.join(dir, "host", "bin");
  mkdirSync(bin, { recursive: true });
  const objdump = path.join(bin, "aarch64-buildroot-linux-gnu-objdump");
  writeFileSync(objdump, `#!/bin/sh\ncat <<'FIM'\n${disassembly}\nFIM\n`);
  chmodSync(objdump, 0o755);
  const nm = path.join(bin, "aarch64-buildroot-linux-gnu-nm");
  if (simbolos === null) {
    writeFileSync(nm, `#!/bin/sh\necho "nm: arquivo: no symbols" >&2\nexit 1\n`);
  } else {
    writeFileSync(nm, `#!/bin/sh\ncat <<'FIM'\n${simbolos}\nFIM\n`);
  }
  chmodSync(nm, 0o755);
  const alvo = path.join(dir, "binario.so");
  writeFileSync(alvo, "ELF");
  return { dir, alvo, host: path.join(dir, "host") };
}

function roda(b) {
  return spawnSync(process.execPath, [GATE, b.alvo, "--host", b.host, "--rotulo", "teste.so"], {
    encoding: "utf8",
  });
}

test("os sete scripts de build chamam o gate verifica-lse.mjs", () => {
  for (const nome of SCRIPTS) {
    const texto = readFileSync(path.join(ROOT, "scripts", nome), "utf8");
    assert.match(
      texto,
      /scripts\/lib\/verifica-lse\.mjs"\s+"\$[A-Z0-9_]+"/,
      `${nome}: o build dele tem de passar pelo gate de ARMv8.0 (verifica-lse.mjs)`,
    );
    assert.match(texto, /--host "\$WORK[_A-Z]*\/build\/host"|--host "\$WORK_BUILD\/host"/, `${nome}: o gate precisa do host do build`);
  }
});

test("instrução LSE fora de IFUNC reprova, com a consequência escrita", () => {
  const b = bancada(
    [
      "0000000000001000 <main>:",
      "    1000:\tldapr\tw0, [x1]",
      "    1004:\tret",
    ].join("\n"),
    "0000000000001000 t main",
  );
  try {
    const r = roda(b);
    assert.equal(r.status, 1, "instrução LSE em código normal tem de reprovar");
    assert.match(r.stderr, /ldapr/);
    assert.match(r.stderr, /Cortex-A35/);
    assert.match(r.stderr, /SIGILL/);
  } finally {
    rmSync(b.dir, { recursive: true, force: true });
  }
});

test("instrução LSE dentro de símbolo __aarch64_* é IFUNC e passa", () => {
  const b = bancada(
    [
      "0000000000002000 <__aarch64_ldadd4_acq_rel>:",
      "    2000:\tldaddal\tw0, w0, [x1]",
      "    2004:\tret",
    ].join("\n"),
    "0000000000002000 t __aarch64_ldadd4_acq_rel",
  );
  try {
    const r = roda(b);
    assert.equal(r.status, 0, "IFUNC __aarch64_* é despachada por HWCAP — não pode reprovar");
    assert.match(r.stdout, /ARMv8\.0/);
  } finally {
    rmSync(b.dir, { recursive: true, force: true });
  }
});

test("binário stripado: o padrão de fallback do libgcc (cbz + ret) é reconhecido", () => {
  const comFallback = [
    "0000000000003000 <stub>:",
    "    3000:\tbti\tc",
    "    3004:\tadrp\tx16, 400000 <flag>",
    "    3008:\tldrb\tw16, [x16, #8]",
    "    300c:\tcbz\tw16, 3018 <stub+0x18>",
    "    3010:\tcasal\tw0, w1, [x2]",
    "    3014:\tret",
    "    3018:\tldaxr\tw0, [x2]",
    "    301c:\tret",
  ].join("\n");
  const semFallback = [
    "0000000000003000 <main>:",
    "    3000:\tcasal\tw0, w1, [x2]",
    "    3004:\tret",
  ].join("\n");
  const b1 = bancada(comFallback, null);
  const b2 = bancada(semFallback, null);
  try {
    const r1 = roda(b1);
    assert.equal(r1.status, 0, "o padrão de fallback (flag + cbz + ret) é a IFUNC do libgcc sem símbolos");
    assert.match(r1.stdout, /IFUNC/);
    const r2 = roda(b2);
    assert.equal(r2.status, 1, "sem símbolo e sem fallback é código do programa — reprova");
  } finally {
    rmSync(b1.dir, { recursive: true, force: true });
    rmSync(b2.dir, { recursive: true, force: true });
  }
});

test("o próprio leitor está na árvore e não depende de pacote npm", () => {
  const texto = readFileSync(GATE, "utf8");
  assert.match(texto, /from "node:child_process"/);
  assert.doesNotMatch(texto, /from "(?!node:)[^"]+"/, "só módulos nativos do Node");
});
