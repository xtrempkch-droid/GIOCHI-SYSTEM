import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const SCRIPT = path.join(ROOT, "scripts/parallel-n64-gles-build.sh");
const DOC = path.join(ROOT, "docs/retroarch.md");

// O N64 não abria nesta imagem: os dois cores do buildbot falham, cada um por um
// motivo, e os dois foram medidos no X55 em 05/12/2026 (`docs/retroarch.md` §10):
//
//   mupen64plus_next -> libGL.so.1: cannot open shared object file   (GL desktop)
//   parallel_n64     -> SET_HW_RENDER: Dynamic request HW context failed
//
// A conclusão natural seria "forkar o core e adicionar GLES". **Não é**: o fonte
// do parallel-n64 já tem o caminho completo, e o que faltava era a flag de build.
// Estes testes prendem o que a medição achou — se alguém "consertar" o script de
// volta para o caminho de desktop, o core compila, empacota e não abre no
// aparelho, que é o modo de falha que este repositório existe para não ter.

const ler = (p) => readFile(p, "utf8");

test("a fonte do parallel-n64 é fixada em COMMIT, com sha256", async () => {
  const s = await ler(SCRIPT);
  // Tag não serve: o suporte GLES3 vive no master, e uma tag antiga pode não
  // tê-lo. Fixar o commit + hash é o que torna o build reproduzível (§9).
  assert.match(
    s,
    /PN_COMMIT="\$\{GIOCHI_PN64_COMMIT:-\w{40}\}"/,
    "o commit do parallel-n64 tem de ser fixado (40 hex), não uma tag móvel",
  );
  assert.match(s, /PN_SOURCE_SHA256="\$\{GIOCHI_PN64_SHA256:-[a-f0-9]{64}\}"/, "o sha256 do tarball tem de ser fixado");
  assert.match(s, /sha256sum "\$SRC_TAR"/, "o script tem de CONFERIR o hash, não só declará-lo");
  assert.match(s, /ERRO: sha256 do fonte não confere/, "hash divergente tem de abortar o build");
});

test("GLES=1 e GLES3=1 andam JUNTOS — e o motivo está escrito", async () => {
  const s = await ler(SCRIPT);
  // Makefile.common:38-41 — `GLES=1` SEM `GLES3=1` desliga o GLideN64, que é o
  // único plugin de vídeo que funciona nesse modo. E `GLES3=1` sozinho não liga
  // `GLES=1`, então `GL_LIB` não vira `-lGLESv2` (Makefile:936) e o link procura
  // `-lGL`, que a imagem não tem — o defeito original de volta.
  assert.match(s, /"GLES=1"/, "falta GLES=1 (GL_LIB=-lGLESv2)");
  assert.match(s, /"GLES3=1"/, "falta GLES3=1 (HAVE_OPENGLES3 + glsym_es3.c)");
  assert.match(s, /HAVE_GLIDEN64 = 0/, "o comentário tem de citar por que GLES sem GLES3 desliga o GLideN64");
  assert.match(s, /"ARCH=aarch64"/, "sem ARCH=aarch64 não há dynarec");
});

test("o link usa o driver gcc, e não o `ld` do environment-setup", async () => {
  const s = await ler(SCRIPT);
  // O Makefile linka com `$(LD)` (Makefile:1171) e o `environment-setup` do
  // Buildroot exporta `LD=aarch64-buildroot-linux-gnu-ld` — o linker PURO, que
  // não acha a libc. Medido: `cannot find -lc`.
  assert.match(s, /LD="\$CC"/, "o link tem de usar o driver gcc (LD=$CC), não o linker puro");
  assert.match(s, /Makefile:1171|environment-setup/, "o motivo tem de estar escrito no script");
});

test("as duas correções do caminho GLES3 vão por CPPFLAGS, nunca por CFLAGS", async () => {
  const s = await ler(SCRIPT);
  // 1. `-I.../src/inc`: GLFunctions.h:24 faz `#include <GL/glcorearb.h>`, que
  //    existe em `src/inc/GL/`, e a regra de compilação (Makefile:1227) só passa
  //    `-I.../src`. No desktop o header vem do sistema; no GLES3, do pacote.
  // 2. `-include stddef.h`: com HAVE_OPENGLES3 o `#include <GL/gl.h>` do sistema
  //    é PULADO, e era ele que trazia `ptrdiff_t` para o `glext.h` do pacote.
  assert.match(s, /PN_CPPFLAGS="-Imupen64plus-video-gliden64\/src\/inc -include stddef.h"/, "faltam as duas flags do caminho GLES3");
  assert.match(s, /glcorearb\.h/, "o comentário tem de citar o erro medido do include");
  assert.match(s, /ptrdiff_t/, "o comentário tem de citar o erro medido do stddef");
  // CFLAGS na linha de comando ANULA todo `CFLAGS +=` do Makefile (semântica do
  // GNU make), inclusive o `-DHAVE_OPENGLES3` — o build sairia verde pedindo
  // contexto de desktop, que é o defeito original de volta e silencioso.
  assert.doesNotMatch(s, /^\s*CFLAGS=/m, "CFLAGS na linha de comando apagaria os += do Makefile");
  assert.doesNotMatch(s, /"\s*CFLAGS=/, "CFLAGS passado ao make apagaria -DHAVE_OPENGLES3");
});

test("os gates perguntam pela consequência no ARTEFATO, não pelo log", async () => {
  const s = await ler(SCRIPT);
  // O `make` é incremental: um build retomado não recompila nada e o log não
  // teria a flag — o gate reprovaria um artefato correto (§12.34).
  assert.match(s, /glsym_es3\.o/, "falta o gate do objeto do wrapper GLES3");
  assert.match(s, /grep -ci gliden64/, "falta o gate do GLideN64 (é ele que desenha)");
  assert.match(s, /libGLESv2\.so/, "falta a conferência de NEEDED com libGLESv2");
  assert.match(s, /libGL\.so\*/, "falta a recusa de NEEDED com libGL (a imagem não tem)");
  // O ABI é lido nos offsets certos: classe no byte 4, e_machine no 18. A
  // primeira versão do `giochi-psp` exigia `7f454c46b7` e recusou o binário certo.
  assert.match(s, /skip=18/, "o e_machine é lido no offset 18, não no magic");
  assert.match(s, /b700/, "falta a conferência de e_machine=AARCH64");
});

test("nenhuma biblioteca ausente passa: NEEDED é conferida uma por uma", async () => {
  const s = await ler(SCRIPT);
  // `ls A B` devolve não-zero quando UM padrão não casa e acusaria todas as
  // bibliotecas de ausentes (§12.34) — por isso um `ls` por diretório.
  assert.match(s, /compgen -G "\$d\/\$lib"/, "cada NEEDED tem de ser procurada por diretório");
  assert.doesNotMatch(s, /ls "\$TARGET\/lib\/\$lib" "\$TARGET\/usr\/lib\/\$lib"/, "dois globs no mesmo `ls` (§12.34)");
});

test("o core N64 não entra na imagem: é app de terceiros em /user (GPL)", async () => {
  // Regra do §15: GPL/AGPL/LGPL fora da imagem assinada. O parallel-n64 é
  // GPL-2.0-or-later, então ele nunca pode aparecer num fragmento/defconfig.
  const dirs = ["config", "buildroot-external"];
  const arquivos = [];
  for (const d of dirs) {
    const abs = path.join(ROOT, d);
    try {
      for (const f of await readdir(abs, { recursive: true, withFileTypes: true }).then((e) => e.filter((d) => d.isFile()).map((d) => path.relative(abs, path.join(d.parentPath, d.name))))) {
        // `recursive: true` devolve diretórios também; ler um deles dá EISDIR.
        if (path.extname(f)) arquivos.push(path.join(abs, f));
      }
    } catch {
      /* pasta pode não existir */
    }
  }
  for (const f of arquivos) {
    const texto = await ler(f);
    assert.doesNotMatch(texto, /BR2_PACKAGE_(PARALLEL_N64|MUPEN64)/i, `${f} cita um core GPL na imagem`);
  }
});

test("o documento registra o que foi medido no aparelho, e o que não foi", async () => {
  const doc = await ler(DOC);
  // §10 — o pack de ROMs. O N64 deixou de ser "fora de escopo por falta de
  // solução": virou "resolvido com o core GLES3", e a medição tem de estar lá.
  for (const marca of ["parallel_n64", "GLES", "libGL.so.1"]) {
    assert.match(doc, new RegExp(marca.replace(/\./g, "\\.")), `docs/retroarch.md não cita ${marca}`);
  }
  assert.match(doc, /Requesting OpenGLES3 context|OpenGLES3/, "o doc tem de mostrar o contexto ES3 aceito");
  assert.match(doc, /Mali-G52/, "o doc tem de mostrar o renderer medido");
});
