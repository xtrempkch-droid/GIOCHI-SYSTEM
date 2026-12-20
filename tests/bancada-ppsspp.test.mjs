#!/usr/bin/env node
// As duas ferramentas de bancada que a rodada de 10/12/2026 precisou e nao tinha:
//
//   `scripts/entrada-injetar.py` — aperta botoes num gamepad virtual por uinput.
//   Sem ela, chegar a uma cena do jogo no aparelho exige alguem com o aparelho
//   na mao, e o ciclo "pede, espera, mede" custa uma sessao.
//
//   `scripts/caps-probe.c` — imprime as capacidades de GPU que o PPSSPP consulta,
//   perguntadas do mesmo jeito. Foi ela que mostrou que o panfrost nao tem
//   `EXT_clip_cull_distance`, o que poe o emulador no caminho de FALLBACK — a
//   informacao que faltava para explicar por que as hipoteses anteriores nao
//   fechavam (AGENTS 12.99-B, docs/ppsspp-2.0-estado.md §9.2).
//
// O que este teste prende sao as armadilhas que custaram tempo de verdade:

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

const INJETOR = path.join(ROOT, "scripts", "entrada-injetar.py");
const CAPS = path.join(ROOT, "scripts", "caps-probe.c");
const ler = (p) => readFileSync(p, "utf8");

test("o injetor declara os 17 botoes e os 4 eixos do layout canonico", () => {
  const src = ler(INJETOR);
  // O device tem de ter botoes E eixos: so botoes e' ignorado pelo
  // `SDL_EVDEV_GuessDeviceClass`, que exige `ABS_X` e `ABS_Y` (12.74).
  for (const codigo of ["0x130", "0x131", "0x133", "0x134", "0x220", "0x223"]) {
    assert.match(src, new RegExp(codigo, "i"), `falta o botao ${codigo}`);
  }
  assert.match(src, /ABS_X,\s*ABS_Y,\s*ABS_RX,\s*ABS_RY|ABS_X, ABS_Y, ABS_RX, ABS_RY/,
    "os quatro eixos tem de ser declarados — sem ABS_X/ABS_Y o SDL ignora o device");
});

test("o injetor usa UI_DEV_SETUP, e o numero do ioctl tem o tamanho da struct", () => {
  const src = ler(INJETOR);
  // O caminho antigo (escrever `struct uinput_user_dev` no fd) devolve EINVAL
  // sem dizer qual argumento, e foi o que aconteceu na primeira execucao.
  assert.doesNotMatch(src, /os\.write\(\s*self\.fd,\s*bytes\(setup\)\)/,
    "escrever uinput_user_dev no fd devolve EINVAL; use UI_DEV_SETUP");
  assert.match(src, /UI_DEV_SETUP\s*=\s*0x405C5503/,
    "UI_DEV_SETUP e' _IOW('U', 3, struct uinput_setup) = 0x405c5503; " +
    "o tamanho errado no numero magico da' EINVAL generico");
  assert.match(src, /UI_ABS_SETUP\s*=\s*0x401C5504/,
    "UI_ABS_SETUP e' _IOW('U', 4, struct uinput_abs_setup) = 0x401c5504");
});

test("o injetor nao cria um device de teclado", () => {
  const src = ler(INJETOR);
  // Criar `EV_KEY` sem `EV_ABS` produz um device que o SDL descarta; e criar
  // `KEY_*` (letras) produziria o sintoma que a sessao inteira investigou
  // ("os botoes viram teclado", 12.73).
  assert.match(src, /UI_SET_EVBIT,\s*EV_ABS/, "tem de habilitar EV_ABS");
  assert.doesNotMatch(src, /KEY_A|KEY_SPACE|KEY_ENTER/,
    "o injetor e' um gamepad, nao um teclado — teclas trariam de volta o " +
    "sintoma do 12.73");
});

test("o caps-probe pede contexto GLES 3, nao 1.x", () => {
  const src = ler(CAPS);
  // A primeira execucao no aparelho pegou `OpenGL ES-CM 1.1` e respondeu
  // "EXT_clip_cull_distance: nao" — verdade para ES1 e irrelevante para o
  // PPSSPP, que usa 3.x. Um probe que mede o contexto errado responde a
  // pergunta errada (12.30).
  assert.match(src, /EGL_CONTEXT_MAJOR_VERSION,\s*3/,
    "sem EGL_CONTEXT_MAJOR_VERSION o EGL entrega um contexto 1.x, onde as " +
    "extensoes que importam nem existem");
});

test("o caps-probe mede as tres capacidades que decidem o fallback", () => {
  const src = ler(CAPS);
  // `GPUCommonHW::CheckGPUFeatures` decide por estas tres; medir outra coisa
  // nao responde "o PPSSPP esta no caminho normal ou no fallback?".
  for (const alvo of ["GL_MAX_CLIP_DISTANCES_EXT", "GL_MAX_CULL_DISTANCES_EXT",
                      "depth_clamp", "clip_cull_distance"]) {
    assert.match(src, new RegExp(alvo), `nao mede ${alvo}`);
  }
});

test("o documento de estado separa o que caiu do que sobra", () => {
  const doc = ler(path.join(ROOT, "docs", "ppsspp-2.0-estado.md"));
  // Cada hipotese eliminada tem de dizer COMO foi eliminada. Sem isso o
  // documento vira lista de tentativas, e a proxima sessao repete as mesmas.
  for (const marcador of ["validateJit", "DisableRangeCulling", "MinMaxZDiscard",
                          "disable-gpu-features"]) {
    assert.match(doc, new RegExp(marcador), `o doc nao cita ${marcador}`);
  }
  assert.match(doc, /98,6%|98\.6%/, "o numero que invalida o A/B por captura tem de estar la");
});

test("o injetor tem --combo: dois botoes no MESMO SYN_REPORT", () => {
  const src = ler(INJETOR);
  // O combo do PPSSPP (`Pause = 10-196:10-193`, Select + L1) e' avaliado com os
  // DOIS membros apertados ao mesmo tempo (`ControlMapper::UpdatePSPState`,
  // `product`). Apertar um, esperar, apertar o outro nao dispara.
  assert.match(src, /add_argument\("--combo"/, "falta --combo");
  assert.match(src, /def combo\(self, nomes/, "falta o metodo combo");
  // A ordem importa: ligar TODOS os botoes antes de UM unico `_sincronizar()`.
  const iDef = src.indexOf("def combo(");
  const corpo = src.slice(iDef, src.indexOf("\n    def ", iDef + 1));
  const iSync = corpo.indexOf("_sincronizar()");
  const iLoop = corpo.indexOf("for c in codes:");
  assert.ok(iLoop > 0 && iSync > iLoop,
    "os dois botoes tem de ser ligados antes do primeiro SYN_REPORT — senao nao e' combo");
});
