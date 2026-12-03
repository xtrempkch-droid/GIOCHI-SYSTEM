// A sonda de rotação (issue #22) — o instrumento que impede a próxima dedução.
//
// Medido na X55 em 03/12/2026, com o DTB da imagem (rotation = 270):
//
//   conector 52  : connected
//     panel orientation = 2 "Left Side Up" → 270°
//   fbcon/rotate : 3 (× 90 = 270°)
//   DT rotation  : 270°  (/proc/device-tree/dsi@fe060000/panel@0/rotation)
//   /etc/giochi/rotacao: graus=270 origem=dtb
//   OK: DTB 270° = fbcon 3 = DRM 270° = contrato 270°.     exit 0
//
// E com o MESMO aparelho, DTB trocado para rotation = 90 e reboot:
//
//   panel orientation = 3 "Right Side Up" → 90°
//   fbcon/rotate : 1
//   DIVERGE: o DTB diz 90° e /etc/giochi/rotacao diz 270° — contrato velho.
//                                                          exit 1
//
// O A/B é o que prova a cadeia inteira: a propriedade DRM e o fbcon seguem o
// device tree, e o contrato de build é o único que pode ficar para trás.
//
// Estes testes prendem as invariantes que fazem a sonda medir o que diz medir.
// Eles NÃO substituem a execução no aparelho — a sonda é aarch64 e fala libdrm
// do sysroot (§12.54).

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const C = path.join(ROOT, "scripts/drm-orientation-probe.c");
const SH = path.join(ROOT, "scripts/drm-orientation-probe.sh");

/** Só o código: comentário pode (e deve) explicar a armadilha. */
function codigoC() {
  // `\*\s` (asterisco seguido de espaço) e não `\s*\*`: o `\s*` engolia a
  // linha `*graus = ((long)b[0] << 24) | ...` — que é código, não comentário —
  // e o teste do big-endian procurava o que tinha acabado de apagar. Aconteceu
  // na primeira execução: o teste reprovou o código CORRETO (defeito espelhado).
  return readFileSync(C, "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/\*|\*\s|\*$)/.test(l))
    .join("\n");
}

test("a sonda lê a propriedade DRM pelo nome de ABI 'panel orientation'", () => {
  // O nome vem do kernel (`drm_connector_set_orientation_from_panel`), não é
  // escolha nossa: renomear aqui faz a sonda imprimir "ausente" num aparelho
  // que tem a propriedade — e o veredito passaria a mentir na direção
  // tranquilizadora.
  assert.match(codigoC(), /"panel orientation"/, "a propriedade tem de ser lida pelo nome exato");
  assert.match(codigoC(), /drmModeObjectGetProperties/);
  assert.match(codigoC(), /DRM_MODE_OBJECT_CONNECTOR/);
});

test("a enumeração do DRM é traduzida nos ângulos certos", () => {
  // 0 normal, 1 upside down (180), 2 left side up (270), 3 right side up (90).
  // Inverter 2 e 3 é o erro mais fácil de escrever e o mais difícil de ver:
  // os dois "existem", e o aparelho fica 180° errado.
  const mapa = readFileSync(C, "utf8").match(/const long mapa\[4\] = \{([^}]*)\}/);
  assert.ok(mapa, "a sonda tem de traduzir a enumeração em graus");
  assert.deepEqual(
    mapa[1].split(",").map((n) => Number(n.trim())),
    [0, 180, 270, 90],
    "left side up = 270, right side up = 90 — invertidos, o app gira para o lado errado",
  );
});

test("o `rotation` do DT é lido em BIG-ENDIAN", () => {
  // `od -tu4` e qualquer leitura nativa devolvem 0x0e010000 (234946560) para
  // 270. O valor passaria por "plausível" e a comparação com o fbcon daria
  // divergência num aparelho correto — ou, pior, seria arredondado.
  const codigo = codigoC();
  assert.match(codigo, /b\[0\] << 24/, "o primeiro byte é o mais significativo");
  assert.doesNotMatch(codigo, /\*\(uint32_t \*\)|fread\([^)]*sizeof\(uint32_t\)/,
    "ler o u32 direto usa a endianness da CPU");
});

test("o veredito compara as fontes e sai diferente de zero quando divergem", () => {
  const codigo = codigoC();
  for (const par of [
    ["dt_graus", "fbcon"],       // DT × console
    ["dt_graus", "contrato"],    // DT × contrato de build
    ["dt_graus", "drm_graus"],   // DT × propriedade DRM
  ]) {
    const re = new RegExp(`${par[0]}\\s*!=\\s*${par[1]}|${par[1]}\\s*!=\\s*${par[0]}`);
    assert.match(codigo, re, `a sonda não compara ${par[0]} com ${par[1]}`);
  }
  assert.match(codigo, /return problema;/, "divergir tem de sair com status diferente de zero");
  assert.match(codigo, /DIVERGE/, "e tem de dizer DIVERGE, não só mudar o status");
});

test("a cmdline é CONFERIDA como aviso, nunca como fonte", () => {
  // O `fbcon=rotate:` era a segunda fonte que mascarava o DT (§12.88). A sonda
  // pode avisar que ele voltou; o que ela não pode é tirar a rotação de lá.
  const codigo = codigoC();
  assert.match(codigo, /fbcon=rotate/);
  assert.doesNotMatch(codigo, /graus\s*=\s*.*cmdline/i, "a rotação não pode ser derivada da cmdline");
  // E o `fb0/rotate` não entra em veredito nenhum: ele é `var.rotate` do fbdev.
  assert.doesNotMatch(codigo, /graphics\/fb0\/rotate/,
    "`fb0/rotate` não é a rotação do console — usá-lo é o defeito da issue #22");
});

test("o script compila contra o sysroot e recusa sem ele", () => {
  const t = readFileSync(SH, "utf8");
  assert.match(t, /--sysroot="\$SYSROOT"/, "sem --sysroot o binário liga na libdrm do host");
  assert.match(t, /não existe em \$SYSROOT/);
  // Um `ls` por caminho: `ls A B` devolve não-zero quando UM padrão não casa,
  // e já acusou sete bibliotecas presentes de ausentes (§12.34). A conta é
  // feita por linha, contando argumentos até o redirecionamento — um regex
  // guloso aqui acusava o `>/dev/null` de ser "segundo caminho".
  for (const linha of t.split("\n")) {
    const m = linha.match(/\bls\s+(.+)$/);
    if (!m || /^\s*#/.test(linha)) continue;
    // O redirecionamento e o `;` encerram a lista de argumentos: sem isso, o
    // `then return 0; fi` da mesma linha contava como "segundo caminho".
    const args = m[1]
      .split(">")[0]
      .split(";")[0]
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    assert.ok(args.length <= 1, `\`ls\` com mais de um caminho em: ${linha.trim()}`);
  }
  assert.match(t, /achou_lib\(\)/, "a conferência de NEEDED tem de ser uma função por diretório");
  // Só lê: não precisa do DRM master e não deve derrubar ninguém.
  assert.doesNotMatch(t, /--liberar-drm|kill |pkill/, "a sonda não interrompe a interface");
});

test("o script é executável e tem ajuda com sentinelas", () => {
  assert.ok(statSync(SH).mode & 0o111, "o .sh tem de ser executável (git índice, §12.50)");
  const t = readFileSync(SH, "utf8");
  assert.match(t, /^# giochi-system:help:begin$/m);
  assert.match(t, /^# giochi-system:help:end$/m);
});
