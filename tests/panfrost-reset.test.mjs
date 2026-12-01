#!/usr/bin/env node
// O reset do panfrost derrubava o kworker e deixava o app preso para sempre.
//
// ## O que foi medido no X55 em 01/12/2026 (issue #9)
//
// Um jogo de terceiro estoura o timeout da GPU e o caminho de reset morre:
//
//   panfrost fde60000.gpu: gpu sched timeout, js=0, ...
//   Internal error: synchronous external abort: 0000000096000010 [#1] PREEMPT SMP
//   pc : panfrost_gpu_soft_reset+0x70/0x1e0
//   Workqueue: panfrost-reset drm_sched_job_timedout
//
// ## Por que `+0x70` é a prova, e não uma pista
//
// Desmontando o `vmlinux` do build (o mesmo que roda no aparelho):
//
//   ffff8000809a8a14:  ldr  x1, [x19, #32]     ; pfdev->iomem
//   ffff8000809a8a18:  add  x2, x1, #0x20
//   ffff8000809a8a1c:  ldr  w2, [x2]           ; ← GPU_INT_RAWSTAT (+0x70)
//
// É a PRIMEIRA LEITURA de registrador do soft reset. As escritas anteriores
// (GPU_INT_MASK, GPU_INT_CLEAR, GPU_CMD) são posted e não reportam o abort; a
// leitura é síncrona e leva o `synchronous external abort`. Ou seja: o device
// não estava respondendo — a GPU estava sem alimentação.
//
// ## O mecanismo, e por que é corrida
//
// `panfrost_reset()` começa com `drm_sched_stop()`, que zera os contadores de
// crédito dos schedulers → `panfrost_job_is_idle()` passa a devolver true. O
// laço de limpeza chama `pm_runtime_put_noidle()` por job preso, liberando as
// referências tomadas em `panfrost_job_hw_submit()`. A contagem chega a zero e
// o núcleo de runtime PM enfileira um idle ASSÍNCRONO — que agora pode
// suspender o device, porque "está ocioso". O suspend desliga a GPU, e o
// `panfrost_device_reset()` seguinte toca registrador de GPU desligada.
//
// O Oops mata o kworker do `panfrost-reset` com os schedulers parados: a fence
// do job nunca é sinalizada e o app espera em `dma_fence_default_wait` para
// sempre.
//
// ## O segundo defeito
//
// `panfrost_device_reset()` descartava o erro do soft reset, e
// `panfrost_reset()` seguia para `drm_sched_resubmit_jobs()` — reescrevendo
// registradores de job numa GPU que não voltou. Agora o erro é propagado e a
// resubmissão só acontece quando o reset deu certo; sem ela, o
// `drm_sched_start()` cancela os jobs pendentes e SINALIZA as fences com
// -ECANCELED. É o que faz o app terminar com erro em vez de travar.
//
// ## O que foi medido no X55 em 01/12/2026, com estes patches
//
// | Kernel                              | O que aconteceu                        |
// | ----------------------------------- | -------------------------------------- |
// | prístino                            | 24 tentativas sem abortar (a corrida   |
// |                                     | é estreita: o reset leva ~60 ms)       |
// | prístino + suspensão FORÇADA antes  | sistema inteiro travou — o mecanismo   |
// | do reset                            | é esse, e não atinge só a GPU          |
// | patch, reset OK                     | `reset_ret=0`, device ACTIVE com 1     |
// |                                     | referência, fence sinalizada em ~590 ms |
// | patch, reset FORÇADO a falhar       | `GPU reset failed: -110` e o app volta |
// |                                     | em 568 ms — não trava                  |
// | prístino, reset forçado a falhar    | app NUNCA volta (morto no `timeout`),  |
// |                                     | e o watchdog de hardware reiniciou o   |
// |                                     | aparelho                               |
//
// A primeira versão deste patch devolvia a referência de runtime PM logo
// depois do `panfrost_device_reset()` — e travava o aparelho no teste
// seguinte. `pm_runtime_put_autosuspend()` com o atraso vencido suspende o
// device NA CHAMADA, e as escritas seguintes (JOB_INT_MASK, resubmissão,
// reabilitação das interrupções) caem num device desligado. A referência tem
// de sobreviver até a última escrita de registrador do reset.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ROOT } from "../scripts/lib/devices.mjs";

const NOME = "panfrost-reset-pm-e-falha.patch";

/** Aparelhos com `CONFIG_DRM_PANFROST=y` — a invariante é o símbolo, não uma
 *  lista escrita à mão (§12.50: cobertura por caso num defeito de classe). */
function aparelhosComPanfrost() {
    const saida = [];
    const indice = JSON.parse(readFileSync(join(ROOT, "device/devices.json"), "utf8"));
    for (const dev of indice.devices ?? indice) {
        const pasta = join(ROOT, "device", dev.folder);
        const frag = join(pasta, "linux.fragment");
        if (!existsSync(frag)) continue;
        if (/^CONFIG_DRM_PANFROST=y$/m.test(readFileSync(frag, "utf8"))) {
            saida.push({ id: dev.id, pasta, device: JSON.parse(readFileSync(join(pasta, "device.json"), "utf8")) });
        }
    }
    return saida;
}

const comPanfrost = aparelhosComPanfrost();

function caminhoDoPatch(aparelho) {
    const declarado = (aparelho.device.kernelPatches ?? []).find((p) => p.includes(NOME));
    return declarado ? join(aparelho.pasta, declarado) : null;
}

test("todo aparelho com CONFIG_DRM_PANFROST=y aplica a correção do reset", () => {
    // Invariante, não lista: aparelho novo com panfrost entra sozinho. O X55 foi
    // o que pegou o defeito, e o R35S/X35H compartilham o mesmo driver.
    assert.ok(comPanfrost.length >= 3,
        `esperava ao menos 3 aparelhos com panfrost; achei ${comPanfrost.length}`);
    for (const a of comPanfrost) {
        const p = caminhoDoPatch(a);
        assert.ok(p, `${a.id}: não declara ${NOME} em kernelPatches — o defeito volta só nele`);
        assert.ok(existsSync(p), `${a.id}: o patch declarado não existe: ${p}`);
    }
});

test("as cópias do patch são idênticas byte a byte", () => {
    // O esquema recusa `..` em kernelPatches (caminho relativo seguro), então o
    // patch mora na pasta de cada aparelho. Três cópias divergem na primeira
    // correção — o teste torna a divergência impossível de passar no CI.
    const hashes = new Map();
    for (const a of comPanfrost) {
        const p = caminhoDoPatch(a);
        if (!p) continue;
        const h = execFileSync("sha256sum", [p], { encoding: "utf8" }).split(" ")[0];
        hashes.set(a.id, h);
    }
    const unicos = new Set(hashes.values());
    assert.equal(unicos.size, 1,
        "as cópias divergiram: " + [...hashes].map(([id, h]) => `${id}=${h.slice(0, 12)}`).join(" "));
});

test("o patch mantém a GPU ligada em volta do reset", () => {
    const p = caminhoDoPatch(comPanfrost[0]);
    const texto = readFileSync(p, "utf8");

    // A referência de runtime PM tem de vir ANTES do reset e ser devolvida
    // DEPOIS da ÚLTIMA escrita de registrador — não logo após o
    // `panfrost_device_reset()`.
    //
    // Isto foi medido, não deduzido: a primeira versão devolvia a referência
    // logo depois do reset e o aparelho travou inteiro na rodada seguinte.
    const iGet = texto.indexOf("+\tget_ret = pm_runtime_resume_and_get(pfdev->dev);");
    const iReset = texto.indexOf("+\t\treset_ret = panfrost_device_reset(pfdev);");
    const iPut = texto.indexOf("+\tif (!get_ret)\n+\t\tpm_runtime_put_autosuspend(pfdev->dev);");
    const iResub = texto.indexOf("+\tif (!reset_ret) {");
    const iMask = texto.indexOf("+\tjob_write(pfdev, JOB_INT_MASK,");

    assert.ok(iGet > 0, "o patch não toma a referência de runtime PM (pm_runtime_resume_and_get)");
    assert.ok((iReset > iGet), "a referência tem de ser tomada ANTES do panfrost_device_reset");
    assert.ok((iPut > iReset), "a referência tem de ser devolvida DEPOIS do reset");
    assert.ok((iPut > iResub && iPut > iMask),
        "a referência tem de sobreviver à resubmissão e à reabilitação das interrupções: " +
        "devolvê-la logo após o reset suspende o device e as escritas seguintes abortam");

    // A devolução é guardada por `get_ret`, não por `reset_ret`: com
    // `reset_ret`, um reset que falha vazaria a referência e a GPU nunca mais
    // suspenderia (bateria).
    assert.match(texto, /^\+\tif \(!get_ret\)$/m,
        "a devolução da referência tem de ser guardada por get_ret");

    // `_and_get` e não `get_sync`: em falha o helper já devolve a referência.
    assert.doesNotMatch(texto, /\+.*pm_runtime_get_sync\(pfdev->dev\)/,
        "usar get_sync sem tratar a falha desbalanceia a contagem de runtime PM");

    // O comentário tem de dizer POR QUE, senão a próxima pessoa "simplifica".
    assert.match(texto, /synchronous external abort/);
    assert.match(texto, /GPU_INT_RAWSTAT/);
});

test("o reset falho é propagado e a resubmissão não roda nele", () => {
    const p = caminhoDoPatch(comPanfrost[0]);
    const texto = readFileSync(p, "utf8");

    // `panfrost_device_reset` passa a devolver o erro do soft reset.
    assert.match(texto, /^-void panfrost_device_reset\(struct panfrost_device \*pfdev\)/m);
    assert.match(texto, /^\+int panfrost_device_reset\(struct panfrost_device \*pfdev\)/m);
    assert.match(texto, /^\+int panfrost_device_reset\(struct panfrost_device \*pfdev\);/m,
        "o protótipo no cabeçalho tem de casar com a definição");

    // Sem resubmissão num GPU morto: ela reescreveria registradores de job no
    // mesmo device que abortou, e o app ficaria preso (§12.45 ao contrário).
    assert.match(texto, /^\+\tif \(!reset_ret\) \{$/m,
        "a resubmissão tem de estar guardada por `!reset_ret`");
    assert.match(texto, /signals their fences|sinaliza as fences|ECANCELED/,
        "o comentário tem de dizer que sem resubmissão a fence é sinalizada com erro");

    // A recuperação NÃO pode ser condicionada: o upstream sempre religou a GPU
    // e reprogramou a MMU, mesmo com o soft reset estourado. Condicionar isso
    // foi a primeira versão do patch, e ela piorava o estado do device.
    // Elas têm de aparecer como CONTEXTO (prefixo de um espaço), nunca como
    // linha `+`/`-`: é isso que prova que a recuperação ficou idêntica ao
    // upstream em vez de condicionada.
    assert.doesNotMatch(
        texto,
        /^[+-]\tpanfrost_(gpu_power_on|mmu_reset|job_enable_interrupts)\(pfdev\);/m,
        "power_on/mmu_reset/interrupções têm de continuar incondicionais, como no upstream");
    assert.match(texto, /^ \tpanfrost_gpu_power_on\(pfdev\);$/m,
        "power_on tem de estar no patch como linha de contexto");
});

test("o patch APLICA numa fonte limpa (dry-run)", () => {
    // A armadilha que já custou um build neste repositório (§12.39): patch
    // gerado contra árvore JÁ patcheada não aplica, e o `a/` do diff esconde o
    // motivo. O tarball é o mesmo que o build baixa.
    const fonte = join(process.env.HOME ?? "", ".cache/giochi-system/dl/linux/linux-6.12.tar.xz");
    if (!existsSync(fonte)) {
        // Sem o tarball não há como provar — e pular em silêncio seria o defeito.
        console.warn(`  (pulado: ${fonte} não existe)`);
        return;
    }
    const tmp = mkdtempSync(join(tmpdir(), "giochi-dryrun-panfrost-"));
    try {
        execFileSync("tar", ["-xJf", fonte, "--strip-components=1", "-C", tmp,
            "linux-6.12/drivers/gpu/drm/panfrost/panfrost_job.c",
            "linux-6.12/drivers/gpu/drm/panfrost/panfrost_device.c",
            "linux-6.12/drivers/gpu/drm/panfrost/panfrost_device.h"]);
        const p = caminhoDoPatch(comPanfrost[0]);
        const out = execFileSync("patch", ["-p1", "--dry-run", "-i", p],
            { cwd: tmp, encoding: "utf8" });
        assert.match(out, /checking file drivers\/gpu\/drm\/panfrost\/panfrost_job\.c/);
        assert.ok(!/FAILED|fuzz/i.test(out), out);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("o kernel dos três aparelhos continua com o panfrost ligado (=y)", async () => {
    // O patch mexe no driver, não na configuração — mas se alguém desligar o
    // panfrost o defeito some "por acidente" (e a GPU vai para o softpipe,
    // §12.51). Prender os dois lados evita a correção que esconde a regressão.
    const { readFile } = await import("node:fs/promises");
    for (const a of comPanfrost) {
        const frag = await readFile(join(a.pasta, "linux.fragment"), "utf8");
        assert.match(frag, /^CONFIG_DRM_PANFROST=y$/m, `${a.id}: CONFIG_DRM_PANFROST=y sumiu`);
        assert.doesNotMatch(frag, /^CONFIG_DRM_PANFROST=m$/m,
            `${a.id}: =m não carrega sem autoload (§12.43)`);
    }
});
