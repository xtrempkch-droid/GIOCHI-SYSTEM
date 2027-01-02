// O manifesto e o tutorial para criadores de jogos.
//
// Eles são a ponte entre este repositório e quem faz jogos: se a matriz de
// aparelhos divergir do `device.json`, ou se o exemplo de `forge.json` passar a
// ser inválido, o criador descobre do jeito caro — no aparelho, com o jogo
// classificado como Incompatível ou quebrado. Estes testes prendem os dois
// documentos contra a árvore real.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const MANIFESTO = path.join(RAIZ, "docs/manifesto-portabilidade.md");
const TUTORIAL = path.join(RAIZ, "docs/tutorial-portar-jogo.md");
const INDICE = path.join(RAIZ, "docs/README.md");

function ler(p) {
    return readFileSync(p, "utf8");
}

function blocoJson(texto, marcador) {
    const re = /```json\n([\s\S]*?)\n```/g;
    const blocos = [];
    let m;
    while ((m = re.exec(texto))) blocos.push({ texto: m[1], inicio: m.index });
    if (marcador) {
        const idx = texto.indexOf(marcador);
        const achado = blocos.find((b) => b.inicio > idx);
        assert.ok(achado, `não achei bloco JSON depois de "${marcador}"`);
        return JSON.parse(achado.texto);
    }
    return blocos.map((b) => JSON.parse(b.texto));
}

test("o índice aponta para o manifesto e para o tutorial", () => {
    const indice = ler(INDICE);
    assert.match(indice, /\[Manifesto de portabilidade\]\(manifesto-portabilidade\.md\)/);
    assert.match(indice, /\[Tutorial: portar um jogo para o Giochi\]\(tutorial-portar-jogo\.md\)/);
    assert.ok(existsSync(MANIFESTO));
    assert.ok(existsSync(TUTORIAL));
});

test("a matriz do manifesto bate com o device.json dos três aparelhos", () => {
    const manifesto = ler(MANIFESTO);
    const x55 = JSON.parse(ler(path.join(RAIZ, "device/powkiddy x55/device.json")));
    const x35h = JSON.parse(ler(path.join(RAIZ, "device/powkiddy x35h/device.json")));
    const r35s = JSON.parse(ler(path.join(RAIZ, "device/r35s/device.json")));

    assert.equal(x55.panel.width, 720);
    assert.equal(x55.panel.height, 1280);
    assert.equal(x55.panel.rotation, 270);
    assert.equal(x55.panel.renderScale, 0.5625);

    for (const p of [x35h.panel, r35s.panel]) {
        assert.equal(p.width, 640);
        assert.equal(p.height, 480);
        assert.equal(p.rotation ?? 0, 0);
        assert.equal(p.renderScale ?? 1, 1);
    }

    for (const texto of ["720×1280", "640×480", "270°", "0.5625", "1968 MB", "964 MB", "981 MiB"]) {
        assert.ok(manifesto.includes(texto), `o manifesto não cita "${texto}" — a matriz ficou velha`);
    }
    // Se um aparelho mudar de painel/rotação/escala, este teste obriga a
    // atualizar a matriz em vez de deixar o criador ler um número errado.
    assert.match(manifesto, /Powkiddy X55[\s\S]*Powkiddy X35H[\s\S]*R35S/);
});

test("os exemplos de metadata.json e forge.json são JSON válido e seguem os schemas", () => {
    const tutorial = ler(TUTORIAL);
    const metadados = blocoJson(tutorial, "### 4.1 `metadata.json`");
    assert.equal(metadados.title, "Meu Jogo");
    assert.equal(metadados.arch, "aarch64");
    assert.equal(metadados.runtime, "native");
    assert.equal(metadados.kind, "game");
    assert.match(metadados.version, /^\d+\.\d+\.\d+$/);
    assert.match(metadados.entrypoint, /^bin\//);
    const permitidosMeta = new Set([
        "title", "developer", "version", "arch", "runtime", "entrypoint",
        "graphics_api", "buttons_map", "releaseYear", "category", "slug",
        "license", "licenseUrl", "kind",
    ]);
    for (const k of Object.keys(metadados)) {
        assert.ok(permitidosMeta.has(k), `metadata.json do tutorial tem campo fora do schema: ${k}`);
    }

    const forges = blocoJson(tutorial).filter((j) => Object.hasOwn(j, "graphics_api_min"));
    assert.ok(forges.length >= 1, "o tutorial não traz exemplo de forge.json");
    const permitidosForge = new Set([
        "arch", "runtime", "graphics_api_min", "graphics_api_fallback",
        "godot_version", "ram_min_mb", "vram_min_mb", "display_min_width",
        "display_min_height", "touchscreen_required",
    ]);
    for (const forge of forges) {
        assert.equal(forge.runtime, "native", "o exemplo tem de usar runtime native");
        assert.notEqual(forge.graphics_api_min, "vulkan", "vulkan é sempre incompatível no padrão");
        assert.ok(["none", "gles2", "gles3"].includes(forge.graphics_api_min));
        assert.equal(forge.touchscreen_required, false);
        for (const k of Object.keys(forge)) {
            assert.ok(permitidosForge.has(k), `forge.json do tutorial tem campo fora do schema: ${k}`);
        }
    }
});

test("o tutorial preserva as armadilhas medidas que motivaram o documento", () => {
    const tutorial = ler(TUTORIAL);
    const manifesto = ler(MANIFESTO);
    const obrigatorios = [
        // default sem forge.json = godot/gles3 -> incompatível num jogo nativo
        /runtime: godot/,
        // gravação do pacote apaga a pasta do jogo
        /rm -rf/,
        // START+B manda SIGKILL no filho direto
        /SIGKILL/,
        // wrapper precisa de exec
        /exec \/usr\/bin\/giochi-compat/,
        // saves fora da pasta do pacote, no /user
        /\/user\/\.config\/giochi\//,
        // relógio em 2017 quebra HTTPS
        /CERTIFICATE_VERIFY_FAILED/,
        // ARMv8.0 / R35S
        /ARMv8\.0/,
        /verifica-lse\.mjs/,
        // entrada: um controle, um caminho
        /Giochi Gamepad/,
        // rotação: fonte e armadilha
        /painel_graus/,
        /fb0\/rotate/,
    ];
    for (const re of obrigatorios) {
        assert.match(tutorial, re, `o tutorial perdeu a explicação que casa com ${re}`);
    }
    for (const re of [/Vulkan/, /640×480/, /Giochi Gamepad/, /fb0\/rotate/, /ARMv8\.0/]) {
        assert.match(manifesto, re, `o manifesto perdeu ${re}`);
    }
    // O que não foi medido tem de estar declarado (a regra é a do §12.30/AGENTS).
    assert.match(tutorial, /não foi medido/i);
    assert.match(manifesto, /não existe/i);
});

test("os links locais dos dois documentos existem no repositório", () => {
    for (const arq of [MANIFESTO, TUTORIAL, INDICE]) {
        const texto = ler(arq);
        for (const m of texto.matchAll(/\]\(([^)]+)\)/g)) {
            const alvo = m[1];
            if (/^https?:/.test(alvo)) continue;
            const caminho = alvo.split("#")[0];
            if (!caminho) continue;
            const absoluto = path.resolve(path.dirname(arq), caminho);
            assert.ok(existsSync(absoluto), `${path.relative(RAIZ, arq)} aponta para arquivo inexistente: ${alvo}`);
        }
    }
});
