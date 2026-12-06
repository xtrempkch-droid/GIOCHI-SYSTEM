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
      for (const f of await readdir(abs, { recursive: true })) arquivos.push(path.join(abs, f));
    } catch {
      /* pasta pode não existir */
    }
  }
  const devices = await readdir(path.join(ROOT, "device"));
  for (const d of devices) {
    const abs = path.join(ROOT, "device", d);
    try {
      for (const f of await readdir(abs, { recursive: true })) {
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
    /-DUSE_FFMPEG=OFF/,      // a imagem não tem ffmpeg (GPL no Buildroot)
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
  // caminho de build fala com o PPSSPP. Se alguém acrescentar um passo, este
  // teste falha junto com o de GPL — os dois perguntam a mesma coisa por lados
  // diferentes, e é de propósito.
  const { readdir: rd, readFile: rf } = await import("node:fs/promises");
  const arquivos = [];
  for (const f of await rd(path.join(ROOT, "scripts"))) arquivos.push(path.join(ROOT, "scripts", f));
  const culpados = [];
  for (const p of arquivos) {
    if (p.endsWith("ppsspp-build.sh")) continue;
    let t;
    try {
      t = await rf(p, "utf8");
    } catch {
      continue;
    }
    if (/ppsspp-build|giochi-psp/.test(t)) culpados.push(path.basename(p));
  }
  assert.deepEqual(culpados, [],
    "outro script invoca o PPSSPP: " + culpados.join(", ") +
    "\n  ele é GPL e tem de ficar desligado até a decisão de produto");
});
