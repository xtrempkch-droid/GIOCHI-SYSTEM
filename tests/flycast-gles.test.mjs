import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const SCRIPT = path.join(ROOT, "scripts/flycast-gles-build.sh");
const PATCH = path.join(ROOT, "patches/flycast/0001-gles3-no-arm64.patch");
const DOC = path.join(ROOT, "docs/emuladores.md");

// O Flycast do buildbot NÃO abre nesta imagem, e foram medidos os dois motivos
// (X55, 22/12/2026, docs/emuladores.md):
//
//   NEEDED libgomp.so.1 (ausente) -> "cannot open shared object file"
//   (com libgomp) -> "Requesting OpenGL context, but RetroArch is compiled
//                     against OpenGLES" -> Failed to load content
//
// O fonte do libretro/parallel-dc (ex-libretro/flycast) tem o caminho GLES3,
// mas o bloco `platform=arm64` só passa `-DHAVE_OPENGLES -DHAVE_OPENGLES2`
// (Makefile:1174-1175): o `glsm` pede RETRO_HW_CONTEXT_OPENGLES2 em vez de
// OPENGLES3 (glsm.c:2944). O patch acrescenta `-DHAVE_OPENGLES3`; o script
// compila e prova a consequência no artefato.

const ler = (p) => readFile(p, "utf8");

test("a fonte do Flycast é fixada em COMMIT, com sha256, e o patch é aplicado do repositório", async () => {
  const s = await ler(SCRIPT);
  assert.match(s, /FC_COMMIT="\$\{GIOCHI_FC_COMMIT:-\w{40}\}"/,
    "o commit do Flycast tem de ser fixado (40 hex), não uma tag móvel");
  assert.match(s, /FC_SOURCE_SHA256="\$\{GIOCHI_FC_SHA256:-[a-f0-9]{64}\}"/,
    "o sha256 do tarball tem de ser fixado");
  assert.match(s, /sha256sum "\$SRC_TAR"/, "o script tem de CONFERIR o hash, não só declará-lo");
  assert.match(s, /ERRO: sha256 do fonte não confere/, "hash divergente tem de abortar o build");
  // O repo foi renomeado (libretro/flycast -> libretro/parallel-dc). A URL
  // atual evita um redirect e um diretório com outro nome.
  assert.match(s, /libretro\/parallel-dc\/archive/, "use a URL atual do repo (parallel-dc)");
  assert.match(s, /patches\/flycast\/\*\.patch/, "o patch tem de vir de patches/flycast/");
  assert.match(s, /CORE_DEFINES \+= -DHAVE_OPENGLES3/, "o gate do Makefile patcheado tem de existir");
});

test("o patch liga -DHAVE_OPENGLES3 no bloco arm64 — sem trocar o resto", async () => {
  const p = await ler(PATCH);
  assert.match(p, /^\+\tCORE_DEFINES \+= -DHAVE_OPENGLES3$/m,
    "o patch tem de acrescentar a flag ao CORE_DEFINES");
  assert.match(p, /^\s+FORCE_GLES = 1$/m,
    "o patch tem de entrar no bloco que já tem FORCE_GLES=1 (platform=arm64)");
  assert.match(p, /HAVE_OPENGLES2/, "o comentário tem de explicar o modo ES2 sem a flag");
  // O patch NÃO pode trocar a linha original por outra coisa: o `+=` soma.
  assert.doesNotMatch(p, /^-\tFORCE_GLES = 1$/m, "não remova o FORCE_GLES=1 do arm64");
});

test("o build usa platform=arm64, ARCH=aarch64 e AS=$CC (o as do host é x86_64)", async () => {
  const s = await ler(SCRIPT);
  // `AS="$(CC)"`: o Makefile faz `CC_AS := ${AS}` (linha 44) e `CC_AS ?= as`;
  // sem AS explícito ele chama o `as` do PATH do host e morre em:
  //   as: opção inválida -- "T"
  assert.match(s, /"platform=arm64"/, "o bloco arm64 é o que liga FORCE_GLES=1 (GLES) e o dynarec");
  assert.match(s, /"ARCH=aarch64"/);
  assert.match(s, /AS=aarch64-buildroot-linux-gnu-gcc|AS="\$CC"/,
    "o assembler tem de ser o gcc do toolchain, não o `as` do host");
  assert.match(s, /as: opção inválida|CC_AS := \$\{AS\}/,
    "o motivo do AS=$CC tem de estar escrito no script");
  assert.match(s, /HAVE_VULKAN=0/, "a imagem não tem Vulkan; explicitar no make");
  assert.match(s, /HAVE_LTCG=0/, "sem LTO no cross");
  // Nada de `environment-setup`: ele exporta LD (linker puro) e CFLAGS que
  // brigariam com os `+=` do Makefile. O caminho testado é CC/AS/AR explícitos.
  assert.doesNotMatch(s, /^\s*\.\s+"\$H\/environment-setup"/m,
    "não use environment-setup: o Makefile do Flycast decide CFLAGS/LD");
});

test("os gates perguntam pela consequência no ARTEFATO, não pelo log", async () => {
  const s = await ler(SCRIPT);
  // No build ES2, `rglUniformBlockBinding` é resolvido por ponteiro e o .so
  // NÃO tem o símbolo dinâmico; no ES3 os três do core ES3 ficam UND
  // (medido: ES2 = 0, ES3 = 3).
  assert.match(s, /glUniformBlockBinding\|glGetActiveUniformBlockiv\|glGetUniformBlockIndex/,
    "falta o gate dos símbolos ES3 do glsm");
  assert.match(s, /UND_ES3/, "o gate dos símbolos ES3 tem de ser contado e conferido");
  assert.match(s, /libGLESv2\.so/, "falta a conferência de NEEDED com libGLESv2");
  assert.match(s, /libGL\.so\*/, "falta a recusa de NEEDED com libGL (a imagem não tem)");
  assert.match(s, /libgomp\.so\*/, "falta a recusa de NEEDED com libgomp (o buildbot pede)");
  // ABI: classe no byte 4, e_machine no offset 18 (b7 00). A 1ª versão do
  // instalador do PPSSPP procurava `7f454c46b7` e recusava o binário certo.
  assert.match(s, /skip=18/, "o e_machine é lido no offset 18, não no magic");
  assert.match(s, /b700/, "falta a conferência de e_machine=AARCH64");
});

test("cada NEEDED é procurada uma por diretório — nunca dois globs no mesmo ls", async () => {
  const s = await ler(SCRIPT);
  assert.match(s, /compgen -G "\$d\/\$lib"/, "cada NEEDED tem de ser procurada por diretório");
  assert.doesNotMatch(s, /ls "\$TARGET\/lib\/\$lib" "\$TARGET\/usr\/lib\/\$lib"/,
    "dois globs no mesmo `ls` acusam todas as bibliotecas quando um não casa (§12.34)");
});

test("o pacote sai como flycast_gles_libretro.so, sem sobrescrever o do buildbot", async () => {
  const s = await ler(SCRIPT);
  assert.match(s, /retroarch\/cores\/flycast_gles_libretro\.so/,
    "o nome tem de ser flycast_gles_libretro.so (como parallel_n64_gles)");
  assert.match(s, /flycast_gles_libretro\.so\.sha256/,
    "o pacote leva o .sha256 do .so, como o do N64");
  assert.doesNotMatch(s, /cores\/flycast_libretro\.so/,
    "não sobrescreva o flycast_libretro.so do buildbot (perde a comparação/rollback)");
});

test("o pacote .tar.gz sai determinístico (recompilar não muda o sha256)", async () => {
  const s = await ler(SCRIPT);
  // O hash do pacote vai no catálogo da loja e na issue. Sem mtime/ordem fixos
  // e sem `gzip -n`, cada build muda o sha256 sem mudar o conteúdo — e o hash
  // publicado deixa de casar com o arquivo no dia seguinte.
  assert.match(s, /--sort=name/, "tar sem --sort=name varia a ordem entre máquinas");
  assert.match(s, /--mtime=/, "sem --mtime fixo o tar grava a hora do build");
  assert.match(s, /gzip -n/, "gzip sem -n grava o timestamp dentro do arquivo");
});

test("o core Flycast não entra na imagem: GPL em /user (§15)", async () => {
  const dirs = ["config", "buildroot-external"];
  const arquivos = [];
  for (const d of dirs) {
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
    assert.doesNotMatch(texto, /BR2_PACKAGE_(FLYCAST|RETROARCH|SCUMMVM|PCSX2|LRPS2)/i,
      `${f} cita um core GPL na imagem`);
  }
});

test("o documento registra a matriz medida dos emuladores, com o que não foi medido", async () => {
  const doc = await ler(DOC);
  for (const marca of [
    "Flycast",
    "ScummVM",
    "PCSX2",
    "Vita3K",
    "Azahar",
    "Cemu",
    "Requesting OpenGLES3 context",
    "Requesting OpenGLES3.1 context",
    "libgomp",
  ]) {
    assert.ok(doc.includes(marca), `docs/emuladores.md não cita "${marca}"`);
  }
  // O que não foi medido tem de estar dito, não escondido (§R10).
  assert.match(doc, /não foi medido|NÃO foi medido/i,
    "o doc tem de registrar explicitamente o que não foi provado");
});
