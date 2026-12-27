import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const CLI = path.join(ROOT, "device/common/rootfs-overlay/usr/bin/giochi-orientacao");
const CAP_C = path.join(ROOT, "scripts/drm-capture.c");
const CAP_SH = path.join(ROOT, "scripts/drm-capture.sh");

// A rotação passou a vir do device tree em 03/12/2026 (issue #22, §12.88), e
// isso está preso em `tests/rotacao-dt.test.mjs`. O que este arquivo prende é a
// consequência disso: **os programas** ficam na orientação certa?
//
// A resposta medida em 05/12/2026 tem duas metades, e as duas precisam de teste:
//
// 1. o sistema (DTB → /etc/giochi/rotacao → fbcon → GIOCHI_ROTATE) está
//    correto — e `giochi-orientacao` é o comando que diz isso no aparelho;
// 2. **não há giro no scanout** neste SoC: em `rockchip_vop2_reg.c` os planes
//    primários (Smart/Esmart) declaram só `DRM_MODE_REFLECT_Y`; ROTATE_90/270
//    existe apenas nos Cluster, que são OVERLAY e exigem AFBC. O KMSDRM usa o
//    primário. Quem gira é o app — e isso não é escolha de desenho.

const ler = (p) => readFile(p, "utf8");
const exec = promisify(execFile);

// Bancada: uma raiz falsa com o sysfs e o device tree que o script lê. Rodar o
// script de VERDADE é a diferença entre "o texto está lá" e "a lógica funciona"
// — a lição do §12.37 e do §12.59: gate que só lê o fonte aprova o comentário.
async function bancada({ dtGraus = 270, contratoGraus = "270", fbcon = "3", vtcon = "(M) frame buffer device", modo = "720x1280" } = {}) {
  const raiz = await mkdtemp(path.join(os.tmpdir(), "orient-"));
  const dt = path.join(raiz, "dt", "dsi@fe060000", "panel@0");
  await mkdir(dt, { recursive: true });
  if (dtGraus !== null) {
    // big-endian, como o device tree: 270 = 00 00 01 0e
    const b = Buffer.alloc(4);
    b.writeUInt32BE(dtGraus, 0);
    await writeFile(path.join(dt, "rotation"), b);
  }
  await mkdir(path.join(raiz, "etc"), { recursive: true });
  await writeFile(path.join(raiz, "etc", "rotacao"), `graus=${contratoGraus}\nfbcon=${fbcon}\norigem=dtb\n`);
  await mkdir(path.join(raiz, "fbcon"), { recursive: true });
  await writeFile(path.join(raiz, "fbcon", "rotate"), `${fbcon}\n`);
  await mkdir(path.join(raiz, "vtcon", "vtcon1"), { recursive: true });
  await writeFile(path.join(raiz, "vtcon", "vtcon1", "name"), `${vtcon}\n`);
  await mkdir(path.join(raiz, "drm", "card0-DSI-1"), { recursive: true });
  await writeFile(path.join(raiz, "drm", "card0-DSI-1", "modes"), `${modo}\n`);
  return raiz;
}

function rodar(raiz, ...args) {
  return exec("/bin/sh", [CLI, ...args], {
    env: {
      ...process.env,
      GIOCHI_DT_ROOT: path.join(raiz, "dt"),
      GIOCHI_ROTACAO_FILE: path.join(raiz, "etc", "rotacao"),
      GIOCHI_FBCON_ROTATE: path.join(raiz, "fbcon", "rotate"),
      GIOCHI_VTCON_DIR: path.join(raiz, "vtcon"),
      GIOCHI_DRM_DIR: path.join(raiz, "drm"),
    },
  }).catch((e) => ({ stdout: e.stdout ?? "", stderr: e.stderr ?? "", code: e.code }));
}

test("o giochi-orientacao existe, é do rootfs e cobre as três saídas", async () => {
  const t = await ler(CLI);
  for (const sub of ["--curto", "--json", "--help"]) {
    assert.ok(t.includes(sub), `falta ${sub}`);
  }
  assert.match(t, /^# giochi-system:help:begin$/m);
  assert.match(t, /^# giochi-system:help:end$/m);
  assert.doesNotMatch(t, /sed -n '\d+,\d+p' "\$0"/, "--help recortado por linha (§12.60)");
});

test("ele lê as QUATRO fontes, como o §12.88 exige", async () => {
  const t = await ler(CLI);
  // DT, contrato de build, fbcon e o painel. Uma fonte só não distingue
  // "rotação errada" de "rotação certa com a imagem errada".
  assert.match(t, /device-tree/, "falta a leitura do device tree");
  assert.match(t, /rotacao/, "falta o /etc/giochi/rotacao");
  assert.match(t, /fbcon\/rotate|FBCON_ROTATE/, "falta o fbcon");
  assert.match(t, /DSI-\*\/modes/, "falta o painel (pelo modo do conector)");
});

test("a rotação do DT é lida em BIG-ENDIAN — medido rodando o script", async () => {
  // A propriedade `rotation` do DT é um u32 e o device tree é big-endian por
  // definição. Lida como little, 270 (00 00 01 0e) vira 0x0e010000 e o
  // sintoma seria "o DT não declara rotação" num aparelho que declara.
  //
  // O teste é COMPORTAMENTAL: escreve os bytes de 270 na raiz falsa e exige
  // que o script imprima 270. Um `assert.match` no fonte aprovaria qualquer
  // coisa que contivesse o número certo.
  const raiz = await bancada({ dtGraus: 270 });
  const r = await rodar(raiz, "--json");
  assert.match(r.stdout, /dtb_graus=270/, `leu ${r.stdout.match(/dtb_graus=\S+/)?.[0]}, esperado 270`);
  // E o controle negativo: 90 tem de dar 90, não 270.
  const raiz90 = await bancada({ dtGraus: 90, contratoGraus: "90", fbcon: "1" });
  const r90 = await rodar(raiz90, "--json");
  assert.match(r90.stdout, /dtb_graus=90/, "90 tem de ser lido como 90");
});

test("o fbcon só conta quando ele ASSUMIU — medido rodando o script", async () => {
  // Com DEFERRED_TAKEOVER o fbcon fica `(S) dummy` até alguém escrever num VT.
  // Reportar `fbcon/rotate=3` com o dummycon no ar é a ferramenta respondendo
  // a pergunta errada (§12.62, defeito B).
  //
  // Comportamental: o mesmo `fbcon/rotate=3` tem de dar vereditos DIFERENTES
  // conforme o vtcon. Se o script ignorasse o vtcon, os dois dariam igual.
  const comFbcon = await bancada({ vtcon: "(M) frame buffer device" });
  const semFbcon = await bancada({ vtcon: "(S) dummy device" });

  const a = await rodar(comFbcon, "--curto");
  const b = await rodar(semFbcon, "--curto");
  assert.match(a.stdout, /^ok:/, "com o fbcon ativo e tudo casando, o curto é ok");
  assert.equal(a.code ?? 0, 0);
  assert.match(b.stdout, /assumiu=nao|divergente/, "sem o fbcon, o curto tem de divergir");
  assert.equal(b.code, 1, "e sair 1");

  // E o relatório completo nomeia a consequência, não só o estado.
  const c = await rodar(semFbcon);
  assert.match(c.stdout, /nao assumiu|NÃO assumiu/i, "o texto tem de dizer que ele não assumiu");
  assert.match(c.stdout, /dummycon/, "e citar o dummycon como causa");
});

test("contrato divergente do DTB é FALHA, não aviso", async () => {
  // O `post-build.sh` falha o build quando o DTB e a declaração de rotação
  // divergem (§12.88), então um `/etc/giochi/rotacao` errado no aparelho
  // significa imagem antiga ou build à mão. Tratar isso como aviso deixaria
  // passar a imagem que mostra o texto deitado.
  const raiz = await bancada({ dtGraus: 270, contratoGraus: "90", fbcon: "3" });
  const r = await rodar(raiz);
  assert.match(r.stdout, /\[FALHA\].*DTB diz 270.*e \/etc\/giochi\/rotacao diz 90/, "o texto tem de nomear os dois valores");
  assert.equal(r.code, 1, "divergência tem de sair 1");

  // E o controle positivo: casando, sai 0.
  const ok = await bancada({ dtGraus: 270, contratoGraus: "270", fbcon: "3" });
  const r2 = await rodar(ok);
  assert.equal(r2.code ?? 0, 0, "casando, o veredito é 0");
  assert.match(r2.stdout, /contrato casa com o DTB/, "e diz que casa");
});

test("painel paisagem (X35H, R35S) dá OK sem rotação, e não FALHA", async () => {
  // Os dois handhelds de 640x480 têm painel paisagem NATIVO e não declaram
  // `rotation` no DT. Um diagnóstico que exigisse a propriedade reprovaria os
  // dois aparelhos que estão certos — o falso negativo do §12.34.
  const raiz = await bancada({ dtGraus: null, contratoGraus: "0", fbcon: "0", modo: "640x480" });
  const r = await rodar(raiz);
  assert.equal(r.code ?? 0, 0, "painel paisagem sem rotação é o caso correto");
  assert.match(r.stdout, /paisagem/, "e o relatório tem de dizer que o painel é paisagem");
  assert.doesNotMatch(r.stdout, /\[FALHA\]/, "não pode reprovar aparelho paisagem");
});

test("o veredito separa orientação do SISTEMA e do APP", async () => {
  const t = await ler(CLI);
  // Esta é a distinção que a sessão de 05/12/2026 provou com captura: o console
  // de texto gira pelo kernel, e o app GL não — porque o hardware não gira no
  // plane primário. Sem essa separação escrita, a conclusão seria "o sistema
  // está quebrado" quando ele está correto.
  assert.match(t, /console de texto/, "tem de dizer o que o console faz");
  assert.match(t, /apps GL|KMSDRM/, "e o que os apps GL fazem");
  assert.match(t, /reflete|REFLECT_Y/, "e por que o scanout não gira");
});

test("a linha do /etc/giochi/rotacao diz QUAL das duas rotações está mostrando", async () => {
  const t = await ler(CLI);
  // Issue #23: o arquivo tem `graus` (o que o app gira) e `painel_graus` (a do
  // DTB). Imprimir só "270" faz o leitor concluir que o app tem de girar — o
  // oposto do que o arquivo diz.
  assert.match(t, /painel=\$?\{?CONTRATO/, "tem de nomear a rotação do PAINEL");
  assert.match(t, /app=\$?\{?APP/, "e a que sobra para o APP");
  assert.match(t, /sdl=\$?\{?SDL_GIRA/, "e a que o toolkit aplica");
});

test("o bloco de programas segue o libSDL2 desta imagem, não o mundo anterior", async () => {
  const t = await ler(CLI);
  // Com o patch de rotação, quem gira é o toolkit — e a ferramenta tem de
  // dizer isso. Dizer "apps GL giram o próprio conteúdo" manda procurar
  // trabalho que já não existe (issue #23).
  assert.match(t, /libSDL2 apresenta girado|pontapé|patch b4f2244/,
    "tem de dizer que o libSDL2 gira, quando ele gira");
  // E o aviso do 180° fora: sdl e app girando ao mesmo tempo.
  assert.match(t, /180° fora|180 fora/, "tem de avisar quando os dois giram");
});

test("o drm-capture existe e lê o framebuffer do CRTC, não o fb0", async () => {
  const c = await ler(CAP_C);
  // `/dev/fb0` é o emulador de fbdev do drm_fb_helper e NÃO reflete o scanout
  // quando há cliente KMS master (medido no X55 em 03/12/2026). O que vale é
  // `drmModeGetCrtc` + `drmModeGetFB`.
  assert.match(c, /drmModeGetCrtc/, "tem de pegar o CRTC");
  assert.match(c, /drmModeGetFB/, "e o FB que ele escaneia");
  // O comentário do arquivo CITA o `/dev/fb0` para explicar por que não serve;
  // o que não pode existir é ele em código (§12.89 usa o mesmo filtro).
  const codigo = c.split("\n").filter((l) => !/^\s*\*/.test(l) && !/^\s*\/\*/.test(l)).join("\n");
  assert.doesNotMatch(codigo, /\/dev\/fb0/, "não pode ler o fbdev");
  // `glReadPixels` devolve o conteúdo a partir de (0,0) do viewport, não do
  // scanout — quem mede posição por ele erra (§12.35).
  // `glReadPixels` também aparece no comentário (é a outra forma que ERRA);
  // em código, não.
  const semComentario = c.split("\n").filter((l) => !/^\s*\*/.test(l) && !/^\s*\/\*/.test(l)).join("\n");
  assert.doesNotMatch(semComentario, /glReadPixels/, "não pode usar read_pixels");
});

test("o --bandas mede a coluna com o PITCH, e não com bpp", async () => {
  const c = await ler(CAP_C);
  // O defeito medido em 05/12/2026: 1080 de 1280 linhas com conteúdo e
  // "0 de 720 colunas", que é impossível. A varredura de coluna andava `bpp`
  // (4 bytes) em vez do pitch (2880), nunca saindo da primeira linha.
  assert.match(c, /colunas \+= tem_conteudo\([^;]*, stride\);/, "a coluna anda o pitch");
  assert.match(c, /linhas \+= tem_conteudo\([^;]*, bpp\);/, "a linha anda o bpp");
  // E o comentário tem de contar o caso, senão alguém "simplifica" de volta.
  assert.match(c, /0 de 720 colunas/, "o defeito medido tem de estar escrito");
});

test("o drm-capture compila contra o sysroot, e não contra a libdrm do host", async () => {
  const t = await ler(CAP_SH);
  // §12.54/§12.55: o sysroot é o que faz a sonda falar com o NOSSO kernel.
  assert.match(t, /--sysroot=/, "falta o sysroot");
  assert.match(t, /aarch64-buildroot-linux-gnu-gcc/, "e o compilador do Buildroot");
  // `ls A B` devolve não-zero quando UM padrão não casa (§12.34) — o script
  // confere as NEEDED uma por diretório.
  assert.match(t, /achou_lib/, "falta a conferência de NEEDED");
  assert.doesNotMatch(t, /ls "\$[A-Za-z]+_DIR\/lib\/\$lib" "\$/, "dois globs no mesmo ls");
});

test("nenhuma config da imagem muda a rotação por conta própria", async () => {
  // A fonte é o DTB, e o `post-build.sh` falha o build quando o DTB e a
  // declaração divergem (§12.88). Um `fbcon=rotate:` de volta na cmdline
  // criaria uma segunda fonte que vence a primeira em silêncio.
  const { readdir } = await import("node:fs/promises");
  const arquivos = [];
  for (const d of ["config", "device"]) {
    const abs = path.join(ROOT, d);
    try {
      for (const f of await readdir(abs, { recursive: true, withFileTypes: true }).then((e) => e.filter((d) => d.isFile()).map((d) => path.relative(abs, path.join(d.parentPath, d.name))))) {
        if (path.extname(f) === ".json" || f.endsWith(".fragment")) arquivos.push(path.join(abs, f));
      }
    } catch {
      /* pasta pode não existir */
    }
  }
  for (const f of arquivos) {
    const texto = await ler(f);
    assert.doesNotMatch(texto, /fbconRotate/, `${f} declara fbconRotate — a fonte é o DT (§12.88)`);
  }
});
