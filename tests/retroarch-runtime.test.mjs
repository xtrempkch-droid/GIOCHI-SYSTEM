// O runtime do RetroArch: o dispatcher na imagem e o build para /user.
//
// ## O defeito que este arquivo prende
//
// Medido em 01/12/2026 (issue #11): os ports libretro chamam o RetroArch por
// **caminho absoluto**. No pacote do PortMaster:
//
//   control.txt:69-75   else  raloc="/usr/bin"      # CFW desconhecida → Giochi
//   ports/2048/2048.sh  $raloc/retroarch -L 2048_libretro.so.<arch>
//
// E o `if/elif` que decide `raloc` roda **depois** do `mod_<CFW>.txt`, então
// nenhum gancho de CFW muda isso. Sem um arquivo em `/usr/bin/retroarch` o port
// não acha nada.
//
// O RetroArch é GPL-3.0 e não vai na imagem (§15). O que vai é um dispatcher
// nosso (MIT, ~20 linhas) que executa o runtime instalado em `/user/retroarch`
// ou explica o que falta — a diferença entre "o port fecha sem dizer nada" e
// "o port diz o que instalar" (§12.15).
//
// ## O segundo defeito, do build oficial
//
// O aarch64 do libretro.org é de desktop: 27 `DT_NEEDED`, 16 ausentes nesta
// imagem (X11, xcb, libxkbcommon, Wayland, Pulse, fontconfig, libudev, v4l2).
// O build tem de ser contra o sysroot do Buildroot, com as flags que o
// `scripts/retroarch-build.sh` fixa.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const SHIM = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/retroarch");
const PORTS = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-ports");
const BUILD = path.join(ROOT, "scripts/retroarch-build.sh");
const DOC = path.join(ROOT, "docs/retroarch.md");

function bancada() {
    const raiz = mkdtempSync(path.join(tmpdir(), "giochi-ra-"));
    const raDir = path.join(raiz, "retroarch");
    mkdirSync(path.join(raDir, "bin"), { recursive: true });
    return {
        raiz,
        raDir,
        limpar: () => rmSync(raiz, { recursive: true, force: true }),
    };
}

test("o dispatcher está no caminho que os ports chamam, e NÃO é o RetroArch", () => {
    const st = statSync(SHIM); // lança se não existir
    assert.ok(st.mode & 0o111, "dispatcher sem +x: o port não o executa (§12.50)");
    assert.ok(st.size < 8 * 1024, `dispatcher com ${st.size} B — ele não embute o RetroArch`);

    // Binário ELF no overlay seria o RetroArch (GPL-3.0) entrando pela porta dos
    // fundos na imagem assinada. O primeiro byte de um ELF é 0x7F.
    const cabecalho = readFileSync(SHIM).subarray(0, 4);
    assert.notEqual(cabecalho.toString("latin1"), "\x7fELF",
        "o overlay traz um ELF chamado retroarch — isso é GPL na imagem (§15)");

    const t = readFileSync(SHIM, "utf8");
    assert.match(t, /^#!\/bin\/sh$/m, "tem de rodar no busybox ash");
    assert.match(t, /GIOCHI_RETROARCH_DIR:-\/user\/retroarch/,
        "o diretório do runtime tem de ser /user/retroarch, sobreponível");
});

test("o dispatcher executa o runtime instalado, com os argumentos intactos", () => {
    const b = bancada();
    try {
        const alvo = path.join(b.raDir, "bin/retroarch");
        const registro = path.join(b.raiz, "args.txt");
        writeFileSync(alvo, `#!/bin/sh\nprintf '%s\\n' "$@" > ${registro}\nexit 42\n`);
        chmodSync(alvo, 0o755);

        const r = spawnSync("sh", [SHIM, "-L", "/user/ports/2048/2048_libretro.so"], {
            encoding: "utf8",
            env: { ...process.env, GIOCHI_RETROARCH_DIR: b.raDir },
        });
        assert.equal(r.status, 42, `o dispatcher não propagou o exit do runtime: ${r.stderr}`);
        const args = readFileSync(registro, "utf8").trim().split("\n");
        assert.deepEqual(args, ["-L", "/user/ports/2048/2048_libretro.so"],
            "os argumentos do port não chegaram ao runtime");
    } finally {
        b.limpar();
    }
});

test("sem runtime, o dispatcher explica e sai 127 — não morre em silêncio", () => {
    const b = bancada();
    try {
        const r = spawnSync("sh", [SHIM, "--version"], {
            encoding: "utf8",
            env: { ...process.env, GIOCHI_RETROARCH_DIR: b.raDir },
        });
        assert.equal(r.status, 127, "sem runtime a saída tem de ser 127 (comando não encontrado)");
        assert.match(r.stderr, /nao esta instalado|não está instalado/i);
        // O caminho exato que falta — aqui vem de GIOCHI_RETROARCH_DIR; o
        // padrão /user/retroarch é conferido no primeiro teste deste arquivo.
        assert.match(r.stderr, /retroarch\/bin\/retroarch/,
            "a mensagem tem de dizer o caminho EXATO que falta");
        assert.match(r.stderr, /docs\/retroarch\.md/, "e onde procurar o resto");
    } finally {
        b.limpar();
    }
});

test("o giochi-ports --status reporta o RetroArch (com e sem runtime)", () => {
    const com = bancada();
    const sem = bancada();
    try {
        const alvo = path.join(com.raDir, "bin/retroarch");
        writeFileSync(alvo, "#!/bin/sh\nexit 0\n");
        chmodSync(alvo, 0o755);

        const rCom = spawnSync("sh", [PORTS, "--status"], {
            encoding: "utf8", timeout: 60000,
            env: { ...process.env, GIOCHI_RETROARCH_DIR: com.raDir },
        });
        assert.equal(rCom.status, 0, `--status falhou: ${rCom.stderr}`);
        assert.match(rCom.stdout, /^retroarch:\s+.*bin\/retroarch/m,
            `--status não nomeia o runtime instalado:\n${rCom.stdout}`);

        const rSem = spawnSync("sh", [PORTS, "--status"], {
            encoding: "utf8", timeout: 60000,
            env: { ...process.env, GIOCHI_RETROARCH_DIR: sem.raDir },
        });
        assert.equal(rSem.status, 0);
        assert.match(rSem.stdout, /^retroarch:\s+AUSENTE/m,
            `--status não acusa a ausência do runtime:\n${rSem.stdout}`);
    } finally {
        com.limpar();
        sem.limpar();
    }
});

test("o RetroArch NÃO entra na imagem: nenhuma configuração pede o pacote", async () => {
    // A regra do §15 (GPL fora da imagem assinada) não se defende com a memória
    // de quem revisou: defende-se com um teste. Se alguém "resolver" o port
    // libretro acrescentando `BR2_PACKAGE_RETROARCH=y`, isto reprova.
    const { readdirSync } = await import("node:fs");
    const arquivos = [];
    const colher = (dir, fundo = 0) => {
        if (fundo > 4) return;
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) colher(p, fundo + 1);
            else arquivos.push(p);
        }
    };
    colher(path.join(ROOT, "config"));
    colher(path.join(ROOT, "device"));

    // Comparar SÓ o código: o `config/portmaster.fragment` cita o RetroArch num
    // comentário justamente para explicar por que ele fica fora. O que não pode
    // existir é símbolo de Kconfig — `BR2_PACKAGE_RETROARCH=y` ou qualquer
    // `BR2_PACKAGE_LIBRETRO_*`.
    const proibidos = arquivos.filter((f) => {
        if (!/(^|\/)(defconfig|.*\.fragment)$/.test(f)) return false;
        const codigo = readFileSync(f, "utf8")
            .split("\n")
            .filter((l) => !/^\s*#/.test(l))
            .join("\n");
        return /RETROARCH|LIBRETRO/i.test(codigo);
    });
    assert.deepEqual(proibidos, [],
        "configuração de imagem pedindo RetroArch/libretro — GPL-3.0 na imagem assinada (§15)");
});

test("o build fixa fonte, hash e as flags que tiram o desktop", () => {
    const t = readFileSync(BUILD, "utf8");

    // Fonte e hash: tarball trocado no meio é a classe do `buildroot.sha256`.
    assert.match(t, /RetroArch\/archive\/refs\/tags\/v\$\{RA_VERSION\}\.tar\.gz/);
    assert.match(t, /RA_SOURCE_SHA256="[0-9a-f]{64}"/, "o hash do fonte tem de ser fixo");
    assert.match(t, /sha256sum "\$SRC_TAR"/, "e conferido antes de compilar");

    // As flags do perfil KMSDRM. Cada `--disable-*` é uma das 16 bibliotecas
    // ausentes do build oficial (issue #11); tirar uma delas traz o problema de
    // volta sem quebrar o build.
    for (const flag of [
        "--disable-x11", "--disable-wayland", "--disable-pulse",
        "--disable-ffmpeg", "--disable-qt", "--disable-vulkan",
        "--disable-jack", "--disable-udev",
        "--enable-egl", "--enable-opengles", "--enable-opengles3",
        "--enable-opengles3_1",
        "--enable-alsa", "--enable-sdl2",
    ]) {
        assert.ok(t.includes(flag), `falta ${flag} no configure — o desktop volta pela porta dos fundos`);
    }
    // `--enable-opengles3_1`: o LRPS2 (PCSX2) pede `OPENGLES_VERSION` 3.1 e o
    // runloop.c RECUSA quando `HAVE_OPENGLES3_1` não está definido — medido com
    // um core-sonda: r4 "compiled against a lesser version", r5 aceita.
    assert.match(t, /--enable-opengles3_1[^\n]*|--enable-opengles3_1[\s\\]/,
        "sem --enable-opengles3_1 o LRPS2 cai no renderizador de software");
    assert.match(t, /HAVE_OPENGLES3_1|OPENGLES_VERSION/,
        "o motivo do --enable-opengles3_1 tem de estar escrito");

    // O trap que fez o primeiro configure imprimir "pkg-config ... none": o
    // RetroArch procura `${CROSS_COMPILE}pkg-config`, que o Buildroot não cria.
    assert.match(t, /PKG_CONF_PATH=/,
        "sem PKG_CONF_PATH o configure não acha o pkg-config do Buildroot");
    assert.match(t, /PKG_CONFIG_LIBDIR=[^\n]*SYSROOT/,
        "sem PKG_CONFIG_LIBDIR o .pc do host responde (§12.54)");

    // A prova de ABI tem de existir: NEEDED conferido contra o target/.
    assert.match(t, /NEEDED/);
    assert.match(t, /FALTANDO/, "sem a conferência de NEEDED, o build oficial passaria");
});

test("o doc registra a licença, o caminho e a medição do build oficial", () => {
    const t = readFileSync(DOC, "utf8");
    assert.match(t, /GPL-3\.0/, "a licença tem de estar declarada");
    assert.match(t, /\/user\/retroarch/, "o destino do runtime");
    assert.match(t, /libpulse|libX11/, "o doc tem de registrar POR QUE o build oficial não serve");
    assert.match(t, /retroarch-build\.sh/, "e como gerar o runtime");
    assert.match(t, /--disable-x11/, "e o perfil de configure");
});

test("o giochi-selftest reporta o runtime (PASS/SKIP, nunca FAIL por ausência)", () => {
  // O selftest roda no aparelho, onde o runtime pode ou não estar. Ausente é
  // SKIP (é opcional, como o PortMaster); FAIL só se o dispatcher existir e o
  // runtime instalado estiver quebrado. Sem esta linha, quem instala o runtime
  // e um port não abre fica sem por onde começar a procurar.
  const t = readFileSync(
    path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-selftest"),
    "utf8",
  );
  assert.match(t, /\/user\/retroarch\/bin\/retroarch/, "o selftest tem de olhar o runtime real");
  assert.match(t, /RetroArch (instalado|não instalado)|RetroArch instalado/,
    "o selftest tem de reportar o estado do RetroArch");
  assert.ok(/skip "RetroArch/.test(t), "ausente tem de ser SKIP, não FAIL");
});

// ── issue #14: os defaults do binário não abrem neste ambiente ───────────────
//
// Medido no aparelho em 02/12/2026: o vídeo KMS inicializa e o RetroArch sai em
//   [INFO] [Input] Found input driver: "linuxraw".
//   [ERROR] [Video] Cannot initialize input driver. Exiting...
// porque o `linuxraw` exige terminal controlador e o `giochi-ports` roda com
// `bwrap --new-session`. Com `input_driver = "sdl2"` o mesmo binário abre.
//
// E os nomes de driver de vídeo são uma armadilha tripla. Medido no X55 em
// 03/12/2026 com o binário DESTE build:
//
//   [ERROR] Couldn't find any video driver named "kms"
//   [INFO] Available video drivers are: glcore, gl, sdl2, null
//
// Ou seja `kms` não existe (o arquivo anterior afirmava que sim), `kmsdrm`
// também não (é o backend do SDL2), e o driver que usa EGL/KMS aqui é o
// `glcore`. Com `kms` o RetroArch imprimia ERROR em todo start e caía no
// primeiro da lista por acaso.

test("o dispatcher passa o retroarch.cfg padrão por --appendconfig", () => {
  const b = bancada();
  try {
    const alvo = path.join(b.raDir, "bin/retroarch");
    const registro = path.join(b.raiz, "args.txt");
    writeFileSync(alvo, `#!/bin/sh\nprintf '%s\\n' "$@" > ${registro}\nexit 0\n`);
    chmodSync(alvo, 0o755);
    const cfg = path.join(b.raDir, "bin/retroarch.cfg");
    writeFileSync(cfg, 'input_driver = "sdl2"\n');

    const r = spawnSync("sh", [SHIM, "-L", "/user/ports/2048/2048_libretro.so"], {
      encoding: "utf8",
      env: { ...process.env, GIOCHI_RETROARCH_DIR: b.raDir },
    });
    assert.equal(r.status, 0, r.stderr);
    const args = readFileSync(registro, "utf8").trim().split("\n");
    // O cfg vem ANTES dos argumentos do port: um port que passe o próprio
    // `--appendconfig` depois vence estas linhas (é a precedência documentada).
    assert.deepEqual(args, [
      "--appendconfig", cfg,
      "-L", "/user/ports/2048/2048_libretro.so",
    ], "o runtime foi executado sem o cfg padrão");
  } finally {
    b.limpar();
  }
});

test("sem o cfg, o dispatcher não inventa a flag", () => {
  const b = bancada();
  try {
    const alvo = path.join(b.raDir, "bin/retroarch");
    const registro = path.join(b.raiz, "args.txt");
    writeFileSync(alvo, `#!/bin/sh\nprintf '%s\\n' "$@" > ${registro}\nexit 0\n`);
    chmodSync(alvo, 0o755);

    spawnSync("sh", [SHIM, "--version"], {
      encoding: "utf8",
      env: { ...process.env, GIOCHI_RETROARCH_DIR: b.raDir },
    });
    const args = readFileSync(registro, "utf8").trim().split("\n");
    assert.deepEqual(args, ["--version"],
      "`--appendconfig` para arquivo inexistente faria o RetroArch reclamar");
  } finally {
    b.limpar();
  }
});

test("o pacote traz o cfg com os dois nomes certos", () => {
  const t = readFileSync(BUILD, "utf8");
  // O cfg é gerado pelo script, no lugar onde o dispatcher o procura.
  assert.match(t, /retroarch\/bin\/retroarch\.cfg/,
    "o cfg tem de ir para retroarch/bin/, onde o dispatcher o procura");
  assert.match(t, /^input_driver = "sdl2"$/m,
    "sem input_driver=sdl2 o binário sai em 'Cannot initialize input driver'");
  assert.match(t, /^input_joypad_driver = "sdl2"$/m,
    "o joypad driver também vem do sdl2, não do linuxraw");
  assert.match(t, /^video_driver = "glcore"$/m,
    "o driver é `glcore` — é o que a build registra e o que usa EGL/KMS");
  // r5: `video_context_driver = ""` no cfg do SISTEMA. Sem ele o
  // `video_context_driver = "gl_sdl"` do cfg do usuário (gravado quando um
  // cartão do launcher abre com gl+gl_sdl) vaza para o glcore e o core morre
  // em `GLSL 0.00 is not supported` (medido no X55 em 22/12/2026).
  assert.match(t, /^video_context_driver = ""$/m,
    "o cfg tem de fixar video_context_driver vazio para o glcore");
  assert.match(t, /GLSL 0\.00/, "o comentário tem de citar a falha medida");
  assert.doesNotMatch(t, /^video_driver = "kms"$/m,
    '`kms` NAO existe nesta build: o log diz "Could not find any video driver named kms"');
  assert.doesNotMatch(t, /^video_driver = "kmsdrm"$/m,
    "`kmsdrm` é o nome do backend do SDL2, não do RetroArch");
});

test("o doc avisa dos dois nomes (para quem escrever config de port)", () => {
  const t = readFileSync(DOC, "utf8");
  assert.match(t, /input_driver/, "o doc tem de citar a chave do input");
  assert.match(t, /sdl2/, "e o valor que funciona");
  assert.match(t, /video_driver/, "e a chave do vídeo");
  assert.match(t, /`kms`/, "com o nome certo do driver");
  assert.match(t, /linuxraw/, "e por que o default não serve no sandbox");
});

test("o cfg NÃO promete rotação: `video_rotation` não gira no glcore", () => {
  // Medido no X55 em 03/12/2026, com o binário deste build, menu RGUI:
  //
  //   rot=0 → conteúdo 720x540 (42% da tela)     rot=1 → 720x960 (75%)
  //   rot=2 → 720x540                            rot=3 → 720x960
  //   rot=1 vs rot=3: 0,0% de diferença nos pixels
  //
  // As duas metades de 90° dão a MESMA imagem: só o viewport muda
  // (`video_driver.c`: `retroarch_get_rotation() % 2` troca largura por
  // altura). O texto continua horizontal no buffer — deitado para quem segura
  // o aparelho em paisagem. Pôr `video_rotation` no cfg daria a impressão de
  // que o problema está resolvido, e não está.
  const t = readFileSync(BUILD, "utf8");
  assert.doesNotMatch(t, /^video_rotation = /m,
    "o cfg não pode fixar video_rotation: ele não gira o conteúdo no glcore (§12.88)");
  // Mas o script tem de REGISTRAR a medição, senão a próxima sessão repete o
  // teste — foi o que aconteceu com `kms`, que ficou meses como "nome certo".
  assert.match(t, /rot=1 vs rot=3: 0,0% de diferença/,
    "a medição de que 90° e 270° dão a mesma imagem tem de estar no script");
});

test("o build do RetroArch limpa os objetos quando o layout muda", () => {
  // Medido em 03/12/2026: a árvore foi configurada no container num build do
  // r35s, e um `--local` para o powkiddy-x55 morreu com
  //   make: Sem regra para processar o alvo '/cache/work/r35s/.../SDL2/SDL.h'
  // — os `.d` do obj-unix guardam o caminho ABSOLUTO do header, e a mensagem
  // acusa o SDL em vez do layout (§12.40/§12.47).
  const t = readFileSync(BUILD, "utf8");
  assert.match(t, /obj-unix/, "tem de olhar a árvore de objetos");
  assert.match(t, /build\/host/, "o prefixo esperado é o do host/ do work");
  assert.match(t, /rm -rf "\$RA_SRC_DIR\/obj-unix"/, "e jogar fora só os objetos");
  // A guarda tem de estar ANTES dos dois caminhos (container e --local), senão
  // o ramo que ela não cobre é justamente o que falhou.
  const iGuarda = t.indexOf("obj-unix");
  const iContainer = t.indexOf('if [ "$LOCAL" -eq 0 ]; then');
  const iLocal = t.indexOf('echo "modo --local');
  assert.ok(iGuarda < iContainer && iGuarda < iLocal,
    "a guarda roda antes de escolher container ou --local");
});

test("o dispatcher aceita lista de configs `a|b` e exige que TODAS existam", () => {
  const b = bancada();
  try {
    const alvo = path.join(b.raDir, "bin/retroarch");
    const registro = path.join(b.raiz, "args.txt");
    writeFileSync(alvo, `#!/bin/sh\nprintf '%s\\n' "$@" > ${registro}\nexit 0\n`);
    chmodSync(alvo, 0o755);
    const cfg1 = path.join(b.raDir, "bin/retroarch.cfg");
    const cfg2 = path.join(b.raDir, "bin/rotacao-270.cfg");
    writeFileSync(cfg1, 'video_driver = "glcore"\n');
    writeFileSync(cfg2, 'video_rotation = "1"\n');

    const r = spawnSync("sh", [SHIM, "-L", "/user/retroarch/cores/x.so"], {
      encoding: "utf8",
      env: { ...process.env, GIOCHI_RETROARCH_DIR: b.raDir, GIOCHI_RETROARCH_CFG: `${cfg1}|${cfg2}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readFileSync(registro, "utf8").trim().split("\n"), [
      "--appendconfig", `${cfg1}|${cfg2}`,
      "-L", "/user/retroarch/cores/x.so",
    ], "a lista `cfg|overlay` tem de chegar inteira ao RetroArch");

    // Se um dos arquivos da lista falta, não passa NENHUMA lista: o
    // `--appendconfig` com caminho inexistente faria o RetroArch reclamar.
    const r2 = spawnSync("sh", [SHIM, "--version"], {
      encoding: "utf8",
      env: { ...process.env, GIOCHI_RETROARCH_DIR: b.raDir, GIOCHI_RETROARCH_CFG: `${cfg1}|/nao/existe.cfg` },
    });
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(readFileSync(registro, "utf8").trim().split("\n"), ["--version"]);
  } finally {
    b.limpar();
  }
});
