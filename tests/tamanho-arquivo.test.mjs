// O tamanho de um arquivo no aparelho: `ls -ln`, nunca `wc -c` nem `stat`.
//
// Medido no R35S em 29/12/2026: `giochi-psp --jogos` ficou 55 s no ISO de
// 1,8 GB do MHP3rd porque `_tam_bytes()` usava `wc -c`. Em exFAT o `wc -c`
// LÊ o arquivo inteiro para contar bytes; o `stat` do busybox está desligado
// nesta imagem (`stat: not found`, §12.90). O `ls -ln` devolve o `st_size` do
// inode em ~10 ms e o campo 5 é exato mesmo com espaço no nome.
//
// A invariante é de classe (§12.34, §12.50): os auxiliares de tamanho dos
// wrappers (`_tam_bytes`, `tamanho`) não podem voltar a usar `wc -c`.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const BIN = path.join(ROOT, "device/common/rootfs-overlay/usr/bin");
const LIB = path.join(ROOT, "device/common/rootfs-overlay/usr/lib/giochi/core-libretro.sh");

const COM_TAMANHO = [
  { rotulo: "giochi-psp", arquivo: path.join(BIN, "giochi-psp"), fn: /^_tam_bytes\(\)/, nome: "_tam_bytes" },
  { rotulo: "giochi-ds", arquivo: path.join(BIN, "giochi-ds"), fn: /^tamanho\(\)/, nome: "tamanho" },
  { rotulo: "core-libretro.sh", arquivo: LIB, fn: /^tamanho\(\)/, nome: "tamanho" },
];

test("os auxiliares de tamanho usam `ls -ln` e nunca `wc -c`", () => {
  for (const { rotulo, arquivo, fn, nome } of COM_TAMANHO) {
    const texto = readFileSync(arquivo, "utf8");
    const linha = texto.split("\n").find((l) => fn.test(l));
    assert.ok(linha, `${rotulo}: não achei a função ${nome}()`);
    assert.match(linha, /ls -ln/, `${rotulo}: ${nome}() tem de vir do ls -ln`);
    assert.match(linha, /NR==1 \{print \$5\}/, `${rotulo}: o campo 5 do ls -ln é o tamanho`);
    assert.doesNotMatch(linha, /wc -c/, `${rotulo}: ${nome}() não pode usar wc -c (lê o arquivo inteiro em exFAT)`);
    assert.doesNotMatch(linha, /\bstat\b/, `${rotulo}: o applet stat não existe nesta imagem (§12.90)`);
  }
});

test("`wc -c` não é usado para listar tamanho de jogo no overlay", () => {
  // Só os três arquivos que listam/medem jogos. `giochi-init`/`giochi-retro`
  // usam `wc -c` em LOG pequeno (512 B–256 KiB) de propósito, e não é o
  // defeito daqui.
  for (const { rotulo, arquivo } of COM_TAMANHO) {
    const texto = readFileSync(arquivo, "utf8");
    assert.doesNotMatch(
      texto,
      /_tam_bytes\(\)[^\n]*wc -c|tamanho\(\)[^\n]*wc -c/,
      `${rotulo}: voltou o wc -c no auxiliar de tamanho`,
    );
  }
});

test("o tamanho devolvido pelo ls -ln é exato e funciona com espaço no nome", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "giochi-tam-"));
  try {
    const nome = "Monster Hunter Portable 3rd.iso";
    const alvo = path.join(dir, nome);
    const conteudo = Buffer.alloc(12345, 7);
    writeFileSync(alvo, conteudo);
    const esperado = String(statSync(alvo).size);

    // A linha real da função, extraída do giochi-psp e executada num sh.
    const linha = readFileSync(path.join(BIN, "giochi-psp"), "utf8")
      .split("\n")
      .find((l) => /^_tam_bytes\(\)/.test(l));
    assert.ok(linha);
    const r = spawnSync("sh", ["-c", `${linha}\n_tam_bytes "$1"`, "sh", alvo], {
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), esperado, "o campo 5 do ls -ln não bateu com st_size");
    assert.ok(Number(r.stdout.trim()) === conteudo.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("giochi-ds e core-libretro usam a mesma expressão (uma cópia só de comportamento)", () => {
  const psp = readFileSync(path.join(BIN, "giochi-psp"), "utf8").split("\n").find((l) => /^_tam_bytes\(\)/.test(l));
  const ds = readFileSync(path.join(BIN, "giochi-ds"), "utf8").split("\n").find((l) => /^tamanho\(\)/.test(l));
  const lib = readFileSync(LIB, "utf8").split("\n").find((l) => /^tamanho\(\)/.test(l));
  assert.equal(ds, lib, "giochi-ds e core-libretro.sh têm de usar a mesma linha de tamanho");
  assert.match(psp, /ls -ln "\$1" 2>\/dev\/null \| awk 'NR==1 \{print \$5\}'/);
});
