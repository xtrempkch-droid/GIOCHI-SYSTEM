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

test("o patch existe e toca o backend KMSDRM e o gancho em SDL_video.c", async () => {
  const p = await ler(PATCH);
  for (const f of [
    "src/video/kmsdrm/SDL_kmsdrmvideo.h",
    "src/video/kmsdrm/SDL_kmsdrmvideo.c",
    "src/video/kmsdrm/SDL_kmsdrmopengles.c",
    // O gancho de `glBindFramebuffer(0)` mora em SDL_video.c, em
    // `SDL_GL_GetProcAddress` — e' por ali que o app recebe as funcoes GL.
    "src/video/SDL_video.c",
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

test("o FBO nasce no CreateContext, com MakeCurrent de reserva", async () => {
  const p = await ler(PATCH);
  // A historia deste teste e' a da issue #24, e ele ja' foi INVERTIDO duas
  // vezes — as duas pelo aparelho:
  //
  //   13/12: o FBO nascia no CreateContext e o contexto NAO estava corrente
  //          ali (o EGL ainda nao tinha feito MakeCurrent efetivo) -> page
  //          fault todo quadro. Passou-se a criar no MakeCurrent.
  //   19/12: com a criacao so' no MakeCurrent o FBO NUNCA nascia no renderer
  //          opengles2: logo apos SDL_GL_CreateContext o SDL considera o
  //          contexto corrente, e o SDL_GL_MakeCurrent seguinte cai no atalho
  //          "ja' e' corrente" — o KMSDRM_GLES_MakeCurrent do driver nao roda.
  //          O launcher desenhava 720x720 no canto do buffer 720x1280.
  //
  // O que fecha as duas: criar no CreateContext (onde `SDL_EGL_CreateContext`
  // ja' terminou em eglMakeCurrent) E manter o MakeCurrent como reserva para
  // quem troca de contexto depois.
  const ini = p.indexOf("+SDL_GLContext KMSDRM_GLES_CreateContext");
  assert.ok(ini > 0, "o CreateContext continua existindo");
  const funcao = p.slice(ini, p.indexOf("\n+}", ini));
  assert.match(funcao, /rot_cria/, "o CreateContext tem de criar o FBO: o MakeCurrent seguinte cai no atalho");
  assert.match(funcao, /rot_bind/, "e bindar depois de criar");
  assert.match(funcao, /egl_surface != EGL_NO_SURFACE/, "sem superficie EGL nao ha' contexto onde criar");
  const mki = p.indexOf("+int KMSDRM_GLES_MakeCurrent");
  assert.ok(mki > 0, "o MakeCurrent tem de existir");
  assert.match(p.slice(mki, p.indexOf("\n+}", mki)), /rot_cria/,
    "o MakeCurrent fica de reserva (troca de contexto depois do CreateContext)");
});

test("o blit devolve o estado GL do app: programa, framebuffer, viewport, textura, VBO e capacidades", async () => {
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
    ["RGL_TEXTURE_BINDING_2D", "textura ligada na unidade 0 (o app passava a amostrar o rot_tex, o proprio FBO)"],
  ]) {
    // Definicao E uso: so' a definicao nao restaura nada, e so' o uso nao compila.
    assert.ok(new RegExp(`^\\+#define ${simbolo}\\s`, "m").test(p),
      `${simbolo} sem #define no patch`);
    assert.ok(p.includes(`r_glGetIntegerv(${simbolo}`),
      `o blit tem de salvar/restaurar ${motivo} (falta o r_glGetIntegerv de ${simbolo})`);
  }
  // O unbind do ARRAY_BUFFER tem de ser SEMPRE — inclusive quando o app nao
  // tinha VBO nenhum (`vbo_antes` = 0). O `if (vbo_antes)` de antes deixava o
  // rot_vbo (64 bytes) ligado, e o renderer GLES2 do SDL chama
  // `glVertexAttribPointer` com ponteiro de CPU (client-side arrays): o Mesa
  // trata o ponteiro como OFFSET dentro do buffer e o panfrost lia descritor
  // nunca mapeado — `Unhandled Page fault in AS0 ... TRANSLATION_FAULT_1`,
  // `ATTRIBUTE_BUFFER ... Size 82270656`. Era o sintoma "o jogo nao abre".
  const iUnbind = p.indexOf("r_glBindBuffer(0x8892 /* ARRAY_BUFFER */, (rot_uint) vbo_antes);");
  assert.ok(iUnbind > 0, "o blit tem de devolver o ARRAY_BUFFER do app (sempre, mesmo 0)");
  // Sem os comentarios: o texto do proprio patch CITA o bug (`if (vbo_antes)`),
  // e o teste nao pode reprovar a explicacao. O que nao pode existir e' o `if`
  // no CODIGO.
  const semComentarios = p.slice(p.indexOf("diff --git")).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(semComentarios, /if\s*\(\s*vbo_antes\s*\)/,
    "`if (vbo_antes)` foi o bug: o unbind nao pode ser condicional");
  // Os atributos de vertice sao globais e no GLES2 nao tem VAO garantido: tem
  // de sair enable, size, type, stride, normalized, pointer E o buffer ligado
  // no instante do glVertexAttribPointer (o atributo guarda o buffer que
  // estiver em ARRAY_BUFFER quando o pointer e' setado).
  assert.match(p, /r_glGetVertexAttribiv/, "tem de salvar quais atributos estavam ligados");
  assert.match(p, /r_glGetVertexAttribPointerv/, "e o ponteiro/tamanho/stride/tipo/buffer de cada atributo do blit");
  assert.match(p, /RGL_ATTRIB_BUFFER_BINDING/, "inclusive o ARRAY_BUFFER que o atributo foi gravado");
  assert.match(p, /rot_attrib_devolve/, "e ha' uma funcao unica de devolucao (o par salva/devolve)");
  // Capacidades: o renderer do SDL so' reenvia Enable/Disable quando muda.
  for (const cap of ["RGL_DEPTH_TEST", "RGL_BLEND", "RGL_SCISSOR_TEST", "RGL_CULL_FACE"]) {
    assert.match(p, new RegExp(`r_glIsEnabled\\(${cap}\\)`), `o blit tem de salvar o estado de ${cap}`);
  }
  assert.match(p, /ROT_P\(r_glIsEnabled/, "r_glIsEnabled carregado");
  assert.match(p, /ROT_P\(r_glEnable\b/, "r_glEnable carregado");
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

test("glBindFramebuffer(0) e' redirecionado para o FBO de rotacao; o blit usa o ponteiro REAL", async () => {
  const p = await ler(PATCH);
  // O FBO de rotacao so' vale para quem desenha no framebuffer CORRENTE. Um
  // app que liga explicitamente ao 0 — o glow da engine faz
  // (`gl.bind_framebuffer(glow::FRAMEBUFFER, None)`) — desenhava na JANELA (a
  // superficie EGL do GBM); o swap limpava esse buffer e apresentava o FBO de
  // rotacao, que so' tinha o glClear: TELA PRETA com o jogo rodando (medido no
  // X55 em 20/12/2026: giochi-cobrinha vivo, master do DRM, log normal,
  // scanout 100% preto, 1 cor distinta).
  //
  // O gancho fica em `SDL_GL_GetProcAddress` (SDL_video.c), que e' por onde o
  // app recebe as funcoes GL — o glow usa exatamente esse caminho.
  assert.match(p, /if \(func != NULL && SDL_strcmp\(proc, "glBindFramebuffer"\) == 0\)/,
    "o gancho tem de ser so' para glBindFramebuffer, e so' quando ha' funcao");
  assert.match(p, /func = KMSDRM_RotGLBindFramebuffer\(func\)/, "e devolver o redirecionador");
  assert.match(p, /ifdef SDL_VIDEO_DRIVER_KMSDRM/, "fora do KMSDRM o ponteiro sai como veio");
  assert.match(p, /if \(fb == 0 && rot_fbo_ativo != 0\)/, "so' o 0 e' redirecionado, e so' quando ha' FBO");
  assert.match(p, /rot_bind_real\)\(alvo, fb\);/, "qualquer outro id vai direto ao ponteiro real");
  // O PROPRIO blit NAO pode passar pelo redirecionador: ele precisa ligar o
  // framebuffer 0 de verdade — senao desenharia o quadro girado no proprio FBO
  // que esta' amostrando (o glClear do blit apagaria o destino).
  assert.match(p, /\*\(void \*\*\)\(\&r_glBindFramebuffer\) = _this->GL_GetProcAddress\(_this, "glBindFramebuffer"\);/,
    "o blit tem de carregar o ponteiro real pela GL_GetProcAddress do driver");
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

test("a escala de render existe no patch: so' no caminho girado, com faixa e log", async () => {
  // §12.108. O FBO pode ser MENOR que o painel: `SDL_VIDEO_KMSDRM_ROTATE_SCALE`
  // (0.25..1, padrao 1) multiplica o tamanho LOGICO e o blit de apresentacao
  // amplia de volta com GL_LINEAR. Medido no X55 em 22/12/2026: o mesmo jogo
  // vai de 36,8 fps (1280x720) a 57,9 fps (720x405).
  const p = await ler(PATCH);
  assert.match(p, /SDL_VIDEO_KMSDRM_ROTATE_SCALE/, "o nome da variavel tem de ser este");
  assert.match(p, /static float KMSDRM_RotateScale\(void\)/, "leitura da variavel");
  assert.match(p, /v = SDL_atof\(env\);/, "o valor e' fracao (0.5625), nao inteiro");
  // Fora da faixa e' IGNORADO COM LOG: um nome errado de variavel nao pode
  // virar "escala 1" em silencio (e' o §12.16 de sempre).
  assert.match(p, /if \(v < 0\.25 \|\| v > 1\.0\) \{/, "faixa aceita: 0.25..1");
  assert.match(p, /SDL_VIDEO_KMSDRM_ROTATE_SCALE=%s ignorado/, "valor invalido tem de avisar");
  // Arredonda e nunca zera: um lado 0 daria FBO impossivel.
  assert.match(p, /v = \(int\)\(\(float\)n \* s \+ 0\.5f\);/, "arredonda para o inteiro mais proximo");
  assert.match(p, /return v > 0 \? v : 1;/, "nunca devolve 0");
  // A escala entra pelos dois lados logicos, e CEDO nos dois: a janela, o
  // desktop_mode, o current_mode e o FBO leem daqui.
  assert.match(p, /return KMSDRM_LogicalScaled\(dispdata->mode\.vdisplay\);/);
  assert.match(p, /return KMSDRM_LogicalScaled\(dispdata->mode\.hdisplay\);/);
  // Sem rotacao o caminho antigo roda inteiro: a escala NAO e' aplicada.
  const ini = p.indexOf("+int KMSDRM_LogicalWidth");
  const largura = p.slice(ini, p.indexOf("+int KMSDRM_LogicalHeight", ini));
  assert.match(largura, /if \(dispdata->panel_rotation == 90 \|\| dispdata->panel_rotation == 270\) \{/);
  assert.match(largura, /\n\+    return dispdata->mode\.hdisplay;/, "fora de 90/270 fica o tamanho do painel");
  // O log diz o que aconteceu: o launcher imprime a janela que recebeu, e quem
  // depura o aparelho precisa ver a escala aplicada no mesmo lugar.
  assert.match(p, /KMSDRM: escala de render %.4g/, "o log tem de mostrar a escala aplicada");
});

test("o external.mk documenta o patch e a variavel de A/B", async () => {
  const e = await ler(EXTERNAL);
  assert.match(e, /rotacao do painel no KMSDRM/, "secao do patch no external.mk");
  assert.match(e, /SDL_VIDEO_KMSDRM_ROTATE/, "a sobreposicao tem de estar documentada");
  assert.match(e, /SDL_VIDEO_KMSDRM_ROTATE_SCALE/, "e a escala de render (§12.108)");
  assert.match(e, /panel\.renderScale/, "com o caminho device.json -> /etc/giochi/rotacao -> env");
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

test("o patch esquece os ponteiros de GL no unload — a SEGUNDA janela do processo", async () => {
  // Medido no X55 em 22/12/2026, com o launcher em `--lancar ppsspp` e o gesto
  // START+B encerrando o emulador: o launcher recria a janela e morre com
  // SIGSEGV (exit 139):
  //
  //   pc : 0000ffffad7f91c0   (libGLESv2 ja' descarregada)
  //   x0 : 0x84e0  = GL_ACTIVE_TEXTURE
  //   x4 : 0x84c0  = GL_TEXTURE0
  //
  // A primeira chamada do `rot_cria` numa janela nova e'
  // `r_glGetIntegerv(RGL_ACTIVE_TEXTURE, &active_antes)`. `KMSDRM_DestroyWindow`
  // chama `SDL_EGL_UnloadLibrary` (dlclose) na ultima janela, e o
  // `rot_gl_pronto` continuava 1: o `rot_carrega_gl` voltava cedo e o ponteiro
  // velho era chamado. O reset tem de morar DEPOIS do unload, senao o
  // `rot_fsb_bind` ainda usa `rot_bind_real` de uma biblioteca que foi embora.
  const p = await ler(PATCH);
  assert.match(p, /^\+void KMSDRM_RotEsqueceGL\(void\)\n\+\{\n\+    rot_gl_pronto = 0;\n\+    rot_bind_real = NULL;\n\+    rot_fbo_ativo = 0;/m,
    "o reset tem de zerar rot_gl_pronto, rot_bind_real e rot_fbo_ativo");
  // Chamada no DestroyWindow, DEPOIS de SDL_EGL_UnloadLibrary(_this).
  const posUnload = p.indexOf("SDL_EGL_UnloadLibrary(_this);");
  assert.ok(posUnload > 0, "o patch tem de tocar o DestroyWindow, onde o SDL descarrega a libGLES");
  const posEsquece = p.indexOf("KMSDRM_RotEsqueceGL();", posUnload);
  assert.ok(posEsquece > posUnload, "KMSDRM_RotEsqueceGL tem de ser chamada DEPOIS do unload");
  assert.match(p.slice(posUnload, posEsquece + 40), /driver_loaded = 0;[\s\S]{0,900}KMSDRM_RotEsqueceGL\(\);/,
    "e no mesmo bloco do unload (quando a ultima janela e' destruida)");
  // O `rot_carrega_gl` continua recarregando — e' ele que repara a janela nova.
  assert.match(p, /if \(rot_gl_pronto\) \{\s*\n\+?\s*return 1;/,
    "sem o guarda, rot_carrega_gl nao tem o que zerar");
});
