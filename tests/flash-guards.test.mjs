import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { ROOT } from "../scripts/lib/devices.mjs";

// GUARDAS DE DESTINO — a mesma pergunta nos dois scripts que gravam cartão.
//
// `flash-dd.sh` nasceu em 06/11/2026 com três guardas: dispositivo de bloco,
// removível, e "não é o disco de `/` nem de `/boot`". A terceira é a que importa
// quando o host roda num SSD USB ou num cartão: nesse caso "removível" é
// verdade para o disco do sistema, e gravar nele apaga o computador de quem
// está trabalhando.
//
// `flash-sd.sh` — o script com MAIS recursos (SHA256, --grow, --expect-gib) —
// não tinha essa guarda. O teste é sobre a CLASSE (§12.50): os dois scripts que
// gravam cartão precisam perguntar pela mesma coisa, e não só aquele onde a
// guarda foi escrita primeiro.

const DESTRUTIVOS = ["flash-sd.sh", "flash-dd.sh"];

function codigo(texto) {
  return texto
    .split("\n")
    .filter((linha) => !linha.trimStart().startsWith("#"))
    .join("\n");
}

for (const nome of DESTRUTIVOS) {
  test(`${nome}: recusa gravar no disco que sustenta o /`, async () => {
    const script = path.join(ROOT, "scripts", nome);
    const corpo = codigo(await readFile(script, "utf8"));
    assert.match(corpo, /findmnt -no SOURCE \//, "tem de perguntar onde está o /");
    assert.match(corpo, /findmnt -no SOURCE \/boot/, "e o /boot, que pode ser outro disco");
    assert.match(
      corpo,
      /lsblk -nlo PKNAME/,
      "o nome do disco pai sai de PKNAME — comparar /dev/sdb2 com /dev/sdb não acha nada",
    );
    assert.match(corpo, /Recusando/, "e tem de recusar, não avisar");
  });
}

test("a guarda do disco de sistema está ANTES do dd, nos dois scripts", async () => {
  for (const nome of DESTRUTIVOS) {
    const corpo = codigo(await readFile(path.join(ROOT, "scripts", nome), "utf8"));
    const guarda = corpo.indexOf("findmnt -no SOURCE /");
    // O `dd` deixou de ser `dd if=...` quando os scripts passaram a aceitar
    // `.img.gz` (17/11/2026): agora é `ler_imagem | dd of=...`. Procurar a forma
    // antiga daria `-1`, e `-1 > guarda` é falso — o teste passaria a reprovar
    // um script correto, que é o defeito espelhado do §12.34.
    const dd = corpo.search(/\| *dd of=|dd if=/);
    assert.ok(guarda > 0, `${nome}: a guarda sumiu`);
    assert.ok(dd > guarda, `${nome}: a guarda passou para depois da gravação`);
  }
});

test("flash-sd.sh confere o tamanho e o disco antes de apagar qualquer coisa", async () => {
  const corpo = codigo(await readFile(path.join(ROOT, "scripts", "flash-sd.sh"), "utf8"));
  const confirmacao = corpo.indexOf("TODO O CONTEÚDO DO CARTÃO SERÁ APAGADO");
  const guardaDisco = corpo.indexOf("findmnt -no SOURCE /");
  assert.ok(guardaDisco < confirmacao, "a checagem tem de vir antes do aviso de apagar");
});

test("flash-sd.sh confere que o PARTUUID do extlinux existe na tabela do cartão", async () => {
  // Medido em 06/12/2026, por acidente: cresci a p3 à mão com `sfdisk`
  // reescrevendo a tabela inteira e copiei o `label-id` de um dump ANTIGO
  // (`0x0f9052c6`). O cartão ficou com tabela válida, as três partições nos
  // lugares certos, o SHA256 conferido — e **não bootava**, porque o
  // `extlinux.conf` manda `root=PARTUUID=47494f43-02` e o MBR passou a
  // oferecer `0f9052c6-02`.
  //
  // O sintoma é o pior tipo: nada falha na gravação, e o kernel morre em
  // `VFS: Unable to mount root fs on unknown-block(0,0)` — que aponta para
  // rootfs corrompido, não para 4 bytes no offset 440.
  //
  // A verificação tem de ser de CONSEQUÊNCIA: lê o que o extlinux pede e o que
  // a tabela oferece, do próprio cartão, e compara.
  const fonte = await readFile(path.join(ROOT, "scripts", "flash-sd.sh"), "utf8");
  const corpo = codigo(fonte);

  assert.match(corpo, /verifica_partuuid\(\)/, "tem de existir a verificação");
  assert.match(corpo, /root=PARTUUID=/, "lê o que o extlinux pede");
  assert.match(corpo, /-j440 -N4/, "lê o label-id do MBR no offset 440");
  assert.match(
    corpo,
    /printf '\\\\x43\\\\x4f\\\\x49\\\\x47'/,
    "a mensagem tem de dar o comando de conserto (0x47494f43 = 'GIOI')",
  );
  // "não deu para medir" não pode virar "mediu errado" (§12.34): container sem
  // loop ou sem driver de vfat não pode reprovar uma gravação já provada.
  assert.match(
    corpo,
    /AVISO: não consegui ler o extlinux\.conf/,
    "sem conseguir ler, avisa — não reprova por isso",
  );
  assert.match(corpo, /0x47494f43/, "cita o id que o make-sd-image.sh fixa");

  // O udisks2 do desktop monta a p1 sozinho assim que o cartão aparece, e aí
  // `mount` falha com "already mounted" — a primeira versão da guarda pulava a
  // verificação nesse caso, que é o MAIS comum numa máquina com GNOME ligado.
  // É a armadilha do §12.28, e o teste prende a saída: ler o ponto que já
  // existe, e nunca desmontar o que não montamos.
  assert.match(corpo, /\/proc\/mounts/, "tem de consultar /proc/mounts antes de montar");
  assert.match(corpo, /_MONTAMOS=1/, "tem de registrar se fomos nós que montamos");
  assert.match(
    corpo,
    /\[ "\$_MONTAMOS" = "1" \][\s\S]{0,40}umount/,
    "só desmonta o que montou — o ponto do usuário pode estar aberto no Nautilus",
  );
});

test("o PARTUUID da cmdline sai do mesmo DISK_ID que a tabela", async () => {
  // A outra metade: no BUILD, o `make-sd-image.sh` tem de derivar o
  // `root=PARTUUID=` do mesmo valor que grava no MBR. Duas constantes iguais
  // escritas à mão divergem no primeiro dia em que alguém mexer numa delas.
  const fonte = await readFile(path.join(ROOT, "scripts", "make-sd-image.sh"), "utf8");
  const corpo = codigo(fonte);
  assert.match(corpo, /DISK_ID=0x[0-9a-fA-F]{8}/, "o id é uma constante única");
  assert.match(
    corpo,
    /PARTUUID_P2="\$\(printf '%08x-02' "\$DISK_ID"\)"/,
    "o PARTUUID da p2 tem de ser DERIVADO do DISK_ID, não um literal",
  );
  assert.doesNotMatch(
    corpo,
    /root=PARTUUID=(?!\$PARTUUID)/,
    "cmdline com PARTUUID literal: usar $PARTUUID_P2",
  );
});
