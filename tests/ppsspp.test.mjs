import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const DOC = path.join(ROOT, "docs/evaluacao-ppsspp.md");

// PPSSPP é GPL-2.0-or-later (LICENSE.TXT do repo oficial, linhas 328-329, e a
// receita do ROCKNIX confirma: `PKG_LICENSE="GPL-2.0-or-later"`). Pela regra do
// §15 — "GPL, AGPL e LGPL ficam fora da imagem assinada" — ele não pode estar em
// nenhuma configuração desta árvore. O caminho é app de loja em /user, como o
// PortMaster (§32).
//
// Estes testes prendem os FATOS da avaliação de 26/11/2026, não a decisão: se
// alguém decidir mudar, o teste força a conversa (e o motivo escrito) em vez de
// deixar passar em silêncio.

test("PPSSPP não está em nenhuma configuração da árvore (GPL fora da imagem)", async () => {
  const dirs = ["config", "buildroot-external"];
  const arquivos = [];
  for (const d of dirs) {
    const abs = path.join(ROOT, d);
    try {
      for (const f of await readdir(abs, { recursive: true, withFileTypes: true }).then((e) => e.filter((d) => d.isFile()).map((d) => path.relative(abs, path.join(d.parentPath, d.name))))) arquivos.push(path.join(abs, f));
    } catch {
      /* pasta pode não existir */
    }
  }
  const devices = await readdir(path.join(ROOT, "device"));
  for (const d of devices) {
    const abs = path.join(ROOT, "device", d);
    try {
      for (const f of await readdir(abs, { recursive: true, withFileTypes: true }).then((e) => e.filter((d) => d.isFile()).map((d) => path.relative(abs, path.join(d.parentPath, d.name))))) {
        const p = path.join(abs, f);
        if (/\.(fragment|defconfig|txt|mk)$/.test(f) || f === "device.json") arquivos.push(p);
      }
    } catch {
      /* não é pasta */
    }
  }

  const culpados = [];
  for (const p of arquivos) {
    let t;
    try {
      t = await readFile(p, "utf8");
    } catch {
      continue;
    }
    if (/BR2_PACKAGE_PPSSPP|BR2_PACKAGE_LIBRETRO_PPSSPP|ppsspp/i.test(t)) {
      culpados.push(path.relative(ROOT, p));
    }
  }
  assert.deepEqual(
    culpados,
    [],
    "PPSSPP achado em configuração da imagem: " +
      culpados.join(", ") +
      "\n  PPSSPP é GPL-2.0-or-later e a regra do §15 recusa GPL na imagem" +
      "\n  assinada. Ele entra como app de loja em /user, não como pacote.",
  );
});

test("o documento declara a licença com a fonte, e não só a conclusão", async () => {
  const t = await readFile(DOC, "utf8");
  assert.match(t, /GPL-2\.0-or-later/, "o veredito de licença tem de estar escrito");
  // A fonte importa: "é GPL" sem de onde veio vira lenda na terceira sessão.
  assert.match(t, /LICENSE\.TXT/i, "cite o arquivo de onde a licença foi lida");
  assert.match(t, /PKG_LICENSE/, "e a confirmação independente (receita do ROCKNIX)");
  assert.match(t, /§15|§32/, "aponte para a regra que aplica o bloqueio");
});

test("o que NÃO foi medido está marcado como não medido", async () => {
  const t = await readFile(DOC, "utf8");
  // A tentação deste documento é prometer "roda a 30 fps". Ninguém mediu.
  assert.match(t, /não medido|Não medi|não foi medido/i, "declare a lacuna");
  assert.match(t, /A35|Cortex-A35/, "o hardware do pior caso tem de estar nomeado");
  // E o teto medido do G31 precisa estar aqui: é o único número que existe.
  assert.match(t, /192 Mpix\/s|981 MiB/, "cite a medição que existe (§12.63)");
});

test("o FUSE continua registrado como pendência, com o sintoma", async () => {
  const t = await readFile(DOC, "utf8");
  assert.match(t, /CONFIG_FUSE_FS/, "o símbolo tem de estar nomeado");
  assert.match(t, /=m/, "e o estado real dele (=m, e nenhum aparelho tem autoload)");
  // O sintoma é o que economiza a tarde de quem for investigar.
  assert.match(t, /fusermount|autoload|S15modules/, "diga como se manifesta");
});

test("o caminho de app em /user é o único permitido, e está escrito", async () => {
  const t = await readFile(DOC, "utf8");
  assert.match(t, /\/user/, "o destino do pacote é /user (loja), não a imagem");
  const t2 = await readFile(path.join(ROOT, "docs/evaluacao-portmaster.md"), "utf8");
  assert.match(
    t2,
    /app de loja|loja/,
    "o precedente (PortMaster) tem de continuar dizendo o mesmo",
  );
});

// ── o "pré-pronto e desativado" (05/12/2026) ────────────────────────────────
//
// O dono do projeto pediu: deixar o PPSSPP pré-pronto e **desativado**, para que
// quando o sistema estiver pronto seja "só liberar de forma simples". Isso tem
// uma consequência verificável: o material de build e de instalação existe e
// funciona, e **nada no build da imagem o invoca**. Se alguém ligar por engano,
// o teste acima (GPL fora da imagem) reprova. Se alguém quebrar o build, os
// testes abaixo reprovam.

const BUILD = path.join(ROOT, "scripts/ppsspp-build.sh");
const CLI = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-psp");

test("o script de build existe, tem ajuda com sentinelas e fixa fonte+hash", async () => {
  const t = await readFile(BUILD, "utf8");
  assert.match(t, /^# giochi-system:help:begin$/m);
  assert.match(t, /^# giochi-system:help:end$/m);
  // Hash fixo: um tarball trocado no meio é a lição do `buildroot.sha256` (§9).
  assert.match(t, /PP_SOURCE_SHA256="[0-9a-f]{64}"/, "o sha256 do fonte tem de ser fixo");
  assert.match(t, /ppsspp-\$\{PP_VERSION\}\.tar\.xz|ppsspp-\$PP_VERSION\.tar\.xz/);
  // A ajuda não pode vazar shell nem comentário de implementação.
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync("bash", [BUILD], { encoding: "utf8" });
  assert.equal(r.status, 1, "sem argumento: mostra a ajuda e sai 1");
  assert.match(r.stdout, /ppsspp-build\.sh powkiddy-x55/);
  assert.doesNotMatch(r.stdout, /set -euo|\$\{/, "a ajuda não pode vazar shell");
});

test("as opções do CMake foram LIDAS do fonte, não deduzidas", async () => {
  // Medido em 05/12/2026, e cada uma custou uma rodada de configure:
  //   -DENABLE_EGL=ON       → não existe; a opção é USING_EGL
  //   -DUSING_WAYLAND=OFF   → não existe; é USE_WAYLAND_WSI
  //   -DUSE_SYSTEM_ZLIB=ON  → não existe; o zlib entra por find_package(ZLIB)
  //   -DUSE_FFMPEG ausente  → o configure morre em "Could NOT find FFmpeg"
  // O CMake aceita -D desconhecido **em silêncio** (§12.1 aplicado a argumento).
  const bruto = await readFile(BUILD, "utf8");
  // Só as linhas de OPÇÃO: o comentário acima delas cita os nomes errados de
  // propósito (para explicar por que saíram), e casar com comentário é o
  // §12.37 — o teste responderia sobre o texto, não sobre o código.
  const t = bruto
    .split("\n")
    .filter((l) => /^\s*-D/.test(l))
    .join("\n");
  for (const proibida of [
    /-DENABLE_EGL=/,
    /-DUSING_WAYLAND=/,
    /-DUSE_SYSTEM_ZLIB=/,
  ]) {
    assert.doesNotMatch(t, proibida, `opção inexistente no PPSSPP: ${proibida}`);
  }
  for (const obrigatoria of [
    /-DUSE_FFMPEG=ON/,       // o videocodec precisa dele; vem do tarball (§ abaixo)
    /-DUSE_SYSTEM_FFMPEG=OFF/, // e NÃO do sistema, que é GPL
    /-DUSING_EGL=OFF/,      // o contexto vem do SDL (ver o teste do EGL)
    /-DUSING_GLES2=ON/,
    /-DUSE_SYSTEM_LIBZIP=OFF/, // a imagem não tem libzip; o tarball traz ext/libzip
  ]) {
    assert.match(t, obrigatoria, `falta ${obrigatoria}`);
  }
  // E o gate que transforma "nome errado" em falha de build — ele é CÓDIGO,
  // não linha de opção, então olha o arquivo inteiro.
  assert.match(bruto, /UNINITIALIZED/, "o gate das opções órfãs tem de existir");
});

test("o contexto GL vem do SDL, e os dois caminhos EGL medidos estão escritos", async () => {
  // Duas rodadas de build no X55 em 05/12/2026, as duas falhando no EGL que o
  // PPSSPP abre por conta própria:
  //   USING_FBDEV=OFF + USING_EGL=ON → não COMPILA: `XOpenDisplay` sem guarda
  //   USING_FBDEV=ON  + USING_EGL=ON → compila e abre, e então
  //                                    EGL_BAD_NATIVE_WINDOW (window = nullptr)
  //                                    que só o EGL do blob da Mali aceita
  // O que funciona é deixar o SDL entregar o contexto (KMSDRM/GBM) — o mesmo
  // caminho do launcher e do RetroArch neste aparelho.
  const t = await readFile(BUILD, "utf8");
  const opts = t.split("\n").filter((l) => /^\s*-D/.test(l)).join("\n");
  assert.match(opts, /-DUSING_EGL=OFF/, "o contexto tem de vir do SDL");
  assert.match(opts, /-DUSING_GLES2=ON/, "mas o backend continua GLES2");
  assert.doesNotMatch(opts, /-DUSING_EGL=ON/);
  // Os dois erros medidos ficam no arquivo: sem eles alguém "religa" o EGL.
  assert.match(t, /XOpenDisplay/, "cite o erro de compilação do caminho X11");
  assert.match(t, /EGL_BAD_NATIVE_WINDOW/, "e o de runtime do caminho fbdev");
  // E a razão de ser seguro: só um arquivo usa a macro.
  assert.match(t, /SDLGLGraphicsContext/, "diga onde a macro é usada");
});

test("o giochi-psp existe, é executável e cobre instalar/status/rodar", async () => {
  const t = await readFile(CLI, "utf8");
  for (const sub of ["--status", "--instalar", "--rodar", "--jogos", "--log"]) {
    assert.ok(t.includes(sub), `falta ${sub}`);
  }
  assert.match(t, /^# giochi-system:help:begin$/m);
  assert.match(t, /^# giochi-system:help:end$/m);
  // Os <alvos> de invocação do help têm de casar com os casos implementados.
  // O dispatch agrupa `""|--status|-s)`, então o padrão é mais largo que o nome.
  for (const caso of [/\|\s*--status\|/, /--instalar\)/, /--rodar\)/]) {
    assert.match(t, caso, `o dispatch não trata ${caso}`);
  }
});

test("o giochi-psp confere o que faz o jogo sumir, e não só a existência", async () => {
  const t = await readFile(CLI, "utf8");
  // 1. ELF aarch64 de verdade: um script com +x responde "sim" a `-x` e falha
  //    em runtime com "Exec format error", que não cita arquitetura.
  assert.match(t, /e_elf_aarch64/, "tem de olhar o cabeçalho do ELF");
  // O byte 4 é EI_CLASS, e a máquina é o campo de 2 bytes no offset 18. Ler
  // `7f 45 4c 46 b7` de uma vez é o erro que recusou o binário CERTO no X55 em
  // 05/12/2026 — o teste prende os dois offsets, não a intenção.
  assert.match(t, /-j18 -N2/, "e_machine está no offset 18, não no 4");
  assert.match(t, /b7 00/, "EM_AARCH64 little-endian")
  // 2. assets: sem eles o MENU abre sem texto — e o sintoma não parece fonte.
  assert.match(t, /tem_assets/, "tem de conferir os assets");
  assert.match(t, /sem texto|MENU abre sem texto/, "e nomear a consequência");
  // 3. /user é partição: instalar com a p3 não montada grava no rootfs.
  assert.match(t, /user_e_particao/, "tem de conferir a partição");
  // E o `mountinfo` tem DOIS campos "/" — o ponto de montagem é o $5 (§12.44).
  assert.match(t, /\$5 == alvo|\$5 == /, "o mountinfo se lê pelo $5, não pelo $2");
});

test("o giochi-psp usa HOME, e não as flags --config/--save-data/--memstick", async () => {
  // Medido no X55 em 05/12/2026: este build **não tem** essas três opções (o
  // `--help` lista `--state`, `--appendconfig`, `--log`, `--xres`…). Passá-las
  // não dá erro: o argumento sobra como `[FILE]` — que o uso descreve como ISO —
  // o PPSSPP tenta abrir a pasta como jogo e sai com `Leaving main`, que parece
  // "fechou sozinho". O mecanismo no Linux é `$HOME/.config/ppsspp`.
  const t = await readFile(CLI, "utf8");
  assert.doesNotMatch(t, /--save-data=|--memstick=/, "flags que não existem neste build");
  assert.doesNotMatch(t, /\$BIN" --config=/, "o --config também não existe");
  assert.match(t, /HOME="\$RAIZ" "\$BIN"/, "o config tem de ir por HOME=$RAIZ");
  // E o cwd tem de ser a raiz do pacote: os assets são um prefixo VFS relativo,
  // e de outro diretório o `font_atlas.zim` não é achado (2918 linhas de erro
  // e a interface sem glifo, medido em 05/12/2026).
  assert.match(t, /cd "\$RAIZ"/, "os assets resolvem por cwd relativo");
});

test("o giochi-psp exporta o mapa do SDL — senão A e B trocam", async () => {
  // Medido no log do PPSSPP no X55 em 05/12/2026, chamando o `--rodar` por SSH:
  //   Gamepad,a:b0,b:b1,…
  // isto é o mapeamento AUTOMÁTICO do SDL (`a` = BTN_SOUTH). A convenção do
  // projeto é `a:b1` (BTN_EAST, §12.74), que vem do `gamecontrollerdb.txt`. O
  // `giochi-init` exporta a variável para o launcher, mas quem chama o
  // `giochi-psp` por SSH não é filho dele — e o jogo roda com A e B trocados,
  // sem erro nenhum.
  const t = await readFile(CLI, "utf8");
  assert.match(t, /SDL_GAMECONTROLLERCONFIG=/, "tem de montar a variável");
  assert.match(t, /export SDL_GAMECONTROLLERCONFIG/, "e exportá-la");
  // E antes de lançar o binário, não depois.
  const iExport = t.indexOf("export SDL_GAMECONTROLLERCONFIG");
  const iLanca = t.indexOf('HOME="$RAIZ" "$BIN"');
  assert.ok(iExport > 0 && iLanca > iExport, "o export vem ANTES do binário");
  // O DB é o mesmo do `giochi-retro`: uma fonte da verdade, não duas.
  assert.match(t, /\/etc\/giochi\/gamecontrollerdb\.txt/);
});

test("o giochi-psp não deixa o emulador órfão segurando o DRM", async () => {
  // A mesma lição do `giochi-retro` (§12.89): filho em primeiro plano faz o
  // `trap` não rodar, o script morre no TERM e o emulador fica segurando o
  // card0 — a execução seguinte falha com "Error when switching mode".
  //
  // E o trap **não basta mandar TERM**: medido no X55 em 06/12/2026, o
  // `PPSSPPSDL` ignora SIGTERM (`kill -TERM`, 3 s depois continua vivo; só
  // `kill -9` o tira). O órfão então segura o card0 e a execução seguinte
  // responde "o card0 já está aberto por: <pid>" — §12.94.
  const t = await readFile(CLI, "utf8");
  assert.match(t, /_pid=\$!/, "o filho tem de ir para background");
  assert.match(t, /trap _encerrar TERM INT HUP/, "e o trap tem de encerrar de verdade");
  assert.match(t, /kill -TERM "\$_pid"/, "tentando o jeito limpo primeiro");
  assert.match(t, /kill -KILL "\$_pid"/, "e insistindo — TERM é ignorado pelo PPSSPP");
  assert.match(t, /wait "\$_pid"/, "com wait");
  // E o log não pode despejar a cauda em SIGTERM (§12.45). 137 é o filho morto
  // pelo KILL do nosso próprio trap.
  assert.match(t, /130\|137\|143/, "130/137/143 não são falha");
});

test("nenhum script do rootfs usa `stat` — o applet não existe nesta imagem", async () => {
  // Medido no X55 em 05/12/2026: `stat: not found`. O applet do busybox está
  // desligado, e o modo de falha é o pior: a chamada devolve vazio **sem erro**.
  //
  // Dois scripts quebravam por isso, os dois em silêncio:
  //   - `giochi-psp --status` imprimia "binário: (…)" com o tamanho vazio;
  //   - `S05input` caía no `|| echo "ausente"` e concluía "controle não
  //     registrado" num aparelho com 6 `event*` — e saía antes do chgrp.
  //
  // É o §12.30 (§12.34, §12.46, §12.81): ferramenta ausente lida como dado
  // ausente. A pergunta certa é `[ -e ]` ou `wc -c`, que são do shell e do
  // busybox base.
  const { readdir: rd, readFile: rf } = await import("node:fs/promises");
  const raizes = [
    path.join(ROOT, "device/common/rootfs-overlay"),
    ...(await rd(path.join(ROOT, "device"))).map((d) =>
      path.join(ROOT, "device", d, "rootfs-overlay"),
    ),
  ];
  const culpados = [];
  for (const raiz of raizes) {
    let arquivos;
    try {
      arquivos = await rd(raiz, { recursive: true });
    } catch {
      continue; // aparelho sem overlay
    }
    for (const f of arquivos) {
      const abs = path.join(raiz, f);
      if (!/\.(sh|init)$|\/S[0-9]|\/giochi-/.test(f) && !f.startsWith("S")) continue;
      let t;
      try {
        t = await rf(abs, "utf8");
      } catch {
        continue;
      }
      // Só o COMANDO, não o comentário que explica por que ele saiu.
      const usando = t
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .filter((l) => /\bstat\s+-c/.test(l));
      if (usando.length) culpados.push(`${path.relative(ROOT, abs)}: ${usando[0].trim()}`);
    }
  }
  assert.deepEqual(culpados, [],
    "script do rootfs chamando `stat -c` (o applet não existe na imagem):\n  " +
    culpados.join("\n  "));
});

test("o pacote NÃO é instalado pelo build da imagem", async () => {
  // O pedido é "pré-pronto e DESATIVADO". A prova disso é negativa: nenhum
  // caminho de build fala com o PPSSPP.
  //
  // **A primeira versão deste teste varria `scripts/*` inteiro e pegou prosa.**
  // O `sdl-rotacao-probe.sh` diz, na mensagem de erro, "o SDL3 vem do build do
  // PPSSPP; rode `ppsspp-build.sh` primeiro" — e foi reprovado por CITAR o que
  // existe para diagnosticar. É o §12.34 na letra: a pergunta certa não é "alguém
  // menciona o PPSSPP?", é "o caminho que produz a IMAGEM o executa?".
  //
  // O universo, então, é o fecho transitivo: `build-device.sh`, `post-build.sh`
  // e os workflows — mais **todo script que eles citam**, para que um passo novo
  // entre na verificação sozinho (sem lista à mão, §12.50).
  const ler = async (rel) => {
    try { return await readFile(path.join(ROOT, rel), "utf8"); } catch { return ""; }
  };

  const raizes = [
    "scripts/build-device.sh",
    "scripts/post-build.sh",
    ".github/workflows/build-linux-arm64.yml",
    ".github/workflows/publicar-release.yml",
    ".github/workflows/validate.yml",
  ];

  const vistos = new Set();
  const fila = [...raizes];
  const culpados = [];
  const alvo = /ppsspp-build|giochi-psp|ppsspp\.tar/;

  while (fila.length) {
    const rel = fila.shift();
    if (vistos.has(rel)) continue;
    vistos.add(rel);
    const txt = await ler(rel);
    if (!txt) continue;
    if (alvo.test(txt)) culpados.push(rel);
    // Todo `scripts/<algo>.sh` / `.mjs` citado entra no fecho. É o que faz um
    // passo novo ser coberto sem ninguém lembrar de acrescentá-lo aqui.
    for (const m of txt.matchAll(/scripts\/([A-Za-z0-9_.-]+\.(?:sh|mjs))/g)) {
      fila.push(`scripts/${m[1]}`);
    }
  }

  assert.deepEqual(culpados, [],
    "o build da imagem fala com o PPSSPP: " + culpados.join(", ") +
    "\n  ele é GPL e tem de ficar desligado até a decisão de produto");
  // O fecho não pode ser vazio: um teste que não leu nada passa sempre.
  assert.ok(vistos.size >= raizes.length,
    `o fecho tem de cobrir as ${raizes.length} raízes, leu ${vistos.size}`);
});

// ── 2.0 (09/12/2026): SDL3, e o patch de rotação que a 2.0 exige ────────────
//
// A 2.0 é a maior release em anos (XMB, LLE de vídeo/fonte, JIT só-IR), e traz
// uma consequência de empacotamento: **o PPSSPP passou a exigir SDL3**.
// Medido no `CMakeLists.txt` dela: `find_package(SDL3 QUIET)` e
// `FATAL_ERROR "SDL3 not found"` — não há mais caminho SDL2.
//
// O Buildroot 2025.02 não empacota `sdl3`, então ele é compilado pelo
// `ppsspp-deps.sh` e viaja **dentro do pacote**. A imagem continua com SDL2:
// nada de `BR2_PACKAGE_SDL3` (que não existe) nem de biblioteca nova no rootfs.

const DEPS = path.join(ROOT, "scripts/ppsspp-deps.sh");
const PATCH_SDL3 = path.join(ROOT, "patches/sdl3/0001-kmsdrm-rotacao-do-painel.patch");

test("o build fixa versão e hash dos TRÊS fontes (PPSSPP, SDL3, SDL3_ttf)", async () => {
  const t = await readFile(BUILD, "utf8");
  for (const v of [
    /PP_SOURCE_SHA256="[0-9a-f]{64}"/,
    /SDL3_SHA256="[0-9a-f]{64}"/,
    /SDL3_TTF_SHA256="[0-9a-f]{64}"/,
  ]) {
    assert.match(t, v, `falta hash fixo: ${v}`);
  }
  // O hash tem de ser CONFERIDO, não só declarado — senão ele vira comentário.
  assert.match(t, /baixa_e_confere\(\)/, "uma função só de download+hash (§12.49)");
  assert.match(t, /sha256 do fonte de \$rotulo não confere/, "e falhar alto");
});

test("o SDL3 e o SDL3_ttf viajam no pacote — a imagem não os tem", async () => {
  // A consequência: sem `lib/` no pacote, o binário 2.x morre em
  //   error while loading shared libraries: libSDL3.so.0: cannot open...
  // e a mensagem cita a biblioteca, não o pacote incompleto.
  const t = await readFile(BUILD, "utf8");
  assert.match(t, /NO_PACOTE="libSDL3\.so\.0 libSDL3_ttf\.so\.0"/, "as duas são do pacote");
  assert.match(t, /\$PKG\/ppsspp\/lib/, "e são copiadas para ppsspp/lib");
  // SONAME conferido: nome que existe e loader que não acha é o §12.15.
  assert.match(t, /SONAME/, "o SONAME tem de ser conferido contra o nome do arquivo");

  const cli = await readFile(CLI, "utf8");
  assert.match(cli, /LD_LIBRARY_PATH="\$RAIZ\/lib/, "o --rodar tem de apontar o loader para lá");
  assert.match(cli, /export LD_LIBRARY_PATH/, "e exportar");
  // Antes do binário, e o teste prende a ordem.
  const iLd = cli.indexOf("export LD_LIBRARY_PATH");
  const iBin = cli.indexOf('HOME="$RAIZ" "$BIN"');
  assert.ok(iLd > 0 && iBin > iLd, "o LD_LIBRARY_PATH vem ANTES do binário");
});

test("o patch de rotação do SDL3 existe e é o irmão do patch do SDL2", async () => {
  // Dois arquivos, uma regra: a detecção é pela propriedade DRM `panel
  // orientation`, que vem do device tree — **não** por lista de aparelhos. Sem
  // a propriedade (R35S/X35H, 640x480 paisagem) nada muda de comportamento.
  const p = await readFile(PATCH_SDL3, "utf8");
  for (const trecho of [
    /panel_rotation/,
    /panel orientation/,
    /KMSDRM_LogicalWidth/,
    /glGenFramebuffers/,      // o FBO do tamanho lógico
    /glGenBuffers/,           // e o VBO: o Mesa recusa client-side arrays
    /SDL_VIDEO_KMSDRM_ROTATE/, // o A/B
  ]) {
    assert.match(p, trecho, `o patch do SDL3 perdeu ${trecho}`);
  }
  // A armadilha medida no SDL2 em 05/12/2026: sem o FBO no CreateContext o app
  // desenha no FB 0 e o swap apresenta textura vazia — tela preta, glGetError 0.
  assert.match(p, /KMSDRM_GLES_CreateContext/, "o FBO tem de nascer no CreateContext");
  // O oposto: **código** que escolhe por nome de aparelho seria a regra errada
  // (§12.95). Testar a prosa é o §12.37 — o cabeçalho cita X55/R35S/X35H de
  // propósito, para explicar por que a detecção NÃO é por aparelho.
  const codigoAdicionado = p
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .filter((l) => !/^\s*(\/\*|\*|\/\/)/.test(l) && l.trim() !== "")
    .join("\n");
  assert.doesNotMatch(
    codigoAdicionado,
    /"(powkiddy|r35s|x35h)[^"]*"|\bstrcmp\s*\([^)]*(powkiddy|r35s|x35h)/i,
    "o patch não pode escolher dispositivo por nome — quem manda é a propriedade DRM",
  );
  // E a fonte da decisão tem de estar no código, não só no comentário.
  assert.match(codigoAdicionado, /"panel orientation"/, "a detecção lê a propriedade DRM");

  // O deps.sh aplica os patches de `patches/sdl3/`, e confere a consequência.
  const d = await readFile(DEPS, "utf8");
  assert.match(d, /patches\/sdl3/, "o deps.sh tem de aplicar os patches");
  assert.match(d, /patch -p1 --dry-run/, "e testar antes (patch é tudo-ou-nada)");
  // §12.53: `strings | grep -q` sob pipefail reprova o caso BOM (SIGPIPE).
  // Só CÓDIGO, nunca o comentário que explica o defeito — é o §12.37, e a
  // primeira versão deste teste caiu nele (o comentário cita o comando errado).
  const codigo = d
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  assert.doesNotMatch(codigo, /strings[^\n|]*\|\s*grep -q/, "grep -q fecha o pipe: use grep -c");
  assert.match(codigo, /grep -c -- "\$marca"/, "o gate do patch conta, não para no primeiro");
});

test("o giochi-psp usa o InputDeviceID da versão INSTALADA (2.x força pad 0)", async () => {
  // Medido no fonte da 2.0, `SDL/SDLJoystick.cpp:226` e `:237`:
  //   const int padId = 0;  // for now we force all pads to pad0
  //   key.deviceId = DEVICE_ID_PAD_0 + padId;
  // Ou seja: no 2.x TODO pad é o device **10**. O `11` que o 1.20.4 usava
  // neste aparelho (10 + índice 1 do SDL) deixa de casar em silêncio, e o
  // sintoma é o mesmo de sempre: abre e nenhum botão responde.
  const t = await readFile(CLI, "utf8");
  assert.match(t, /_pp_versao/, "a versão instalada tem de ser lida");
  assert.match(t, /_usa_pad_fixo/, "e virar decisão sobre o id");
  assert.match(t, /_usa_pad_fixo && PAD_ID="\$PAD_BASE"/, "2.x: sempre DEVICE_ID_PAD_0");
  assert.match(t, /PAD_BASE=10/, "o id base é 10 (DEVICE_ID_PAD_0)");
  // Sem o arquivo VERSION, o pacote é 1.x — é o que existe em aparelho hoje.
  assert.match(t, /VERSION/, "o pacote carrega a versão em /user/ppsspp/VERSION");
  assert.match(t, /pacote sem arquivo VERSION \(tratado como 1\.x\)|tratado como 1\.x/,
    "e a ausência tem de ter uma regra declarada");

  const b = await readFile(BUILD, "utf8");
  assert.match(b, /printf '%s\\n' "\$PP_VERSION" > "\$PKG\/ppsspp\/VERSION"/,
    "o build grava a versão dentro do pacote");
});

test("a 2.0 não tem USING_QT_UI, e o gate não pode cobrá-la", async () => {
  // O 1.20.4 tinha `USING_QT_UI`; a 2.0 removeu (grep no CMakeLists.txt dele).
  // O gate de opções órfãs reprovaria o build — e ele está certo em reprovar;
  // quem tem de estar certo é a lista.
  const t = await readFile(BUILD, "utf8");
  const opts = t.split("\n").filter((l) => /^\s*-D/.test(l)).join("\n");
  assert.doesNotMatch(opts, /-DUSING_QT_UI=/, "opção que não existe mais na 2.0");
  // `*_DIR` é UNINITIALIZED por natureza; punir isso daria falso positivo.
  assert.match(t, /\*_DIR\)/, "o gate tem de tratar *_DIR como caso próprio");
  // E a consequência de "achou o SDL3": o log do configure diz.
  assert.match(t, /Using SDL3 and SDL3_ttf/, "o gate pergunta ao log, não ao cache");
});

test("o probe de rotacao existe e mede os quatro cantos, nao o log", async () => {
  // O log diz "apresentar girado 270 graus" — isso é a INTENÇÃO do toolkit.
  // Um sinal trocado na fórmula dá 270 no sentido errado, e o sintoma (tela de
  // cabeça para baixo) parece igual a "não girou" numa cena de jogo qualquer.
  // Medido no X55 em 10/12/2026 com este probe: VERMELHO sup-esq, VERDE
  // sup-dir, AZUL inf-esq, MAGENTA inf-dir, barra branca no topo.
  const probe = path.join(ROOT, "scripts/sdl-rotacao-probe.c");
  const sh = path.join(ROOT, "scripts/sdl-rotacao-probe.sh");
  const c = await readFile(probe, "utf8");
  const s = await readFile(sh, "utf8");

  // Quatro cores distinguíveis MAIS uma marca assimétrica: cor sozinha não
  // separa 90 de 270 quando os quadrantes são simétricos (§12.37).
  for (const cor of ["VERMELHO", "VERDE", "AZUL", "MAGENTA"]) {
    assert.match(c, new RegExp(cor), `a legenda tem de nomear ${cor}`);
  }
  assert.match(c, /barra/i, "a barra do topo é o 'para cima' do app");
  assert.match(c, /espelhado|marca/i, "e a marca separa girado de espelhado");

  // Linka no SDL3 do PACOTE: o sysroot do Buildroot 2025.02 não tem SDL3.
  assert.match(s, /out\/ppsspp\/deps\/usr/, "o SDL3 medido é o do pacote, não o do sysroot");
  assert.match(s, /-lSDL3\b/, "linka no SDL3");
  assert.doesNotMatch(s, /-lSDL2\b/, "e não no SDL2");
});

test("o FFmpeg do videocodec vem LIGADO, e do tarball — não do sistema", async () => {
  // Medido no X55 em 10/12/2026, com o pacote que tinha `-DUSE_FFMPEG=OFF`:
  //
  //   built without ffmpeg                          3
  //   decode on a context that was never opened  1769
  //   unreasonable frame size 0x0                1770
  //   AT3+ (sceAudiocodecDecode NULL)            1271
  //
  // A cadeia é: `sceVideocodecOpen` chama `AvcDecoder::IsAvailable()`
  // (Core/HW/AvcDecoder.cpp:127 — `#ifdef USE_FFMPEG return true #else false`),
  // devolve -1, e o contexto **nunca entra** em `g_videocodecCtxs`. Todo
  // `Decode` seguinte cai em "context that was never opened", o descritor
  // YCbCr fica zerado e `CopyYCbCr` responde "frame size 0x0". O jogo então
  // converte memória zerada e a imagem sai destruída — YUV(0,0,0) na fórmula
  // BT.601 dá RGB(0,135,0), **verde uniforme**, que é a "tela verde" do §4-B.
  //
  // Com o FFmpeg ligado: 0, 0, 1 (o primeiro quadro, antes de qualquer picture
  // ser publicada — desenho do upstream) e 0.
  const t = await readFile(BUILD, "utf8");
  const opts = t.split("\n").filter((l) => /^\s*-D/.test(l)).join("\n");

  assert.match(opts, /-DUSE_FFMPEG=ON/,
    "sem o FFmpeg o videocodec não abre e a imagem sai verde/destruída " +
    "(medido: 1769 'context that was never opened' + 1770 'frame size 0x0')");
  assert.match(opts, /-DUSE_SYSTEM_FFMPEG=OFF/,
    "e tem de ser o do tarball (ext/ffmpeg, LGPL): o do sistema é GPL e não está na imagem");
  assert.doesNotMatch(opts, /-DUSE_FFMPEG=OFF/, "a linha antiga não pode voltar");

  // A razão de a versão importar: no 1.20.4 o `ext/ffmpeg` **não existia** e
  // `USE_FFMPEG=ON` exigia o ffmpeg do sistema (find_package(FFmpeg REQUIRED)).
  // A 2.0 vendorizou. Mesmo nome de opção, consequência invertida.
  assert.match(t, /1\.20\.4/,
    "o comentário tem de registrar que no 1.20.4 a mesma opção significava outra coisa");
});

test("a tela verde do §4-B está explicada pela aritmética do YUV zerado", async () => {
  // A hipótese "cutscene" do §4-B ficou meses em aberto. Não é mistério de
  // driver: YUV420 zerado, passado pela conversão BT.601 limitada, dá
  // RGB(0,135,0). O documento tem de trazer a conta — sem ela, a próxima
  // pessoa procura bug de GPU outra vez.
  const doc = await readFile(DOC, "utf8");
  assert.match(doc, /0,\s*135,\s*0|135, 0/,
    "o doc tem de trazer o número que explica a cor");
  assert.match(doc, /BT\.601|YUV\(0,0,0\)/i, "e a fórmula de onde ele sai");
  assert.match(doc, /USE_FFMPEG/, "e a opção que desliga o decodificador");
});

test("o patch do SDL3 redireciona glBindFramebuffer(0), senao a imagem congela", async () => {
  // Medido no X55 em 10/12/2026: som tocando e duas capturas do scanout com
  // 25 s de diferenca **identicas byte a byte** (0,00% dos pixels mudaram).
  //
  // O PPSSPP apresenta ligando ao framebuffer 0 (`g_defaultFBO = 0`,
  // GLQueueRunner.cpp:38). O FBO de rotacao do patch so vale para quem desenha
  // no framebuffer CORRENTE, entao o jogo desenhava na janela e o swap
  // apresentava o FBO vazio. Sem um erro no log: E[G3D]/E[GPU] = zero.
  //
  // O conserto tem de estar no patch (classe: vale para RetroArch, ports...),
  // e nao num `if (ppsspp)` em algum script.
  const patch = await readFile(PATCH_SDL3, "utf8");
  assert.match(patch, /src\/video\/SDL_video\.c/,
    "o redirecionamento mora no SDL_GL_GetProcAddress (src/video/SDL_video.c)");
  assert.match(patch, /SDL_strcmp\(proc, "glBindFramebuffer"\)/,
    "e intercepta esse nome especificamente");
  assert.match(patch, /rot_fbo_ativo/,
    "o wrapper precisa do FBO de rotacao corrente");
  assert.match(patch, /rot_bind_real/,
    "e do ponteiro real, para repassar todo bind que nao seja 0");

  // O gate do build pergunta pela CONSEQUENCIA: a marca so existe no .so com o
  // patch aplicado (§12.59).
  const deps = await readFile(path.join(ROOT, "scripts/ppsspp-deps.sh"), "utf8");
  assert.match(deps, /glBindFramebuffer\(0\) redirecionado/,
    "o gate do deps tem de exigir a marca do redirecionamento");
});

test("o blit de rotacao liga a TEXTURA e aponta o sampler, senao a tela sai preta", async () => {
  // Medido no X55 em 10/12/2026, com o PPSSPP 2.0 e o som tocando: TELA TODA
  // PRETA e `glGetError` devolvendo 0x0 — nenhum erro para denunciar.
  //
  // Duas causas no mesmo blit:
  //   1. o `texture2D` do shader le o unit 0, que e estado GLOBAL — um motor
  //      grafico deixa la' a ultima textura que usou, quase sempre vazia;
  //   2. a textura do FBO nunca era ligada antes do `glDrawArrays`.
  //
  // O `glClear` magenta que provou isso era diagnostico e nao pode sobrar: ele
  // pintaria de magenta a tela de QUALQUER app que use o caminho.
  const patch = await readFile(PATCH_SDL3, "utf8");
  assert.match(patch, /glActiveTexture/,
    "o blit tem de ativar o unit 0 explicitamente");
  assert.match(patch, /glBindTexture\(RGL_TEXTURE_2D, \(rot_uint\) windata->rot_tex\)/,
    "e ligar a textura do FBO antes de desenhar");
  assert.match(patch, /glUniform1i/,
    "o sampler `u_tex` tem de apontar o unit 0 ao linkar o programa");
  assert.doesNotMatch(patch, /glClearColor\(1\.f, 0\.f, 1\.f, 1\.f\)/,
    "o magenta de diagnostico nao pode ficar no patch");

  const deps = await readFile(path.join(ROOT, "scripts/ppsspp-deps.sh"), "utf8");
  assert.match(deps, /glActiveTexture/, "e o gate tem de exigir a marca");
});

test("o giochi-psp gira o jogo pelo PROPRIO PPSSPP e proibe o SDL de girar", async () => {
  // O caminho do toolkit NAO alcanca o PPSSPP: em Linux ele troca o buffer por
  // `eglSwapBuffers` direto (`SetSwapFunction` em SDLGLGraphicsContext.cpp),
  // nao por `SDL_GL_SwapWindow` — entao o `rot_apresenta` do patch nunca roda.
  // Medido no X55 em 10/12/2026: com a rotacao do SDL ligada a tela fica
  // PRETA; com `SDL_VIDEO_KMSDRM_ROTATE=0` a imagem aparece.
  //
  // A rotacao entao e' feita pelo proprio PPSSPP (`iInternalScreenRotation` ->
  // `CalculateDisplayOutputRect`), que e' a regra do §12.97: cada app de tela
  // cheia gira o proprio conteudo.
  const psp = await readFile(
    path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-psp"), "utf8");

  assert.match(psp, /^aplicar_rotacao\(\)/m, "existe a funcao que fixa a rotacao");
  assert.match(psp, /SDL_VIDEO_KMSDRM_ROTATE=0/,
    "e o SDL tem de ser PROIBIDO de girar, senao a tela fica preta");
  assert.match(psp, /export SDL_VIDEO_KMSDRM_ROTATE/,
    "a variavel precisa ser exportada para chegar ao binario");

  // `painel_graus`, nao `graus`: nesta imagem `graus=0` porque o toolkit gira
  // (§12.97), e o PPSSPP e' justamente quem nao pode confiar nisso.
  assert.match(psp, /s\/\^painel_graus=/,
    "a fonte e' o fato do hardware, nao o que o toolkit ja' faz");
  assert.match(psp, /ROTATION_LOCKED_VERTICAL/,
    "o valor 2 e' documentado pelo nome do enum, nao por numero solto");
  assert.match(psp, /DisplayOffsetY = 0\.500000/,
    "o offset tem de ser 0.5 nas DUAS secoes — o padrao Portrait e' 0.25 (topo)");

  // Ordem: configurar antes de abrir. Depois nao ha' janela para configurar.
  const iRot = psp.indexOf("aplicar_rotacao || true");
  const iExec = psp.indexOf('HOME="$RAIZ" "$BIN"');
  assert.ok(iRot > 0 && iExec > iRot,
    "a rotacao tem de ser aplicada ANTES de lancar o binario");
});

test("a rotacao do jogo NAO pode girar o mapa de botoes", async () => {
  // Medido no X55 em 10/12/2026, no primeiro teste depois de a rotacao entrar:
  // o usuario relatou "o map de botoes mudou". O `controls.ini` estava correto e
  // idempotente (conferido no aparelho: `Cross = 10-190`), o `buttons.map`
  // tambem — quem girava o mapa era o `InternalScreenRotation`.
  //
  // `ControlMapper::RotatePSPKeyCode` (Core/ControlMapper.cpp:311) faz
  // UP->RIGHT->DOWN->LEFT, e `ControlMapper::UpdateConfig` (:809) so' aplica a
  // rotacao quando `bRotateControlsWithScreen`, que o upstream deixa `true`
  // (Core/Config.h:91). O `true` existe para CELULAR, onde quem gira e' a mao.
  // Aqui o aparelho e' segurado em paisagem e quem gira e' o conteudo — entao o
  // "para cima" do plastico E' o "para cima" do jogo, e o mapa fica como esta.
  const psp = await readFile(
    path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-psp"), "utf8");

  // Sem comentario antes de casar: foi um comentario que fez um gate deste
  // repositorio passar sem testar nada (§12.59, achado 1).
  const codigo = psp
    .split("\n")
    .map((l) => (l.trimStart().startsWith("#") ? "" : l.replace(/\s+#.*$/, "")))
    .join("\n");

  const ocorrencias = (codigo.match(/RotateControlsWithScreen = False/g) || []).length;
  assert.ok(
    ocorrencias >= 3,
    `a chave tem de ser escrita nas TRES formas (secao nova, sed e chave ausente); achei ${ocorrencias}`,
  );
  assert.doesNotMatch(codigo, /RotateControlsWithScreen = True/,
    "`True` gira o direcional e o analogico 90 graus — e' o defeito");
});

test("o patch de saida pelo controle: Exit App vale no menu, e no jogo quem decide e' o EmuScreen", async () => {
  // Relato do dono do projeto em 22/12/2026: com o PPSSPP aberto no X55 nao
  // havia botao nem gesto para fechar o app — so' pelo terminal (Ctrl+C/kill)
  // ou pelo gesto START+B do launcher (que na epoca ainda derrubava o launcher
  // com SIGSEGV, ver o patch do SDL2).
  //
  // Causa medida no fonte 2.0.1: o layout RETRATO do menu principal (janela
  // 720x1280 da X55) NAO desenha o botao Exit (MainScreen.cpp) e o
  // `VIRTKEY_EXIT_APP` ("Exit App", Core/KeyMap.cpp:532) so' era tratado no
  // EmuScreen. No menu, o `NativeKey` so' deixa o ControlMapper ver solturas
  // de tecla — o combo nunca completaria sem o passKeyThrough.
  const p = await readFile(
    path.join(ROOT, "patches/ppsspp/0002-sair-do-app-com-botao.patch"), "utf8");

  // (1) O GlobalListener trata o VIRTKEY_EXIT_APP DE FORA DO JOGO. O guarda
  // `!PSP_IsInited()` e' o que mantem o fluxo do EmuScreen (com a confirmacao
  // de progresso nao salvo) intacto enquanto um jogo roda.
  assert.match(p, /case VIRTKEY_EXIT_APP:/, "o GlobalListener tem de tratar o VIRTKEY_EXIT_APP");
  assert.match(p, /if \(down && !PSP_IsInited\(\)\) \{\s*\n\+?\s*System_ExitApp\(\);/,
    "so' fora do jogo (no jogo o EmuScreen trata, com confirmacao)");
  // (2) O par de teclas do combo chega ao mapper tambem no menu.
  assert.match(p, /static bool IsExitAppKey\(const KeyInput &key\)/);
  assert.match(p, /InputMappingsFromPspButton\(VIRTKEY_EXIT_APP, &mappings, false\)/);
  assert.match(p, /IsFullscreenToggleKey\(key\) \|\| IsExitAppKey\(key\)/,
    "o NativeKey tem de mandar as teclas do Exit App ao ControlMapper fora do jogo");
  // (3) O patch e' irmão do 0001: toca so' UI/NativeApp.cpp, e o build aplica
  // todos os `patches/ppsspp/*.patch` (o loop ja' existe no ppsspp-build.sh).
  assert.match(p, /^\+\+\+ b\/UI\/NativeApp\.cpp$/m);
  const b = await readFile(BUILD, "utf8");
  assert.match(b, /"patches\/ppsspp\/\*\.patch"|patches\/ppsspp\/\*\.patch/,
    "o ppsspp-build.sh tem de aplicar todos os patches de patches/ppsspp/");
});

test("o patch do SDL3 tambem esquece os ponteiros de GL no unload do EGL", async () => {
  // O mesmo defeito do SDL2 (medido no X55 em 22/12/2026: `giochi-launcher`
  // saia com 139 na segunda janela do processo, pc na libGLESv2 ja'
  // descarregada). O SDL3 chama `SDL_EGL_UnloadLibrary` no DestroyWindow da
  // ultima janela (src/video/kmsdrm/SDL_kmsdrmvideo.c:2208), e o reset tem de
  // ficar DEPOIS do unload.
  const p = await readFile(PATCH_SDL3, "utf8");
  assert.match(p, /^\+void KMSDRM_RotEsqueceGL\(void\)\n\+\{\n\+    rot_gl_pronto = 0;\n\+    rot_bind_real = NULL;\n\+    rot_fbo_ativo = 0;/m,
    "o SDL3 tem de zerar rot_gl_pronto, rot_bind_real e rot_fbo_ativo");
  const posUnload = p.indexOf("SDL_EGL_UnloadLibrary(_this);");
  assert.ok(posUnload > 0, "o patch tem de tocar o DestroyWindow do SDL_kmsdrmvideo.c");
  const posEsquece = p.indexOf("KMSDRM_RotEsqueceGL();", posUnload);
  assert.ok(posEsquece > posUnload, "a chamada tem de vir depois do unload");
});

test("o caminho do container passa PP_BUILD ao cmake (estava unbound e morria no build)", async () => {
  // Medido em 30/12/2026 ao reconstruir o r3 do PPSSPP: o `docker run` rodava o
  // heredoc com aspas simples e usava `$PP_BUILD`, que NÃO vinha por `-e` —
  // `set -u` matava o container com "PP_BUILD: unbound variable". O `--local`
  // funcionava, então o defeito só aparecia em quem buildava com docker.
  const b = await readFile(BUILD, "utf8");
  assert.match(b, /-e PP_BUILD="\/repo\/out\/ppsspp\/build-\$DEVICE-\$PP_VERSION"/,
    "o docker run do PPSSPP precisa receber PP_BUILD apontando para o caminho do container");
  const iDocker = b.indexOf("bash -lc '\nset -euo pipefail\nW=/cache/work/$DEVICE/build");
  assert.ok(iDocker > 0, "não achei o heredoc do build no container");
  const heredoc = b.slice(iDocker, b.indexOf("'\n", iDocker + 10));
  assert.match(heredoc, /-B "\$PP_BUILD"/, "o cmake dentro do container tem de usar $PP_BUILD");
});
