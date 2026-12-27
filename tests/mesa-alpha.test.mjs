#!/usr/bin/env node
// A pilha gráfica tem dois níveis, e o PADRÃO é o estável:
//
//   padrão (sem flag)          Mesa 24.0.9 do Buildroot 2025.02
//   GIOCHI_WITH_MESA_ALPHA=1   Mesa 26.3.3 do fork (GL 3.3 Core + PanVK na
//                              Bifrost v7), config/mesa-alpha.fragment
//
// Pedido do dono do projeto (27/12/2026): "um novo driver com pouco uso pode
// travar o sistema e o tornar obsoleto; uma versão estável (padrão) e uma
// versão alfa (estável mas em fase de teste) deixa o sistema mais seguro."
//
// Estes testes prendem as invariantes do gate. Os dois defeitos que eles
// existem para impedir já aconteceram neste repositório:
//
//   - o override do mesa3d 26.3.3 FORA do `ifeq` — o build "estável" vira o
//     alfa sem ninguém pedir (é o §12.1 com outro nome: o gate não pergunta);
//   - o PanVK no defconfig — o símbolo depende do alfa, que só chega por
//     fragmento; o defconfig é lido ANTES e o olddefconfig o descarta em
//     silêncio (§12.60).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const ler = (...rel) => readFileSync(path.join(RAIZ, ...rel), "utf8");

const INICIO = "ifeq ($(BR2_PACKAGE_MESA3D_GIOCHI_ALPHA),y)";
const FIM = "endif # BR2_PACKAGE_MESA3D_GIOCHI_ALPHA";

function blocoAlfa(texto, nome) {
  const i = texto.indexOf(INICIO);
  assert.ok(i >= 0, `${nome}: falta o \`${INICIO}\` — sem ele o bloco do Mesa 26.3.3 vale para o build estável`);
  const j = texto.indexOf(FIM, i);
  assert.ok(j > i, `${nome}: falta o \`${FIM}\` que fecha o bloco`);
  return {
    dentro: texto.slice(i + INICIO.length, j),
    fora: texto.slice(0, i) + texto.slice(j + FIM.length),
  };
}

test("o padrão é o Mesa 24.0.9: o 26.3.3 só vale dentro do símbolo alfa", () => {
  const ovr = blocoAlfa(ler("config", "package-overrides.mk"), "package-overrides.mk");
  assert.match(
    ovr.dentro,
    /^override MESA3D_VERSION\s*=\s*26\.3\.3\s*$/m,
    "o override da versão 26.3.3 precisa estar DENTRO do ifeq do alfa",
  );
  assert.match(
    ovr.dentro,
    /^override WAYLAND_PROTOCOLS_VERSION\s*=\s*1\.49\s*$/m,
    "o wayland-protocols 1.49 só é exigido pelo Mesa 26.3.3 — tem de estar dentro do ifeq",
  );
  assert.match(
    ovr.dentro,
    /^override WAYLAND_VERSION\s*=\s*1\.25\.0\s*$/m,
    "o wayland 1.25.0 (o wayland-scanner com DTD do atributo `frozen`) tem de estar dentro do ifeq",
  );
  assert.doesNotMatch(
    ovr.fora,
    /^override MESA3D_VERSION\s*=/m,
    "override MESA3D_VERSION fora do ifeq: o build `estável` usaria o Mesa 26.3.3 sem ninguém pedir",
  );
  assert.doesNotMatch(
    ovr.fora,
    /^override WAYLAND_PROTOCOLS_VERSION\s*=/m,
    "WAYLAND_PROTOCOLS_VERSION fora do ifeq: o caminho estável baixaria a 1.49 sem precisar",
  );
  assert.doesNotMatch(
    ovr.fora,
    /^override WAYLAND_VERSION\s*=/m,
    "WAYLAND_VERSION fora do ifeq: o caminho estável (Mesa 24.0.9 + wp 1.39) não precisa do wayland 1.25",
  );

  const ext = blocoAlfa(ler("buildroot-external", "external.mk"), "external.mk");
  for (const [nome, re] of [
    ["override MESA3D_PKGDIR", /^override MESA3D_PKGDIR\s*=/m],
    ["swrast -> softpipe", /^MESA3D_GALLIUM_DRIVERS-y\s*:=\s*\$\(patsubst swrast,softpipe/m],
    ["PanVK no VULKAN_DRIVERS", /^MESA3D_VULKAN_DRIVERS-\$\(BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST\)\s*\+= panfrost/m],
    ["host-python-pyyaml", /^MESA3D_DEPENDENCIES \+= host-python-pyyaml/m],
    ["host-mesa3d-tools", /^include \$\(BR2_EXTERNAL_GIOCHI_SYSTEM_PATH\)\/package\/mesa3d-tools\/mesa3d-tools\.mk/m],
    ["prebuilt do libpan", /^MESA3D_POST_EXTRACT_HOOKS \+= GIOCHI_MESA3D_PREBUILT_LIBPAN/m],
  ]) {
    assert.match(ext.dentro, re, `external.mk: ${nome} tem de estar dentro do ifeq do alfa`);
    assert.doesNotMatch(
      ext.fora,
      re,
      `external.mk: ${nome} fora do ifeq — o Mesa 24.0.9 (estável) receberia ajuste do 26.3.3`,
    );
  }
});

test("o símbolo alfa existe no Config.in, depende do Mesa, e o PanVK depende dele", () => {
  const ci = ler("buildroot-external", "Config.in");
  const iAlpha = ci.indexOf("config BR2_PACKAGE_MESA3D_GIOCHI_ALPHA");
  const iPanvk = ci.indexOf("config BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST");
  assert.ok(iAlpha > 0, "Config.in: falta `config BR2_PACKAGE_MESA3D_GIOCHI_ALPHA`");
  assert.ok(iPanvk > iAlpha, "Config.in: o PanVK tem de vir depois do símbolo alfa");
  const blocoAlpha = ci.slice(iAlpha, iPanvk);
  assert.match(blocoAlpha, /^\s*depends on BR2_PACKAGE_MESA3D\s*$/m,
    "o alfa precisa de `depends on BR2_PACKAGE_MESA3D` (o qemu-aarch64 não tem Mesa)");
  const blocoPanvk = ci.slice(iPanvk);
  assert.match(blocoPanvk, /^\s*depends on BR2_PACKAGE_MESA3D_GIOCHI_ALPHA\s*$/m,
    "o PanVK só existe junto do Mesa ALFA — sem essa dependência ele ofereceria o driver do 24.0.9 que não existe");

  const frag = ler("config", "mesa-alpha.fragment");
  assert.match(frag, /^BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y$/m,
    "config/mesa-alpha.fragment não liga o símbolo do Mesa ALFA");
  assert.doesNotMatch(frag, /^BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y$/m,
    "o PanVK é do aparelho (só a Bifrost v7 o destrava) — não pode estar no fragmento comum do alfa");

  assert.doesNotMatch(
    ler("config", "common.fragment"),
    /MESA3D_GIOCHI_ALPHA|MESA3D_VULKAN_DRIVER_PANFROST/,
    "o alfa é opt-in: nada dele pode estar no common.fragment (que todo build recebe)",
  );
});

test("GIOCHI_WITH_MESA_ALPHA entrega os fragmentos ao prepare-config e ao assert-config", () => {
  const build = ler("scripts", "build-device.sh");
  assert.match(build, /GIOCHI_WITH_MESA_ALPHA/, "build-device.sh não conhece GIOCHI_WITH_MESA_ALPHA");

  const i = build.indexOf('WITH_MESA_ALPHA="${GIOCHI_WITH_MESA_ALPHA');
  assert.ok(i > 0, "o parsing de GIOCHI_WITH_MESA_ALPHA sumiu");
  const bloco = build.slice(i, i + 2500);
  assert.match(bloco, /GIOCHI_WITH_MESA_ALPHA=1 troca o Mesa 24\.0\.9 pelo 26\.3\.3/,
    "a recusa por KEEP_WORK tem de nomear GIOCHI_WITH_MESA_ALPHA");
  assert.match(bloco, /GIOCHI_WITH_MESA_ALPHA=1 exige um aparelho com Mesa/,
    "falta a recusa de aparelho sem Mesa (qemu-aarch64)");
  assert.match(bloco, /exit 2/, "não sai com código explícito na recusa");

  const iStag = build.indexOf("MESA_ALPHA_FRAGMENT_ARGS=()");
  const iPrep = build.indexOf('node "$ROOT/scripts/prepare-config.mjs"');
  assert.ok(iStag > 0 && iStag < iPrep, "o staging do mesa-alpha tem de vir antes do prepare-config");
  const staging = build.slice(iStag, iPrep);
  assert.match(staging, /cp -a "\$ROOT\/config\/mesa-alpha\.fragment" "\$WORK_DIR\/mesa-alpha\.fragment"/);
  assert.match(staging, /DEVICE_DIR\/mesa-alpha\.fragment/,
    "o fragmento do aparelho (PanVK) tem de ser procurado em device/<pacote>/");
  assert.match(staging, /MESA_ALPHA_FRAGMENT_ARGS\+=\(--fragment "\$WORK_DIR\/mesa-alpha-device\.fragment"\)/);

  const prep = build.slice(iPrep, build.indexOf("make -C", iPrep));
  assert.ok(prep.includes("MESA_ALPHA_FRAGMENT_ARGS"), "prepare-config não recebe o mesa-alpha.fragment");
  const assertBloco = build.slice(
    build.indexOf("ASSERT_FRAGMENTS=("),
    build.indexOf("ERRO: símbolos pedidos"),
  );
  assert.ok(assertBloco.includes("MESA_ALPHA_FRAGMENT_ARGS"), "assert-config não verifica o mesa-alpha.fragment");
});

test("build-device.sh recusa GIOCHI_WITH_MESA_ALPHA com KEEP_WORK e com aparelho sem Mesa, rodando de verdade", () => {
  const script = path.join(RAIZ, "scripts", "build-device.sh");
  const envBase = {
    ...process.env,
    GIOCHI_WITH_MESA_ALPHA: "1",
    GIOCHI_SYSTEM_WORK_DIR: path.join(tmpdir(), "giochi-mesa-alpha-work-nao-usado"),
    GIOCHI_SYSTEM_OUT_DIR: path.join(tmpdir(), "giochi-mesa-alpha-out-nao-usado"),
  };

  const r1 = spawnSync("bash", [script, "powkiddy-x55"], {
    encoding: "utf8",
    env: { ...envBase, GIOCHI_SYSTEM_KEEP_WORK: "1" },
    timeout: 30000,
  });
  assert.equal(r1.status, 2, `esperava recusa (2) com KEEP_WORK, veio ${r1.status}: ${r1.stdout}${r1.stderr}`);
  assert.match(r1.stderr, /GIOCHI_WITH_MESA_ALPHA=1 troca o Mesa 24\.0\.9 pelo 26\.3\.3/);
  assert.match(r1.stderr, /GIOCHI_SYSTEM_KEEP_WORK=1/);

  const r2 = spawnSync("bash", [script, "qemu-aarch64"], {
    encoding: "utf8",
    env: { ...envBase, GIOCHI_SYSTEM_KEEP_WORK: "0" },
    timeout: 30000,
  });
  assert.equal(r2.status, 2, `esperava recusa (2) no aparelho sem Mesa, veio ${r2.status}: ${r2.stdout}${r2.stderr}`);
  assert.match(r2.stderr, /GIOCHI_WITH_MESA_ALPHA=1 exige um aparelho com Mesa/);
});

test("o workflow ESTÁVEL não tem como gerar um build ALFA — o alfa mora em workflow próprio", () => {
  // O `discover` do GIOCHI-OS pega o último run bem-sucedido de
  // `build-linux-arm64.yml` em `main` e NÃO filtra por evento. Medido em
  // 27/12/2026: o dispatch alfa (run 52069961535) era exatamente a resposta
  // dessa consulta — ou seja, o driver de teste virava a imagem PADRÃO do
  // Giochi os. A correção foi separar o alfa em `build-linux-arm64-alfa.yml`,
  // que chama este workflow; e o `mesa_alpha` deixou de ser input do
  // `workflow_dispatch` para que nenhum run direto deste workflow seja alfa.
  const wf = ler(".github", "workflows", "build-linux-arm64.yml");

  // O bloco `workflow_dispatch:` termina no `workflow_call:` (que vem depois).
  const iDisp = wf.indexOf("  workflow_dispatch:");
  const iCall = wf.indexOf("  workflow_call:");
  assert.ok(iDisp > 0, "o workflow_dispatch sumiu");
  assert.ok(iCall > iDisp, "falta o `workflow_call:` (é o que permite o workflow do alfa chamar este)");
  const semComentarios = (t) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const dispatch = semComentarios(wf.slice(iDisp, iCall));
  assert.doesNotMatch(dispatch, /mesa_alpha/,
    "mesa_alpha como input do dispatch deixaria um dispatch manual virar o run mais recente " +
    "deste workflow — e o Giochi os o pegaria como padrão");

  const call = wf.slice(iCall, wf.indexOf("permissions:", iCall));
  const iAlpha = call.indexOf("mesa_alpha:");
  assert.ok(iAlpha > 0, "falta o input mesa_alpha no workflow_call");
  const inputAlpha = call.slice(iAlpha);
  assert.match(inputAlpha, /default: "false"/, "o padrão do workflow_call tem de ser o Mesa estável");
  assert.match(inputAlpha, /type: string/,
    "string e não boolean: o `inputs.*` chega como texto e é comparado com 'true' (§12.5)");

  const iEnv = wf.indexOf("GIOCHI_WITH_MESA_ALPHA:");
  assert.ok(iEnv > 0, "o job de build não exporta GIOCHI_WITH_MESA_ALPHA");
  const envLinha = wf.slice(iEnv, wf.indexOf("\n", iEnv));
  assert.match(envLinha, /inputs\.mesa_alpha == 'true'/,
    "o env tem de seguir o input (push comum = estável) — `github.event.inputs` não existe em workflow_call");
  assert.match(envLinha, /matrix\.device != 'qemu-aarch64'/,
    "o qemu-aarch64 não tem Mesa: a flag nele mataria o job com exit 2");

  // E o alfa: workflow separado, só por dispatch, chamando o MESMO workflow.
  const alfa = ler(".github", "workflows", "build-linux-arm64-alfa.yml");
  assert.match(alfa, /^name: Build Giochi System ARM64 \(ALFA\)$/m,
    "o workflow do alfa precisa de nome próprio — é o que separa as duas páginas no Actions");
  assert.match(alfa, /uses: \.\/\.github\/workflows\/build-linux-arm64\.yml/,
    "o alfa tem de CHAMAR o workflow do estável, e não copiar as 400 linhas (§12.49)");
  assert.match(alfa, /mesa_alpha: "true"/, "é esta linha que faz o workflow chamado ser o ALFA");
  const iOn = alfa.indexOf("\non:");
  const iJobs = alfa.indexOf("\njobs:");
  const gatilhos = alfa.slice(iOn, iJobs);
  assert.match(gatilhos, /workflow_dispatch:/, "o alfa é dispatch explícito");
  assert.doesNotMatch(gatilhos, /\bpush:/,
    "o alfa NÃO pode disparar em push — todo push em main é o estável");
});

test("o build-info.txt do artefato diz a pilha gráfica: mesa=, mesa_alpha=, panvk=", () => {
  // O Giochi os monta e publica a partir do artefato deste repositório:
  // `mesa_alpha` é 0 ou 1, `mesa` é a versão, `panvk` é 0 ou 1. Tem de estar
  // no build-info que vai DENTRO da imagem (`GIOCHI_BUILD_INFO_LINHAS`) e no
  // `out/<device>/build-info.txt` — o Giochi os lê o do artefato.
  // A versão sai da receita (não de literal): no estável é a do Buildroot
  // (package/mesa3d/mesa3d.mk), no alfa é o `override` do overrides.mk.
  const build = ler("scripts", "build-device.sh");
  for (const [campo, re] of [
    ["mesa", /^  "mesa=\$MESA_VERSION" \\$/m],
    ["mesa_alpha", /^  "mesa_alpha=\$WITH_MESA_ALPHA" \\$/m],
    ["panvk", /^  "panvk=\$PANVK"\)"$/m],
  ]) {
    assert.match(build, re, `GIOCHI_BUILD_INFO_LINHAS (o build-info da IMAGEM) não tem ${campo}=`);
  }
  assert.match(build, /sed -n 's\/\^override MESA3D_VERSION/,
    "a versão do alfa tem de sair do override (config/package-overrides.mk), não de um literal");
  assert.match(build, /package\/mesa3d\/mesa3d\.mk/,
    "a versão do estável tem de sair da receita do Buildroot, não de um literal");
  // E no arquivo de `out/` (o que o Giochi os lê).
  const iOut = build.indexOf('>"$OUT_DIR/build-info.txt"');
  assert.ok(iOut > 0, "não achei a escrita do out/<device>/build-info.txt");
  const blocoOut = build.slice(iOut - 1800, iOut);
  for (const campo of ["mesa=", "mesa_alpha=", "panvk="]) {
    assert.ok(blocoOut.includes(`echo "${campo}`),
      `out/<device>/build-info.txt não grava ${campo} — o Giochi os só tem os artefatos`);
  }
});

test("o wayland 1.25.0 do alfa tem hash no BR2_GLOBAL_PATCH_DIR e é >= 1.25", () => {
  // O wayland-protocols 1.49 usa `frozen="true"` no color-management-v1.xml e
  // o wayland-scanner 1.23.1 (Buildroot 2025.02) morre em "XML failed
  // validation against built-in DTD" — o DTD ganhou o atributo na 1.25.0
  // (conferido nos tarballs: 1.23.1 e 1.24.0 não têm a linha). Medido no CI
  // de 27/12/2026, run 52049240029, powkiddy-x55.
  const ovr = blocoAlfa(ler("config", "package-overrides.mk"), "package-overrides.mk");
  const m = ovr.dentro.match(/^override WAYLAND_VERSION\s*=\s*(\d+)\.(\d+)\.(\d+)/m);
  assert.ok(m, "falta `override WAYLAND_VERSION = 1.25.0` (dentro do ifeq do alfa)");
  const [maj, min] = [Number(m[1]), Number(m[2])];
  assert.ok(
    maj > 1 || (maj === 1 && min >= 25),
    `WAYLAND_VERSION=${m[1]}.${m[2]}.${m[3]} < 1.25 — o DTD do wayland-scanner não valida o color-management-v1.xml do wp 1.49`,
  );

  const hashPath = new URL("../buildroot-external/patches/wayland/wayland.hash", import.meta.url);
  assert.ok(existsSync(hashPath), "falta buildroot-external/patches/wayland/wayland.hash");
  const hash = readFileSync(hashPath, "utf8");
  assert.match(
    hash,
    new RegExp(`^sha256\\s+[0-9a-f]{64}\\s+wayland-${m[1]}\\.${m[2]}\\.${m[3]}\\.tar\\.xz$`, "m"),
    `o hash não tem a linha sha256 de wayland-${m[1]}.${m[2]}.${m[3]}.tar.xz`,
  );
  assert.match(hash, /^sha256\s+[0-9a-f]{64}\s+COPYING$/m, "o hash do COPYING do wayland é conferido pelo check-hash");
});

test("os aparelhos Bifrost v7 têm o fragmento do PanVK; o R35S não", () => {
  for (const device of ["powkiddy x55", "powkiddy x35h"]) {
    assert.ok(
      existsSync(path.join(RAIZ, "device", device, "mesa-alpha.fragment")),
      `${device}: falta device/${device}/mesa-alpha.fragment (PanVK na Bifrost v7)`,
    );
  }
  assert.ok(
    !existsSync(path.join(RAIZ, "device", "r35s", "mesa-alpha.fragment")),
    "r35s é Bifrost v6: o patch 0003 não destrava o PanVK lá",
  );
  for (const device of ["powkiddy x55", "powkiddy x35h", "r35s"]) {
    const def = ler("device", device, "defconfig");
    assert.doesNotMatch(
      def,
      /^BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y$/m,
      `${device}: o símbolo alfa não pode estar no defconfig (o alfa é fragmento, GIOCHI_WITH_MESA_ALPHA=1)`,
    );
  }
});

test("a documentação declara o alfa como opt-in", () => {
  for (const doc of ["docs/gpu-drivers.md", "docs/avaliacao-panvk.md"]) {
    const texto = ler(doc);
    assert.match(texto, /GIOCHI_WITH_MESA_ALPHA/, `${doc} não diz como ligar o Mesa ALFA`);
    assert.match(texto, /Mesa 24\.0\.9/, `${doc} não diz que o padrão é o Mesa 24.0.9 estável`);
  }
});
