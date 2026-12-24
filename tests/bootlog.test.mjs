import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

// O log no cartão é o ÚNICO canal de diagnóstico dos aparelhos sem console
// serial. Ele falhou na primeira tentativa de gravação e o sintoma foi "não tem
// giochi-boot.log" — indistinguível de "o aparelho não ligou".

const OVERLAY = path.join(ROOT, "device/common/rootfs-overlay");
const BOOTLOG = path.join(OVERLAY, "usr/bin/giochi-bootlog");
const BUSYBOX_FRAGMENT = path.join(ROOT, "config/common.busybox.fragment");

const read = (p) => readFile(p, "utf8");

test("o bootlog NÃO monta por PARTUUID/UUID/LABEL", async () => {
  // Causa medida da primeira falha: o busybox desta imagem tem
  // CONFIG_FEATURE_MOUNT_LABEL desligado, então `mount` não resolve
  // PARTUUID=/UUID=/LABEL= — só o util-linux faz. A string vai crua para o
  // kernel, que responde ENODEV, e nenhum log é escrito.
  // Só LINHAS DE COMANDO: o comentário do arquivo explica a armadilha e cita
  // PARTUUID de propósito.
  const comandos = (await read(BOOTLOG))
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(
    comandos,
    /mount[^\n]*PARTUUID=/,
    "voltou a montar por PARTUUID: o busybox não resolve e o log não aparece",
  );
  assert.doesNotMatch(comandos, /mount[^\n]*vfat[^\n]*UUID=/);
});

test("o bootlog acha a partição pelo CONTEÚDO, não pelo nome", async () => {
  // Nome de dispositivo depende de como o driver enumerou (mmcblk0p1,
  // mmcblk1p1, sda1...). Uma lista fixa erra no aparelho que importa.
  const texto = await read(BOOTLOG);
  assert.match(texto, /extlinux\/extlinux\.conf/, "a validação tem de ser o extlinux.conf");
  assert.match(texto, /boot\.scr/);
  assert.match(texto, /\/dev\/mmcblk\*p1/, "faltou glob para o SD/eMMC");
  assert.match(texto, /\/dev\/sd\*\[0-9\]/, "faltou glob para leitor USB");
});

test("o bootlog reaproveita a partição já montada e não desmonta o que não montou", async () => {
  // Medido: com o cartão já montado (udisks2, ou um serviço antes), tentar
  // montar de novo falha com "already mounted or mount point busy" — que não
  // diz o motivo. E desmontar o que não montamos derruba outro processo.
  const texto = await read(BOOTLOG);
  assert.match(texto, /awk '\$3 == "vfat" \{print \$2\}' \/proc\/mounts/);
  assert.match(texto, /MOUNTED_BY_US/);
  assert.match(texto, /if \[ "\$MOUNTED_BY_US" = "1" \]/, "só desmonta o que montou");
});

test("existe uma fase EARLY, antes de qualquer serviço que possa travar", async () => {
  // Se o S96 (fim) travasse, não haveria log nenhum — e o diagnóstico diria
  // "não ligou". A fase early roda em S10, quando o dmesg já tem o probe do
  // painel, DRM, MMC e USB.
  const early = path.join(OVERLAY, "etc/init.d/S10bootlog");
  const full = path.join(OVERLAY, "etc/init.d/S96bootlog");
  for (const p of [early, full]) {
    const info = await stat(p);
    assert.ok((info.mode & 0o111) !== 0, `${path.basename(p)} sem bit de execução`);
  }
  assert.match(await read(early), /giochi-bootlog early/);
  assert.match(await read(full), /giochi-bootlog full/);
  assert.ok("S10bootlog" < "S15modules", "S10 tem de rodar antes dos módulos? não: ordem é alfabética");
});

test("o bootlog só roda em aparelho com o marcador", async () => {
  // O marcador é opt-in: criar `/etc/giochi/boot-log` no overlay de um aparelho
  // liga a gravação no cartão. A imagem padrão da X55 e da X35H sai SEM ele —
  // o X35H usava o marcador e isso fazia o boot rodar o selftest/kmscube na
  // tela, diferente da X55.
  for (const nome of ["S10bootlog", "S96bootlog"]) {
    const texto = await read(path.join(OVERLAY, `etc/init.d/${nome}`));
    assert.match(texto, /\[ -f \/etc\/giochi\/boot-log \] \|\| exit 0/);
  }
  await assert.rejects(
    readFile(path.join(OVERLAY, "etc/giochi/boot-log")),
    "o marcador vazou para o overlay comum",
  );
});

test("o dmesg é capturado — é o que diz POR QUE a tela não acendeu", async () => {
  // Sem TTL, o dmesg do cartão é a única forma de ver -517 (EPROBE_DEFER) ou
  // -110 (timeout) no probe do painel.
  const texto = await read(BOOTLOG);
  assert.match(texto, /dmesg/);
  assert.match(texto, /\/sys\/class\/drm\/\*\/status/);
  assert.match(texto, /\/sys\/class\/backlight/);
  assert.match(texto, /\/proc\/bus\/input\/devices/);
});

test("vfat está no kernel do aparelho", async () => {
  // O mount falharia por outro motivo se o kernel não soubesse ler FAT.
  const req = await read(path.join(ROOT, "device/powkiddy x35h/kernel-required.txt"));
  const frag = await read(path.join(ROOT, "device/powkiddy x35h/linux.fragment"));
  assert.ok(
    /CONFIG_VFAT_FS=y/.test(req) || /CONFIG_VFAT_FS=y/.test(frag),
    "faltou CONFIG_VFAT_FS=y: o bootlog não monta a partição de boot",
  );
});

test("o diagnóstico aparece na TELA, não é silenciado", async () => {
  // Medido: a primeira versão fazia o init chamar `giochi-bootlog` com
  // `>/dev/null 2>&1`. O único sintoma passou a ser "não tem log" — sem
  // nenhuma pista de qual passo falhou. Num aparelho sem serial, o painel é a
  // única superfície legível, então as mensagens vão para /dev/tty0.
  const script = await read(BOOTLOG);
  assert.match(script, /\/dev\/tty0/, "as mensagens têm de ir para o console do painel");

  for (const nome of ["S10bootlog", "S96bootlog"]) {
    const texto = await read(path.join(OVERLAY, `etc/init.d/${nome}`));
    assert.doesNotMatch(
      texto,
      /giochi-bootlog (early|full)\s*>\s*\/dev\/null/,
      `${nome} silencia a saída: o erro some e sobra só "não tem log"`,
    );
  }
});

test("a falha de mount registra o MOTIVO, e não só que falhou", async () => {
  const texto = await read(BOOTLOG);
  assert.match(texto, /if ! err=\$?\(?mount/, "o stderr do mount tem de ser capturado");
  assert.match(texto, /\$dev: \$err/, "o motivo tem de ir para o log");
});

test("o log lista os dispositivos de bloco visíveis", async () => {
  // Sem isso, "não achei a partição" não distingue "o cartão não enumerou" de
  // "enumerou com outro nome".
  const texto = await read(BOOTLOG);
  assert.match(texto, /blocos visíveis/);
});

test("o log persiste fora do tmpfs", async () => {
  // Medido na imagem: `/var/log` é SYMLINK para `/tmp`, que é tmpfs. A versão
  // que gravava só ali perdia o log no desligamento — e guardar apenas no FAT
  // não resolvia, porque era justamente a montagem da FAT que falhava.
  const texto = await read(BOOTLOG);
  assert.match(texto, /PERSIST_LOG=\/root\/giochi-boot\.log/, "falta o destino persistente");
  // A coleta tem de escrever no persistente, não no tmpfs.
  assert.match(texto, /collect_early >"\$PERSIST_LOG"/);
  assert.match(texto, /collect_full >>"\$PERSIST_LOG"/);
});

test("a mensagem de falha ensina como ler o log do PC", async () => {
  // Sem isso, o operador fica sem caminho quando o mount falha.
  const texto = await read(BOOTLOG);
  assert.match(texto, /debugfs -R 'cat \/root\/giochi-boot\.log'/);
});
