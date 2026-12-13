import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const PATCH = path.join(ROOT, "buildroot-external/patches/sdl2/0001-kmsdrm-rotacao-do-painel.patch");
const EXTERNAL = path.join(ROOT, "buildroot-external/external.mk");
const ler = (p) => readFile(p, "utf8");

// O painel do X55 e' 720x1280 — RETRATO nativo — e o device tree declara
// `rotation = <270>`. O console e o splash giram por software; os apps SDL nao
// giravam, e o usuario via tudo deitado.
//
// O patch faz o app desenhar num FBO de tamanho LOGICO e apresenta girado.
// A deteccao e' pela propriedade DRM "panel orientation", que o kernel deriva
// do device tree — **nao ha' lista de aparelhos**. Sem a propriedade, o caminho
// antigo roda inteiro (R35S e X35H tem painel paisagem nativo e nao mudam).
//
// Medido no X55 em 05/12/2026: `janela: 1280x720 drawable: 1280x720`, o padrao
// de 4 quadrantes do probe aparece na vista do usuario com os cantos certos, e
// o PPSSPP preenche 100% de 1280x720 sem tarja.

test("o patch existe e toca os tres arquivos do backend KMSDRM", async () => {
  const p = await ler(PATCH);
  for (const f of [
    "src/video/kmsdrm/SDL_kmsdrmvideo.h",
    "src/video/kmsdrm/SDL_kmsdrmvideo.c",
    "src/video/kmsdrm/SDL_kmsdrmopengles.c",
  ]) {
    assert.match(p, new RegExp(`^\\+\\+\\+ b/${f.replace(/\./g, "\\.")}`, "m"), `o patch nao toca ${f}`);
  }
});

test("a deteccao e' pela propriedade DRM, nunca por lista de aparelhos", async () => {
  const p = await ler(PATCH);
  // A propriedade que o kernel expoe a partir do device tree.
  assert.match(p, /"panel orientation"/, "tem de ler a propriedade DRM do conector");
  // Os quatro valores do enum (drm_connector.h).
  assert.match(p, /case 1: rotation = 180/, "Bottom Side Up = 180");
  assert.match(p, /case 2: rotation = 270/, "Left Side Up = 270 (o do X55)");
  assert.match(p, /case 3: rotation = 90/, "Right Side Up = 90");
  // Nenhuma CONDICIONAL por aparelho: a regra e' de hardware, e aparelho novo
  // que declare `rotation` no DT tem de funcionar sem tocar neste patch.
  // Menção em comentário e' documentacao (e e' onde a medicao fica registrada);
  // o que nao pode existir e' uma COMPARACAO com o nome da placa.
  assert.doesNotMatch(p, /(strstr|strcmp|strncmp|strcasecmp)\s*\([^)]*(powkiddy|r35s|x55|x35h)/i,
    "o patch nao pode comparar nome de aparelho — a fonte e' a propriedade DRM");
  // E a unica atribuicao de `panel_rotation` vem dos dois caminhos legitimos.
  const atribuicoes = (p.match(/^\+\s*dispdata->panel_rotation\s*=[^=].*$/gm) ?? []);
  assert.ok(atribuicoes.length > 0, "o campo tem de ser atribuido");
  for (const l of atribuicoes) {
    assert.match(l, /dispdata->panel_rotation = (KMSDRM_RotationFromEnv|KMSDRM_DetectPanelRotation)\(/,
      `atribuicao inesperada: ${l.trim()}`);
  }
});

test("sem rotacao, nada muda: o caminho antigo roda inteiro", async () => {
  const p = await ler(PATCH);
  // Todas as intervencoes tem de estar atras de `panel_rotation != 0`, senao o
  // R35S e o X35H (paisagem nativa) pagariam o custo e o risco.
  const guardas = p.match(/panel_rotation != 0/g) ?? [];
  assert.ok(guardas.length >= 3, `esperava guarda no CreateSurfaces, SwapWindow e MakeCurrent; achei ${guardas.length}`);
  // E o default e' 0.
  assert.match(p, /panel_rotation/, "o campo tem de existir no DisplayData");
});

test("o FBO/programa NAO nascem no CreateContext: ali o contexto nao esta corrente", async () => {
  const p = await ler(PATCH);
  // Esta e' a correcao da issue #24, e ela inverte a versao anterior deste
  // teste — que prendia justamente o defeito.
  //
  // Criar o contexto NAO o deixa corrente no KMSDRM; quem liga o contexto a
  // superficie e' o MakeCurrent. Os objetos GL (FBO, textura, programa, VBO)
  // criados no CreateContext nasciam sem contexto corrente, e o draw com eles
  // mandava a GPU ler descritor nao mapeado:
  //
  //   panfrost: Unhandled Page fault in AS0 ... TRANSLATION_FAULT_1, READ
  //   panfrost: js fault, js=1, status=JOB_BUS_FAULT
  //
  // uma vez a cada dois quadros, com a tela piscando e ficando preta.
  assert.match(p, /\+SDL_GLContext KMSDRM_GLES_CreateContext/, "o CreateContext continua existindo");
  // O corpo da funcao no patch vai do `+SDL_GLContext KMSDRM_GLES_CreateContext`
  // ate' a primeira linha `+}` depois dele.
  const ini = p.indexOf("+SDL_GLContext KMSDRM_GLES_CreateContext");
  const funcao = p.slice(ini, p.indexOf("\n+}", ini));
  assert.doesNotMatch(funcao, /rot_cria|rot_bind/,
    "o CreateContext NAO pode criar/bindar o FBO: sem contexto corrente os objetos saem invalidos");
  // E o MakeCurrent passa a ser o ponto de criacao.
  assert.match(p, /\+int KMSDRM_GLES_MakeCurrent/, "tem de substituir o MakeCurrent");
  const mki = p.indexOf("+int KMSDRM_GLES_MakeCurrent");
  assert.match(p.slice(mki, p.indexOf("\n+}", mki)), /rot_cria/,
    "o MakeCurrent e' o primeiro ponto com contexto de verdade: e' ele que cria");
});

test("o blit devolve o estado GL do app: programa, framebuffer, viewport, textura e VBO", async () => {
  const p = await ler(PATCH);
  // Mexer no estado global sem restaurar faz o proximo draw do app rodar com o
  // estado do blit. O renderer do SDL guarda a copia dele e so' reenvia quando
  // acha que mudou.
  for (const [simbolo, motivo] of [
    ["RGL_CURRENT_PROGRAM", "programa corrente (o renderer do SDL so' chama glUseProgram quando muda)"],
    ["RGL_FRAMEBUFFER_BINDING", "framebuffer ligado"],
    ["RGL_VIEWPORT", "viewport"],
    ["RGL_ACTIVE_TEXTURE", "unidade de textura ativa"],
    ["RGL_ARRAY_BUFFER_BINDING", "VBO ligado"],
  ]) {
    // Definicao E uso: so' a definicao nao restaura nada, e so' o uso nao compila.
    assert.ok(new RegExp(`^\\+#define ${simbolo}\\s`, "m").test(p),
      `${simbolo} sem #define no patch`);
    assert.ok(p.includes(`r_glGetIntegerv(${simbolo}`),
      `o blit tem de salvar/restaurar ${motivo} (falta o r_glGetIntegerv de ${simbolo})`);
  }
  // E os atributos de vertice, que sao globais e no GLES2 nao tem VAO garantido.
  assert.match(p, /r_glGetVertexAttribiv/, "tem de salvar quais atributos estavam ligados");
  assert.match(p, /r_glDisableVertexAttribArray/, "e desligar os que o blit ligou");
});

test("o blit liga a textura do FBO na unidade 0 em vez de herdar a do app", async () => {
  const p = await ler(PATCH);
  // `texture2D(u_tex, ...)` le a UNIDADE 0, que e' estado global: o app deixa a
  // textura dele ligada ali. Sem religar, o blit amostra a textura errada.
  assert.match(p, /r_glActiveTexture\(RGL_TEXTURE0\)/,
    "tem de selecionar a unidade 0 explicitamente");
  // A ordem importa: ligar a textura e SO' DEPOIS desenhar. Procurar a string
  // solta passaria mesmo com o bind depois do draw.
  const iBind = p.lastIndexOf("+    r_glBindTexture(RGL_TEXTURE_2D, windata->rot_tex);");
  const iDraw = p.indexOf("+        r_glDrawArrays(RGL_TRIANGLE_STRIP, 0, 4);");
  assert.ok(iBind > 0, "o blit nao liga a textura do FBO (rot_tex)");
  assert.ok(iDraw > iBind, "a textura tem de ser ligada ANTES do glDrawArrays");
});

test("o blit usa VBO: o GLES do Mesa recusa client-side arrays", async () => {
  const p = await ler(PATCH);
  // `glVertexAttribPointer` com ponteiro de processo da' INVALID_OPERATION e
  // nao desenha — tela preta com o shader linkado e glGetError limpo.
  assert.match(p, /glGenBuffers/, "tem de criar VBO");
  assert.match(p, /glBufferData/, "e subir os vertices");
  assert.match(p, /ROT_P\(r_glBindBuffer/, "e bindar antes do draw");
});

test("o programa checa LINK com glGetProgramiv, nao glGetShaderiv", async () => {
  const p = await ler(PATCH);
  // Confundir os dois faz o link "falhar" num programa que linkou: o FBO era
  // criado e o programa ficava 0, entao o swap limpava a tela (medido).
  assert.match(p, /glGetProgramiv/, "glGetProgramiv e' o certo para programas");
  assert.match(p, /LINK_STATUS|0x8B82/, "com LINK_STATUS");
});

test("a apresentacao leva o topo do app para o lado que o console usa", async () => {
  const p = await ler(PATCH);
  // A formula foi derivada da MEDICAO do console, nao de deducao: texto no
  // console aparece com a linha 0 em x pequeno, correndo em +Y. Em UV isso da'
  // (u,v) = (1-by, 1-bx) para 270 — e o probe de 4 quadrantes confirmou que os
  // cantos chegam na vista do usuario na mesma posicao em que o app desenhou.
  assert.match(p, /case 270: u = 1\.f - by; v = 1\.f - bx;/, "a formula medida para 270");
  assert.match(p, /case 180: u = 1\.f - bx; v = 1\.f - by;/, "180 gira os dois eixos");
});

test("o external.mk documenta o patch e a variavel de A/B", async () => {
  const e = await ler(EXTERNAL);
  assert.match(e, /rotacao do painel no KMSDRM/, "secao do patch no external.mk");
  assert.match(e, /SDL_VIDEO_KMSDRM_ROTATE/, "a sobreposicao tem de estar documentada");
  assert.match(e, /panel orientation/, "e a fonte da deteccao");
  // O `external.mk` e' o ULTIMO include (Makefile:545); um `+=` aqui soma.
  assert.doesNotMatch(e, /^\s*(SDL2_CONF_OPTS\s*\+=)/m, "o dummy usa := de proposito; nao misturar");
});

test("nenhum defconfig liga rotacao por aparelho: a fonte e' o device tree", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const exec = promisify(execFile);
  // Um `SDL_VIDEO_KMSDRM_ROTATE=270` cravado num overlay faria o R35S girar
  // 270 num painel que ja' esta' paisagem — o defeito ao contrario.
  //
  // **`=0` nao e' angulo, e' "nao gire".** Ele e' legitimo e necessario num
  // caso: o app que apresenta por fora do `SDL_GL_SwapWindow` (o PPSSPP troca o
  // buffer por `eglSwapBuffers` direto) nao e' alcancado pelo FBO do toolkit, e
  // gira o proprio conteudo a partir do `painel_graus` do device tree
  // (AGENTS §12.99-A). Fixar o giro dele no toolkit da' TELA PRETA — medido.
  // O que a regra proibe e' cravar um ANGULO (90/180/270) no overlay.
  const { stdout } = await exec("grep", ["-rnE", "SDL_VIDEO_KMSDRM_ROTATE=(90|180|270)", "device/", "config/"],
    { cwd: ROOT }).catch(() => ({ stdout: "" }));
  const arquivos = stdout.split("\n").filter(Boolean);
  assert.deepEqual(arquivos, [],
    `a rotacao tem de vir do device tree, nao de configuracao fixa: ${arquivos.join(", ")}`);
});

test("o build declara BR2_GLOBAL_PATCH_DIR: sem ele o patch nao e' achado", async () => {
  // `buildroot-external/package/<pkg>/*.patch` NAO e' encontrado quando o pacote
  // mora na arvore do Buildroot: `pkg-patches-dirs` (package/pkg-utils.mk:165)
  // parte de `$(1)_PKGDIR`. O unico caminho para um br2-external acrescentar
  // patch a um pacote existente e' `BR2_GLOBAL_PATCH_DIR` — e sem ele o patch
  // simplesmente nao roda, sem erro nenhum.
  const sh = await readFile(path.join(ROOT, "scripts/build-device.sh"), "utf8");
  assert.match(sh, /--global-patch-dir "\$ROOT\/buildroot-external\/patches"/,
    "o build tem de passar o diretorio de patches");
  assert.match(sh, /GLOBAL_PATCH_ARGS\[@\]/, "e repassar na chamada do prepare-config");

  const mjs = await readFile(path.join(ROOT, "scripts/prepare-config.mjs"), "utf8");
  assert.match(mjs, /BR2_GLOBAL_PATCH_DIR/, "o prepare-config tem de emitir o simbolo");
  assert.match(mjs, /rejectSpaces\("Diretório de patches"/,
    "mesma armadilha de espaco dos outros caminhos em lista (§12.6)");
});

test("o patch mora em patches/<pkg>/, nao em package/<pkg>/", async () => {
  // O caminho que o Buildroot varre e' `<GLOBAL_PATCH_DIR>/<pkg>/*.patch`
  // (Config.in:700-716). `package/sdl2/` seria o caminho de um pacote NOVO, e
  // ali o Buildroot o ignoraria para um pacote que ja' existe.
  assert.match(PATCH, /buildroot-external\/patches\/sdl2\//);
  const { access } = await import("node:fs/promises");
  await assert.rejects(access(path.join(ROOT, "buildroot-external/package/sdl2")),
    "nao pode existir buildroot-external/package/sdl2 — o Buildroot nao le' patches dali");
});

test("o post-build REPROVA a imagem quando o patch nao chegou", async () => {
  // Patch que nao aplica e' build verde (§12.1). O gate pergunta pela
  // CONSEQUENCIA — a string `panel orientation` so' existe com o patch — e
  // falha alto, com a causa e o caminho a conferir.
  const pb = await readFile(path.join(ROOT, "scripts/post-build.sh"), "utf8");
  assert.match(pb, /verifica_rotacao_sdl2/, "tem de existir o gate");
  assert.match(pb, /grep -aq 'panel orientation'/, "a prova e' a string no binario");
  assert.match(pb, /if ! verifica_rotacao_sdl2; then\s*\n\s*exit 1/,
    "e falhar o build, nao so' avisar");
  // Aparelho sem SDL2 nao pode reprovar: o gate so' olha quem tem a lib.
  assert.match(pb, /\[ -n "\$lib" \] \|\| return 0/, "sem SDL2, nada a verificar");
  // A mensagem tem de dizer o caminho ERRADO, que e' onde alguem vai cair:
  // `buildroot-external/package/sdl2/` nao e' lido.
  assert.match(pb, /package\/sdl2/, "nomear o caminho que NAO funciona");
  // So' onde o backend KMSDRM existe: o patch mexe nele e em mais nada. Sem
  // essa guarda o qemu-aarch64 (SDL2 sem mesa/GBM) reprovava um build correto.
  assert.match(pb, /grep -aq 'KMSDRM' "\$lib"[\s\S]{0,220}return 0/,
    "sem backend KMSDRM o patch e' inerte: nao pode reprovar");
});

test("o gate do post-build FALHA de verdade quando o libSDL2 nao tem o patch", async () => {
  // O caso acima le o texto; este EXECUTA. A diferenca importa: um gate que
  // existe no arquivo e nunca e' chamado e' o defeito do §12.59/1 (o do
  // harfbuzz, que tinha a mensagem certa e a primeira linha o desligava).
  const { mkdtemp, mkdir, writeFile, chmod, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  const run = promisify(execFile);
  const POST_BUILD = path.join(fileURLToPath(new URL("..", import.meta.url)), "scripts/post-build.sh");

  // Target minimo: o post-build exige /etc/inittab e um giochi-init +x antes
  // de chegar aos gates.
  async function target(conteudoSdl2) {
    const dir = await mkdtemp(path.join(tmpdir(), "giochi-rot-"));
    await mkdir(path.join(dir, "etc"), { recursive: true });
    await mkdir(path.join(dir, "usr/lib"), { recursive: true });
    await mkdir(path.join(dir, "usr/bin"), { recursive: true });
    await writeFile(path.join(dir, "etc/inittab"), "::sysinit:/etc/init.d/rcS\n");
    const init = path.join(dir, "usr/bin/giochi-init");
    await writeFile(init, "#!/bin/sh\n");
    await chmod(init, 0o755);
    if (conteudoSdl2 !== null) {
      await writeFile(path.join(dir, "usr/lib/libSDL2-2.0.so.0.2800.5"), conteudoSdl2);
    }
    return dir;
  }

  const dirs = [];
  try {
    // (a) com o patch: passa
    let dir = await target("xx alsa yy KMSDRM panel orientation zz\n");
    dirs.push(dir);
    await run("sh", [POST_BUILD], { env: { ...process.env, TARGET_DIR: dir } });

    // (b) sem o patch: FALHA, e a mensagem nomeia o caminho que nao funciona
    dir = await target("xx alsa yy KMSDRM somente-driver-de-display zz\n");
    dirs.push(dir);
    await assert.rejects(
      run("sh", [POST_BUILD], { env: { ...process.env, TARGET_DIR: dir } }),
      (erro) => {
        const saida = `${erro.stderr ?? ""}${erro.stdout ?? ""}`;
        assert.match(saida, /NAO tem o patch de rotacao/,
          "sem o patch tem de reprovar o build, nao so' logar");
        assert.match(saida, /BR2_GLOBAL_PATCH_DIR/,
          "a mensagem tem de dizer por onde o patch chega");
        assert.match(saida, /deitado/,
          "e qual e' a consequencia para quem esta' com o aparelho na mao");
        return true;
      },
    );

    // (c) aparelho sem SDL2: nao reprova — o gate so' olha quem tem a lib
    dir = await target(null);
    dirs.push(dir);
    await run("sh", [POST_BUILD], { env: { ...process.env, TARGET_DIR: dir } });

    // (d) SDL2 SEM o backend KMSDRM (qemu-aarch64: sem mesa/GBM): o patch e'
    // inerte, entao a ausencia do marcador nao e' defeito. Este caso existe
    // porque o gate, na primeira versao, reprovou o build do qemu por isso —
    // ele perguntava "o SDL2 tem o patch?" em vez de "o SDL2 usa KMSDRM e nao
    // tem o patch?".
    dir = await target("xx alsa yy dummy somente-outro-driver zz\n");
    dirs.push(dir);
    const saida = await run("sh", [POST_BUILD], { env: { ...process.env, TARGET_DIR: dir } });
    assert.match(`${saida.stdout}`, /sem backend KMSDRM/,
      "e' o caminho que o qemu percorre: tem de dizer por que nao exige nada");
  } finally {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  }
});
