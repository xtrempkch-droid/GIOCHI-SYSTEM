#!/usr/bin/env node
// verifica-lse.mjs — o binário é ARMv8.0 (Cortex-A35) ou tem instruções LSE?
//
// Uso:
//   node scripts/lib/verifica-lse.mjs <binário> --host <work/build/host> [--rotulo <nome>]
//
// ## Por que isto existe
//
// Medido no R35S em 29-30/12/2026: os pacotes de emulador construídos com o
// toolchain do X55 (`--with-cpu=cortex-a55`, ARMv8.1) têm instruções LSE/RCpc
// (`ldapr`, `ldaddal`, `swpal`, `casal`…) que o Cortex-A35 (RK3326, ARMv8.0)
// não implementa. O aparelho morre com `undefined instruction` (SIGILL, exit
// 132): RetroArch r5 tinha 34, PPSSPPSDL 2803, libSDL3 11, N64 117, Azahar
// 17725, Flycast 345.
//
// As únicas instruções ARMv8.1 que podem SOBRAR são as dentro das funções
// `__aarch64_*` do libgcc/glibc: são IFUNC, escolhidas em tempo de execução por
// HWCAP (no A35 o kernel escolhe a variante LL/SC). O gate ignora essas e
// reprova qualquer outra — que é código do próprio programa.
//
// A base comum é ARMv8.0: construir com o toolchain do r35s gera binário que
// roda no R35S (A35) e no X55/X35H (A55). O contrário não é verdade.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const MARCA_LSE = /^(ldapr|ldapur|ldaprb|ldaprh|ldadd[a-z]*|ldclr[a-z]*|ldeor[a-z]*|ldset[a-z]*|swp[a-z]*|stadd[a-z]*|cas[a-z]*|ld64b|st64b)$/;

function parseArgs(argv) {
    let bin = "";
    let host = "";
    let rotulo = "";
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--host") host = argv[++i] ?? "";
        else if (a === "--rotulo") rotulo = argv[++i] ?? "";
        else if (a === "--help" || a === "-h") {
            console.log("uso: verifica-lse.mjs <binário> --host <host-dir> [--rotulo <nome>]");
            process.exit(0);
        } else if (!bin) bin = a;
        else {
            console.error(`argumento desconhecido: ${a}`);
            process.exit(2);
        }
    }
    if (!bin) {
        console.error("uso: verifica-lse.mjs <binário> --host <host-dir> [--rotulo <nome>]");
        process.exit(2);
    }
    return { bin, host, rotulo: rotulo || path.basename(bin) };
}

function ferramenta(host, nome) {
    const doBuildroot = host && path.join(host, "bin", `aarch64-buildroot-linux-gnu-${nome}`);
    if (doBuildroot && existsSync(doBuildroot)) return doBuildroot;
    return nome;
}

function rodar(prog, args) {
    const r = spawnSync(prog, args, { encoding: "utf8", maxBuffer: 1024 * 1024 * 512 });
    if (r.error) return { status: 127, stdout: "", stderr: String(r.error) };
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function pad16(hex) {
    let h = hex.toLowerCase();
    while (h.length < 16) h = "0" + h;
    return h;
}

const { bin, host, rotulo } = parseArgs(process.argv.slice(2));

if (!existsSync(bin)) {
    console.error(`ERRO: não existe: ${bin}`);
    process.exit(2);
}

const objdump = ferramenta(host, "objdump");
const nm = ferramenta(host, "nm");

const des = rodar(objdump, ["-d", "--no-show-raw-insn", bin]);
if (des.status !== 0 || !des.stdout) {
    // objdump pode não aceitar --no-show-raw-insn (versões antigas); tenta sem.
    const des2 = rodar(objdump, ["-d", bin]);
    if (des2.status !== 0 || !des2.stdout) {
        console.error(`ERRO: objdump falhou em ${bin} (${objdump}): ${(des2.stderr || des.stderr).trim()}`);
        process.exit(2);
    }
    des.stdout = des2.stdout;
}

/** Símbolos ordenados por endereço (para achar quem contém uma instrução). */
function carregaSimbolos() {
    const r = rodar(nm, ["-n", bin]);
    if (r.status !== 0 || !r.stdout) return [];
    const sims = [];
    for (const linha of r.stdout.split("\n")) {
        const m = linha.match(/^([0-9a-fA-F]+)\s+[a-zA-Z]\s+(.+)$/);
        if (m) sims.push({ endereco: pad16(m[1]), nome: m[2].trim() });
    }
    sims.sort((a, b) => (a.endereco < b.endereco ? -1 : a.endereco > b.endereco ? 1 : 0));
    return sims;
}

function simboloDe(sims, endereco) {
    let ini = 0;
    let fim = sims.length - 1;
    let achado = "";
    while (ini <= fim) {
        const meio = (ini + fim) >> 1;
        if (sims[meio].endereco <= endereco) {
            achado = sims[meio].nome;
            ini = meio + 1;
        } else {
            fim = meio - 1;
        }
    }
    return achado;
}

const sims = carregaSimbolos();

/** Instruções do texto, em ordem, para checar o padrão de fallback. */
const instrucoes = [];
for (const linha of des.stdout.split("\n")) {
    const m = linha.match(/^\s*([0-9a-f]+):\s+(?:[0-9a-f]{8}\s+)?([a-z][a-z0-9.]*)\s*(.*)$/);
    if (m) instrucoes.push({ endereco: m[1], endereco16: pad16(m[1]), mnem: m[2], args: m[3].trim() });
}

// Em binário sem símbolos (ex.: azahar stripado), a função do libgcc/glibc
// aparece como:
//   adrp x16, <flag global> ; ldrb w16, [x16, #off] ; cbz w16, <fallback>
//   <instrução LSE> ; ret
//   <fallback LL/SC> ... ; ret
// É a checagem de HWCAP/LSE do libgcc (`__aarch64_have_lse_atomics`): no A35
// o flag é 0 e o `cbz` desvia para a variante LL/SC. Instrução LSE que não
// está nesse padrão (nem em símbolo `__aarch64_*`) é código do próprio
// programa e quebra o ARMv8.0.
function ehFallbackLse(instrucoes, i) {
    const anterior = instrucoes[i - 1];
    const seguinte = instrucoes[i + 1];
    if (!anterior || !seguinte) return false;
    if (!/^(cbz|cbnz)$/.test(anterior.mnem)) return false;
    if (seguinte.mnem !== "ret") return false;
    let viuFlag = false;
    for (let j = Math.max(0, i - 6); j < i - 1; j++) {
        if (instrucoes[j].mnem === "ldrb" && /\[x\d+, #\d+\]/.test(instrucoes[j].args)) viuFlag = true;
    }
    return viuFlag;
}

const lse = [];
const ifunc = [];

for (let i = 0; i < instrucoes.length; i++) {
    const x = instrucoes[i];
    if (!MARCA_LSE.test(x.mnem)) continue;
    const sim = simboloDe(sims, x.endereco16);
    const item = { endereco: x.endereco, mnem: x.mnem, args: x.args, sim };
    if (/^__aarch64_/.test(sim) || (!sim && ehFallbackLse(instrucoes, i))) ifunc.push(item);
    else lse.push(item);
}

if (lse.length === 0) {
    const extra = ifunc.length ? ` (${ifunc.length} em IFUNC __aarch64_*, seguras por HWCAP)` : "";
    console.log(`ok         ${rotulo}: ARMv8.0 sem LSE no código${extra}`);
    process.exit(0);
}

console.error(`ERRO: ${rotulo} tem ${lse.length} instrução(ões) ARMv8.1+ (LSE/RCpc) fora de IFUNC:`);
for (const x of lse.slice(0, 20)) {
    console.error(`  ${x.endereco}  ${x.mnem} ${x.args}  (em ${x.sim || "?"})`);
}
if (lse.length > 20) console.error(`  ... e mais ${lse.length - 20}`);
console.error("      O R35S (Cortex-A35, ARMv8.0) morre com SIGILL (undefined instruction, exit 132).");
console.error("      Reconstrua com o toolchain do r35s (--with-cpu=cortex-a35, ARMv8.0): o");
console.error("      binário do X55 é ARMv8.1 e só roda no Cortex-A55 (§12.114).");
process.exit(1);
