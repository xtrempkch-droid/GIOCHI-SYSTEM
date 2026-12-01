// A partição de dados do usuário (`/user`), em ext4, exFAT e FAT32.
//
// ## O bug que este arquivo passou a existir para impedir
//
// A primeira versão do `S20userdata` procurava `/dev/disk/by-label/GIOCHI_USER`.
// Esse diretório **não existe** nesta imagem: o Buildroot é configurado com
// `BR2_ROOTFS_DEVICE_CREATION_DYNAMIC_DEVTMPFS=y` e **nem mdev nem udev** —
// devtmpfs cria os nodes dos devices, não os symlinks por rótulo. Quem cria
// by-label é o udev.
//
// Resultado real: o script nunca achava a partição, `/user` ficava sempre no
// rootfs, e nada dizia isso.
//
// **Por que o teste antigo passava:** a bancada dele *criava* o symlink
// by-label. O mock era mais generoso que o aparelho — a mesma classe do
// `mount` falso que lia `ext4` como argumento de `-t` e "montava" um caminho
// inexistente. A ferramenta respondia, e a resposta não era lida com
// desconfiança.
//
// Agora a bancada **não cria by-label nenhum**, e um dos testes falha se o
// script voltar a depender dele.
//
// ## Como a bancada imita o aparelho
//
//   /sys/class/block/<part>/partition   ← só existe PARA PARTIÇÕES; é a
//                                          enumeração autoritativa, sem
//                                          adivinhar `sda1` vs `mmcblk0p1`
//   /dev/<part>                         ← arquivo com o magic do filesystem
//                                          nos offsets que o script lê
//   mount falso                         ← mapeia device -> diretório de
//                                          conteúdo, e registra a chamada
//
// Nada aqui precisa de root, loop device ou kernel.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync,
    rmSync, statSync, cpSync, openSync, writeSync, closeSync, symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const SCRIPT = path.join(ROOT, "device/common/rootfs-overlay/etc/init.d/S20userdata");

/** Só o CÓDIGO: sem linhas que começam com `#`. Comparar posições no texto
 *  inteiro acha a menção em comentário e dá falso positivo. */
function semComentarios(texto) {
    return texto
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
}

/** A linha de mount DO DEVICE DE DADOS.
 *
 *  Procurar `fmask` no log inteiro dá falso positivo: o script tenta a p1
 *  (vfat, com fmask) antes da p3, e essa linha fica registrada. Foi assim que
 *  a mutação "exFAT sem fmask" passou sem ser pega. */
function linhaDoDados(log, nome) {
    // A ÚLTIMA, não a primeira: com o fallback em degraus o script tenta o
    // device mais de uma vez, e a que montou é a última. A primeira pode ser a
    // tentativa que o kernel recusou (charset indisponível).
    const linhas = log.split("\n").filter((l) => l.includes(nome) && /^mount /.test(l));
    return linhas.length ? linhas[linhas.length - 1] : "";
}

/** Escreve o magic do filesystem no arquivo que imita o device.
 *
 *  Além do magic vai o TAMANHO do volume, que o script lê do superbloco para
 *  comparar com a partição. Sem ele, `tamanho_fs_setores` devolve vazio e o
 *  teste não exercita a comparação que a issue #8 pede. */
function gravarMagic(arquivo, tipo, volumeBytes = 704 * 1024 * 1024) {
    const buf = Buffer.alloc(2048);
    if (tipo === "ext4") {
        buf[1080] = 0x53;
        buf[1081] = 0xef;
        buf.writeUInt32LE(Math.floor(volumeBytes / 4096), 1024 + 4);   // s_blocks_count_lo
        buf.writeUInt32LE(2, 1024 + 0x18);                             // s_log_block_size = 2
    } else if (tipo === "exfat") {
        buf.write("EXFAT", 3, "latin1");
        buf[108] = 9;                                                  // bytes/setor = 512
        buf.writeUInt32LE(Math.floor(volumeBytes / 512), 72);          // VolumeLength (low)
        buf.writeUInt32LE(0, 76);                                      // VolumeLength (high)
    } else if (tipo === "vfat") {
        buf.write("FAT32", 82, "latin1");
        buf.writeUInt16LE(512, 11);                                    // bytes/setor
        buf.writeUInt32LE(Math.floor(volumeBytes / 512), 32);          // total de setores
    }
    writeFileSync(arquivo, buf);
}

function bancada(o = {}) {
    const {
        tipo = "ext4",
        conteudoRootfs = null,
        conteudoDados = null,
        jaMontado = false,
        segundoCartao = false,
        segundoComMarcador = false,
        segundoTipo = null,
        semP3 = false,
        recusarCharset = false,
        dadosSetores = 1441792,          // p3 de 704 MiB, como a imagem
        volumeSetores = null,            // volume do FS (superbloco); null = igual
        dfKib = 718848,                  // 702 MiB: o que o `df` devolve
        dfUsadoKib = 6048,
        dfLivreKib = 712800,
    } = o;

    const raiz = mkdtempSync(path.join(tmpdir(), "giochi-ud-"));
    const d = {
        raiz,
        bin: path.join(raiz, "bin"),
        dev: path.join(raiz, "dev"),
        user: path.join(raiz, "user"),
        run: path.join(raiz, "run/giochi"),
        sysClassBlk: path.join(raiz, "sys/class/block"),
        sysDevBlk: path.join(raiz, "sys/dev/block"),
    };
    for (const p of [d.bin, d.dev, d.user, d.run, d.sysClassBlk, d.sysDevBlk]) {
        mkdirSync(p, { recursive: true });
    }

    const povoar = (dir, obj) => {
        if (!obj) return;
        for (const [nome, txt] of Object.entries(obj)) {
            mkdirSync(path.join(dir, path.dirname(nome)), { recursive: true });
            writeFileSync(path.join(dir, nome), txt);
        }
    };
    povoar(d.user, conteudoRootfs);

    const criarParticao = (nome, fs, conteudo, setores = 1441792, volumeSetores = setores) => {
        mkdirSync(path.join(d.sysClassBlk, nome), { recursive: true });
        writeFileSync(path.join(d.sysClassBlk, nome, "partition"), "1\n");
        // O sysfs sempre reporta setores de 512 — é o que o script lê para
        // comparar com o tamanho do filesystem (issue #8).
        writeFileSync(path.join(d.sysClassBlk, nome, "size"), String(setores) + "\n");
        gravarMagic(path.join(d.dev, nome), fs, volumeSetores * 512);
        const dir = path.join(raiz, "conteudo", nome);
        mkdirSync(dir, { recursive: true });
        povoar(dir, conteudo);
    };
    criarParticao("mmcblk1p1", "vfat", null);   // boot
    criarParticao("mmcblk1p2", "ext4", null);   // rootfs — SEMPRE ext4
    if (!semP3) criarParticao("mmcblk1p3", tipo, conteudoDados, dadosSetores, volumeSetores ?? dadosSetores); // dados
    criarParticao("mmcblk0p1", "vfat", null);   // eMMC interna, não é a nossa
    if (segundoCartao) {
        criarParticao(
            "mmcblk2p1",
            segundoTipo || tipo,
            segundoComMarcador ? { "giochi-user/.keep": "" } : null,
        );
    }

    // /sys/dev/block/<maj:min> -> rootfs em mmcblk1p2
    mkdirSync(path.join(d.sysDevBlk, "mmcblk1/mmcblk1p2"), { recursive: true });
    symlinkSync(path.join(d.sysDevBlk, "mmcblk1/mmcblk1p2"), path.join(d.sysDevBlk, "179:2"));

    // ── mount falso ──
    const registro = path.join(raiz, "chamadas.log");
    writeFileSync(registro, "");
    writeFileSync(
        path.join(d.bin, "mount"),
        `#!/bin/sh
echo "mount $*" >> "${registro}"
${recusarCharset ? '# simula kernel SEM CONFIG_NLS_UTF8: mount com charset falha inteiro\ncase "$*" in *iocharset*) exit 32 ;; esac' : ""}
src=""; dst=""; pular=0; leropts=0
for a in "$@"; do
  if [ "$pular" = 1 ]; then pular=0; continue; fi
  if [ "$leropts" = 1 ]; then leropts=0; continue; fi
  case "$a" in
    -t) pular=1 ;;
    -o) leropts=1 ;;
    -*) ;;
    *) if [ -z "$src" ]; then src="$a"; else dst="$a"; fi ;;
  esac
done
[ -n "$src" ] && [ -n "$dst" ] || exit 1
base="$(basename "$src")"
origem="${raiz}/conteudo/$base"
[ -d "$origem" ] || exit 1
rm -rf "$dst"/* "$dst"/.[!.]* 2>/dev/null
mkdir -p "$dst"
cp -r "$origem/." "$dst/" 2>/dev/null
exit 0
`,
    );
    writeFileSync(path.join(d.bin, "umount"), `#!/bin/sh\necho "umount $*" >> "${registro}"\nexit 0\n`);
    writeFileSync(path.join(d.bin, "mountpoint"), `#!/bin/sh\n${jaMontado ? "exit 0" : "exit 1"}\n`);
    writeFileSync(path.join(d.bin, "df"),
        `#!/bin/sh\necho "Filesystem 1K-blocks Used Available"\necho "/dev/x ${dfKib} ${dfUsadoKib} ${dfLivreKib}"\n`);
    for (const f of ["mount", "umount", "mountpoint", "df"]) chmodSync(path.join(d.bin, f), 0o755);

    writeFileSync(
        path.join(raiz, "mounts"),
        jaMontado ? `tmpfs / tmpfs rw 0 0\n${d.dev}/mmcblk1p3 ${d.user} ext4 rw 0 0\n` : "tmpfs / tmpfs rw 0 0\n",
    );
    writeFileSync(path.join(raiz, "mountinfo"), "24 1 179:2 / / rw - ext4 /dev/root rw\n");

    if (jaMontado) {
        cpSync(path.join(raiz, "conteudo/mmcblk1p3"), d.user, { recursive: true });
    }

    const fonte = readFileSync(SCRIPT, "utf8")
        .replace(/^MNT=\/user$/m, `MNT=${d.user}`)
        .replace(/\/run\/giochi/g, d.run)
        .replace(/\/sys\/class\/block/g, d.sysClassBlk)
        .replace(/\/sys\/dev\/block/g, d.sysDevBlk)
        .replace(/\/dev\/\$_nome/g, `${d.dev}/$_nome`)
        .replace(/\/proc\/self\/mountinfo/g, path.join(raiz, "mountinfo"))
        .replace(/\/proc\/mounts/g, path.join(raiz, "mounts"));
    const script = path.join(raiz, "S20userdata");
    writeFileSync(script, fonte);
    chmodSync(script, 0o755);

    // O mount falso copia o conteúdo, então o "device" de dados tem de refletir
    // o que o script escreveu: sincroniza de volta SÓ quando houve mount.
    const rodar = () => {
        const saida = execFileSync("sh", [script], {
            env: { ...process.env, PATH: `${d.bin}:${process.env.PATH}` },
            encoding: "utf8",
            stdio: "pipe",
        });
        return saida;
    };

    return {
        ...d,
        registro,
        rodar,
        chamadas: () => readFileSync(registro, "utf8"),
        limpar: () => rmSync(raiz, { recursive: true, force: true }),
    };
}

test("acha a p3 do cartão do rootfs SEM /dev/disk/by-label (o bug de 27/11)", () => {
    // O diretório by-label não existe no aparelho (devtmpfs sem mdev/udev). A
    // descoberta agora é por LAYOUT: p3 do cartão do rootfs.
    const b = bancada({ tipo: "ext4", conteudoRootfs: { "musica/faixa.mp3": "MUSICA" } });
    try {
        const saida = b.rodar();
        assert.match(saida, /montada em/, `não montou: ${saida}`);
        assert.match(saida, /layout/, "não identificou por layout");
        assert.ok(existsSync(path.join(b.user, "musica/faixa.mp3")),
            "o conteúdo do /user do rootfs não foi migrado");
    } finally {
        b.limpar();
    }
});

test("o script NÃO pode voltar a depender de by-label", () => {
    const fonte = readFileSync(SCRIPT, "utf8");
    assert.match(fonte, /layout/i, "o critério de layout sumiu");
    assert.match(fonte, /\/sys\/class\/block\/\*\/partition/,
        "a enumeração por /sys/class/block/*/partition sumiu — é ela que não depende de symlink");

    // Comparar no CÓDIGO, não nos comentários: o cabeçalho do script cita
    // `/dev/disk/by-label` justamente para explicar por que não se usa.
    const codigo = semComentarios(fonte);
    const iByLabel = codigo.indexOf("/dev/disk/by-label");
    const iLayout = codigo.indexOf("/sys/class/block/*/partition");
    assert.ok(iByLabel === -1 || (iLayout !== -1 && iLayout < iByLabel),
        "by-label aparece no código antes da enumeração por sysfs — voltou a ser a fonte primária");
});

test("exFAT monta com fmask=0000 — sem isso o port não roda", () => {
    const b = bancada({ tipo: "exfat" });
    try {
        const saida = b.rodar();
        assert.match(saida, /exfat/, `não detectou exFAT: ${saida}`);
        const linha = linhaDoDados(b.chamadas(), "mmcblk1p3");
        assert.ok(linha, `nenhuma linha de mount da p3:\n${b.chamadas()}`);
        assert.match(linha, /-t exfat/, "não montou como exfat");
        assert.match(linha, /fmask=0000/, "exFAT sem fmask=0000: nada é executável");
        assert.match(linha, /dmask=0000/, "diretório também precisa de 0777");
        assert.match(linha, /uid=0,gid=0/, "sem uid/gid o dono fica indefinido");
        assert.match(linha, /iocharset=utf8/, "sem utf8, nome com acento quebra");
    } finally {
        b.limpar();
    }
});

test("FAT32 monta com o mesmo tratamento, e com code page", () => {
    const b = bancada({ tipo: "vfat" });
    try {
        b.rodar();
        const linha = linhaDoDados(b.chamadas(), "mmcblk1p3");
        assert.ok(linha, "nenhuma linha de mount da p3");
        assert.match(linha, /-t vfat/, "não montou como vfat");
        assert.match(linha, /fmask=0000/, "FAT também não guarda permissão");
        assert.match(linha, /codepage=437/, "FAT32 precisa de code page para nome curto");
    } finally {
        b.limpar();
    }
});

test("ext4 continua montando sem opção de permissão", () => {
    const b = bancada({ tipo: "ext4" });
    try {
        b.rodar();
        const log = b.chamadas();
        assert.match(log, /-t ext4/, "não montou como ext4");
        // Olhar a LINHA do device de dados: o log inteiro inclui a tentativa na
        // p1 (vfat, com fmask), e `doesNotMatch(/fmask/)` acusaria falso
        // positivo — o defeito oposto do que se quer pegar.
        const linha = linhaDoDados(log, "mmcblk1p3");
        assert.ok(linha, `não há linha de mount da p3 em ext4 no log:\n${log}`);
        assert.doesNotMatch(linha, /fmask/, "fmask em ext4 dá EINVAL e a p3 não monta");
        assert.doesNotMatch(linha, /dmask/, "dmask em ext4 idem");
    } finally {
        b.limpar();
    }
});

test("migrar para exFAT usa cp -r, não cp -a (não há o que preservar)", () => {
    const b = bancada({ tipo: "exfat", conteudoRootfs: { "LEIA-ME.txt": "LEIAME" } });
    try {
        b.rodar();
        assert.equal(readFileSync(path.join(b.user, "LEIA-ME.txt"), "utf8"), "LEIAME",
            "a migração para exFAT não copiou");
        // E o script tem de usar `cp -r` no ramo de exFAT/fat.
        const fonte = readFileSync(SCRIPT, "utf8");
        assert.match(fonte, /exfat\|vfat\)\s*cp -r/,
            "o ramo de exFAT/FAT tem de usar cp -r: cp -a tenta preservar dono e permissão, " +
                "que não existem lá, e o busybox cp pode abortar no meio");
    } finally {
        b.limpar();
    }
});

test("partição que JÁ tem conteúdo não é tocada — save de jogo não se sobrescreve", () => {
    const b = bancada({
        tipo: "ext4",
        conteudoRootfs: { "LEIA-ME.txt": "LEIAME" },
        conteudoDados: { "games/save-do-jogo.sav": "SAVE" },
    });
    try {
        const saida = b.rodar();
        assert.equal(readFileSync(path.join(b.user, "games/save-do-jogo.sav"), "utf8"), "SAVE",
            "o save foi sobrescrito ou apagado");
        assert.ok(!existsSync(path.join(b.user, "LEIA-ME.txt")),
            "migrou por cima de uma partição que já tinha conteúdo");
        assert.match(saida, /já tem conteúdo|não mexo/i, "tem de dizer que não mexeu");
    } finally {
        b.limpar();
    }
});

test("/user/home é criado na partição — é o $HOME do sandbox do PortMaster", () => {
    // O `bwrap` recusa fonte de bind que não exista, com `Can't find source
    // path`, e o cartão do PortMaster não abre (issue #10, medido no X55 em
    // 01/12/2026). As outras quatro pastas já eram criadas; `home` não.
    const b = bancada({ tipo: "ext4" });
    try {
        b.rodar();
        assert.ok(existsSync(path.join(b.user, "home")),
            "/user/home não foi criado — o giochi-ports recusaria a fonte do bind");
        assert.ok(statSync(path.join(b.user, "home")).isDirectory(),
            "/user/home existe e não é diretório");
    } finally {
        b.limpar();
    }
});

test("segundo cartão só é aceito com o marcador giochi-user", () => {
    const sem = bancada({ tipo: "exfat", segundoCartao: true, segundoComMarcador: false });
    try {
        const saida = sem.rodar();
        assert.doesNotMatch(saida, /mmcblk2p1/, "aceitou um segundo cartão SEM marcador");
    } finally {
        sem.limpar();
    }
});

test("/user já montado não é remontado nem desmontado", () => {
    const b = bancada({ tipo: "ext4", jaMontado: true });
    try {
        const saida = b.rodar();
        assert.match(saida, /já está montado/i);
        const log = b.chamadas();
        assert.doesNotMatch(log, /^mount /m, "não pode chamar mount");
        assert.doesNotMatch(log, /umount/, "não pode desmontar o que não montou");
    } finally {
        b.limpar();
    }
});

test("a espera pela partição continua curta (ou não existe mais)", () => {
    const fonte = readFileSync(SCRIPT, "utf8");
    const m = fonte.match(/while \[ "\$tentativa" -lt (\d+) \]/);
    if (m) {
        assert.ok(Number(m[1]) <= 5,
            `o laço tenta ${m[1]} vezes: medido, 10 tentativas davam 10,0 s de boot a mais`);
    }
});

test("o script é executável e está no overlay comum", () => {
    const st = statSync(SCRIPT);
    assert.ok(st.mode & 0o111, "S20userdata sem +x: o rcS não o executa (§12.50)");
    assert.ok(SCRIPT.includes(path.join("device", "common", "rootfs-overlay")),
        "tem de estar no overlay COMUM, não no de um aparelho");
});

test("o make-sd-image gera p3 em exFAT, vfat e ext4", () => {
    const sd = readFileSync(path.join(ROOT, "scripts/make-sd-image.sh"), "utf8");
    assert.match(sd, /--user-fs/, "falta a opção");
    assert.match(sd, /mkfs\.exfat/, "falta o mkfs de exFAT");
    assert.match(sd, /mkfs\.vfat -F 32 -n GIOCHI_USER/, "falta o mkfs de FAT32 para a p3");
    assert.equal("GIOCHI_USER".length, 11, "o rótulo tem de caber nos 11 do FAT");
    // exFAT é o padrão: é o que resolve o caso do usuário no Windows.
    assert.match(sd, /^USER_FS=exfat$/m, "exFAT tem de ser o padrão");
    // Issue #8, item 2: o filesystem da p3 nasce do tamanho da partição. Se
    // alguém trocar por um número menor (ou por "data"), a imagem já sai com
    // filesystem menor que a partição — o defeito que o S20userdata conserta.
    assert.match(sd, /truncate -s "\$\{DATA_PART_MIB\}M" "\$DATA_IMAGE"/,
        "o filesystem da p3 tem de nascer com DATA_PART_MIB (o tamanho da partição)");
});

test("o kernel tem exFAT e UTF-8 nos três aparelhos, e o gate cobra", async () => {
    const { readFile } = await import("node:fs/promises");
    for (const pasta of ["powkiddy x55", "powkiddy x35h", "r35s"]) {
        const frag = await readFile(path.join(ROOT, "device", pasta, "linux.fragment"), "utf8");
        assert.match(frag, /^CONFIG_EXFAT_FS=y$/m, `${pasta}: falta CONFIG_EXFAT_FS=y`);
        assert.match(frag, /^CONFIG_NLS_UTF8=y$/m, `${pasta}: falta CONFIG_NLS_UTF8=y`);
        assert.doesNotMatch(frag, /^CONFIG_EXFAT_FS=m$/m,
            `${pasta}: =m não monta no boot — não há autoload (§12.43)`);

        const req = await readFile(path.join(ROOT, "device", pasta, "kernel-required.txt"), "utf8");
        for (const s of ["CONFIG_EXFAT_FS", "CONFIG_NLS_UTF8"]) {
            assert.match(req, new RegExp(`^${s}$`, "m"),
                `${pasta}: ${s} não está no kernel-required — o fragmento é delta, ` +
                    `e sem o gate ele pode sumir em silêncio (§12.9)`);
        }
    }
});

test("nenhum script depende de /dev/disk/by-label existir", () => {
    // O symlink por rótulo é criado pelo udev; esta imagem é devtmpfs puro.
    const arquivos = [
        "device/common/rootfs-overlay/etc/init.d/S20userdata",
        "device/common/rootfs-overlay/etc/init.d/S09bootpart",
        "device/common/rootfs-overlay/usr/lib/giochi/discos.sh",
    ];
    for (const rel of arquivos) {
        const codigo = semComentarios(readFileSync(path.join(ROOT, rel), "utf8"));
        const iLabel = codigo.indexOf("/dev/disk/by-label");
        if (iLabel === -1) continue;
        const iDescoberta = codigo.search(/\/sys\/class\/block|extlinux\/extlinux\.conf/);
        assert.ok(iDescoberta !== -1 && iDescoberta < iLabel,
            `${path.basename(rel)}: by-label antes da descoberta por sysfs/conteúdo`);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// O SEGUNDO CARTÃO em FAT/exFAT — o pedido de 27/11/2026
//
// O pedido original era: "o cartão que o usuário usa (aquele sdcard2) tem de
// poder ser FAT". Não é sobre o cartão do sistema — esse continua ext4, porque
// FAT não guarda permissão, symlink nem device node.
//
// O risco de confundir os dois é o sistema não bootar. Por isso estes casos
// existem separados dos da p3: um segundo cartão em FAT32 tem de funcionar, e a
// p2 do sistema tem de ser impossível de virar FAT.
// ─────────────────────────────────────────────────────────────────────────────

test("segundo cartão em FAT32, com marcador, é montado em /user", () => {
    // É o caso do sdcard2: o usuário formatou como FAT32 no Windows, criou a
    // pasta `giochi-user` e enfiou no slot 2. Tem de montar, com fmask=0000,
    // senão `ports/*.sh` e o binário de um jogo não rodam.
    const b = bancada({
        tipo: "ext4",
        semP3: true,                       // cartão do sistema SEM partição de dados
        segundoCartao: true,
        segundoComMarcador: true,
        segundoTipo: "vfat",
    });
    try {
        const saida = b.rodar();
        assert.match(saida, /mmcblk2p1/, `não montou o segundo cartão: ${saida}`);
        assert.match(saida, /vfat/, "não detectou FAT32");
        assert.match(saida, /marcador/, "não identificou pelo marcador giochi-user");

        const linha = linhaDoDados(b.chamadas(), "mmcblk2p1");
        assert.match(linha, /-t vfat/, "não montou como vfat");
        assert.match(linha, /fmask=0000/, "FAT32 sem fmask=0000: nada é executável");
        assert.match(linha, /iocharset=utf8/, "sem utf8, nome com acento quebra");
        assert.match(saida, /não guarda permissão/, "tem de avisar que FAT não guarda permissão");
    } finally {
        b.limpar();
    }
});

test("segundo cartão em exFAT também monta — é o caso mais provável no Windows", () => {
    const b = bancada({
        tipo: "ext4",
        semP3: true,
        segundoCartao: true,
        segundoComMarcador: true,
        segundoTipo: "exfat",
    });
    try {
        const saida = b.rodar();
        assert.match(saida, /mmcblk2p1/, `não montou: ${saida}`);
        assert.match(linhaDoDados(b.chamadas(), "mmcblk2p1"), /-t exfat/);
    } finally {
        b.limpar();
    }
});

test("a p3 do cartão do sistema ganha do segundo cartão (ordem determinística)", () => {
    // Com os DOIS presentes, a p3 é a de casa: mesma imagem, mesmo conteúdo,
    // e é o que o build gerou. O segundo cartão é fallback — sem essa ordem, a
    // escolha dependeria da enumeração, que varia entre boots.
    const b = bancada({
        tipo: "ext4",
        segundoCartao: true,
        segundoComMarcador: true,
        segundoTipo: "vfat",
    });
    try {
        b.rodar();
        const log = b.chamadas();
        assert.match(linhaDoDados(log, "mmcblk1p3"), /-t ext4/, "não usou a p3");
        assert.doesNotMatch(log, /mmcblk2p1.*\n.*mmcblk2p1/, "montou o segundo cartão também");
    } finally {
        b.limpar();
    }
});

test("o rootfs (p2) NUNCA é candidato a /user", () => {
    // Montar o sistema em cima de /user mostraria a raiz inteira ali — e o
    // teste de marcador acharia `games`/`musica` do próprio sistema. Este caso
    // garante que a p2 é pulada antes de qualquer tentativa.
    const b = bancada({ tipo: "ext4" });
    try {
        b.rodar();
        const log = b.chamadas();
        assert.doesNotMatch(log, /^mount .*mmcblk1p2 /m,
            "montou o rootfs em /user — montar a partição do sistema em /user mostra a raiz inteira");
    } finally {
        b.limpar();
    }
});

test("o make-sd-image RECUSA um rootfs que não seja ext4 (guarda da p2)", () => {
    // A confusão que pode quebrar o sistema: achar que "--user-fs vfat" é para
    // tudo. Se alguém apontar o rootfs para FAT, o kernel chega ao init e não
    // encontra /sbin/init — tela preta, sem mensagem. O erro tem de aparecer na
    // CONSTRUÇÃO.
    const sd = readFileSync(path.join(ROOT, "scripts/make-sd-image.sh"), "utf8");
    assert.match(sd, /ROOTFS_MAGIC/, "falta a leitura do magic do rootfs");
    assert.match(sd, /53ef/, "falta a comparação com o magic de ext4");
    assert.match(sd, /NÃO é ext4/, "falta a mensagem de recusa");
    // E a mensagem tem de apontar a diferença para o leitor confuso.
    assert.match(sd, /partição de DADOS é outra coisa|DADOS é outra coisa/,
        "a mensagem tem de distinguir p2 (sistema) de p3 (dados)");
});

test("--user-fs afeta SÓ a p3: o código da p2 não menciona USER_FS", () => {
    // Prova estática: se `USER_FS` aparecesse na criação da p2, um
    // `--user-fs vfat` transformaria o sistema em FAT.
    const sd = readFileSync(path.join(ROOT, "scripts/make-sd-image.sh"), "utf8");
    const linhas = sd.split("\n");
    const iP2 = linhas.findIndex((l) => /mkfs\.ext4 -q -L GIOCHI /.test(l));
    assert.ok(iP2 >= 0, "não achei a linha que formata a p2 (mkfs.ext4 -L GIOCHI)");
    assert.doesNotMatch(linhas[iP2], /USER_FS/,
        "a formatação da p2 (sistema) usa USER_FS — um --user-fs vfat tornaria o SISTEMA em FAT");

    // E o rootfs vem do Buildroot: a p2 nunca é reformatada a partir do zero.
    assert.match(sd, /rootfs\.ext4/, "a p2 tem de vir do rootfs.ext4 do Buildroot");
});

test("sem NLS_UTF8 no kernel, o mount CAI para o degrau seguinte em vez de morrer", () => {
    // Medido em 27/11/2026 num kernel sem `CONFIG_NLS_UTF8`:
    //     mount: wrong fs type, bad option, bad superblock ... missing codepage
    // A mensagem acusa superbloco para um problema de MÓDULO, e o que se perde é
    // o `/user` inteiro — não só o acento do nome do arquivo.
    //
    // Com o fallback em degraus, o mount tenta sem charset e a partição monta.
    // O aviso tem de aparecer: sem ele, "o acento está errado" parece bug de
    // outro lugar.
    const b = bancada({ tipo: "vfat", recusarCharset: true });
    try {
        const saida = b.rodar();
        assert.match(saida, /montada em/, `não montou nem no degrau degradado: ${saida}`);
        assert.match(saida, /ATENÇÃO/, "não avisou que o mount degradou");
        assert.match(saida, /NLS_UTF8/, "o aviso tem de nomear a causa (símbolo do kernel)");
        // E o mount que passou NÃO tem charset.
        const linha = linhaDoDados(b.chamadas(), "mmcblk1p3");
        assert.match(linha, /-t vfat/, "não montou como vfat");
        assert.doesNotMatch(linha, /iocharset/, "o degrau aceito não deveria ter charset");
        assert.match(linha, /fmask=0000/, "o degrau 2 preserva a permissão");
    } finally {
        b.limpar();
    }
});

test("o fallback tem 3 degraus, e o último ainda monta o dado", () => {
    // Se o mount falhar até com `fmask`, ainda vale montar sem opção: o dado
    // está lá, só não é executável. É melhor que /user não existir.
    const fonte = readFileSync(SCRIPT, "utf8");
    const degraus = (fonte.match(/Degrau \d:/g) || []).length;
    assert.equal(degraus, 3, `esperava 3 degraus, achei ${degraus}`);
    assert.match(fonte, /sem uid\/gid\/permissão/,
        "o degrau 3 tem de avisar que nada é executável");
});

// ─────────────────────────────────────────────────────────────────────────────
// O estado de /user para o app (issue #8, item 3)
//
// O app pergunta "quanto tem o /user?" e a resposta certa depende de DOIS
// números: o da partição (o que o cartão oferece) e o do filesystem (o que os
// arquivos alcançam). Com o `grow` antigo eles podiam divergir em 114 GiB, e o
// `df` mostrava só o menor — "702 MiB" num cartão de 128 GB.
// ─────────────────────────────────────────────────────────────────────────────

test("escreve /run/giochi/userdata com partição, filesystem e livre", () => {
    const b = bancada({ tipo: "ext4", dadosSetores: 1441792 });
    try {
        const saida = b.rodar();
        const estado = readFileSync(path.join(b.run, "userdata"), "utf8");
        assert.match(estado, /^device=.*mmcblk1p3$/m, "não registrou o device");
        assert.match(estado, /^tipo=ext4$/m, "não registrou o tipo");
        assert.match(estado, /^montado=1$/m, "não registrou que montou");
        assert.match(estado, /^particao_kib=720896$/m,
            "a partição tem 1441792 setores = 720896 KiB — número errado");
        assert.match(estado, /^filesystem_kib=720896$/m,
            "o volume vem do superbloco, não do df (o df reporta o utilizável, " +
            "que é menor que o volume nos três formatos)");
        assert.match(estado, /^livre_kib=712800$/m, "o livre vem do df");
        assert.doesNotMatch(saida, /AVISO: o filesystem de/,
            "avisou divergência com o volume igual ao da partição");
    } finally {
        b.limpar();
    }
});

test("filesystem menor que a partição: o estado diz os DOIS e o log avisa", () => {
    // O estado medido na issue #8: 120761344 KiB de partição, 718848 de df.
    const b = bancada({ tipo: "ext4", dadosSetores: 241522688, volumeSetores: 1437696 }); // volume de 702 MiB
    try {
        const saida = b.rodar();
        const estado = readFileSync(path.join(b.run, "userdata"), "utf8");
        assert.match(estado, /^particao_kib=120761344$/m, "tamanho da partição errado");
        assert.match(estado, /^filesystem_kib=718848$/m, "tamanho do volume errado");
        assert.match(saida, /AVISO: o filesystem de .* tem 702 MiB e a partição 117931 MiB/,
            "o aviso tem de nomear os dois tamanhos");
        assert.match(saida, /o espaço entre os dois NÃO é alcançável/);
        assert.match(saida, /correção: desmonte .*resize2fs/,
            "o aviso tem de dizer como corrigir");
    } finally {
        b.limpar();
    }
});

test("sem partição de dados, o estado diz montado=0 (não inventa tamanho)", () => {
    const b = bancada({ semP3: true });
    try {
        b.rodar();
        const estado = readFileSync(path.join(b.run, "userdata"), "utf8");
        assert.match(estado, /^montado=0$/m, "/user está no rootfs — o estado tem de dizer isso");
        assert.doesNotMatch(estado, /particao_kib=\d/, "inventou tamanho sem partição");
    } finally {
        b.limpar();
    }
});

test("/user já montado também tem estado escrito", () => {
    // Quem montou antes (o app, um init anterior) não escreveu o arquivo, e o
    // app o lê para saber o tamanho. Não mexer no mount não é motivo para não
    // medir.
    const b = bancada({ tipo: "ext4", jaMontado: true, dadosSetores: 1441792 });
    try {
        b.rodar();
        const estado = readFileSync(path.join(b.run, "userdata"), "utf8");
        assert.match(estado, /^montado=1$/m);
        assert.match(estado, /^device=.*mmcblk1p3$/m);
        assert.match(estado, /^particao_kib=720896$/m);
        assert.match(estado, /^filesystem_kib=720896$/m);
    } finally {
        b.limpar();
    }
});

test("o estado compara VOLUME (superbloco) com a partição, nunca o total do df", () => {
    // Medido no R35S em 01/12/2026, com o script recém-escrito: depois de
    // reformatar um exFAT de 29091 MiB, o `df` dizia 29086 MiB e o script
    // avisava divergência num filesystem recém-formatado.
    //
    // A causa: o `df` reporta o espaço UTILIZÁVEL, sempre menor que o volume —
    // a FAT e as regiões de boot moram dentro dele (exFAT: ~5 MiB num cartão de
    // 29 GiB), e o ext4 reserva 5% para o root por padrão (~1,4 GiB no mesmo
    // tamanho). Comparar `df` com a partição é a pergunta errada.
    //
    // Este teste usa números REALISTAS de `df` (abaixo do volume) numa partição
    // do tamanho do volume: sem a correção, ele acusaria divergência.
    const b = bancada({
        tipo: "exfat",
        dadosSetores: 1441792,      // partição = 704 MiB
        volumeSetores: 1441792,     // volume  = 704 MiB (superbloco)
        dfKib: 1430000,             // o df sempre reporta MENOS que o volume
        dfUsadoKib: 448,
        dfLivreKib: 1429000,
    });
    try {
        const saida = b.rodar();
        const estado = readFileSync(path.join(b.run, "userdata"), "utf8");
        assert.match(estado, /^filesystem_kib=720896$/m,
            "filesystem_kib tem de ser o VOLUME (1441792 setores = 720896 KiB)");
        assert.doesNotMatch(saida, /AVISO: o filesystem de/,
            "acusou divergência porque comparou o total do df (" +
            "1430000 KiB) com a partição. O df sempre é menor que o volume.");
        // E o que o df responde bem continua vindo dele.
        assert.match(estado, /^livre_kib=1429000$/m);
        assert.match(estado, /^usado_kib=448$/m);
    } finally {
        b.limpar();
    }
});

test("a comparação do estado é entre números da mesma fonte", () => {
    // A invariante, no texto: `filesystem_kib` sai de `tamanho_fs_setores`
    // (superbloco) e NÃO do `df`. Procurar `df` na linha que o define pega a
    // regressão antes de ela virar um aviso falso no aparelho.
    const fonte = readFileSync(SCRIPT, "utf8");
    const linhas = fonte.split("\n");
    const iEstado = linhas.findIndex((l) => l.includes("estado da partição de dados"));
    assert.ok(iEstado > 0, "o bloco do estado sumiu");
    const bloco = linhas.slice(iEstado, iEstado + 70).join("\n");

    const linhaFs = bloco.split("\n").find((l) => /^_fs_kib=/.test(l.trim()));
    assert.ok(linhaFs, "não achei a atribuição de _fs_kib no bloco do estado");
    assert.doesNotMatch(linhaFs, /df/,
        "_fs_kib saiu do `df`: " + linhaFs.trim() + ". O df reporta o utilizável, " +
        "que é menor que o volume nos três formatos — a comparação passa a dar " +
        "falso positivo em todo boot (medido no R35S em 01/12/2026)");
    assert.match(bloco, /tamanho_fs_setores "\$DATA_DEV"/,
        "_fs_kib tem de vir do superbloco (tamanho_fs_setores)");
});

test("backup da migração não fica em tmpfs quando não há o que migrar", () => {
    // Medido no R35S em 01/12/2026, depois de dois boots: o
    // /run/giochi/user-antes-da-montagem sobrevivia a cada boot. Ele é tmpfs
    // (RAM) e só serve à migração do primeiro boot; com a p3 já povoada, a
    // cópia do /user do rootfs é lixo — e num aparelho de 1 GB, lixo em RAM
    // conta.
    const b = bancada({
        tipo: "ext4",
        conteudoRootfs: { "LEIA-ME.txt": "LEIAME" },
        conteudoDados: { "games/save-do-jogo.sav": "SAVE" },
    });
    try {
        const saida = b.rodar();
        assert.match(saida, /já tem conteúdo/);
        assert.ok(!existsSync(path.join(b.run, "user-antes-da-montagem")),
            "o backup ficou em /run (tmpfs) sem ter migrado nada");
        // E o save continua lá.
        assert.equal(readFileSync(path.join(b.user, "games/save-do-jogo.sav"), "utf8"), "SAVE");
    } finally {
        b.limpar();
    }
});
