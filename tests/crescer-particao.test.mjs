// O crescimento da partição de dados no PRIMEIRO BOOT — e a comparação
// filesystem × partição que faltava (issue #8).
//
// ## O problema
//
// A `.img` tem 2 GiB (o GitHub recusa asset ≥ 2 GiB), então a p3 nasce com
// ~704 MiB **mesmo num cartão de 120 GB**. O `--grow` do `flash-sd.sh` cobre
// quem grava com ele — mas quem grava com `dd` puro, balenaEtcher ou Raspberry
// Pi Imager fica com 704 MiB e 99% do cartão sem uso.
//
// O aparelho resolve sozinho no primeiro boot: lê o tamanho real do disco,
// cresce a p3 até o fim e ajusta o filesystem.
//
// ## A segunda metade (issue #8, 01/12/2026)
//
// Crescer a TABELA não basta. O `mkfs`/`resize2fs` operam sobre o device que o
// **kernel** enxerga, e crescer a tabela de um disco com partição em uso
// costuma falhar com EBUSY. Mesmo assim o script antigo rodava o `mkfs` — que
// formatava o tamanho VELHO — e a X55 ficou com **115 GiB de partição e 702 MiB
// de exFAT**. `df` mostrava 702 MiB, `/proc/partitions` mostrava 115 GiB, e o
// espaço entre os dois não era alcançável por arquivo nenhum.
//
// Agora o script compara **filesystem × partição** todo boot, e:
//   - se o kernel ainda não releu a tabela, NÃO mexe no filesystem (próximo boot);
//   - ext4 cresce com `resize2fs`, preservando;
//   - exFAT/FAT reformata só se estiver vazio, e diz os dois tamanhos quando não.
//
// ## Por que estes testes existem
//
// Crescer partição é a operação mais destrutiva que o sistema faz sozinho. Um
// erro aqui não gera mensagem: gera cartão sem tabela, ou save de jogo apagado.
// E o modo de falha é silencioso — medido numa bancada, o `fdisk` do busybox
// criou uma partição de **512 bytes** em vez de 1 GiB, sem erro nenhum.
//
// Por isso a implementação escreve os 4 bytes da entrada do MBR direto, e é
// isso que se testa: a posição, o little-endian e a conta.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync,
    openSync, readSync, writeSync, closeSync, statSync, truncateSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const SCRIPT = path.join(ROOT, "device/common/rootfs-overlay/etc/init.d/S20userdata");
const FRAGMENT = path.join(ROOT, "config/common.fragment");

const SETOR = 512;
const ENTRADA_3 = 0x1BE + 16 * 2;   // 0x1DE
const MIB = 1024 * 1024;

/** Cria um "cartão" com o layout da imagem, e um disco de tamanho escolhido.
 *
 *  Devolve DOIS arquivos, como no aparelho: `disco` (a tabela de partições) e
 *  `parte` (a p3, onde mora o superbloco). O script real lê a tabela do disco
 *  e o filesystem da partição; usar um arquivo só faria o superbloco cair em
 *  cima do MBR, e o teste mediria a colisão.
 */
function cartao({ discoGib = 4, p3Setores = 1441792, fsTipo = null, fsSetores = null } = {}) {
    const raiz = mkdtempSync(path.join(tmpdir(), "giochi-grow-"));
    const disco = path.join(raiz, "disco");
    writeFileSync(disco, "");            // truncateSync exige que exista
    truncateSync(disco, discoGib * 1024 ** 3);

    // Tabela no mesmo formato do make-sd-image.sh
    const fd = openSync(disco, "r+");
    const buf = Buffer.alloc(512);
    buf.writeUInt32LE(0x47494f43, 440);   // disk id
    const escreve = (n, start, size, tipo, boot) => {
        const o = 0x1BE + 16 * (n - 1);
        buf[o] = boot ? 0x80 : 0x00;
        buf[o + 1] = 0xfe; buf[o + 2] = 0xff; buf[o + 3] = 0xff;  // CHS start
        buf[o + 4] = tipo;
        buf[o + 5] = 0xfe; buf[o + 6] = 0xff; buf[o + 7] = 0xff;  // CHS end
        buf.writeUInt32LE(start, o + 8);
        buf.writeUInt32LE(size, o + 12);
    };
    escreve(1, 131072, 524288, 0x0c, true);       // p1 FAT32, 256 MiB
    escreve(2, 655360, 2097152, 0x83, false);     // p2 ext4, 1024 MiB
    escreve(3, 2752512, p3Setores, 0x83, false);  // p3 dados
    buf[510] = 0x55; buf[511] = 0xaa;
    // writeSync e NÃO writeFileSync: o arquivo já foi truncado no tamanho do
    // disco, e `writeFileSync` truncaria de volta para 512 bytes.
    writeSync(fd, buf, 0, 512, 0);
    closeSync(fd);

    // A p3 como device próprio. O nome termina em dígito porque o script tira
    // o número da partição do fim do nome (`mmcblk1p3` -> 3).
    const parte = path.join(raiz, "parte3");
    writeFileSync(parte, "");
    truncateSync(parte, p3Setores * SETOR);
    if (fsTipo) gravarSuperbloco(parte, fsTipo, (fsSetores ?? p3Setores) * SETOR);

    return { raiz, img: disco, disco, parte, limpar: () => rmSync(raiz, { recursive: true, force: true }) };
}

/** Escreve um superbloco VÁLIDO do tipo pedido, com o tamanho pedido.
 *
 *  É o que o script lê para comparar filesystem × partição sem montar. Os
 *  offsets são os do formato de verdade — conferidos em 01/12/2026 criando os
 *  três filesystems com `mkfs` e lendo de volta com o `busybox od`. */
function gravarSuperbloco(arquivo, tipo, bytes) {
    const b = Buffer.alloc(2048);
    if (tipo === "ext4") {
        b[1080] = 0x53; b[1081] = 0xef;                        // magic
        b.writeUInt32LE(Math.floor(bytes / 4096), 1024 + 4);   // s_blocks_count_lo
        b.writeUInt32LE(2, 1024 + 0x18);                       // s_log_block_size = 2 (4 KiB)
    } else if (tipo === "exfat") {
        b.write("EXFAT", 3, "latin1");
        b[108] = 9;                                            // bytes/setor = 512
        b.writeUInt32LE(Math.floor(bytes / 512), 72);          // VolumeLength (low)
        b.writeUInt32LE(0, 76);                                // VolumeLength (high)
    } else if (tipo === "vfat") {
        b.write("FAT32", 82, "latin1");
        b.writeUInt16LE(512, 11);                              // bytes/setor
        b.writeUInt32LE(Math.floor(bytes / 512), 32);          // total de setores
    }
    const fd = openSync(arquivo, "r+");
    writeSync(fd, b, 0, b.length, 0);
    closeSync(fd);
}

function lerSetor0(img) {
    const fd = openSync(img, "r");
    const b = Buffer.alloc(512);
    readSync(fd, b, 0, 512, 0);
    closeSync(fd);
    return b;
}

function lerEntrada3(img) {
    const b = lerSetor0(img).subarray(ENTRADA_3, ENTRADA_3 + 16);
    return { lbaIni: b.readUInt32LE(8), tamanho: b.readUInt32LE(12), tipo: b[4] };
}

/**
 * A lógica de crescimento da TABELA, extraída do script e adaptada a um arquivo
 * comum. O que se testa aqui é a conta e os bytes — a parte que não pode errar.
 */
function crescerPorArquivo(img, { tamanhoDiscoSetores } = {}) {
    const setores = tamanhoDiscoSetores ?? Math.floor(statSync(img).size / SETOR);
    const { lbaIni, tamanho } = lerEntrada3(img);
    const novo = setores - lbaIni - 2048;
    if (novo <= tamanho) return { cresceu: false, lbaIni, tamanho, novo };
    const b = Buffer.alloc(4);
    b.writeUInt32LE(novo, 0);
    execFileSync("dd", [
        `of=${img}`, "bs=1", `seek=${ENTRADA_3 + 12}`,
        "conv=notrunc", "status=none",
    ], { input: b });
    return { cresceu: true, lbaIni, tamanho, novo };
}

test("cresce a p3 até o fim do disco, na entrada CERTA do MBR", () => {
    // A posição é o que mais importa: escrever 4 bytes no offset errado
    // corrompe a tabela inteira e o cartão deixa de bootar. Medido numa
    // bancada: o `fdisk` do busybox criou uma partição de 512 bytes sem erro.
    const c = cartao({ discoGib: 4 });
    try {
        const antes = lerEntrada3(c.disco);
        assert.equal(antes.lbaIni, 2752512);
        assert.equal(antes.tamanho, 1441792);

        const r = crescerPorArquivo(c.disco);
        assert.ok(r.cresceu, "não cresceu com disco de 4 GiB");

        const depois = lerEntrada3(c.disco);
        assert.equal(depois.lbaIni, antes.lbaIni, "o LBA inicial da p3 mudou — não pode");
        assert.equal(depois.tipo, antes.tipo, "o tipo da partição mudou — não pode");
        assert.equal(depois.tamanho, r.novo, "o tamanho escrito não é o calculado");

        // A conta: fim do disco menos o início da p3, com 1 MiB de margem.
        assert.equal(depois.tamanho, Math.floor(4 * 1024 ** 3 / SETOR) - 2752512 - 2048);

        // E a p3 não pode passar do fim do disco.
        assert.ok(depois.tamanho + depois.lbaIni <= 4 * 1024 ** 3 / SETOR,
            "a p3 passou do fim do disco — a tabela ficaria inválida");
    } finally {
        c.limpar();
    }
});

test("as outras entradas do MBR ficam intactas", () => {
    // Corromper a p1 (boot) ou a p2 (sistema) por um offset errado é o pior
    // resultado possível: o aparelho não liga mais.
    const c = cartao({ discoGib: 4 });
    try {
        const antes = lerSetor0(c.disco).subarray(0x1BE, 0x1BE + 32);
        crescerPorArquivo(c.disco);
        const depois = lerSetor0(c.disco).subarray(0x1BE, 0x1BE + 32);
        assert.deepEqual(depois, antes, "p1 ou p2 foram alteradas — só a p3 pode mudar");

        const b = lerSetor0(c.disco).subarray(510, 512);
        assert.deepEqual([...b], [0x55, 0xaa], "a assinatura 0x55AA do MBR sumiu");
    } finally {
        c.limpar();
    }
});

test("não cresce quando já está no tamanho (ou é maior)", () => {
    // Idempotência: rodar de novo em todo boot não pode mexer em nada. Sem
    // isso, cada boot reescreveria a tabela.
    const c = cartao({ discoGib: 4, p3Setores: 8388608 });  // p3 = 4 GiB inteiro
    try {
        const antes = lerEntrada3(c.disco);
        const r = crescerPorArquivo(c.disco);
        assert.equal(r.cresceu, false, "cresceu sem precisar");
        assert.deepEqual(lerEntrada3(c.disco), antes);
    } finally {
        c.limpar();
    }
});

test("disco MAIOR que a partição: cresce de novo (trocou de cartão)", () => {
    // O usuário gravou a imagem num cartão de 128 GB depois de rodar num de
    // 4 GB. A p3 fica com o tamanho do cartão antigo.
    const c = cartao({ discoGib: 4 });
    try {
        crescerPorArquivo(c.disco);
        const apos1 = lerEntrada3(c.disco);
        truncateSync(c.disco, 16 * 1024 ** 3);
        const r2 = crescerPorArquivo(c.disco);
        assert.ok(r2.cresceu, "não cresceu ao trocar para um cartão maior");
        assert.ok(lerEntrada3(c.disco).tamanho > apos1.tamanho);
    } finally {
        c.limpar();
    }
});

test("o script usa ext4 + resize2fs (preserva) e reformata exFAT/FAT", () => {
    const t = readFileSync(SCRIPT, "utf8");
    assert.match(t, /resize2fs/, "não usa resize2fs no caso ext4");
    assert.match(t, /mkfs\.exfat/, "não reformata exFAT");
    assert.match(t, /mkfs\.vfat/, "não reformata FAT32");
    assert.match(t, /ext4\)/, "não separa o caso ext4");
    assert.match(t, /exfat\|vfat\)/, "não separa o caso exFAT/FAT");
});

test("com dados do usuário na p3, NÃO reformata — avisa e não mexe", () => {
    // O caso que apaga o save de alguém. Se a partição tem qualquer coisa além
    // das quatro pastas, do marcador e do LEIA-ME, crescer seria destrutivo.
    const t = readFileSync(SCRIPT, "utf8");
    // A lista mudou de forma na issue #19 (`_esperado='...'`, numa variável, para
    // o teste conseguir lê-la); o que importa é o CONTEÚDO — e ele agora inclui
    // as três pastas que o sistema cria, senão todo cartão grande fica em 702 MiB.
    const m = t.match(/_esperado='([^']+)'/);
    assert.ok(m, "a lista do que é 'vazio' tem de estar numa variável `_esperado=`");
    for (const nome of ["games", "apps", "musica", "ports", "giochi-user", "LEIA-ME"]) {
        assert.ok(m[1].includes(nome), `a whitelist perdeu '${nome}'`);
    }
    assert.match(t, /não vou apagar|nao vou apagar/,
        "tem de dizer que não apaga, em vez de falhar calado");
    assert.match(t, /regrave com --grow|--grow/,
        "tem de dar a saída para quem quer o espaço assim mesmo");
});

test("só a p3 do cartão do sistema é crescida — nunca um cartão alheio", () => {
    // Mexer na partição do segundo cartão apagaria o save de outra pessoa, e o
    // usuário formatou aquele cartão no tamanho que quis.
    const linhas = readFileSync(SCRIPT, "utf8").split("\n");
    const iDef = linhas.findIndex((l) => l.startsWith("crescer_particao_dados()"));
    const iChamada = linhas.findIndex((l, i) => i > iDef && /crescer_particao_dados\s+"\$/.test(l));
    assert.ok(iChamada > iDef, "o script define a função mas nunca a chama");

    const contexto = linhas.slice(iDef, iChamada + 1).join("\n");
    assert.match(contexto, /if \[ -n "\$ROOT_CARD" \] && \[ -n "\$ROOT_PARTICAO" \]/,
        "a chamada tem de estar guardada por ROOT_CARD/ROOT_PARTICAO — " +
        "sem isso o segundo cartão também seria crescido");
    assert.doesNotMatch(linhas.slice(iDef, iChamada + 1).join("\n"), /achar_e_montar_dados\s*$/m,
        "a chamada tem de ser antes do mount, com a partição desmontada");
});

test("os pacotes estão no common: MKFS_FAT, RESIZE2FS e EXFATPROGS", () => {
    // `BR2_PACKAGE_DOSFSTOOLS=y` sozinho NÃO instala `mkfs.vfat` — é subopção,
    // e o padrão é nenhuma. Medido no target do R35S: mkfs.ext4 e e2fsck
    // existiam, `resize2fs` e `mkfs.vfat` não. É o §12.16 na letra.
    const f = readFileSync(FRAGMENT, "utf8");
    assert.match(f, /^BR2_PACKAGE_DOSFSTOOLS_MKFS_FAT=y$/m,
        "sem MKFS_FAT não há mkfs.vfat — o pacote sozinho não o instala");
    assert.match(f, /^BR2_PACKAGE_E2FSPROGS_RESIZE2FS=y$/m,
        "sem RESIZE2FS o ext4 só cresceria reformatando");
    assert.match(f, /^BR2_PACKAGE_EXFATPROGS=y$/m,
        "sem exfatprogs não há como reformatar a p3 exFAT no aparelho");
});

test("o tamanho é reportado em MiB, não em GiB (bug de unidade corrigido)", () => {
    // Erro meu na primeira versão: `setores / 2 / 1024` dá MiB, e eu rotulava
    // GiB. A p3 de 704 MiB aparecia como "704 GiB" — número absurdo que
    // esconde a informação em vez de dar. Mesma família do §12.63.
    const t = readFileSync(SCRIPT, "utf8");
    assert.match(t, /_atual_mib=\$\(\( _lba_tam \/ 2 \/ 1024 \)\)/,
        "a conta de MiB tem de ser setores/2/1024");
    assert.doesNotMatch(t, /\$\{_atual_gib\}|\$\{_novo_gib\}/,
        "sobrou variável rotulada GiB com valor de MiB");
});

test("compara filesystem × partição, não só partição × disco (issue #8)", () => {
    // A comparação que faltava. Só "partição × disco" deixa passar o estado da
    // X55: partição no tamanho máximo, filesystem de 702 MiB.
    const t = readFileSync(SCRIPT, "utf8");
    assert.match(t, /tamanho_fs_setores/, "não há leitura do tamanho do filesystem");
    assert.match(t, /filesystem × partição/, "o log não nomeia a comparação");
    assert.match(t, /o kernel ainda vê a partição/, "não confere o tamanho que o kernel enxerga");
    assert.match(t, /ajustado no próximo boot/, "não diz que o ajuste fica para o próximo boot");
});

// ─────────────────────────────────────────────────────────────────────────────
// Integração: roda a FUNÇÃO REAL do script, não uma reimplementação.
//
// Os testes acima provam a conta e os bytes com uma cópia da lógica em JS. Isso
// é o "mock mais generoso que o alvo" que já custou caro neste projeto duas
// vezes (§44, §46): o teste aprova o que o autor *quis* escrever, não o que o
// script faz. Aqui as funções são extraídas do arquivo entre sentinelas e
// executadas por um `sh` de verdade, com `mount`/`resize2fs`/`mkfs.*` falsos
// que registram a chamada E atualizam o superbloco.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fecha o bloco extraído com a quantidade de `}` que falta.
 *
 * O `begin`/`end` de cada bloco está numa posição diferente em relação à chave
 * de fechamento: no helper o `}` fica ANTES do `end`, na função principal fica
 * DEPOIS. Acrescentar `}` sempre dava "syntax error" num dos dois, e a mensagem
 * aponta para o arquivo gerado, não para o teste.
 */
function fechar(bloco) {
    const abre = (bloco.match(/\{/g) || []).length;
    const fecha = (bloco.match(/\}/g) || []).length;
    return bloco + "}".repeat(Math.max(0, abre - fecha)) + "\n";
}

/** Extrai as funções de MBR, de tamanho de filesystem e o crescimento. */
function funcaoReal({ parte, disco }) {
    const texto = readFileSync(SCRIPT, "utf8");

    const iIni = texto.indexOf("# giochi-system:grow:begin");
    const iFim = texto.indexOf("# giochi-system:grow:end");
    assert.ok(iIni > 0 && iFim > iIni, "as sentinelas grow:begin/end sumiram do script");
    const iCabeca = texto.lastIndexOf("\ncrescer_particao_dados() {", iIni);
    assert.ok(iCabeca > 0, "a definição de crescer_particao_dados não foi achada");

    // O helper do MBR mora antes da função, noutro bloco de sentinelas.
    const iMbrIni = texto.indexOf("# giochi-system:mbr:begin");
    const iMbrFim = texto.indexOf("# giochi-system:mbr:end");
    assert.ok(iMbrIni > 0 && iMbrFim > iMbrIni, "as sentinelas mbr:begin/end sumiram do script");
    const iHelper = texto.indexOf("gravar_tamanho_mbr() {", iMbrIni);
    assert.ok(iHelper > iMbrIni, "a definição do helper não foi achada depois do begin");
    const helper = texto.slice(iHelper, iMbrFim);

    // As funções de tamanho/leitura do filesystem — sem elas o script extraído
    // chama comando inexistente e o teste mede o harness, não o código.
    const iFsIni = texto.indexOf("# giochi-system:fs:begin");
    const iFsFim = texto.indexOf("# giochi-system:fs:end");
    assert.ok(iFsIni > 0 && iFsFim > iFsIni, "as sentinelas fs:begin/end sumiram do script");
    const iTfs = texto.indexOf("tamanho_fs_setores() {", iFsIni);
    assert.ok(iTfs > iFsIni, "tamanho_fs_setores não foi achada");
    const fsBloco = texto.slice(iTfs, iFsFim);

    let bloco = fechar(helper) + fechar(fsBloco) + fechar(texto.slice(iCabeca, iFim));

    // Os caminhos ABSOLUTOS das ferramentas de re-leitura também saem: sem isso
    // o `command -v /usr/sbin/partx` acharia o do HOST e o teste "sem
    // ferramenta" mediria a máquina de quem roda, não o script.
    for (const abs of ["/usr/sbin/partx", "/sbin/partx", "/usr/sbin/partprobe",
                       "/sbin/partprobe", "/usr/sbin/blockdev", "/sbin/blockdev"]) {
        bloco = bloco.split(abs).join(path.join(path.dirname(parte), "nao-existe"));
    }

    // O script fala com block devices; o teste fala com arquivos. As três
    // trocas são as ÚNICAS e estão declaradas aqui, para que o resto do corpo
    // seja o que roda no aparelho.
    const raiz = path.dirname(parte);
    bloco = bloco
        .replace(
            'cat "/sys/class/block/$_cartao/size" 2>/dev/null',
            `cat "${path.join(raiz, "size")}" 2>/dev/null`
        )
        .replace('_disco="/dev/$_cartao"', `_disco="${disco}"`)
        // O script monta num ponto fixo (`/run/giochi/p3-tmp`), que o teste não
        // pode criar — não roda como root.
        .replace(/_tmpmnt=\/run\/giochi\/p3-tmp/, `_tmpmnt=${path.join(raiz, "p3-tmp")}`)
        // O tamanho que o KERNEL enxerga: o sysfs do device de dados.
        .replace(
            '_s="$(cat "/sys/class/block/$1/size" 2>/dev/null || true)"',
            `_s="$(cat "${path.join(raiz, "partsize")}" 2>/dev/null || true)"`
        );

    assert.ok(bloco.includes(disco), "a troca do disco não pegou");
    assert.ok(bloco.includes("partsize"), "a troca do tamanho do kernel não pegou");
    return bloco;
}

/** PATH com os comandos do aparelho trocados por registradores de chamada.
 *
 *  Os falsos de `resize2fs`/`mkfs.*` também ATUALIZAM o superbloco: sem isso a
 *  segunda passada do script veria o filesystem pequeno de novo e reformataria
 *  a cada boot — o teste mediria o mock. */
function ferramentas(raiz, {
    montaOk = true, conteudo = "", temMkfs = true, relerOk = true, disco,
} = {}) {
    const bin = path.join(raiz, "bin");
    mkdirSync(bin, { recursive: true });
    const log = path.join(raiz, "chamadas.log");
    writeFileSync(log, "");

    const sh = (nome, corpo) => {
        const p = path.join(bin, nome);
        writeFileSync(p, `#!/bin/sh\n${corpo}\n`);
        execFileSync("chmod", ["+x", p]);
    };

    // Script auxiliar que escreve o superbloco do tamanho que o kernel enxerga.
    const gravar = path.join(raiz, "gravar-sb.mjs");
    writeFileSync(gravar, `
import { openSync, writeSync, closeSync, readFileSync } from "node:fs";
const [tipo, arquivo, partsize] = process.argv.slice(2);
const setores = Number(readFileSync(partsize, "utf8").trim());
const bytes = setores * 512;
const b = Buffer.alloc(2048);
if (tipo === "ext4") {
    b[1080] = 0x53; b[1081] = 0xef;
    b.writeUInt32LE(Math.floor(bytes / 4096), 1024 + 4);
    b.writeUInt32LE(2, 1024 + 0x18);
} else if (tipo === "exfat") {
    b.write("EXFAT", 3, "latin1");
    b[108] = 9;
    b.writeUInt32LE(Math.floor(bytes / 512), 72);
    b.writeUInt32LE(0, 76);
} else if (tipo === "vfat") {
    b.write("FAT32", 82, "latin1");
    b.writeUInt16LE(512, 11);
    b.writeUInt32LE(Math.floor(bytes / 512), 32);
}
const fd = openSync(arquivo, "r+");
writeSync(fd, b, 0, b.length, 0);
closeSync(fd);
`);

    const partsize = path.join(raiz, "partsize");
    for (const [nome, tipo] of [["resize2fs", "ext4"], ["mkfs.exfat", "exfat"], ["mkfs.vfat", "vfat"]]) {
        if (nome.startsWith("mkfs") && !temMkfs) continue;
        // O device é o ÚLTIMO argumento (o mkfs tem opções antes).
        sh(nome, [
            `echo "${nome} $*" >> "${log}"`,
            `for a in "$@"; do ult="$a"; done`,
            `"${process.execPath}" "${gravar}" ${tipo} "$ult" "${partsize}" >/dev/null 2>&1 || true`,
            `exit 0`,
        ].join("\n"));
    }

    // Ferramentas que pedem ao kernel para reler a tabela. Quando presentes,
    // copiam o tamanho da entrada 3 do MBR para o "sysfs" do teste. Com
    // `relerOk: false` elas NÃO existem no PATH — é o caso do R35S, que não
    // tem partx, partprobe nem blockdev.
    if (relerOk) {
        const corpo = [
            `echo "$(basename "$0") $*" >> "${log}"`,
            `dd if="${disco}" bs=1 skip=${ENTRADA_3 + 12} count=4 2>/dev/null | od -An -tu4 -N4 | tr -d ' ' > "${partsize}"`,
            `exit 0`,
        ].join("\n");
        for (const nome of ["partx", "partprobe", "blockdev"]) sh(nome, corpo);
    }

    sh("e2fsck", `echo "e2fsck $*" >> "${log}"; exit 0`);

    // `mount` simula o conteúdo: é o que decide se reformata ou não.
    const itens = conteudo.split("\n").filter(Boolean);
    const criaItens = itens
        .map((n) => `mkdir -p "$ult/${n}" 2>/dev/null || true`)
        .join("\n");
    sh("mount", [
        `echo "mount $*" >> "${log}"`,
        `for a in "$@"; do ult="$a"; done`,
        montaOk ? criaItens : `exit 32`,
        `exit 0`,
    ].join("\n"));

    sh("umount", `echo "umount $*" >> "${log}"; exit 0`);

    // PATH ISOLADO: só as ferramentas do utilitário mínimo, e só as nossas.
    // Sem isso, `command -v mkfs.exfat` acha o do HOST e o teste "sem mkfs"
    // mede a máquina de quem roda, não o script.
    const reais = [
        "dd", "od", "sed", "grep", "ls", "cat", "basename", "dirname",
        "mkdir", "rmdir", "tr", "head", "rm", "mv", "cp", "stat", "awk",
    ];
    for (const r of reais) {
        const origem = execFileSync("sh", ["-c", `command -v ${r}`], { encoding: "utf8" }).trim();
        execFileSync("ln", ["-sf", origem, path.join(bin, r)]);
    }

    return { bin, log, partsize, chamadas: () => readFileSync(log, "utf8") };
}

/** Roda a função real com o harness montado. */
function rodarFuncao({ parte, disco, tipo, ferramentas: f }) {
    const raiz = path.dirname(parte);
    const script = path.join(raiz, "harness.sh");
    writeFileSync(script, `#!/bin/sh
LABEL_PREFERIDO=GIOCHI_USER
log() { echo "LOG: $*"; }
${funcaoReal({ parte, disco })}
crescer_particao_dados "${parte}" "${tipo}"
echo "RC=$?"
`);
    execFileSync("chmod", ["+x", script]);
    return execFileSync("/bin/sh", [script], {
        encoding: "utf8",
        env: { ...process.env, PATH: f.bin },   // isolado: ver `ferramentas()`
    });
}

function bancada({
    discoGib = 4, tipo = "ext4", conteudo = "", montaOk = true, temMkfs = true,
    relerOk = true, p3Setores = 1441792, fsSetores = null,
} = {}) {
    const c = cartao({ discoGib, p3Setores, fsTipo: tipo, fsSetores });
    // O sysfs reporta setores de 512 em arquivos: `size` é o disco,
    // `partsize` é a partição como o KERNEL a vê (pode ficar para trás).
    writeFileSync(path.join(c.raiz, "size"), String(discoGib * 1024 ** 3 / SETOR) + "\n");
    writeFileSync(path.join(c.raiz, "partsize"), String(p3Setores) + "\n");
    const f = ferramentas(c.raiz, { montaOk, conteudo, temMkfs, relerOk, disco: c.disco });
    return {
        ...c, f,
        rodar: (t = tipo) => rodarFuncao({ parte: c.parte, disco: c.disco, tipo: t, ferramentas: f }),
    };
}

/** Tamanho da p3 na tabela do disco, em setores. */
const tamanhoDaTabela = (b) => lerEntrada3(b.disco).tamanho;

test("INTEGRAÇÃO: ext4 escreve o MBR e chama resize2fs", () => {
    // O caminho que preserva dados. Se `resize2fs` não for chamado, o MBR diz
    // 2,7 GiB e o filesystem continua com 704 MiB — `df` mente e o usuário
    // enche o cartão até dar "no space left" no meio de um save.
    const b = bancada({ tipo: "ext4" });
    try {
        const saida = b.rodar("ext4");
        const depois = lerEntrada3(b.disco);
        // O valor EXATO, não só "cresceu". Com `>` apenas, tirar a margem de
        // 1 MiB (2048 setores) passa despercebido — medido: a mutação M3
        // sobrevivia a 18/18.
        const esperado = Math.floor(4 * 1024 ** 3 / SETOR) - 2752512 - 2048;
        assert.equal(depois.tamanho, esperado,
            "o tamanho não é disco - lba_ini - margem(1 MiB). " +
            "Sem a margem, o último MiB fica fora do alinhamento do sfdisk.");

        const ch = b.f.chamadas();
        assert.match(ch, /resize2fs/, "não chamou resize2fs — o ext4 ficaria do tamanho antigo");
        assert.match(ch, /partx|partprobe|blockdev/, "não pediu ao kernel para reler a tabela");
        assert.doesNotMatch(ch, /mkfs/, "reformatou ext4 — perda de dados");
        assert.match(saida, /dados preservados/);
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: rodar duas vezes seguidas não muda nada na 2ª", () => {
    // O script roda em TODO boot. Sem a guarda, ele reescreveria a tabela e
    // reformataria o exFAT a cada boot — e no segundo boot a p3 já pode ter
    // dados do usuário, então a "reformatada" viraria perda de save.
    const b = bancada({ tipo: "exfat", conteudo: "games\napps\nmusica\nports\ngiochi-user" });
    try {
        b.rodar("exfat");
        const apos1 = lerEntrada3(b.disco);
        assert.ok(apos1.tamanho > 1441792, "a primeira passada não cresceu");

        writeFileSync(b.f.log, "");                 // zera o registro
        const saida2 = b.rodar("exfat");
        assert.deepEqual(lerEntrada3(b.disco), apos1,
            "a segunda passada mexeu no MBR — todo boot reescreveria a tabela");
        assert.equal(b.f.chamadas(), "",
            "a segunda passada chamou ferramenta (" + b.f.chamadas().trim() + "). " +
            "Com o filesystem já no tamanho da partição, não há o que fazer.");
        assert.doesNotMatch(saida2, /crescido|reformatado/,
            "a segunda passada disse que cresceu — não cresceu");
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: o caso real de 120 GB — p3 passa de 704 MiB para ~118 GiB", () => {
    // O pedido do dono do projeto: "sdcard de 120gb, redimensiona até
    // preencher". O número que importa é este, e não o de um cartão de 4 GiB.
    const b = bancada({ discoGib: 120, tipo: "ext4" });
    try {
        const saida = b.rodar("ext4");
        const p3 = lerEntrada3(b.disco);
        const mib = Math.floor(p3.tamanho / 2 / 1024);
        // 120 GiB = 122880 MiB. Menos 1344 MiB (p1+p2 deslocamento) e 1 MiB
        // de margem = 121535 MiB.
        assert.ok(mib > 121_000 && mib < 122_880,
            "p3 ficou com " + mib + " MiB; esperado ~121535 num cartão de 120 GiB");
        assert.match(saida, /p3 tem 704 MiB de 121\d{3} MiB possíveis/);
        assert.match(saida, /disco de 251658240 setores \(~120 GiB\)/);
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: exFAT vazia reformata e avisa que estava vazia", () => {
    // Primeiro boot: só as quatro pastas, o marcador e o LEIA-ME.
    const b = bancada({
        tipo: "exfat",
        conteudo: "games\napps\nmusica\nports\ngiochi-user\nLEIA-ME.txt",
    });
    try {
        const saida = b.rodar("exfat");
        assert.ok(lerEntrada3(b.disco).tamanho > 1441792, "o MBR não cresceu");
        const ch = b.f.chamadas();
        assert.match(ch, /mkfs\.exfat/, "não reformatou o exFAT");
        assert.doesNotMatch(ch, /resize2fs/, "chamou resize2fs num exFAT");
        assert.match(saida, /reformatado/);
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: as pastas do SISTEMA não bloqueiam o grow (issue #19)", () => {
    // Medido no R35S em 02/12/2026, imagem `main-32767e1`:
    //
    //   $ ls -A /user | grep -vxE 'games|apps|musica|ports|giochi-user|LEIA-ME.txt'
    //   .config
    //   .giochi
    //   home
    //
    // Os três são criados PELO SISTEMA no primeiro boot — `.config/giochi` e
    // `.giochi` pelo `giochi-init`, `home` pelo `garantir_home` do
    // `giochi-ports`. A whitelist não os conhecia, então o grow lia "o usuário
    // tem dados" e desistia: o cartão de 116 GiB ficava com 702 MiB para
    // sempre.
    //
    // A ordem é uma corrida, e é o que explica "funciona num aparelho e não no
    // outro": se o grow roda ANTES do init criar as três, reformata e cresce;
    // se o kernel precisou de reboot para reler a tabela, o grow roda na
    // SEGUNDA arrancada, encontra as três e desiste.
    const b = bancada({
        tipo: "exfat",
        conteudo: [
            "games", "apps", "musica", "ports", "giochi-user", "LEIA-ME.txt",
            ".config", ".giochi", "home",
        ].join("\n"),
    });
    try {
        const saida = b.rodar("exfat");
        assert.match(b.f.chamadas(), /mkfs\.exfat/,
            "as pastas do sistema bloquearam o grow — é o defeito da issue #19: " +
            "o cartão de 116 GiB fica com 702 MiB e nada diz por quê. Saída: " + saida);
        assert.match(saida, /reformatado/);
        assert.ok(lerEntrada3(b.disco).tamanho > 1441792, "o MBR não cresceu");
    } finally {
        b.limpar();
    }
});

test("a whitelist do grow cobre toda pasta que o SISTEMA cria no /user", async () => {
    // O caso acima usa nomes literais; este compara com QUEM CRIA. Pasta nova
    // criada pelo init/post-build que não entre na whitelist volta a fazer o
    // cartão parecer cheio em 702 MiB — e o sintoma aparece só no aparelho,
    // meses depois, num cartão grande.
    const script = await readFile(
        path.join(ROOT, "device/common/rootfs-overlay/etc/init.d/S20userdata"), "utf8");
    const m = script.match(/_esperado='([^']+)'/);
    assert.ok(m, "não achei a whitelist `_esperado=` no S20userdata");
    const lista = m[1];

    for (const pasta of [".config", ".giochi", "home"]) {
        assert.match(lista, new RegExp(pasta.replace(".", "\\.")),
            `a whitelist não cobre '${pasta}', que o sistema cria no primeiro boot`);
    }

    // E o inverso: toda pasta que o post-build cria em /user tem de estar lá.
    const post = await readFile(path.join(ROOT, "scripts/post-build.sh"), "utf8");
    const blocoUser = post.slice(
        Math.max(post.indexOf("/user/games"), post.indexOf('"$TARGET_DIR/user"')),
        post.indexOf("/user/games") + 2000,
    );
    const criadas = [...new Set(
        [...blocoUser.matchAll(/\/user\/([A-Za-z0-9_.-]+)/g)].map((x) => x[1]),
    )];

    // ALTERNATIVA INTEIRA, não substring. A primeira versão usava
    // `lista.includes(pasta)`, e `\.config` satisfazia a pergunta por `config`
    // — o gate passava com `config` fora da lista, que é exactamente o defeito
    // que ele existe para pegar. Verificado por mutação: sem esta correção,
    // remover `|config` do `_esperado=` deixava 34/34 verdes.
    const alternativas = lista.split("|").map((a) => a.replace(/\\\./g, "."));
    for (const pasta of criadas) {
        if (pasta === "user") continue;
        assert.ok(alternativas.includes(pasta),
            `o post-build cria /user/${pasta} e a whitelist do grow não a conhece ` +
            `(alternativas: ${alternativas.join(", ")})`);
    }
});

test("INTEGRAÇÃO: exFAT COM dados do usuário não é tocada", () => {
    // O caso que apaga o save de alguém. O MBR cresce, mas o filesystem não é
    // reformatado enquanto houver qualquer coisa além do que o build cria.
    const b = bancada({
        tipo: "exfat",
        conteudo: "games\napps\nmusica\nports\ngiochi-user\nLEIA-ME.txt\nmeu-jogo.sav",
    });
    try {
        const saida = b.rodar("exfat");
        assert.doesNotMatch(b.f.chamadas(), /mkfs/, "reformatou uma partição com dados — perda de save");
        // Nem a TABELA muda: crescer a partição sem crescer o filesystem é o
        // estado da issue #8 (espaço inalcançável, `df` mentindo). Com dados,
        // não se mexe em nada.
        assert.equal(lerEntrada3(b.disco).tamanho, 1441792,
            "o MBR mudou com dados na partição — o espaço ficaria inalcançável");
        assert.match(saida, /não vou apagar/);
        assert.match(saida, /--grow/, "não ofereceu a saída para quem quer o espaço");
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: se não consegue montar para conferir, não reformata", () => {
    // Na dúvida, preservar. Um mount que falha pode significar filesystem que
    // o kernel não entende — reformatar ali apagaria algo que não se conseguiu
    // nem ler.
    const b = bancada({ tipo: "exfat", montaOk: false });
    try {
        const saida = b.rodar("exfat");
        assert.doesNotMatch(b.f.chamadas(), /mkfs/);
        assert.match(saida, /não consegui montar/);
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: sem mkfs na imagem, avisa em vez de mentir", () => {
    // Build antigo, sem `EXFATPROGS`. O MBR já cresceu; o filesystem não. Se o
    // script dissesse "crescido", o usuário encheria o cartão e perderia dados
    // no "no space left" — o aviso é a única coisa entre ele e isso.
    const b = bancada({ tipo: "exfat", temMkfs: false, conteudo: "games\ngiochi-user" });
    try {
        const saida = b.rodar("exfat");
        assert.match(saida, /AVISO: sem mkfs\.exfat/, "não avisou da falta do mkfs");
        assert.match(saida, /fica com 704 MiB/, "não disse o tamanho real que sobrou");
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: tipo desconhecido não é tocado", () => {
    const b = bancada({ tipo: "btrfs" });
    try {
        const saida = b.rodar("btrfs");
        assert.equal(lerEntrada3(b.disco).tamanho, 1441792);
        assert.match(saida, /não sei crescer btrfs/);
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO: o MBR escrito é uma tabela que o sfdisk lê", () => {
    // A prova de que os bytes estão na posição certa: um leitor externo
    // reconstrói a tabela. Escrever em offset errado passa em qualquer teste
    // que só compare o que ele mesmo escreveu.
    const b = bancada({ tipo: "ext4" });
    try {
        b.rodar("ext4");
        const saida = execFileSync("sfdisk", ["-d", b.disco], { encoding: "utf8" });
        assert.match(saida, /start=\s*131072, size=\s*524288, type=c, bootable/,
            "a p1 (boot) não é mais reconhecida");
        assert.match(saida, /start=\s*655360, size=\s*2097152, type=83/,
            "a p2 (sistema) não é mais reconhecida");
        const p3 = saida.match(/start=\s*2752512, size=\s*(\d+), type=83/);
        assert.ok(p3, "a p3 não é mais reconhecida");
        assert.ok(Number(p3[1]) > 1441792, "a p3 não cresceu");
    } finally {
        b.limpar();
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// A issue #8: partição no tamanho certo, filesystem para trás.
//
// Estado medido no X55 em 01/12/2026:
//
//   mmcblk1p3  120761344 KiB   (115,2 GiB)
//   df /user       718848 KiB   (702 MiB)
//
// O `grow` antigo comparava partição × disco, via a p3 já estar no máximo, e
// saía antes de olhar o filesystem.
// ─────────────────────────────────────────────────────────────────────────────

/** Só o tamanho da p3 "como o kernel a vê" depois de um `flash-sd --grow`. */
const p3Crescida = (discoGib) => Math.floor(discoGib * 1024 ** 3 / SETOR) - 2752512 - 2048;

test("INTEGRAÇÃO (issue #8): partição já no máximo e exFAT de 704 MiB → reformata", () => {
    const b = bancada({
        discoGib: 120,
        p3Setores: p3Crescida(120),
        fsSetores: 1441792,                  // 704 MiB — o estado medido na X55
        tipo: "exfat",
        conteudo: "games\napps\nmusica\nports\ngiochi-user\nLEIA-ME.txt",
    });
    try {
        const saida = b.rodar("exfat");
        assert.match(saida, /filesystem × partição: 704 MiB de 121\d{3} MiB/,
            "não reportou a divergência que a issue descreve");
        assert.match(b.f.chamadas(), /mkfs\.exfat/,
            "não reformatou: o /user continuaria com 702 MiB num cartão de 120 GiB");
        assert.match(saida, /reformatado — estava vazio/);
        // A tabela NÃO muda: ela já estava no tamanho certo.
        assert.equal(tamanhoDaTabela(b), p3Crescida(120));
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO (issue #8): filesystem pequeno COM dados — avisa os dois tamanhos", () => {
    const b = bancada({
        discoGib: 120,
        p3Setores: p3Crescida(120),
        fsSetores: 1441792,
        tipo: "exfat",
        conteudo: "games\nmeu-jogo.sav",
    });
    try {
        const saida = b.rodar("exfat");
        assert.doesNotMatch(b.f.chamadas(), /mkfs/, "reformatou com dados dentro");
        assert.match(saida, /o filesystem exfat tem 704 MiB e a partição 121\d{3} MiB/,
            "o aviso tem de nomear os DOIS tamanhos — sem isso o dono não sabe o que perdeu");
        assert.match(saida, /não vou apagar/);
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO (issue #8): filesystem ext4 pequeno é crescido com resize2fs", () => {
    const b = bancada({
        discoGib: 120,
        p3Setores: p3Crescida(120),
        fsSetores: 1441792,
        tipo: "ext4",
    });
    try {
        const saida = b.rodar("ext4");
        assert.match(b.f.chamadas(), /resize2fs/, "não cresceu o ext4");
        assert.doesNotMatch(b.f.chamadas(), /mkfs/, "reformatou ext4 — perda de dados");
        assert.match(saida, /filesystem × partição: 704 MiB de 121\d{3} MiB/);
        assert.match(saida, /dados preservados/);
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO (issue #8): kernel não releu a tabela → NÃO formata com o tamanho velho", () => {
    // ESTE é o defeito que produziu o estado da X55. O script antigo crescia a
    // tabela e chamava `mkfs.exfat` na mesma passada; o kernel ainda via a
    // partição com 704 MiB, e o mkfs criava um filesystem de 704 MiB dentro de
    // uma partição de 115 GiB.
    const b = bancada({
        discoGib: 120,
        p3Setores: 1441792,       // a tabela ainda tem 704 MiB
        fsSetores: 1441792,
        tipo: "exfat",
        relerOk: false,           // nenhuma ferramenta de re-leitura (caso do R35S)
        conteudo: "games\ngiochi-user",
    });
    try {
        const saida = b.rodar("exfat");
        assert.ok(lerEntrada3(b.disco).tamanho > 1441792, "a tabela não cresceu");
        assert.doesNotMatch(b.f.chamadas(), /mkfs/,
            "formatou com o tamanho que o kernel ainda via — é a origem da issue #8");
        assert.match(saida, /o kernel ainda vê a partição com 704 MiB/);
        assert.match(saida, /ajustado no próximo boot/);

        // O "próximo boot": o kernel lê a tabela nova na inicialização, e aí o
        // filesystem é ajustado com o tamanho certo.
        writeFileSync(b.f.partsize, String(lerEntrada3(b.disco).tamanho) + "\n");
        writeFileSync(b.f.log, "");
        const saida2 = b.rodar("exfat");
        assert.match(b.f.chamadas(), /mkfs\.exfat/, "no segundo boot não ajustou o filesystem");
        assert.match(saida2, /reformatado — estava vazio/);
    } finally {
        b.limpar();
    }
});

test("`partx` está no fragmento comum — senão a re-leitura não tem com o quê", () => {
    // Medido no R35S em 02/12/2026 (issue #19):
    //   $ blockdev --rereadpt /dev/mmcblk1  ->  sh: blockdev: not found
    //   $ partx -u /dev/mmcblk1             ->  sh: partx: not found
    //
    // O `reler_tabela` do script já os tentava; o `|| true` transformava "não
    // tenho a ferramenta" em "nada a fazer". O símbolo é SUBOPÇÃO —
    // `BR2_PACKAGE_UTIL_LINUX=y` sozinho instala quase nada (§12.16 pela quinta
    // vez: amixer, mkfs.vfat, resize2fs, depmod, agora partx).
    const cfg = readFileSync(path.join(ROOT, "config/common.fragment"), "utf8");
    assert.match(cfg, /^BR2_PACKAGE_UTIL_LINUX_PARTX=y$/m,
        "sem BR2_PACKAGE_UTIL_LINUX_PARTX=y a imagem não tem partx, e o " +
        "crescimento do /user passa a exigir reboot em TODO boot");
    assert.match(cfg, /^BR2_PACKAGE_UTIL_LINUX=y$/m,
        "partx vive dentro de `if BR2_PACKAGE_UTIL_LINUX` — sem o pai o filho " +
        "não existe no Kconfig e o olddefconfig o descarta (§12.71)");

    // E no COMUM, não no fragmento do aparelho: o defeito era de CLASSE.
    //
    // Medido nos defconfigs: o X55 e o X35H já tinham
    // `UTIL_LINUX`+`BINARIES`+`PARTX`; o R35S — o aparelho da issue — só tinha
    // `BR2_TARGET_UBOOT_NEEDS_UTIL_LINUX`, que é ferramenta de HOST para gerar
    // a imagem do U-Boot e **não instala nada no aparelho**. Foi esquecimento
    // num aparelho só, que é a assinatura do §12.51; corrigir no fragmento
    // daquele aparelho deixaria o próximo com o mesmo buraco.
    const consts = readFileSync(path.join(ROOT, "config/common.fragment"), "utf8");
    const temNoComum = /^BR2_PACKAGE_UTIL_LINUX_PARTX=y$/m.test(consts);
    assert.ok(temNoComum, "o `partx` tem de estar no comum: a regra é de classe");

    // A armadilha que faria alguém achar que está coberto sem estar.
    const r35s = readFileSync(path.join(ROOT, "device/r35s/defconfig"), "utf8");
    assert.match(r35s, /BR2_TARGET_UBOOT_NEEDS_UTIL_LINUX=y/,
        "o R35S declara o needs-util-linux do U-Boot — é ele que engana");
    assert.doesNotMatch(r35s, /^BR2_PACKAGE_UTIL_LINUX_PARTX=y$/m,
        "se algum dia o R35S passar a declarar PARTX no defconfig, este " +
        "comentário fica mentindo — confira de onde vem a cobertura");
});

test("INTEGRAÇÃO (issue #19): tabela JÁ no máximo e kernel com a visão velha", () => {
    // O estado exato do R35S em 02/12/2026: alguém (ou a arrancada anterior) já
    // gravou o MBR no tamanho certo, e o kernel continua vendo 704 MiB.
    //
    // Com `_precisa_tabela = 0`, o bloco que relê a tabela nunca rodava — e a
    // checagem "o kernel releu?" ficava dentro dele. O script ia direto ao
    // `mkfs` do exFAT com o tamanho VELHO, que é a origem da issue #8 por
    // outra porta. A correção tira a checagem de dentro daquele `if`.
    const b = bancada({
        discoGib: 120,
        p3Setores: 121535,        // a tabela é PREENCHIDA depois do `bancada()`
        fsSetores: 1441792,       // 704 MiB de exFAT
        tipo: "exfat",
        relerOk: true,            // com partx na imagem (item 3 da issue)
        conteudo: "games\ngiochi-user",
    });
    try {
        // A tabela já aponta para o fim do disco — nada a crescer.
        const cheio = Math.floor((120 * 1024 ** 3) / SETOR) - 2752512 - 2048;
        const quatro = Buffer.alloc(4);
        quatro.writeUInt32LE(cheio, 0);
        execFileSync("dd", ["of=" + b.disco, "bs=1", `seek=${ENTRADA_3 + 12}`,
            "conv=notrunc", "status=none"], { input: quatro });
        assert.equal(lerEntrada3(b.disco).tamanho, cheio, "não gravou a tabela cheia");
        writeFileSync(b.f.partsize, "1441792\n");   // kernel: 704 MiB

        const saida = b.rodar("exfat");
        assert.match(saida, /o kernel ainda vê a partição com 704 MiB/,
            "não avisou que o kernel tem a visão velha — é o silêncio que fez o " +
            "operador concluir que o cartão não cresce. Saída: " + saida);
        assert.match(b.f.chamadas(), /partx|partprobe|blockdev/,
            "não tentou reler a tabela: sem `partx` na imagem, isto só se resolve " +
            "com reboot, e o script tem de PEDIR a re-leitura antes de desistir");
        assert.match(b.f.chamadas(), /mkfs\.exfat/,
            "com a re-leitura funcionando, o filesystem era para crescer no MESMO boot");
        assert.equal(Number(readFileSync(b.f.partsize, "utf8").trim()), cheio,
            "o mkfs usou o tamanho velho do kernel — é o defeito da issue #8");
    } finally {
        b.limpar();
    }
});

test("INTEGRAÇÃO (issue #8): kernel relê a tabela → um boot só", () => {
    // Com `partx` (ou partprobe/blockdev) disponível, o ajuste acontece na
    // mesma passada — sem esperar o próximo boot.
    const b = bancada({ discoGib: 4, tipo: "exfat", conteudo: "games\ngiochi-user" });
    try {
        const saida = b.rodar("exfat");
        assert.match(b.f.chamadas(), /partx|partprobe|blockdev/, "não tentou reler a tabela");
        assert.match(b.f.chamadas(), /mkfs\.exfat/, "não formatou no mesmo boot");
        assert.match(saida, /reformatado — estava vazio/);
        // O tamanho usado no mkfs tem de ser o NOVO (o "sysfs" foi atualizado).
        assert.equal(Number(readFileSync(b.f.partsize, "utf8").trim()),
            lerEntrada3(b.disco).tamanho);
    } finally {
        b.limpar();
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// A leitura do tamanho do filesystem pelo superbloco.
//
// Foi conferida em 01/12/2026 criando os três filesystems com `mkfs` (100 MiB
// cada) e lendo de volta com o `busybox od` — o mesmo do aparelho.
// ─────────────────────────────────────────────────────────────────────────────

test("tamanho_fs_setores: lê ext4, exFAT e FAT32 pelo superbloco", () => {
    const raiz = mkdtempSync(path.join(tmpdir(), "giochi-fssize-"));
    try {
        const alvos = {};
        for (const tipo of ["ext4", "exfat", "vfat"]) {
            const arquivo = path.join(raiz, `fs-${tipo}`);
            writeFileSync(arquivo, "");
            truncateSync(arquivo, 100 * MIB);
            gravarSuperbloco(arquivo, tipo, 100 * MIB);
            alvos[tipo] = arquivo;
        }
        const texto = readFileSync(SCRIPT, "utf8");
        const iIni = texto.indexOf("# giochi-system:fs:begin");
        const iFim = texto.indexOf("# giochi-system:fs:end");
        const iTfs = texto.indexOf("tamanho_fs_setores() {", iIni);
        const bloco = fechar(texto.slice(iTfs, iFim));
        const script = path.join(raiz, "t.sh");
        writeFileSync(script, `#!/bin/sh\n${bloco}\n` +
            ["ext4", "exfat", "vfat"]
                .map((t) => `echo "R ${t} $(tamanho_fs_setores "${alvos[t]}" ${t})"`)
                .join("\n") + "\n");
        execFileSync("chmod", ["+x", script]);
        const saida = execFileSync("/bin/sh", [script], { encoding: "utf8" });

        // 100 MiB = 204800 setores de 512. O valor EXATO: um erro de unidade
        // (setores em vez de bytes, KiB em vez de MiB) não aparece num `> 0`.
        for (const tipo of ["ext4", "exfat", "vfat"]) {
            assert.match(saida, new RegExp(`R ${tipo} 204800`),
                `tamanho errado para ${tipo}: ${saida.trim()}`);
        }
    } finally {
        rmSync(raiz, { recursive: true, force: true });
    }
});

test("tamanho_fs_setores: sem superbloco, devolve vazio (nada de número inventado)", () => {
    const raiz = mkdtempSync(path.join(tmpdir(), "giochi-fssize2-"));
    try {
        const arquivo = path.join(raiz, "vazio");
        writeFileSync(arquivo, Buffer.alloc(4096));
        const texto = readFileSync(SCRIPT, "utf8");
        const iIni = texto.indexOf("# giochi-system:fs:begin");
        const iFim = texto.indexOf("# giochi-system:fs:end");
        const iTfs = texto.indexOf("tamanho_fs_setores() {", iIni);
        const script = path.join(raiz, "t.sh");
        writeFileSync(script, `#!/bin/sh\n${fechar(texto.slice(iTfs, iFim))}\n` +
            `v="$(tamanho_fs_setores "${arquivo}" ext4)" && echo "DEU $v" || echo "VAZIO"\n`);
        execFileSync("chmod", ["+x", script]);
        const saida = execFileSync("/bin/sh", [script], { encoding: "utf8" }).trim();
        assert.equal(saida, "VAZIO",
            "superbloco zerado tem de dar 'não sei', não 0 — 0 seria 'filesystem de 0 byte'");
    } finally {
        rmSync(raiz, { recursive: true, force: true });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// O MBR escrito tem de ser válido em TODA shell que rode `#!/bin/sh`.
//
// Medido: `printf '\x00\x00\x00\x01'` escreve os BYTES CERTOS no bash e no
// busybox ash, e escreve o TEXTO "\x00" no dash. O aparelho usa busybox ash,
// então passaria — mas `/bin/sh` é dash em Debian/Ubuntu, e um init script que
// grava tabela de partição não pode depender de extensão. Do lado do aparelho o
// sintoma seria um MBR com "\x00" no campo de tamanho: cartão sem tabela.
// ─────────────────────────────────────────────────────────────────────────────

/** Extrai só o helper `gravar_tamanho_mbr` do script. */
function helperMbr() {
    const texto = readFileSync(SCRIPT, "utf8");
    const iIni = texto.indexOf("# giochi-system:mbr:begin");
    const iFim = texto.indexOf("# giochi-system:mbr:end");
    assert.ok(iIni > 0 && iFim > iIni, "as sentinelas mbr:begin/end sumiram do script");
    const iCab = texto.indexOf("gravar_tamanho_mbr() {", iIni);
    assert.ok(iCab > iIni, "a definição do helper não foi achada depois do begin");
    return texto.slice(iCab, iFim);
}

test("gravar_tamanho_mbr grava 4 bytes certos em dash, bash e busybox ash", () => {
    const helper = helperMbr();

    const shells = [["/bin/sh", ["/bin/sh"]], ["bash", ["bash"]]];
    try {
        execFileSync("busybox", ["true"]);
        shells.push(["busybox ash", ["busybox", "sh"]]);
    } catch { /* busybox é opcional na bancada; dash e bash bastam */ }

    // 8372224 = 0x007fc000 -> bytes 00 c0 7f 00. NUL nas duas pontas é
    // justamente o caso que o `\x` do dash erra.
    const valor = 8372224;
    const esperado = [0x00, 0xc0, 0x7f, 0x00];

    const raiz = mkdtempSync(path.join(tmpdir(), "giochi-mbr-"));
    try {
        const alvo = path.join(raiz, "setor");
        const script = path.join(raiz, "h.sh");
        writeFileSync(script, "#!/bin/sh\n" + helper + "\ngravar_tamanho_mbr " + alvo + " 8 " + valor + "\n");
        execFileSync("chmod", ["+x", script]);

        for (const [nome, cmd] of shells) {
            writeFileSync(alvo, Buffer.alloc(512, 0xaa));
            execFileSync(cmd[0], [...cmd.slice(1), script]);
            const lido = [...readFileSync(alvo).subarray(8, 12)];
            const hex = (a) => a.map((b) => b.toString(16).padStart(2, "0")).join(" ");
            assert.deepEqual(lido, esperado,
                nome + ": gravou [" + hex(lido) + "] em vez de [" + hex(esperado) + "]. " +
                "\\xNN nao e POSIX: use octal NNN.");
        }
    } finally {
        rmSync(raiz, { recursive: true, force: true });
    }
});

test("nenhum printf do script usa a extensao hexa (so octal)", () => {
    const linhas = readFileSync(SCRIPT, "utf8").split("\n");
    const hexa = /printf\s+"?[^"]*\\x/;
    const culpadas = linhas
        .map((l, i) => [i + 1, l])
        .filter(([, l]) => hexa.test(l))
        .filter(([, l]) => !l.trimStart().startsWith("#"));
    assert.deepEqual(culpadas.map(([n]) => n), [],
        "linha(s) com hexa: " + JSON.stringify(culpadas.map(([n, l]) => n + ": " + l.trim())) +
        ". A extensao hexa nao e POSIX e o dash grava o texto literal.");
});

test("o crescimento roda ANTES do launcher (requisito do pedido)", () => {
    // O pedido foi explícito: "quando for o primeiro boot, **antes de iniciar o
    // launcher**, o sistema tem que detectar o disco e redimensionar".
    //
    // A ordem não é preferência: se o launcher subir primeiro, ele abre
    // `/user` com 704 MiB e pode gravar cache/índice lá. Aí a partição muda de
    // tamanho embaixo de um processo que já leu o superbloco.
    const S = readFileSync(SCRIPT, "utf8");
    assert.match(S, /crescer_particao_dados/,
        "o script de userdata não cresce a partição");

    const postBuild = readFileSync(path.join(ROOT, "scripts/post-build.sh"), "utf8");
    assert.match(postBuild, /ENTRADA='::respawn:\/usr\/bin\/giochi-init'/,
        "a linha do giochi-init sumiu do post-build");

    const temSed = /sed -i\s+"/.test(postBuild);
    assert.ok(temSed, "o post-build não usa mais `sed -i` para inserir no inittab");

    const linhaSed = postBuild.split("\n").find((l) => l.includes("sed -i") && l.includes("rcS"));
    assert.ok(linhaSed, "não achei a linha do sed que insere no inittab");

    const iAncora = linhaSed.indexOf("::sysinit:");
    const iDepois = linhaSed.indexOf("/a $ENTRADA");
    assert.ok(iAncora >= 0,
        "o sed não ancora no `::sysinit:` do rcS: " + linhaSed.trim());
    assert.ok(linhaSed.includes("rcS"),
        "o sed não ancora na linha do rcS: " + linhaSed.trim());
    assert.ok(iDepois > iAncora,
        "não achei `/a $ENTRADA` DEPOIS do endereço do rcS: " + linhaSed.trim() +
        ". Com `/i` (antes) ou `>>` no fim do arquivo, o giochi-init subiria " +
        "antes do rcS — e é o rcS que chama o S20userdata, que cresce a p3. " +
        "O launcher abriria /user com 704 MiB.");
    assert.ok(!linhaSed.includes("/i $ENTRADA"),
        "a inserção virou `/i` (antes da linha) — inverteria a ordem");

    assert.match(S, /^#!\/bin\/sh/m, "S20userdata não é um init script");
});

test("o S20userdata roda antes de tudo que usa /user", () => {
    // S20 vem antes de S3x/S4x/S5x: quando o USB de rede sobe (S30usbnet) ou o
    // controle virtual (S52gamepad), /user já está montado e no tamanho final.
    const dir = path.join(ROOT, "device/common/rootfs-overlay/etc/init.d");
    const lista = execFileSync("ls", [dir], { encoding: "utf8" }).split("\n").filter(Boolean).sort();
    const iUserdata = lista.findIndex((n) => n === "S20userdata");
    assert.ok(iUserdata >= 0, "S20userdata não está no overlay comum");
    for (const depois of ["S30usbnet", "S52gamepad"]) {
        const i = lista.indexOf(depois);
        if (i < 0) continue;
        assert.ok(i > iUserdata, depois + " roda antes de S20userdata — /user estaria no rootfs");
    }
});
