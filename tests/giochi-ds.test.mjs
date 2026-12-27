import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const CLI = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-ds");
const RETRO = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-retro");
const DOC = path.join(ROOT, "docs/nintendo-ds.md");

// O Nintendo DS tem duas diferenças em relação ao PSP, e as duas foram medidas
// no X55 em 05/12/2026:
//
// 1. **Não existe standalone viável.** O melonDS é distribuído como `ubuntu-
//    aarch64` (precisa de Qt6 + X11 no sistema) e como AppImage (**92 MB** com
//    116 `.so`, Qt6 embutido). As 8 bibliotecas que faltam no `target/` são
//    Qt6(Core/Gui/Widgets/Network/Multimedia) + libX11 + libenet + libfaad.
//    Qt6 + X11 num aparelho de 1–2 GB é o que o §15 recusou no Quiver Launcher.
// 2. **Não há touchscreen.** `/dev/input` do X55 tem 6 nós e nenhum com
//    `ABS_MT_POSITION` ou `BTN_TOUCH`. O core melonDS tem `touch_mode=Joystick`,
//    que faz o stick DIREITO mover o cursor e o R3 tocar (`input.cpp:106-113`),
//    e o `Giochi Gamepad` tem `ABS_RX`/`ABS_RY` + `BTN_THUMBR`.
//
// Estes testes prendem essas duas medições e o que depende delas.

const ler = (p) => readFile(p, "utf8");

test("o giochi-ds existe, é do rootfs e cobre status/instalar/rodar/tela/touch", async () => {
  const t = await ler(CLI);
  for (const sub of ["--status", "--instalar", "--rodar", "--jogos", "--log", "--tela", "--touch", "--console"]) {
    assert.ok(t.includes(sub), `falta ${sub}`);
  }
  // Sentinelas de ajuda: o `--help` é a única documentação que existe sem SSH
  // num aparelho cujo console é serial (§12.60). Recortar por número de linha
  // quebra em silêncio quando alguém acrescenta uma linha no cabeçalho.
  assert.match(t, /^# giochi-system:help:begin$/m);
  assert.match(t, /^# giochi-system:help:end$/m);
  assert.doesNotMatch(t, /sed -n '\d+,\d+p' "\$0"/, "--help recortado por linha");
});

test("o standalone do melonDS é recusado com a medição, não com opinião", async () => {
  const t = await ler(CLI);
  // O número que decide: 92 MB com 116 .so, e as 8 NEEDED ausentes no target/.
  // Sem isso escrito, a próxima sessão tenta baixar o AppImage "só para ver" e
  // descobre no aparelho que ele pede FUSE e monta 92 MB de Qt6.
  assert.match(t, /Qt6/, "o documento tem de citar Qt6");
  assert.match(t, /libX11/, "e o libX11");
  assert.match(t, /92 ?MB|92 MB/i, "e o tamanho medido do AppImage");
  assert.match(t, /AppImage/, "tem de nomear o formato que NÃO serve");
  // E a razão de princípio, que é o §15.
  assert.match(t, /GPL/, "o core é GPL-3.0 e não pode entrar na imagem");
});

test("o touch por Joystick é o padrão, e o mecanismo está escrito", async () => {
  const t = await ler(CLI);
  // O valor medido: num aparelho sem touchscreen, `Mouse` (o default do core)
  // deixa o touch morto. `Joystick` usa o stick direito e o R3 — que existem no
  // pad virtual.
  assert.match(t, /melonds_touch_mode = "Joystick"/, "o padrão do projeto tem de ser Joystick");
  assert.match(t, /stick DIREITO|stick direito/i, "tem de dizer QUAL stick");
  assert.match(t, /R3/, "e que o R3 toca");
  // E a origem: `input.cpp` do core, não dedução.
  assert.match(t, /input\.cpp/, "o mecanismo vem do fonte, com o arquivo");
});

test("o --status avisa quando o pad virtual não existe", async () => {
  // O `Joystick` promete um stick direito que só existe se o `S52gamepad`
  // publicou o `Giochi Gamepad`. Sem o pad, o `--status` tem de dizer a
  // consequência ("o touch não terá entrada"), não só "ausente".
  const t = await ler(CLI);
  assert.match(t, /Giochi Gamepad/, "tem de procurar o pad pelo nome");
  assert.match(t, /não terá entrada|sem entrada/, "e nomear a consequência");
  assert.match(t, /S52gamepad|CONFIG_INPUT_UINPUT/, "e a causa raiz");
});

test("o giochi-retro passa HOME=/user/retroarch, para as opções sobreviverem", async () => {
  // Medido no X55 em 05/12/2026: o RetroArch monta `$HOME/.config/retroarch`, e
  // rodando como root isso é `/root/.config` — partição do sistema, que é
  // reescrita ao regravar a imagem e tem ~1 GiB contra o cartão inteiro em /user.
  // Com `HOME=/user/retroarch` as core options nascem em
  //   /user/retroarch/.config/retroarch/config/melonDS/melonDS.opt
  const t = await ler(RETRO);
  assert.match(t, /HOME="\$RA_HOME" "\$SHIM"/, "o HOME tem de ir no lançamento");
  assert.match(t, /RA_HOME="\$\{GIOCHI_RETROARCH_HOME:-/, "e ser sobreponível para o teste");
  // A migração: quem já configurou pelo menu tem os arquivos em /root, e
  // perdê-los seria trocar um defeito por outro.
  assert.match(t, /cp -rn \/root\/\.config\/retroarch/, "tem de migrar o que existe em /root");
  assert.match(t, /-rn/, "e não sobrescrever o destino (-n)");
});

test("o .opt é lido no formato do RetroArch, e só TRÊS chaves são geridas", async () => {
  const t = await ler(CLI);
  // O RetroArch grava `chave = "valor"`, COM espaços. A primeira versão deste
  // script exigia a forma colada e viu o arquivo dele como vazio — medido em
  // 05/12/2026: o `--status` mostrava o default e o `--rodar` não reescrevia.
  assert.match(t, /\[\[:space:\]\]\*=\[\[:space:\]\]\*/, "o parser tem de aceitar `chave = \"v\"`");
  // E só três chaves são do script: as outras são do usuário. Medido com
  // `language = "Portuguese"`, que a primeira versão trocava por "English".
  assert.match(t, /screen_layout\|touch_mode\|console_mode\)\[\[:space:\]\]\*=/, "só as três são removidas");
  assert.match(t, /Portuguese/, "o caso medido tem de estar no comentário");
  // O `while IFS= read -r`: `for x in $(...)` faz splitting nos espaços e uma
  // linha `chave = "v"` virava três (`chave`, `=`, `"v"`) no arquivo.
  assert.match(t, /while IFS= read -r/, "tem de ler por linha, não por palavra");
  // O comentário que EXPLICA o defeito cita a forma errada; o que não pode ter
  // é ela em código (§12.89 usa o mesmo filtro para o `RETROARCH` do cfg).
  const codigo = t
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  assert.doesNotMatch(codigo, /for _\w+ in \$\(/, "o for faz splitting e quebra a chave");
});

test("os valores válidos dos três eixos casam com o core", async () => {
  const t = await ler(CLI);
  // Lidos no `libretro_core_options.h` do libretro/melonDS, não deduzidos.
  for (const layout of ["Top/Bottom", "Bottom/Top", "Left/Right", "Right/Left", "Top Only", "Bottom Only", "Hybrid Top", "Hybrid Bottom"]) {
    assert.ok(t.includes(layout), `falta o layout ${layout}`);
  }
  for (const touch of ["Joystick", "Touch", "Mouse", "disabled"]) {
    assert.ok(t.includes(touch), `falta o modo de touch ${touch}`);
  }
  assert.match(t, /DS\|DSi/, "faltam os modos de console");
});

test("o --rodar delega ao giochi-retro e não reimplementa o DRM", async () => {
  const t = await ler(CLI);
  // Duas cópias do tratamento de DRM exclusivo / log / órfão divergem na
  // primeira correção (§12.49). O `giochi-retro` já faz as três.
  assert.match(t, /exec "\$RETRO" --rodar/, "tem de delegar");
  assert.doesNotMatch(t, /dri\/card0/, "não pode duplicar a checagem de DRM");
  assert.doesNotMatch(t, /trap .*TERM/, "nem o trap do filho");
});

test("o --jogos não confunde zip de outro console com jogo de DS", async () => {
  // O pack do usuário tem `Crazy Taxi 2.zip` (Dreamcast) ao lado de `.nds`.
  // Listar todo `.zip` como "jogo de DS" faz o `--rodar` passar o arquivo ao
  // core errado, e o sintoma é a tela preta do `flycast`.
  const t = await ler(CLI);
  assert.match(t, /unzip -l/, "tem de olhar dentro do zip");
  assert.match(t, /\.\(nds\|dsi\)\$/, "e exigir extensão de DS");
});

test("nenhuma configuração de imagem pede o core (GPL-3.0 fora da assinada)", async () => {
  // A mesma regra do §15 que barrou o PPSSPP, o RetroArch e o `gptokeyb2`:
  // melonDS libretro é GPL-3.0-or-later. Ele vive em /user.
  const { readdir } = await import("node:fs/promises");
  const arquivos = [];
  for (const d of ["config", "buildroot-external"]) {
    const abs = path.join(ROOT, d);
    try {
      for (const f of await readdir(abs, { recursive: true, withFileTypes: true }).then((e) => e.filter((d) => d.isFile()).map((d) => path.relative(abs, path.join(d.parentPath, d.name))))) {
        if (path.extname(f)) arquivos.push(path.join(abs, f));
      }
    } catch {
      /* pasta pode não existir */
    }
  }
  for (const f of arquivos) {
    const texto = await ler(f);
    assert.doesNotMatch(texto, /BR2_PACKAGE_MELONDS|BR2_PACKAGE_RETROARCH|BR2_PACKAGE_MELON/i,
      `${f} põe um core GPL na imagem`);
  }
});

test("o documento registra o medido e o não medido", async () => {
  const doc = await ler(DOC);
  for (const marca of ["melonDS", "Qt6", "Joystick", "touchscreen", "256x384"]) {
    assert.ok(doc.includes(marca), `docs/nintendo-ds.md não cita ${marca}`);
  }
  // O que NÃO foi medido tem de estar escrito — é a regra R10.
  assert.match(doc, /não (foi )?medid/i, "o doc tem de declarar o que não foi medido");
});
