#!/usr/bin/env node
// ============================================================
// Giochi System — a rotação do painel: do DTB para o build e para a imagem
// ============================================================
// Uso:
//   node scripts/rotacao.mjs dtb <arquivo.dtb>          → 0 | 90 | 180 | 270
//   node scripts/rotacao.mjs declarada <device.json>    → panel.rotation (ou 0)
//   node scripts/rotacao.mjs dtb-nome <device.json>     → nome do .dtb declarado
//   node scripts/rotacao.mjs escala <device.json>       → panel.renderScale (ou 1)
//
// ## Por que isto existe (§12.88, issue #22)
//
// O painel declara a rotação no device tree:
//
//   /proc/device-tree/dsi@fe060000/panel@0/rotation   →  00 00 01 0e  (270)
//
// É a fonte da verdade. O kernel entrega essa propriedade:
//
//   - ao fbcon, por `fbcon_rotate_hint` (`drm_fb_helper.c`), quando o plano
//     primário não faz 90/270 em hardware;
//   - ao userspace, pela propriedade "panel orientation" do conector DRM
//     (`drm_connector_set_orientation_from_panel`).
//
// O `device.json` também declara `panel.rotation` — mas só porque o gerador do
// splash roda ANTES de o kernel ser compilado, e precisa do tamanho lógico da
// tela. O `post-build.sh` chama este script com o DTB já compilado e CONFERE as
// duas: divergir falha o build. E o valor do DTB vira `/etc/giochi/rotacao`,
// que é o contrato estável para o userspace.
//
// A propriedade é um u32 BIG-ENDIAN; `readUInt32BE` é obrigatório. Ler com a
// endianness da CPU devolveria 0x0e010000 (234946560) e o caso passaria batido.
//
// `panel.renderScale` (0.25..1, ausente = 1) mora no mesmo arquivo do contrato
// (`escala=` em /etc/giochi/rotacao) porque tem o mesmo consumidor e o mesmo
// assunto: quanto o toolkit reduz o FBO antes de ampliar para o painel. O número
// é do aparelho e vem de MEDIÇÃO — no X55, 1280x720 dá 36,8 fps e 720x405 dá
// 57,9 fps no mesmo jogo (§12.108).

import { readFileSync } from "node:fs";
import { parseFdt, walkFdt } from "./lib/fdt.mjs";

const VALIDAS = new Set([0, 90, 180, 270]);

function falhar(mensagem) {
  console.error(`rotacao: ${mensagem}`);
  process.exit(2);
}

function lerJson(arquivo) {
  try {
    return JSON.parse(readFileSync(arquivo, "utf8"));
  } catch (erro) {
    falhar(`não consegui ler ${arquivo}: ${erro.message}`);
  }
}

/**
 * Rotação do painel declarada no DTB. Sem painel/rotation → 0.
 * Mais de um nó `panel*` com valores diferentes é ambiguidade, e falha.
 */
function rotacaoDoDtb(arquivo) {
  const raiz = parseFdt(readFileSync(arquivo));
  const achados = [];
  walkFdt(raiz, (node, caminho) => {
    const dados = node.props.get("rotation");
    if (!dados) return;
    if (dados.length !== 4) {
      falhar(`${caminho}/rotation não tem 4 bytes (tem ${dados.length})`);
    }
    const graus = dados.readUInt32BE(0);
    if (!VALIDAS.has(graus)) {
      falhar(`${caminho}/rotation inválido: ${graus} (use 0, 90, 180 ou 270)`);
    }
    achados.push({ caminho, graus });
  });

  // Prefere o nó do painel — é o que a propriedade significa. Outros nós com
  // `rotation` (se um dia existirem) não podem decidir a tela.
  const paineis = achados.filter(({ caminho }) => /\/panel[^/]*$/.test(caminho));
  const usados = paineis.length > 0 ? paineis : achados;
  const valores = [...new Set(usados.map(({ graus }) => graus))];
  if (valores.length > 1) {
    falhar(
      `o DTB declara rotações diferentes em nós de painel: ` +
        usados.map(({ caminho, graus }) => `${caminho}=${graus}`).join(", "),
    );
  }
  return valores[0] ?? 0;
}

function rotacaoDeclarada(deviceJson) {
  const dispositivo = lerJson(deviceJson);
  const graus = dispositivo?.panel?.rotation ?? 0;
  if (!VALIDAS.has(graus)) {
    falhar(
      `panel.rotation inválida em ${deviceJson}: ${JSON.stringify(graus)} ` +
        `(use 0, 90, 180 ou 270, graus anti-horários como no DT)`,
    );
  }
  return graus;
}

/**
 * Escala de render declarada (panel.renderScale): fração do alvo lógico em que
 * o toolkit desenha o FBO. Ausente = 1 (nativo).
 *
 * O valor só vale no caminho girado (é lá que o FBO existe) — declarar num
 * painel sem rotação seria pedir algo que não acontece, então falha (§12.108).
 */
function escalaDeclarada(deviceJson) {
  const dispositivo = lerJson(deviceJson);
  const escala = dispositivo?.panel?.renderScale ?? 1;
  if (typeof escala !== "number" || !Number.isFinite(escala) || escala < 0.25 || escala > 1) {
    falhar(
      `panel.renderScale inválida em ${deviceJson}: ${JSON.stringify(escala)} ` +
        `(use um número entre 0.25 e 1; 1 = nativo)`,
    );
  }
  if (escala !== 1 && !dispositivo?.panel?.rotation) {
    falhar(
      `panel.renderScale=${escala} em ${deviceJson} sem panel.rotation: ` +
        `a escala só vale no caminho girado (o FBO do toolkit)`,
    );
  }
  return escala;
}

function dtbDeclarado(deviceJson) {
  const dispositivo = lerJson(deviceJson);
  const artefatos = Array.isArray(dispositivo?.artifacts) ? dispositivo.artifacts : [];
  const nome = artefatos.find((item) => typeof item === "string" && item.endsWith(".dtb"));
  if (nome) console.log(nome);
}

const [comando, arquivo] = process.argv.slice(2);
if (!comando || !arquivo) {
  console.error(
    "Uso: rotacao.mjs dtb <arquivo.dtb> | declarada <device.json> | dtb-nome <device.json> | escala <device.json>",
  );
  process.exit(2);
}

switch (comando) {
  case "dtb":
    console.log(rotacaoDoDtb(arquivo));
    break;
  case "declarada":
    console.log(rotacaoDeclarada(arquivo));
    break;
  case "dtb-nome":
    dtbDeclarado(arquivo);
    break;
  case "escala":
    console.log(escalaDeclarada(arquivo));
    break;
  default:
    falhar(`comando desconhecido: ${comando}`);
}
