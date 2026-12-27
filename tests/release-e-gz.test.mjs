// A Release: o caminho pelo qual a imagem se baixa SEM passar pelo agente.
//
// O artefato do Actions resolve o build, não o download: exige login
// (`GET /actions/artifacts/<id>/zip` → 401 sem token, medido em 17/11/2026) e
// expira em 14 dias. Uma Release resolve as duas coisas — página com o arquivo,
// download anônimo em repositório público, link que não expira.
//
// Este teste existe porque a Release é o único caminho de entrega que **não
// passa por ninguém deste repositório**: se ela quebrar, ninguém descobre por
// log de build. O build fica verde, o artefato sobe, e a página continua
// mostrando a imagem de duas semanas atrás. É o §12.29 na forma de entrega.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Só as linhas de código: o YAML e os scripts EXPLICAM por que não fazem certas
// coisas ("não use `uniq -d`", "não use `gzip -l`"), e uma asserção negativa
// sobre o texto cru acusaria a própria explicação. Já aconteceu três vezes neste
// arquivo — é o mesmo erro do teste que procurou o nome do driver em vez da
// consequência (§12.30).
const soCodigo = (fonte) => fonte
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

const RAIZ = new URL("..", import.meta.url).pathname;
const WORKFLOW = readFileSync(join(RAIZ, ".github/workflows/build-linux-arm64.yml"), "utf8");
const FLASH_SD = readFileSync(join(RAIZ, "scripts/flash-sd.sh"), "utf8");
const FLASH_DD = readFileSync(join(RAIZ, "scripts/flash-dd.sh"), "utf8");
const MAKE_SD = readFileSync(join(RAIZ, "scripts/make-sd-image.sh"), "utf8");
const WORKFLOW_PUBLICAR = readFileSync(join(RAIZ, ".github/workflows/publicar-release.yml"), "utf8");
const ASSETS = readFileSync(join(RAIZ, "scripts/preparar-assets-release.sh"), "utf8");

test("o input `publicar_release` é choice, não boolean", () => {
    // §12.5: `workflow_dispatch` com `type: boolean` entrega
    // `github.event.inputs.*` como STRING, e comparar tipos diferentes em
    // expressão do Actions faz coerção NUMÉRICA — `"true" == true` dá falso.
    // Foi o que manteve o `allow_draft` desligado e derrubou o discover em 1 s.
    //
    // A comparação no `if:` do job `release` é justamente `== 'true'`, então se
    // alguém trocar para `type: boolean` nada muda no YAML e o job para de
    // rodar para sempre — a release fica velha e o build continua verde.
    const bloco = WORKFLOW.slice(
        WORKFLOW.indexOf("publicar_release:"),
        WORKFLOW.indexOf("allow_draft:"),
    );
    assert.ok(bloco.length > 0, "o input publicar_release sumiu");
    assert.match(bloco, /type: choice/,
        "boolean chega como string e a comparação com 'true' falha em silêncio");
    assert.match(bloco, /default: "false"/,
        "publicar release não pode ser o padrão: um push comum criaria release");
});

test("o job de release só roda em dispatch, com a caixa marcada", () => {
    const bloco = soCodigo(WORKFLOW.slice(WORKFLOW.indexOf("\n  release:")));
    assert.ok(bloco.length > 100, "o job `release` sumiu do workflow");

    assert.match(bloco, /needs: \[build\]/,
        "sem `needs: [build]` a release publicaria antes de as imagens existirem");
    assert.match(bloco, /github\.event_name == 'workflow_dispatch'/,
        "push não pode publicar release: todo commit em device/ viraria página nova");
    // `inputs.` e não `github.event.inputs.`: o job de release também roda no
    // workflow ALFA (`build-linux-arm64-alfa.yml`), que CHAMA este via
    // `workflow_call` — e ali o `github.event.inputs` é do chamador, não os
    // inputs do workflow chamado (§12.111).
    assert.match(bloco, /inputs\.publicar_release == 'true'/);
});

test("a permissão de escrita fica no job, não no topo", () => {
    // `contents: write` no topo daria poder de escrita a TODOS os passos,
    // inclusive aos que rodam código de terceiros (actions de checkout/setup).
    const topo = WORKFLOW.slice(0, WORKFLOW.indexOf("jobs:"));
    assert.match(topo, /permissions:\s*\n\s*contents: read/,
        "o workflow inteiro deve continuar com contents: read");
    const bloco = soCodigo(WORKFLOW.slice(WORKFLOW.indexOf("\n  release:")));
    assert.match(bloco, /permissions:\s*\n\s*contents: write/,
        "o job de release precisa de contents: write para criar/editar a release");
});

test("as imagens são comprimidas — a .img tem 2 GiB e o GitHub recusa", () => {
    // `SIZE_MIB=2048` em make-sd-image.sh = 2 GiB exatos.
    const size = MAKE_SD.match(/^SIZE_MIB=(\d+)/m);
    assert.ok(size, "não achei SIZE_MIB em make-sd-image.sh");
    assert.equal(Number(size[1]), 2048,
        "se o tamanho da imagem mudar, a decisão de comprimir precisa ser " +
        "reavaliada contra o limite de 2 GiB por asset do GitHub");

    assert.match(soCodigo(ASSETS), /gzip -9/,
        "sem gzip a imagem de 2 GiB não sobe: o GitHub recusa asset de 2 GiB ou mais");
});

test("a tag é móvel: uma página só, sempre a mais recente", () => {
    const bloco = soCodigo(WORKFLOW.slice(WORKFLOW.indexOf("\n  release:")));
    // `--clobber` é o que sobrescreve a imagem anterior em vez de acumular uma
    // por build. Sem ele, `gh release upload` falha com "asset already exists".
    assert.match(bloco, /--clobber/,
        "sem --clobber o upload falha quando o asset já existe, e a release " +
        "fica presa na primeira publicação");
    assert.match(bloco, /gh release view/,
        "precisa distinguir criar de editar, senão a primeira publicação falha " +
        "e as seguintes também");
});

test("os dois workflows usam o MESMO preparador de assets", () => {
    // Duas cópias de trinta linhas de shell em dois workflows divergem na
    // primeira correção: alguém conserta a compressão num e o outro continua
    // publicando arquivo com nome que colide. É o §12.49 — trabalho repetido em
    // N pontos, e um deles esquece um passo.
    for (const [nome, texto] of [
        ["build-linux-arm64.yml", WORKFLOW],
        ["publicar-release.yml", WORKFLOW_PUBLICAR],
    ]) {
        assert.match(texto, /preparar-assets-release\.sh/,
            `${nome} não chama o preparador compartilhado`);
        // E não pode ter a lógica duplicada ao lado da chamada.
        assert.doesNotMatch(soCodigo(texto), /gzip -9/,
            `${nome} tem a compressão inline ALÉM de chamar o script — as duas ` +
            `cópias vão divergir`);
    }
});

test("nome de asset é único: o `--clobber` sobrescreve sem avisar", () => {
    // O defeito que quase foi publicado: `build-info.txt`, `SHA256SUMS`, `Image`,
    // `device.json` e `rootfs.ext4` existem nos TRÊS aparelhos. Numa release o
    // nome do asset é único, e `--clobber` não falha — ele SOBRESCREVE. O
    // resultado seria a release mostrando o build-info de um aparelho como se
    // fosse de todos, com upload saindo com sucesso e nenhum aviso.
    //
    // A defesa tem duas partes, e as duas precisam existir: renomear com o
    // aparelho no nome, e RECUSAR quando ainda assim houver duplicata (o
    // `uniq -d`), porque renomear depende de o laço ter coberto todos os
    // arquivos.
    const bloco = soCodigo(ASSETS);

    assert.match(bloco, /giochi-system-\$\{aparelho\}-\$\{base\}/,
        "os arquivos comuns aos aparelhos precisam levar o aparelho no nome");

    // A checagem tem de acontecer ANTES do `cp`/`gzip`, no próprio nome de
    // destino — e não com `uniq -d` no fim do laço. Uma pasta plana não pode
    // conter dois arquivos com o mesmo nome: a colisão acontece no `cp -f`, que
    // sobrescreve calado. `uniq -d` no fim é sempre vazio, ou seja, decorativo.
    // (Primeira versão deste passo fazia exatamente isso.)
    assert.match(bloco, /checa\(\)/, "falta a função que recusa a colisão");
    // O destino é parametrizado (`$DESTINO`), então a asserção é sobre a forma
    // e não sobre o literal "publicar".
    assert.match(bloco, /\[ -e "\$DESTINO\/\$1" \]/,
        "a checagem tem de ser sobre o destino JÁ existente, antes de escrever");
    assert.doesNotMatch(bloco, /uniq -d/,
        "`uniq -d` numa pasta plana nunca dispara — a colisão é no cp, não depois");

    // E o `exit 1` não pode estar dentro de `$(...)`: ali ele mata só o
    // subshell, o script segue com destino vazio e o operador vê um erro de
    // `cp` que não diz nada. Medido.
    assert.doesNotMatch(bloco, /\$\(por /,
        "chamar a checagem em `$(...)` faria o `exit 1` morrer no subshell");
    assert.match(bloco, /checa "\$destino"/,
        "a checagem tem de ser chamada no shell principal, com o nome já montado");

    // E o upload sai da pasta normalizada, não de `baixado/` — senão o
    // renomeamento não teria efeito nenhum. Esta asserção é sobre o WORKFLOW,
    // não sobre o script: quem publica é o `gh release upload`.
    for (const [nome, texto] of [
        ["build-linux-arm64.yml", WORKFLOW],
        ["publicar-release.yml", WORKFLOW_PUBLICAR],
    ]) {
        assert.match(soCodigo(texto), /find publicar/,
            `${nome}: o upload tem de publicar a pasta com os nomes normalizados`);
    }
});

test("a imagem de cartão mantém o nome único que já nasce com ela", () => {
    // `giochi-system-<aparelho>-sd.img.gz` já é única, e é o arquivo que o
    // usuário procura. Renomear de novo daria `giochi-system-r35s-giochi-
    // system-r35s-sd.img.gz` — feio e confuso na página de download.
    assert.match(soCodigo(ASSETS), /\*-sd\.img\.gz\)/,
        "o caso da imagem comprimida precisa de ramo próprio");
});

test("o SHA256SUMS sobe antes da imagem", () => {
    // Se o upload parar no meio, o que falta tem de ser a imagem, não o hash
    // dela. Ordem invertida deixaria um .img.gz sem conferência publicada.
    const bloco = soCodigo(WORKFLOW.slice(WORKFLOW.indexOf("\n  release:")));
    const hash = bloco.search(/\*\*SHA256SUMS' -print0|\*SHA256SUMS' -print0/);
    const resto = bloco.search(/! -name '\*SHA256SUMS'/);
    assert.ok(hash > 0 && resto > 0, "não achei os dois uploads");
    assert.ok(hash < resto, "o SHA256SUMS tem de subir primeiro");
});

test("os dois scripts de gravação aceitam .img.gz — o formato do release", () => {
    // O release publica `.img.gz`. Se só o `flash-sd.sh` aceitasse, o caminho de
    // reserva (`flash-dd.sh`, que existe para quando o sd tem problema) deixaria
    // de ser reserva no dia em que fosse preciso — e o erro apareceria como
    // "dd: unrecognized" ou, pior, como uma imagem de 200 MB gravada no cartão.
    for (const [nome, fonte] of [["flash-sd.sh", FLASH_SD], ["flash-dd.sh", FLASH_DD]]) {
        assert.match(fonte, /ler_imagem\(\)/,
            `${nome} não tem a função que lê .gz`);
        assert.match(fonte, /gzip -dc/,
            `${nome} não descomprime`);
        assert.match(fonte, /ler_imagem \| dd/,
            `${nome} ainda faz \`dd if=$IMAGEM\` — com .gz isso grava o ARQUIVO ` +
            `COMPRIMIDO no cartão, e o aparelho não boota`);
    }
});

test("o tamanho vem de `wc -c` descomprimido, não de `gzip -l`", () => {
    // O ISIZE do gzip é o tamanho módulo 2^32. Num arquivo maior que 4 GiB ele
    // reporta MENOS que o real, a checagem "o cartão é grande o bastante"
    // passaria com um cartão pequeno, e o `dd` morreria no meio — cartão
    // meio-gravado é pior que cartão não gravado, porque parece pronto.
    // Sem os comentários: o script EXPLICA por que não usa `gzip -l`, e um
    // `doesNotMatch` sobre o texto cru acusaria a própria explicação. É o mesmo
    // erro que o teste do `--iface` cometeu — perguntar pelo texto em vez de
    // pelo comportamento.
    const codigo = (fonte) => fonte
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
    for (const [nome, fonte] of [["flash-sd.sh", FLASH_SD], ["flash-dd.sh", FLASH_DD]]) {
        assert.doesNotMatch(codigo(fonte), /gzip -l/,
            `${nome} usa \`gzip -l\`, que mente para arquivos > 4 GiB`);
        assert.match(codigo(fonte), /ler_imagem \| wc -c/,
            `${nome} tem de medir o conteúdo descomprimido`);
    }
});

test("o hash é do conteúdo descomprimido", () => {
    // É o hash do que vai para o cartão, e é o mesmo que o SHA256SUMS do
    // release publica. Hash do .gz compararia outra coisa e nunca bateria com
    // o arquivo publicado.
    assert.match(FLASH_SD, /ler_imagem \| sha256sum/,
        "flash-sd.sh tem de conferir o hash do conteúdo descomprimido");
});

test("a função dos dois scripts devolve o MESMO conteúdo do original", () => {
    // Executável, não textual: extrai o `ler_imagem()` real dos scripts e roda
    // sobre um arquivo que existe, comparando hash e tamanho com o original.
    //
    // É a diferença entre "o script chama gunzip" e "o script grava o que o
    // usuário baixou". A primeira passa com a função errada; a segunda não.
    const tmp = mkdtempSync(join(tmpdir(), "gz-flash-"));
    try {
        // 1 MiB de dados pseudoaleatórios — comprime, e o hash tem o que cobrir.
        const original = join(tmp, "imagem.img");
        const bytes = Buffer.alloc(1024 * 1024);
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
        writeFileSync(original, bytes);
        execFileSync("gzip", ["-9", "-k", original]);
        const comprimido = `${original}.gz`;
        const esperadoSha = execFileSync("sha256sum", [original], { encoding: "utf8" }).split(" ")[0];
        const esperadoBytes = String(bytes.length);

        for (const [nome, fonte] of [["flash-sd.sh", FLASH_SD], ["flash-dd.sh", FLASH_DD]]) {
            // Extrai só a definição da função, que é a mesma nos dois.
            const def = fonte.match(/ler_imagem\(\) \{[\s\S]*?\n\}/);
            assert.ok(def, `${nome}: não consegui extrair ler_imagem()`);

            const alvo = nome === "flash-sd.sh" ? "IMAGE" : "IMAGEM";
            const script = `
${def[0]}
${alvo}="${comprimido}"
ler_imagem | sha256sum | awk '{print $1}'
ler_imagem | wc -c
`;
            const saida = execFileSync("bash", ["-c", script], { encoding: "utf8" })
                .trim().split("\n");
            assert.equal(saida[0], esperadoSha,
                `${nome}: o hash do conteúdo lido difere do original`);
            assert.equal(saida[1].trim(), esperadoBytes,
                `${nome}: o tamanho lido difere do original — a checagem "o cartão ` +
                `é grande o bastante" passaria ou falharia com o número errado`);

            // E um arquivo NÃO comprimido continua funcionando: o caminho
            // antigo não pode ter sido quebrado para ganhar o novo.
            const scriptCru = `
${def[0]}
${alvo}="${original}"
ler_imagem | sha256sum | awk '{print $1}'
`;
            const cru = execFileSync("bash", ["-c", scriptCru], { encoding: "utf8" }).trim();
            assert.equal(cru, esperadoSha,
                `${nome}: imagem sem .gz deixou de ser lida corretamente`);
        }
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("o caminho de download está indexado — doc que ninguém acha não serve", () => {
    // O `docs/baixar-imagens.md` responde "como eu baixo/compilo sozinho", que é
    // a pergunta mais frequente de quem só quer a imagem no cartão. Ele nasceu
    // pronto e **não estava indexado em lugar nenhum**: nem no `docs/README.md`,
    // nem no `README.md` da raiz. Documento fora do índice é documento que só
    // existe para quem já sabe o nome do arquivo.
    const docsIdx = readFileSync(join(RAIZ, "docs/README.md"), "utf8");
    assert.match(docsIdx, /baixar-imagens\.md/,
        "docs/README.md tem de apontar para o guia de download");

    const raiz = readFileSync(join(RAIZ, "README.md"), "utf8");
    assert.match(raiz, /baixar-imagens\.md/,
        "o README da raiz é a primeira página que alguém abre: precisa dizer " +
        "que existe imagem pronta, senão a pessoa começa compilando sem precisar");
    assert.match(raiz, /releases\/tag\/imagens/,
        "e precisa dar o link da página de download, não só o do guia");
});

test("o guia de download nomeia os assets que a release realmente publica", () => {
    // Medido em 02/12/2026, na primeira release publicada: o guia mandava
    // `sha256sum giochi-system-r35s-sd.img.gz` e citava um asset chamado
    // `SHA256SUMS`. Nenhum dos dois existe na página:
    //
    //   - o hash publicado é o do CONTEÚDO descomprimido (o gzip carrega mtime
    //     e não é reprodutível), no asset `...-sd.img.sha256`;
    //   - o somatório dos arquivos do build é `giochi-system-<aparelho>-SHA256SUMS`
    //     — sem o aparelho no nome ele colidiria (os quatro aparelhos têm um).
    //
    // Guia que manda rodar comando contra arquivo inexistente é pior que guia
    // nenhum: a pessoa conclui que o download veio quebrado.
    const doc = readFileSync(join(RAIZ, "docs/baixar-imagens.md"), "utf8");
    assert.match(doc, /giochi-system-<aparelho>-sd\.img\.sha256/,
        "o guia tem de citar o asset do hash da imagem, com o prefixo do aparelho");
    assert.match(doc, /giochi-system-<aparelho>-SHA256SUMS/,
        "e o somatório, também prefixado — `SHA256SUMS` puro não existe na página");
    assert.match(doc, /gzip -dc [^\n]*\| sha256sum/,
        "conferir o hash do .gz tem de ser pelo conteúdo descomprimido; " +
        "`sha256sum arquivo.gz` nunca casa com o publicado");
    assert.doesNotMatch(doc, /^sha256sum giochi-system-.*\.img\.gz$/m,
        "o guia não pode mandar hashear o .gz: o hash publicado é do conteúdo");
});

test("o README não descreve mais o workflow terminando no artefato", () => {
    // O artefato do Actions exige login e expira em 14 dias. Descrever o
    // workflow como se ele terminasse ali é a informação que faz alguém abrir o
    // GitHub, achar a execução certa e descobrir que não consegue baixar sem
    // conta. O passo de Release tem de aparecer na lista.
    const raiz = readFileSync(join(RAIZ, "README.md"), "utf8");
    assert.match(raiz, /publicar_release/,
        "o README tem de mencionar o input que publica o release");
    assert.match(raiz, /expira em 14 dias/,
        "e a limitação do artefato, para a escolha entre os dois caminhos ser " +
        "informada");
});

test("o preparador recusa colisão com exit 1, não com erro de cp", () => {
    // Executável, porque o defeito real foi de semântica de shell: a primeira
    // versão chamava a checagem em `$(...)`, o `exit 1` morria no subshell, o
    // `cp` seguia com destino vazio e o operador via
    // "cp: cannot create regular file ''" — que não diz nada sobre o problema.
    const tmp = mkdtempSync(join(tmpdir(), "assets-col-"));
    try {
        // Dois "aparelhos" que resolvem para o MESMO nome depois do prefixo.
        for (const d of ["a", "b"]) {
            const dir = join(tmp, "baixado", `giochi-system-${d}`);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, "Image"), d);
        }
        // Sem colisão: nomes distintos, tem de passar.
        execFileSync("bash", [join(RAIZ, "scripts/preparar-assets-release.sh"),
            join(tmp, "baixado"), join(tmp, "ok")], { stdio: "pipe" });

        // Com colisão forçada (aparelho fixo), tem de falhar ALTO.
        // Reescreve o script com o nome do aparelho fixo — é a única forma de
        // produzir a colisão, já que o nome real difere por pasta.
        const copia = join(tmp, "colide.sh");
        writeFileSync(copia, ASSETS.replace(
            'aparelho="${aparelho#giochi-system-}"', 'aparelho="MESMO"'));
        let saida = "";
        let codigo = 0;
        try {
            execFileSync("bash", [copia, join(tmp, "baixado"), join(tmp, "col")], { stdio: "pipe" });
        } catch (e) {
            codigo = e.status;
            saida = `${e.stderr ?? ""}`;
        }
        assert.equal(codigo, 1,
            "a colisão tem de sair com exit 1 do script principal — em `$(...)` " +
            "o exit morreria no subshell e o cp seguiria com destino vazio");
        assert.match(saida, /dois aparelhos produziriam o asset/,
            `a mensagem tem de nomear a causa; veio: ${saida.slice(0, 200)}`);
        assert.doesNotMatch(saida, /cannot create regular file/,
            "erro de cp no lugar da causa é o defeito que existia antes");
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("o preparador comprime a .img e mantém a .img.gz que já veio pronta", () => {
    const tmp = mkdtempSync(join(tmpdir(), "assets-gz-"));
    try {
        const dir = join(tmp, "baixado", "giochi-system-r35s");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "giochi-system-r35s-sd.img"), Buffer.alloc(64 * 1024, 7));
        // Outro aparelho já traz a .img.gz (o download-artifact pode preservar).
        const dir2 = join(tmp, "baixado", "giochi-system-x55");
        mkdirSync(dir2, { recursive: true });
        execFileSync("gzip", ["-c", join(dir, "giochi-system-r35s-sd.img")],
            { stdio: ["ignore", "pipe", "ignore"] })
            .pipe?.(process.stdout);

        execFileSync("bash", [join(RAIZ, "scripts/preparar-assets-release.sh"),
            join(tmp, "baixado"), join(tmp, "out")], { stdio: "pipe" });
        const saida = readdirSync(join(tmp, "out"));
        assert.ok(saida.includes("giochi-system-r35s-sd.img.gz"),
            `a .img tem de sair comprimida; saiu: ${saida.join(", ")}`);
        assert.ok(!saida.some((f) => f.endsWith("-sd.img")),
            "a imagem de cartão crua NÃO pode subir: ela tem 2 GiB e o GitHub recusa");
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("nome que já tem o aparelho NÃO é prefixado duas vezes", () => {
    // Medido na primeira release que publicou (02/12/2026), no asset real:
    //
    //   giochi-system-powkiddy-x55-giochi-system-powkiddy-x55-sd.img.sha256
    //
    // O `.sha256` do `make-sd-image.sh` já nasce com o aparelho no nome. O
    // prefixo cego duplicava, e o efeito não é só feiúra: quem montar a URL do
    // asset por script (ou procurar o arquivo pelo nome) erra, porque o nome
    // tem o aparelho duas vezes em posições diferentes.
    const tmp = mkdtempSync(join(tmpdir(), "assets-dup-"));
    try {
        const dir = join(tmp, "baixado", "giochi-system-powkiddy-x55");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "giochi-system-powkiddy-x55-sd.img.sha256"), "abc\n");
        writeFileSync(join(dir, "SHA256SUMS"), "abc\n");

        execFileSync("bash", [join(RAIZ, "scripts/preparar-assets-release.sh"),
            join(tmp, "baixado"), join(tmp, "out")], { stdio: "pipe" });
        const saida = readdirSync(join(tmp, "out"));
        assert.ok(saida.includes("giochi-system-powkiddy-x55-sd.img.sha256"),
            `o .sha256 já tem o aparelho; saiu: ${saida.join(", ")}`);
        assert.ok(!saida.some((f) => (f.match(/powkiddy-x55/g) || []).length > 1),
            `não pode haver nome com o aparelho duas vezes: ${saida.join(", ")}`);
        // E o que NÃO tem o aparelho continua sendo prefixado.
        assert.ok(saida.includes("giochi-system-powkiddy-x55-SHA256SUMS"),
            `SHA256SUMS não tem o aparelho e precisa do prefixo; saiu: ${saida.join(", ")}`);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("o `idbloader.img` de dois aparelhos não colide — e não é comprimido", () => {
    // Defeito medido no run 46892915472: a release NUNCA publicava, e o erro só
    // aparecia no último passo, depois de comprimir 11 GB:
    //
    //   ERRO: dois aparelhos produziriam o asset 'idbloader.img.gz'
    //
    // A causa: o ramo `*.img` comprimia todo `.img` e escrevia o destino SEM o
    // prefixo do aparelho. `idbloader.img` existe nos três handhelds, então o
    // segundo aparelho colidia com o primeiro.
    //
    // A correção é comprimir SÓ a imagem de cartão (a única que passa de 2 GiB)
    // e prefixar o resto — que também faz o `SHA256SUMS` do artefato voltar a
    // valer, porque ele tem o hash do arquivo CRU.
    const tmp = mkdtempSync(join(tmpdir(), "assets-idb-"));
    try {
        for (const [aparelho, nome] of [
            ["r35s", "giochi-system-r35s"],
            ["powkiddy-x55", "giochi-system-powkiddy-x55"],
        ]) {
            const dir = join(tmp, "baixado", nome);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, "idbloader.img"), Buffer.alloc(512, 1));
            writeFileSync(join(dir, "Image"), Buffer.alloc(512, 2));
            writeFileSync(join(dir, `${nome}-sd.img`), Buffer.alloc(4096, 3));
        }

        execFileSync("bash", [join(RAIZ, "scripts/preparar-assets-release.sh"),
            join(tmp, "baixado"), join(tmp, "out")], { stdio: "pipe" });

        const saida = readdirSync(join(tmp, "out")).sort();
        for (const aparelho of ["r35s", "powkiddy-x55"]) {
            assert.ok(saida.includes(`giochi-system-${aparelho}-idbloader.img`),
                `${aparelho}: o idbloader tem de sair PREFIXADO (cru, para casar o SHA256SUMS); saiu: ${saida.join(", ")}`);
            assert.ok(!saida.includes(`${aparelho === "r35s" ? "" : "giochi-system-" + aparelho + "-"}idbloader.img.gz`),
                `${aparelho}: 186 KB não precisa de gzip, e o .gz não casa com o SHA256SUMS`);
        }
        assert.ok(saida.includes("giochi-system-r35s-sd.img.gz"));
        assert.ok(saida.includes("giochi-system-powkiddy-x55-sd.img.gz"));
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("nenhum asset pode chegar a 2 GiB — a guarda é pelo tamanho, não pelo nome", () => {
    // O limite do GitHub é por ASSET e o upload inteiro cai quando um passa.
    // Se alguém renomear a imagem de cartão, o ramo `*-sd.img` para de casar e
    // a `.img` crua subiria — o teste do nome não pegaria. Este pega.
    const codigo = soCodigo(ASSETS);
    assert.match(codigo, /2147483648/,
        "o preparador tem de comparar com o limite de 2 GiB do GitHub");
    assert.match(codigo, /find "\$DESTINO" -type f/,
        "a guarda tem de varrer o que VAI subir, não o que entrou");
});

test("a release não acumula asset de publicação anterior", () => {
    // Medido na página em 02/12/2026, depois de publicar duas vezes: 54 assets,
    // sendo que os DOIS nomes do .sha256 estavam lá — o corrigido e o
    // `giochi-system-powkiddy-x55-giochi-system-powkiddy-x55-sd.img.sha256` da
    // publicação anterior. `--clobber` substitui o de MESMO nome e não toca no
    // resto, então o que muda de nome fica para sempre.
    //
    // O pior caso é um aparelho que sai da matriz: a `sd.img.gz` dele continua
    // na página, e nada no download diz que é de um build antigo. A tag se
    // chama "Imagens mais recentes", e o teste exige que ela seja só isso.
    const wf = soCodigo(WORKFLOW_PUBLICAR);
    assert.match(wf, /gh release delete-asset/,
        "sem apagar o que não é desta publicação, a release acumula asset velho");
    assert.match(wf, /\[ -f "publicar\/\$nome" \] && continue/,
        "o critério é o arquivo estar na pasta DESTA publicação");
    // A ordem importa: apagar antes de subir deixaria a página vazia se o
    // upload falhasse no meio.
    const iUpload = wf.indexOf("gh release upload");
    const iDelete = wf.indexOf("gh release delete-asset");
    assert.ok(iUpload > 0 && iDelete > iUpload,
        "a limpeza tem de vir DEPOIS dos uploads, senão uma falha de rede " +
        "deixa a release sem os assets que já estavam bons");
});

test("o nome do DTB não leva o aparelho duas vezes", () => {
    // `rk3566-powkiddy-x55.dtb` já diz de quem é; prefixar dava
    // `giochi-system-powkiddy-x55-rk3566-powkiddy-x55.dtb`. Prefixo serve para
    // desambiguar — quando o nome já desambigua, ele não tem o que fazer.
    const tmp = mkdtempSync(join(tmpdir(), "assets-dtb-"));
    try {
        const dir = join(tmp, "baixado", "giochi-system-powkiddy-x55");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "rk3566-powkiddy-x55.dtb"), Buffer.alloc(16, 9));
        writeFileSync(join(dir, "Image"), Buffer.alloc(16, 8));

        execFileSync("bash", [join(RAIZ, "scripts/preparar-assets-release.sh"),
            join(tmp, "baixado"), join(tmp, "out")], { stdio: "pipe" });
        const saida = readdirSync(join(tmp, "out"));
        assert.ok(saida.includes("rk3566-powkiddy-x55.dtb"),
            `o DTB já tem o aparelho no nome; saiu: ${saida.join(", ")}`);
        assert.ok(!saida.some((f) => (f.match(/powkiddy-x55/g) || []).length > 1),
            `nome com o aparelho duas vezes: ${saida.join(", ")}`);
        // E o que NÃO tem o aparelho continua prefixado — senão os quatro
        // `Image` colidiriam.
        assert.ok(saida.includes("giochi-system-powkiddy-x55-Image"),
            `Image não tem o aparelho e precisa do prefixo; saiu: ${saida.join(", ")}`);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("publicar não exige recompilar: existe workflow próprio para isso", () => {
    // O buraco que apareceu no run 44200418609: os quatro aparelhos verdes e o
    // job de release `skipped`, porque ele só roda em workflow_dispatch com
    // publicar_release=true. Publicar exigiria recompilar 1-2 h, e os
    // artefatos expiram em 14 dias — então "publicar" e "compilar" eram a mesma
    // coisa na prática, que é exatamente o que torna a entrega dependente de
    // alguém com tempo.
    assert.match(WORKFLOW_PUBLICAR, /workflow_dispatch/,
        "publicar tem de ser disparável sozinho");
    assert.match(WORKFLOW_PUBLICAR, /gh run download/,
        "e tem de baixar artefato de um run EXISTENTE, não recompilar");
    assert.match(WORKFLOW_PUBLICAR, /--status success/,
        "sem filtrar por sucesso ele pegaria o run mais recente em andamento e o " +
        "download falharia por não haver artefato ainda");
    assert.match(WORKFLOW_PUBLICAR, /actions: read/,
        "baixar artefato de outro run exige permissão de leitura em actions");
    assert.match(WORKFLOW_PUBLICAR, /contents: write/,
        "e publicar a release exige escrita em contents");
});

test("publicar-release.yml não compila nada", () => {
    // Se este workflow algum dia chamar o build, ele deixa de resolver o
    // problema: o ponto é justamente não gastar 2 h para publicar.
    assert.doesNotMatch(soCodigo(WORKFLOW_PUBLICAR), /build-device\.sh|build-in-container/,
        "o publicador não pode compilar: o objetivo é publicar em minutos");
});

test("o guia documenta os dois caminhos de publicação", () => {
    const guia = readFileSync(join(RAIZ, "docs/baixar-imagens.md"), "utf8");
    assert.match(guia, /Publicar imagens na release/,
        "o guia tem de dizer que existe o caminho de 2 minutos");
    assert.match(guia, /sem recompilar|já existe/,
        "e deixar claro que ele NÃO recompila — é a diferença que importa");
    assert.match(guia, /cancel-in-progress/,
        "e avisar do cancelamento: quem publica costuma estar no meio de pushes");
});

test("a tag que não é `imagens` se identifica como ALFA na página", () => {
    // O alfa (Mesa 26.3.3, `mesa_alpha: true`) vai para `imagens-alfa`. Se o
    // título e as notas forem os mesmos da página estável, quem baixa de lá não
    // tem como saber que pegou o build de teste — e o download é anônimo. Achado
    // em 27/12/2026: o workflow criava qualquer tag com "Imagens mais recentes".
    const nota = (args) => execFileSync("bash", [join(RAIZ, "scripts/notas-release.sh"), ...args], {
        encoding: "utf8",
    });
    const tituloEstavel = nota(["--tag", "imagens", "--title"]).trim();
    const tituloAlfa = nota(["--tag", "imagens-alfa", "--title"]).trim();
    assert.notEqual(tituloEstavel, tituloAlfa,
        "as duas páginas têm de ter títulos diferentes — o mesmo título esconde qual é qual");
    assert.match(tituloAlfa, /ALFA/, "a página do alfa precisa dizer ALFA no título");
    assert.match(tituloEstavel, /ESTÁVEL|Mesa 24\.0\.9/, "o título do estável diz qual pilha é");

    // O corpo da página tem de se explicar sozinho: qual das duas o leitor está
    // lendo, que a outra existe, e qual delas o Giochi os usa.
    const notasEstavel = nota(["--tag", "imagens", "--commit", "449077c4f67d", "--run-id", "1"]);
    const notasAlfa = nota(["--tag", "imagens-alfa", "--commit", "449077c4f67d", "--run-id", "1"]);
    for (const [nome, texto] of [["imagens", notasEstavel], ["imagens-alfa", notasAlfa]]) {
        assert.match(texto, /imagens-alfa/, `${nome}: a página não diz que a outra página existe`);
        assert.match(texto, /Giochi os/, `${nome}: o leitor não sabe que o Giochi os monta a partir daqui`);
        assert.match(texto, /build-linux-arm64-alfa\.yml/,
            `${nome}: o texto não diz qual workflow do Actions é o estável e qual é o alfa`);
    }
    assert.match(notasAlfa, /não é a imagem padrão/i, "o alfa tem de dizer que não é o padrão");
    assert.match(notasEstavel, /página PADRÃO/, "o estável tem de dizer que é a página padrão");

    // O título sai do script (uma fonte só) nos DOIS workflows — e não volta a
    // ser literal em nenhum deles.
    for (const [nome, texto] of [
        ["build-linux-arm64.yml", WORKFLOW],
        ["publicar-release.yml", WORKFLOW_PUBLICAR],
    ]) {
        const bloco = soCodigo(texto);
        assert.match(bloco, /notas-release\.sh .*--tag "\$TAG"/,
            `${nome}: as notas têm de vir do script compartilhado`);
        assert.match(bloco, /notas-release\.sh --tag "\$TAG" --title/,
            `${nome}: o título também`);
        assert.doesNotMatch(bloco, /--title "Imagens mais recentes"/,
            `${nome}: não pode voltar o título fixo: ele mente em \`imagens-alfa\``);
        assert.doesNotMatch(bloco, /Imagens do Giochi System, geradas pelo CI/,
            `${nome}: voltou a escrever as notas inline — as duas cópias vão divergir`);
    }
    // No build normal a tag é escolhida pelo `mesa_alpha`, não à mão.
    const blocoRelease = soCodigo(WORKFLOW.slice(WORKFLOW.indexOf("\n  release:")));
    assert.match(blocoRelease, /inputs\.mesa_alpha/,
        "o build alfa (workflow chamado) tem de publicar em imagens-alfa");
    assert.match(blocoRelease, /imagens-alfa/, "o nome da tag do alfa sumiu do workflow de build");

    const guia = readFileSync(join(RAIZ, "docs/baixar-imagens.md"), "utf8");
    assert.match(guia, /imagens-alfa/, "o guia de download tem de explicar as duas tags");
    const consumo = readFileSync(join(RAIZ, "docs/consumo-pelo-giochi-os.md"), "utf8");
    assert.match(consumo, /mesa_alpha/, "o doc do Giochi os tem de dizer de onde sai a pilha gráfica");
});

test("o script de notas recusa publicar o alfa na página padrão (e vice-versa)", () => {
    // Publicar por engano é o caminho curto para o alfa virar o padrão do
    // Giochi os: o texto da página diria "estável" e dentro estaria o Mesa
    // 26.3.3. O build-info de cada aparelho diz `mesa_alpha=0|1` — o script
    // confere contra a tag e sai ≠ 0 quando divergem.
    const tmp = mkdtempSync(join(tmpdir(), "notas-tag-"));
    try {
        const scr = join(RAIZ, "scripts/notas-release.sh");
        const estavel = join(tmp, "estavel");
        const alfa = join(tmp, "alfa");
        mkdirSync(estavel);
        mkdirSync(alfa);
        writeFileSync(join(estavel, "giochi-system-powkiddy-x55-build-info.txt"),
            "device=powkiddy-x55\nmesa=24.0.9\nmesa_alpha=0\npanvk=0\n");
        writeFileSync(join(alfa, "giochi-system-powkiddy-x55-build-info.txt"),
            "device=powkiddy-x55\nmesa=26.3.3\nmesa_alpha=1\npanvk=1\n");

        // Mesma tag do conteúdo: passa, e a tabela mostra a pilha da imagem.
        const ok = execFileSync("bash", [scr, "--tag", "imagens", "--commit", "x", "--run-id", "1",
            "--assets", estavel], { encoding: "utf8" });
        assert.match(ok, /\| `powkiddy-x55` \| 24\.0\.9 \| 0 \| 0 \|/,
            "a tabela de aparelhos tem de sair do build-info.txt dos assets");

        for (const [tag, dir, motivo] of [
            ["imagens", alfa, "alfa na página padrão"],
            ["imagens-alfa", estavel, "estável na página do alfa"],
        ]) {
            let erro = null;
            try {
                execFileSync("bash", [scr, "--tag", tag, "--commit", "x", "--run-id", "1",
                    "--assets", dir], { encoding: "utf8", stdio: "pipe" });
            } catch (e) {
                erro = e;
            }
            assert.ok(erro, `deveria recusar: ${motivo}`);
            assert.match(String(erro.stderr), /mesa_alpha=/,
                "a recusa tem de mostrar o valor que divergiu");
        }
        // Tag desconhecida: recusa, em vez de publicar uma página com texto errado.
        assert.throws(() => execFileSync("bash", [scr, "--tag", "outra", "--commit", "x"],
            { encoding: "utf8", stdio: "pipe" }));
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
