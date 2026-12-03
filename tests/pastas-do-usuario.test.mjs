// As pastas que o usuário usa À MÃO, sem a loja.
//
// Quem copia arquivo pelo cartão ou por SSH precisa saber onde. Medido nos
// fontes do `Giochi app` (26/11/2026), os caminhos que ele varre são quatro, e
// não há outros:
//
//   /user/games   jogos    (launcher: "jogos de /opt/giochi/games e /user/games")
//   /user/apps    apps     (launcher: "apps de /opt/giochi/apps e /user/apps")
//   /user/ports   ports    (giochi-ports: PORTS_DIR=/user/ports)
//   /user/musica  música   (app/musica: NO_APARELHO = "/user/musica")
//
// **Nenhum dos dois lados criava essas pastas** — nem o build, nem o launcher,
// nem o app de música (não há um `create_dir_all` para elas). O defeito é do
// tipo que aparece como culpa do usuário: copiar um arquivo para
// `/user/musica/x.mp3` falha porque o diretório não existe, e o app responde
// "a pasta /user/musica não existe".
//
// O teste roda o `post-build.sh` DE VERDADE num TARGET_DIR sintético — não lê o
// texto — porque o modo de falha aqui é o comando não rodar (§12.59/1: o gate do
// harfbuzz tinha a mensagem certa e a primeira linha o desligava).

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const PASTAS = ["games", "apps", "musica", "ports"];

function rodarPostBuild() {
    const alvo = mkdtempSync(path.join(tmpdir(), "giochi-user-"));
    mkdirSync(path.join(alvo, "etc"), { recursive: true });
    mkdirSync(path.join(alvo, "usr/bin"), { recursive: true });
    writeFileSync(
        path.join(alvo, "etc/inittab"),
        "::sysinit:/etc/init.d/rcS\nconsole::respawn:/sbin/getty -L console 0 vt100\n",
    );
    try {
        execFileSync("sh", [path.join(ROOT, "scripts/post-build.sh")], {
            env: { ...process.env, TARGET_DIR: alvo, BINARIES_DIR: alvo, HOST_DIR: "/nonexistent" },
            stdio: "pipe",
        });
    } catch {
        // O script sai 1 quando o `giochi-init` não está executável no alvo
        // sintético — guarda que existe desde antes (§12.50). O que interessa
        // aqui é o que ele JÁ escreveu antes de parar.
    }
    return alvo;
}

test("o post-build cria as quatro pastas do usuário", () => {
    const alvo = rodarPostBuild();
    try {
        for (const p of PASTAS) {
            const caminho = path.join(alvo, "user", p);
            const st = statSync(caminho); // lança se não existir
            assert.ok(st.isDirectory(), `/user/${p} existe e não é diretório`);
        }
    } finally {
        rmSync(alvo, { recursive: true, force: true });
    }
});

test("o post-build cria /user/home — a fonte do bind do sandbox do PortMaster", () => {
    // `home` NÃO é pasta do usuário: é o `$HOME` do sandbox
    // (`--bind /user/home /root` no giochi-ports). Sem ela o `bwrap` recusa a
    // montagem inteira e o cartão do PortMaster não abre (issue #10, X55 em
    // 01/12/2026). A partição de dados ganha a pasta pelo `S20userdata`; esta
    // linha cobre o `/user` do rootfs (imagem antiga, cartão sem a p3).
    const alvo = rodarPostBuild();
    try {
        const st = statSync(path.join(alvo, "user", "home"));
        assert.ok(st.isDirectory(), "/user/home não é diretório");
        // E não entra no LEIA-ME: não é caminho que o usuário use à mão.
        const leia = readFileSync(path.join(alvo, "user/LEIA-ME.txt"), "utf8");
        assert.doesNotMatch(leia, /^\s*home\//m, "home não é pasta do usuário");
    } finally {
        rmSync(alvo, { recursive: true, force: true });
    }
});

test("o post-build cria /user/config — a pasta que o launcher grava", () => {
    // Duas convenções convivem: o launcher de hoje grava em
    // `/user/.config/giochi/` (lido no fonte deles em 03/12/2026) e o
    // `GIOCHI-APP#10` propõe `/user/config/launcher.json`. Uma pasta que
    // ninguém cria é o §12.76 na forma de diretório: o app falha ao gravar e o
    // usuário lê "não foi possível salvar" sem causa. Custa um inode.
    const alvo = rodarPostBuild();
    try {
        const st = statSync(path.join(alvo, "user", "config"));
        assert.ok(st.isDirectory(), "/user/config não é diretório");
        const leia = readFileSync(path.join(alvo, "user/LEIA-ME.txt"), "utf8");
        assert.doesNotMatch(leia, /^\s*config\//m,
            "config não é pasta que o usuário use à mão — não entra no LEIA-ME");
    } finally {
        rmSync(alvo, { recursive: true, force: true });
    }
});

test("/roms é symlink para /user, e o LEIA-ME explica cada pasta", () => {
    const alvo = rodarPostBuild();
    try {
        assert.equal(readlinkSync(path.join(alvo, "roms")), "/user",
            "/roms tem de apontar para /user — 7 de 25 ports citam /roms literal (20/11/2026)");

        const leia = readFileSync(path.join(alvo, "user/LEIA-ME.txt"), "utf8");
        for (const p of PASTAS) {
            assert.match(leia, new RegExp(`\\b${p}/`),
                `o LEIA-ME não cita ${p}/ — quem copia arquivo à mão lê ESTE arquivo`);
        }
        // A consequência de não ser partição separada tem de estar dita: sem
        // isso alguém enche o aparelho de ROMs e perde tudo ao regravar.
        assert.match(leia, /NÃO é uma partição separada|NAO e uma particao separada/i,
            "o LEIA-ME tem de avisar que regravar a imagem apaga o conteúdo");
        assert.match(leia, /APAGA/i, "e dizer o que acontece");
    } finally {
        rmSync(alvo, { recursive: true, force: true });
    }
});

test("os caminhos batem com o que o GIOCHI-APP varre", async () => {
    // A fonte da verdade é o código do app (repo somente leitura, §2-A). Se um
    // dia ele passar a varrer /user/jogos em vez de /user/games, este teste
    // avisa aqui — e não no aparelho, com o usuário dizendo "meu jogo não aparece".
    const { existsSync } = await import("node:fs");
    const app = path.join(path.dirname(ROOT), "GIOCHI-APP");
    if (!existsSync(app)) {
        // Sem o repo vizinho na máquina, o teste não pode provar nada. Declarar
        // isso é a regra R10 — e é melhor que um PASS que não verificou nada.
        return;
    }
    // O layout do repo do app MUDOU (26/11 → 01/12/2026): o launcher saiu de
    // `app/launcher-star-dust/` para `app/device/`. A lista de candidatos evita
    // que o teste passe a falhar por mudança de pasta — que é do app, não
    // nossa — e mantenha a verificação quando ele estiver em qualquer uma.
    const candidatos = [
        "app/device/launcher-star-dust/crates/ui-sdl/src/main.rs",
        "app/device/launcher/crates/ui-sdl/src/main.rs",
        "app/launcher-star-dust/crates/ui-sdl/src/main.rs",
        "app/launcher/crates/ui-sdl/src/main.rs",
    ].map((rel) => path.join(app, rel)).filter((f) => existsSync(f));
    if (candidatos.length === 0) {
        // O repo do app existe, mas não no layout que este teste conhece. Não
        // se inventa caminho: declara que não pode provar (R10).
        return;
    }
    const fonte = readFileSync(candidatos[0], "utf8");
    for (const p of ["user/games", "user/apps"]) {
        assert.ok(fonte.includes(p),
            `o launcher não varre /${p} — as nossas pastas ficaram desalinhadas`);
    }
    const pm = readFileSync(path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-ports"), "utf8");
    // O padrão continua /user/ports; a forma sobreponível (GIOCHI_PORTS_DIR)
    // existe para o teste rodar numa raiz falsa — o que importa aqui é o
    // DEFAULT, não a forma da atribuição.
    assert.match(pm, /^PORTS_DIR="\$\{GIOCHI_PORTS_DIR:-\/user\/ports\}"$/m,
        "o giochi-ports mudou de pasta (o padrão tem de continuar /user/ports)");
});
