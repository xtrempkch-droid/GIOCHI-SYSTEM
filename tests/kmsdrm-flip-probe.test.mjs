// A sonda que separa o tempo de desenho do tempo de flip (issue #20).
//
// O `neon-drift` mediu `16,8 ms + 0,17 ms × draws` no X55 e disse, com razão,
// que não conseguiu separar "o flip bloqueia" de "o desenho bloqueia" sem
// acesso ao GIOCHI-SYSTEM. A sonda é esse acesso — mas uma sonda pode mentir de
// várias formas, e todas já custaram caro neste repositório:
//
//   - medir uma coisa e reportar outra (o `read_pixels` do §12.35);
//   - o compilador apagar o laço e medir o vazio (§12.63, `cpu_memcpy = inf`);
//   - `glGetUniformLocation` dentro do laço, medindo a Mesa e não o draw;
//   - `ls A B` com dois caminhos devolvendo não-zero com um deles presente
//     (§12.34 — a primeira versão do `kmsdrm-flip-probe.sh` fez isso e acusou
//     as sete bibliotecas de ausentes).

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const C = path.join(ROOT, "scripts/kmsdrm-flip-probe.c");
const SH = path.join(ROOT, "scripts/kmsdrm-flip-probe.sh");

const fonte = () => readFile(C, "utf8");
const script = () => readFile(SH, "utf8");

test("a sonda mede DRAW e SWAP separadamente — é o pedido da issue", async () => {
  const t = await fonte();
  // A pergunta da issue é "qual dos dois bloqueia". Uma sonda que só mede o
  // quadro inteiro não responde nada que o relato já não tenha medido.
  assert.match(t, /long long a = agora_ns\(\);\s*\n\s*desenhar\(/,
    "o cronômetro do desenho tem de cercar a chamada de desenho");
  assert.match(t, /long long b = agora_ns\(\);\s*\n\s*SDL_GL_SwapWindow/,
    "o do swap tem de cercar o SwapWindow, e começar onde o do desenho termina");
  for (const campo of ["t_draw", "t_swap", "t_frame"]) {
    assert.ok(t.includes(campo), `falta a série ${campo}`);
  }
  // As três séries têm de ser publicadas. Publicar só o total deixaria a
  // pergunta da issue sem resposta outra vez.
  assert.match(t, /resumo\("draw"/);
  assert.match(t, /resumo\("swap"/);
  assert.match(t, /resumo\("frame"/);
});

test("a sonda não mede a Mesa: nenhum glGetUniformLocation no laço de desenho", async () => {
  const t = await fonte();
  // A fatia é o LAÇO (`for (int i = 0; i < n; i++)`), não a função inteira: o
  // `glGetUniformLocation` aparece uma vez no bloco de inicialização, e ali ele
  // é o certo — resolver por quadro é que seria o defeito.
  const ini = t.indexOf("for (int i = 0; i < n; i++)", t.indexOf("static void desenhar("));
  const fim = t.indexOf("/* ── modo SDL2");
  assert.ok(ini > 0 && fim > ini, "não achei o laço de desenho");
  const laco = t.slice(ini, fim);
  assert.match(laco, /glDrawArrays/, "a fatia tem de conter o draw");
  assert.doesNotMatch(laco, /glGetUniformLocation/,
    "`glGetUniformLocation` no laço mede a Mesa, não o draw — foi assim que o " +
    "`many_draws` do gpu-bench caiu de 90 para 68 kdraws/s (§12.63)");
  // E o desenho tem de custar algo, senão o compilador apaga o laço e a sonda
  // mede o vazio. Duas coisas, em dois lugares:
  //
  //   - o FRAGMENT SHADER lê `gl_FragCoord`, então o resultado depende do
  //     pixel. Sem isso o driver pode trocar o tile por um `clear` e a cor
  //     constante faz o panfrost pular o tile inteiro (§12.63);
  //   - a cor varia por ÍNDICE, passada por uniform a cada draw. Sem isso os
  //     `n` draws escrevem o mesmo pixel e o driver elimina os n-1 primeiros —
  //     foi a curva t(K) plana do §12.63.
  assert.match(t, /gl_FragCoord/,
    "o fragment shader tem de depender da posição do pixel (§12.63)");
  assert.match(laco, /glUniform1f\(u_i, \(float\)i \+ t\)/,
    "a cor tem de variar por índice; senão o driver troca o tile por um clear");
});

test("a sonda não abre o DRM sem `--run`", async () => {
  const t = await fonte();
  // Sem esta guarda, `--help` num aparelho com o launcher no ar derrubaria a
  // interface — e a ferramenta de diagnóstico consumindo o recurso do produto é
  // o §12.45.
  const iHelp = t.indexOf("if (help)");
  const iOpen = t.indexOf('open("/dev/dri/card0"');
  assert.ok(iHelp > 0 && iOpen > iHelp,
    "o `--help` tem de sair ANTES de abrir o /dev/dri");
  assert.match(t, /!strcmp\(argv\[i\], "--run"\)\) continue;/,
    "`--run` tem de ser reconhecida; sem ela o `--help` ainda tem de sair antes");
});

test("a sonda A/B com `--sem-vsync` existe e é reportada", async () => {
  const t = await fonte();
  // O primeiro candidato da issue é o swap interval do EGL. Sem o A/B, a sonda
  // mede um estado só e a conclusão fica em aberto.
  assert.match(t, /SDL_GL_SetSwapInterval\(sem_vsync \? 0 : swapinterval\)/,
    "faltou o A/B do swap interval");
  assert.match(t, /swap interval:\s+pedido %d, aplicado %d/,
    "tem de REPORTAR o aplicado: o driver pode recusar o pedido, e a sonda " +
    "que só pede mede outra coisa e não avisa");
});

test("a sonda não liga o double buffer do SDL2 (que é estritamente pior)", async () => {
  const t = await fonte();
  // `SDL_VIDEO_DOUBLE_BUFFER=1` faz o `KMSDRM_GLES_SwapWindow` esperar o flip
  // IMEDIATAMENTE depois de enfileirá-lo (SDL_kmsdrmopengles.c:199). É o
  // oposto do que a issue pede: em vez de sobrepor, dobra a espera.
  assert.doesNotMatch(t, /SDL_SetHint\([^)]*DOUBLE_BUFFER/,
    "não ligue o double buffer: ele ADICIONA uma espera pelo flip");
  // Mas ele tem de ser REPORTADO, porque alguém pode tê-lo ligado no ambiente.
  assert.match(t, /SDL_VIDEO_DOUBLE_BUFFER/,
    "a sonda tem de dizer se a variável está definida no ambiente");
});

test("o script de build confere as dependências com UM `ls` por caminho", async () => {
  const t = await script();
  // O §12.34 na letra: `ls A B` devolve não-zero quando UM padrão não casa,
  // mesmo achando o outro. A primeira versão deste script fazia isso e
  // imprimia "ERRO: biblioteca(s) fora do target/: <as sete>".
  assert.doesNotMatch(t, /ls "\$WORK\/build\/target\/lib\/\$lib" "\$WORK/,
    "dois caminhos no mesmo `ls` é o §12.34");
  assert.match(t, /achou_lib\(\)/,
    "tem de haver uma função que testa cada diretório sozinho");
  assert.match(t, /for _d in .*target\/lib.*target\/usr\/lib/,
    "e ela tem de varrer os dois diretórios, um por vez");
});

test("o script compila contra o sysroot e recusa sem ele", async () => {
  const t = await script();
  // Compilar contra a libc do host dá um binário x86_64 "válido" e inútil — a
  // lição do §12.54. A recusa tem de vir antes do `gcc`.
  assert.match(t, /\[ -d "\$SYSROOT" \] \|\|/, "não confere o sysroot");
  assert.match(t, /--sysroot="\$SYSROOT"/,
    "o `--sysroot` tem de ir no LINK também; sem ele o linker acha o SDL2 do host");
  assert.match(t, /pkg-config do sistema vazou/,
    "a mensagem de erro tem de nomear o §12.55 para quem cair nele");
});

test("o script não usa `scp` cego: com dois aparelhos o IP é o mesmo", async () => {
  const t = await script();
  // §12.64: todo aparelho atende em 10.55.0.2 com o mesmo MAC. Cuspir o
  // binário sem escolher a interface pode subir no aparelho errado — e a
  // medição sair rotulada com o aparelho errado, que é pior que não medir.
  assert.match(t, /BindInterface/, "falta o BindInterface (SO_BINDTODEVICE)");
  assert.match(t, /GIOCHI_USB_IFACE/, "a interface tem de ser sobreponível");
  assert.match(t, /use GIOCHI_USB_IFACE/,
    "e a mensagem de falha tem de dizer o que fazer");
});

test("o documento cita o fonte que ele afirma — linha e arquivo", async () => {
  // A issue disse: "não foi possível separar sem acesso ao GIOCHI-SYSTEM".
  // O valor do documento é justamente poder ser conferido por quem não tem a
  // árvore: cada afirmação sobre o SDL2 tem de trazer o arquivo e a linha.
  const doc = await readFile(path.join(ROOT, "docs/kmsdrm-flip.md"), "utf8");
  for (const referencia of [
    "SDL_kmsdrmopengles.c",
    "SDL_kmsdrmvideo.c",
    "SDL_hints.h",
    "KMSDRM_WaitPageflip",
    "DRM_MODE_PAGE_FLIP_ASYNC",
    "async_pageflip_support",
  ]) {
    assert.ok(doc.includes(referencia), `o documento não cita ${referencia}`);
  }
  // E as duas hints que a 2.30.12 realmente tem — a issue pediu
  // `SDL_VIDEO_KMSDRM_...`, que NÃO existe nesta versão. Dizer isso é o
  // achado, e omitir seria deixar a equipe do jogo procurar um símbolo
  // fantasma (§12.60: "não existe" × "existe desligado").
  assert.match(doc, /SDL_KMSDRM_REQUIRE_DRM_MASTER/);
  assert.match(doc, /não existe/i,
    "o documento tem de dizer que o hint async NÃO existe, não só omitir");
});

test("o documento separa o que mediu do que não mediu", async () => {
  const doc = await readFile(path.join(ROOT, "docs/kmsdrm-flip.md"), "utf8");
  // R10 das regras para as outras equipes: o que não foi medido tem de estar
  // dito. Aqui, duas coisas: nada rodou no aparelho, e o --escala 0.5 pior
  // que 1,0 não é explicado por nenhuma das quatro hipóteses.
  // Depois da medição no R35S (03/12/2026), a frase honesta mudou: rodou,
  // mas no R35S — e o X55, que é o aparelho da issue, não foi medido.
  assert.match(doc, /\*\*O X55\.\*\*/,
    "o documento tem de dizer que o X55 não foi medido");
  assert.match(doc, /0[,.]5/, "o efeito do --escala 0.5 tem de aparecer como pergunta aberta");
  assert.match(doc, /Nenhuma dessas quatro está afirmada aqui como a causa/,
    "o documento não pode vender hipótese como diagnóstico");
});

test("o índice dos docs aponta para o documento", async () => {
  const idx = await readFile(path.join(ROOT, "docs/README.md"), "utf8");
  assert.match(idx, /kmsdrm-flip\.md/,
    "documento fora do índice é documento que só existe para quem já sabe o nome");
});

test("o documento traz a curva MEDIDA, com a transição do pipeline", async () => {
  // A curva é a prova de que o SDL2 não é aditivo: `draw + swap = 16,67`
  // constante até o desenho estourar o quadro. Um documento que só dissesse
  // "medimos e está bom" seria o tipo de conclusão que este repositório recusa.
  const doc = await readFile(path.join(ROOT, "docs/kmsdrm-flip.md"), "utf8");
  for (const linha of ["| 0 | 0,56 | 16,12 |", "| 1800 | 13,02 | 3,75 |",
                       "| 2400 | 17,32 | 1,27 |", "| 3600 | 24,67 | 1,56 |"]) {
    assert.ok(doc.includes(linha), `a curva medida perdeu a linha: ${linha}`);
  }
  // E a conclusão que a curva sustenta, dita explicitamente.
  assert.match(doc, /`draw \+ swap` fica entre 16,64 e 16,77 ms/,
    "falta a invariante que prova o pipelining");
  assert.match(doc, /SDL_GL_SetSwapInterval\(0\)` no jogo não resolve nada/,
    "o documento tem de dizer que o atalho do swap interval está morto — " +
    "senão a equipe do jogo gasta a tentativa");
});

test("o documento não afirma qual é a causa do X55", async () => {
  const doc = await readFile(path.join(ROOT, "docs/kmsdrm-flip.md"), "utf8");
  // A medição no R35S retira o SDL2 da lista. Ela NÃO diz qual dos dois
  // candidatos do X55 é o certo, e o documento tem de continuar honesto nisso.
  assert.match(doc, /Nenhuma das duas está afirmada como a causa/,
    "o documento passou a vender a hipótese do painel/G52 como diagnóstico");
  assert.match(doc, /O X55\.\*\* Rodou no R35S|Rodou no R35S/,
    "o documento tem de dizer em qual aparelho mediu");
});

test("o documento traz a tabela do --sem-vsync, que é o que mata a hipótese B", async () => {
  // Sem ela, "pedido 1 aplicado 0" é uma linha de log; com ela, é uma medição
  // com controle. A hipótese B é a mais barata de tentar (uma linha no jogo),
  // então é a que mais precisa de prova antes de ser descartada.
  const doc = await readFile(path.join(ROOT, "docs/kmsdrm-flip.md"), "utf8");
  assert.match(doc, /`pedido 0, aplicado 0` não muda nada/,
    "a conclusão do --sem-vsync sumiu do documento");
  for (const linha of ["| 0 | 16,12 ms | 16,14 ms |", "| 1800 | 3,75 ms | 3,52 ms |"]) {
    assert.ok(doc.includes(linha), `a tabela do --sem-vsync perdeu a linha: ${linha}`);
  }
});
