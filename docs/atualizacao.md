# Atualização pelo aparelho (OTA)

Desde 27/12/2026 o aparelho baixa e instala a próxima imagem do sistema
sozinho, **com uma regra**: o sistema verifica e baixa automaticamente, mas
**só grava no cartão e reinicia com confirmação** (`giochi-update --instalar`
ou o launcher). A partição de dados (`/user`) e a tabela de partições são
preservadas; a imagem nova entra por cima de p1+p2.

> Leia os limites no §5 antes de confiar: não há A/B, rollback nem assinatura
> criptográfica do manifesto. Queda de energia durante a gravação exige
> regravar o cartão pelo PC.

## 1. O que existe na imagem

| Peça | Caminho | Papel |
| --- | --- | --- |
| `giochi-update` | `/usr/bin/giochi-update` | consulta o canal, baixa e confere, grava e reinicia |
| `S55update` | `/etc/init.d/S55update` | no boot, agenda `giochi-update --auto` em segundo plano (20 s depois, após o relógio e a rede) |
| gancho do `giochi-net` | `/usr/bin/giochi-net` | depois de provar a internet (`--wifi`/`--usb`), dispara `--auto` em segundo plano |
| estado | `/user/.giochi/update/estado` | canal, última consulta, versão instalada, imagem baixada (sobrevive à atualização porque mora na p3) |
| canal do usuário | `/user/.giochi/update/canal` | escolhido por `--canal` |
| log do automático | `/user/.giochi/update/auto.log` | saída curta do último `--auto` |

O `--auto` é `--check` + `--baixar` e **não instala nem reinicia**.

## 2. Os dois canais

O canal padrão é **`giochi-os`**; o canal `giochi-system` é a alternativa
configurável. Precedência: `--canal` (que também persiste em
`/user/.giochi/update/canal`) → variável `GIOCHI_UPDATE_CANAL` →
`/etc/giochi/atualizacao.canal` → `giochi-os`.

| Canal | O que ele lê | Como compara | Integridade |
| --- | --- | --- | --- |
| `giochi-os` (padrão) | `https://github.com/xtrempkch-droid/GIOCHI-OS/releases/latest/download/<aparelho>-release.json` e depois `<system.image>` na mesma release | `system.version` (ex.: `0.1.6`) com a versão instalada — `/etc/giochi/os-version` (que o GIOCHI-OS deve gravar na imagem, pedido `GIOCHI-OS#8`) e, na falta dele, `/user/.giochi/update/estado` | `system.imageSha256` = sha256 do `.img.xz` **comprimido** |
| `giochi-system` | `https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/releases/download/imagens/giochi-system-<aparelho>-build-info.txt`, `-sd.img.sha256` e `-sd.img.gz` | campo `commit=` do `build-info.txt` remoto com o do `/etc/giochi/build-info.txt` instalado | `-sd.img.sha256` = sha256 do `.img` **descomprimido** |

Detalhes que importam:

- **`giochi-system` é sempre o canal estável** (`imagens`). O ALFA mora em
  `imagens-alfa`, que não é um canal do atualizador de propósito: o padrão não
  pode puxar a pilha em teste sozinho.
- A URL `releases/latest/download/...` não usa a API do GitHub — não há limite
  de taxa nem precisa de token.
- Versão compara por componente numérico: `0.1.10` é maior que `0.1.9`.
- Se a versão instalada for **desconhecida** (imagem recém-gravada antes de o
  GIOCHI-OS gravar `/etc/giochi/os-version`, e sem estado), a atualização é
  **oferecida** com `instalada: "desconhecida"` — o usuário confirma. Depois
  de uma instalação pelo aparelho, o estado guarda a versão; só regravar a
  imagem perde o registro.
- `--check` **só consulta** (não baixa). Quem baixa sozinho é o `--auto`
  (boot ou gancho do `giochi-net`), ou `giochi-update --baixar` à mão.

## 3. Comandos

```sh
giochi-update                 # estado (sem rede) — o mesmo que --status
giochi-update --check         # consulta o canal; diz se há versão nova
giochi-update --check --json  # o mesmo, em uma linha JSON (para o launcher)
giochi-update --baixar        # baixa e confere a imagem do último --check
giochi-update --instalar      # confirmação: grava a imagem e reinicia
giochi-update --auto          # --check + --baixar, silencioso (boot/rede)
giochi-update --canal giochi-os|giochi-system   # escolhe e persiste o canal
giochi-update --limpar        # apaga a imagem baixada e o pendente
```

Códigos de saída:

| Comando | `0` | `1` | `2` |
| --- | --- | --- | --- |
| `--check` | consultou (havendo ou não atualização) | sem internet, relógio antes do piso, ou resposta inválida do canal | — |
| `--baixar` | baixou e o sha256 confere | erro de rede, espaço, sha256 | — |
| `--instalar` | gravou e está reiniciando | erro (mensagem no `stderr`) | — |
| `--auto` | sempre (roda no boot; falhas vão para `auto.log`) | — | — |
| `--status` | sempre | — | — |
| opção inválida | — | — | `2` |

Exemplos de saída JSON de `--check --json`:

```json
{"ok":true,"canal":"giochi-os","instalada":"0.1.6","disponivel":true,"versao":"0.1.7","commit":"","tamanho_bytes":72277372,"baixado":true,"arquivo":"/user/.giochi/update/giochi-powkiddy-x55-0.1.7.img.xz"}
{"ok":false,"erro":"sem-internet","disponivel":false}
{"ok":false,"erro":"relogio","disponivel":false}
```

`--status --json` devolve os mesmos campos sem `commit`/`tamanho_bytes` e sem
tocar na rede:

```json
{"ok":true,"canal":"giochi-os","instalada":"0.1.6","disponivel":true,"versao":"0.1.7","baixado":true,"arquivo":"/user/.giochi/update/giochi-powkiddy-x55-0.1.7.img.xz","ultima_verificacao":"2026-12-27T19:58:32Z"}
```

### Quando a internet aparece (e o relógio)

O `--check` precisa de HTTPS, e HTTPS falha com `CERTIFICATE_VERIFY_FAILED`
quando o relógio está antes do certificado (§12.80 do AGENTS). Antes de
consultar, o `giochi-update` confere o ano contra o piso do
`/etc/giochi/build-info.txt` e, se estiver atrasado, chama o
`/etc/init.d/S50hwclock start` (NTP é UDP, funciona com a hora errada). Se o
ano continuar abaixo do piso, o erro nomeia a camada: `erro: "relogio"` no
JSON, e a mensagem em texto diz que não é problema de CA.

A rede **não** é criada por conta própria: o `giochi-net --wifi`/`--usb` é
quem prova a internet — e quando isso acontece, ele dispara o `--auto`.

### Espaço em `/user`

Na hora de baixar, o `giochi-update` mede o espaço livre em `/user`
(`df -k`). Precisa do tamanho anunciado + 32 MiB de folga (300 MiB quando o
canal não informa o tamanho). Sem espaço, recusa antes de baixar.

## 4. Como a gravação funciona — sem apagar `/user`

O cartão tem três partições (ver `scripts/make-sd-image.sh`):

```text
setor 64 (32 KiB)   bootloader: idbloader (setor 64) + U-Boot (setor 16384 = 8 MiB)
 64 MiB   p1 FAT32  256 MiB   GIOCHI_BOOT   Image, dtbs/, extlinux.conf, boot.scr
320 MiB   p2 ext4  1024 MiB   GIOCHI        rootfs — montado em /
1344 MiB  p3 exFAT  o resto   GIOCHI_USER   dados — montado em /user
```

A imagem da release (`.img.xz` do GIOCHI-OS ou `.img.gz` do GIOCHI-SYSTEM) tem
as mesmas p1/p2 nos mesmos offsets. A gravação copia **um trecho contínuo**:

```text
imagem [32 KiB, 1344 MiB)  ->  cartão [32 KiB, 1344 MiB)
```

Com o `dd` do busybox (verificado em `tests/update.test.mjs`), isso é uma
passada só:

```sh
xzcat imagem.img.xz | dd of=/dev/mmcblk1 bs=32768 skip=1 seek=1 count=43007 \
                              iflag=fullblock conv=notrunc
```

(`43007 = (1344 MiB − 32 KiB) ÷ 32 KiB` no layout padrão; o script **deriva**
os números do MBR do cartão.)

O que fica de fora, e por quê:

| Região | Por que não é escrita |
| --- | --- |
| primeiros 32 KiB (MBR + tabela de partições) | preserva o `DISK_ID`, o `PARTUUID=47494f43-02` da cmdline e a p3 no tamanho em que ela está no cartão (crescido no primeiro boot) |
| p3 (`GIOCHI_USER`, `/user`) | dados do usuário — nunca é tocada (e a imagem nem sequer é lida depois de 1344 MiB) |

Antes de escrever, o script ancora o que tem de ser verdade:

1. confere o **sha256** do arquivo baixado de novo (comprimido no canal
   `giochi-os`; descomprimido no canal `giochi-system`);
2. lê o **MBR do cartão** (valida a assinatura 0x55AA, p1 ≥ setor 64, p2 logo
   após p1, p3 logo após p2, offsets múltiplos de 64 setores = 32 KiB);
3. descomprime os primeiros 512 bytes da **imagem** e exige que o MBR dela
   tenha o mesmo `DISK_ID`, o mesmo p1/p2/p3 inicial e os mesmos tamanhos de
   p1/p2. Se divergir (por exemplo, uma imagem futura com p2 maior), **recusa**
   e manda regravar pelo PC — porque copiar sobre layout diferente destruiria
   a p3;
4. `sync`; desmonta `/boot` se estiver montado; remonta `/` somente-leitura
   (`mount -o remount,ro /`). Se qualquer um falhar, nada foi gravado.

Depois do `dd` + `sync`: grava o estado na p3 (`versao_instalada` no canal do
OS, `instalado_em`), apaga a imagem baixada para liberar espaço e reinicia.

### O reinício, e o que o X55 mostrou (ver §4-A)

`reboot -f` (busybox: `reboot(RB_AUTOBOOT)`) não roda os scripts de `stop` do
rootfs que acabou de ser substituído e, quando funciona, **não volta**. No
primeiro uso real, porém, ele não reiniciou o aparelho (§4-A). Por isso, antes
de chamá-lo, o script arma uma **reserva**: um processo em segundo plano espera
`GIOCHI_UPDATE_REBOOT_RESERVA` segundos (padrão 20) e escreve `b` em
`/proc/sysrq-trigger` — o sysrq `b` faz `emergency_restart` (sem
`device_shutdown`). Os handhelds têm `CONFIG_MAGIC_SYSRQ=y` e
`MAGIC_SYSRQ_DEFAULT_ENABLE=0x1` no kernel. Se o `reboot -f` ficar preso no
kernel, a reserva força o reset; se o `reboot` faltar ou falhar na hora, o
sysrq `b` é chamado direto.

Se a gravação falhar depois do `remount,ro` (erro no `dd` ou na descompressão),
o script **remonta `/` de volta em `rw`** antes de retornar: o sistema atual
continua rodando e não pode ficar em cima de uma raiz somente-leitura.

## 4-A. O primeiro `--instalar` no X55 (27/12/2026): a gravação foi, o reboot não

Primeira execução de verdade do `giochi-update --instalar` (X55 com imagem de
20/12, `commit=d78628b`; canal `giochi-os`, release 0.1.6; scripts copiados
para o aparelho a partir da árvore). O que foi medido, em ordem:

| Passo | Medida |
| --- | --- |
| `--check` / `--baixar` | OK: 0.1.6, 72 277 372 B, sha256 `e401243e…` conferido |
| 1ª tentativa de `--instalar` | parou em `não consegui remontar / em somente leitura — nada foi gravado`: o launcher segura `/.cache/mesa_shader_cache/index` com mmap `rw-s` (o Mesa usa `$HOME/.cache`, e o init do busybox entrega `HOME=/`) |
| correção | `liberar_raiz`: varre `/proc/*/fd` e `/proc/*/maps`, acha quem segura a raiz, marca `dev-free-console` (o `giochi-init` não reergue o launcher), manda SIGTERM, confere o `remount,ro` |
| 2ª tentativa | rodou ~41 s e o SSH fechou normalmente — mas **o USB nunca re-enumerou** (`usb 2-1` continua o device número 52, conectado às 18:34:41 UTC; nenhum `USB disconnect` no syslog do host desde então) ⇒ o aparelho **não reiniciou** |
| depois | porta 22 responde `Not allowed at this time` — a mensagem do `sshd` (OpenSSH 9.9p2, `sshd.c:568`, `drop_connection`) para `MaxStartups` ou penalidade — e persiste por mais de 15 min |

Leitura do sintoma, com o fonte do OpenSSH 9.9 e do kernel:

- a configuração tem `MaxStartups 3` (de todos os aparelhos desta árvore):
  com 3 filhos de pré-autenticação presos, toda conexão nova recebe
  `Not allowed at this time`;
- o `sshd` 9.9 tem `PerSourcePenalties` ligado por padrão (`authfail 5 s`,
  `noauth 1 s`, `min 15 s`), mas a penalidade expira: 15 min depois, sem falha
  de autenticação, a mensagem só se sustenta com os 3 slots ocupados;
- o `sshd` de 9.9 executa `/usr/sbin/sshd-session` para cada conexão: se o
  disco está fora, o filho fica preso no `exec` e a conexão nunca chega ao
  banner;
- o aparelho continuou respondendo ping e o `sshd` (em memória) — o que sugere
  o kernel parado a meio do `device_shutdown` do reboot, com o disco já
  desligado;
- a chave SSH do host morava em `/root/.ssh/authorized_keys`, no p2: com a
  imagem nova gravada no disco, o acesso passa a exigir a senha
  (`giochi-dev`, ou o `ROOT_PASSWORD` do build).

**O que é hipótese e o que é medido:** medido é o encadeamento acima (USB não
re-enumerou ⇒ não reiniciou; `sshd` recusa com `MaxStartups`/penalidade; o
fonte do `sshd` 9.9 mostra as duas causas possíveis). A *causa* do kernel não
terminar o reboot (qual `device_shutdown` travou) não foi medida — o aparelho
ficou parado até alguém desligar e ligar.

O que mudou no script por causa disto: a reserva do sysrq `b` antes do
`reboot -f`, o retorno de `/` para `rw` quando a gravação falha, e os três
testes novos (§8) que prendem os dois caminhos.

**O que não havia para medir:** o `instalar.log` que esta nota citava não
existe — o `giochi-update` não escreve log em arquivo; a saída do `--instalar`
é o stdout/stderr de quem o chamou (aqui, o SSH).

### O que cada versão do OS trazia (lido nas imagens, `debugfs`)

| Release | Sistema (`build-info.txt`) | `giochi-update` | `/etc/giochi/os-version` |
| --- | --- | --- | --- |
| 0.1.6 (`e401243e…`) | `3c600968` | **não tem** | não tem |
| 0.1.7 (`8fde6f69…`) | `0b5c77e` | tem, **sem** `liberar_raiz`/reserva de reboot (o de antes do §4-A) | `0.1.7` |
| 0.1.7 republicada (`e6eeb035…`) | `9a78acd` | **com** `liberar_raiz`, reserva de reboot e `reboot_agora` | `0.1.7` |

A 0.1.7 foi republicada poucas horas depois (com uma imagem do run
`52179098384`, `9a78acd`): é a versão que estava no aparelho na rodada de
28/12 abaixo. O `--instalar` grava p1+p2 do cartão com a imagem do release —
**os scripts do rootfs passam a ser os da imagem**; script copiado à mão em
`/usr/bin` some no reboot seguinte.

## 4-B. O `--instalar` de ponta a ponta no X55 (28/12/2026)

Depois de o aparelho voltar com a 0.1.7 republicada (sistema `9a78acd`), duas
rodadas completas, com a internet do PC por proxy (`10.55.0.1:3128`) e a
release simulada num HTTP do PC (`10.55.0.1:8099`: mesma imagem, só a versão
do `release.json` mudada — `giochi-powkiddy-x55-0.1.8.img.xz` e `…-0.1.9.img.xz`).

| Passo | Medido |
| --- | --- |
| `--check` (canal `giochi-os`, release real) | `ok:true`, `instalada: 0.1.7`, `disponivel:false` |
| rodada 1: release 0.1.8 simulada | `--check` → `disponivel:true`; `--baixar` → 72 286 204 B em ~5 s (USB), sha256 confere; `--instalar` → `raiz ocupada por: 788 /root/.cache/mesa_shader_cache/index`, `encerrando para gravar`, `imagem gravada em /dev/mmcblk1 — reiniciando para o sistema novo` |
| o reboot, medido no PC | USB desconectou às 21:34:47 (local) e re-enumerou **11 s depois** (devnum 54); rede e porta 22 em 21:35:25; SSH em 21:35:26; `uptime` 33 s |
| depois do boot | estado: `versao_instalada=0.1.8`, `instalado_em=…`; imagem baixada apagada; marcador `/user/games/.teste-ota.txt` intacto (md5 `d324a65b…`); `giochi-selftest` PASS 49 · WARN 3 · FAIL 0 · SKIP 2 |
| **defeito medido** | o relógio voltou a **2017**: `reboot -f` não passa pelo `rcK`, então o `S50hwclock stop` (que grava `/user/.giochi/relogio` e o RTC) não rodou — `relogio: confiavel=nao fonte=rtc ano=2017 piso=2026` |
| correção | `aplicar_imagem` chama `S50hwclock stop` depois do `dd`/`sync`, antes do reboot (o próprio `stop` só grava relógio plausível) |
| rodada 2 (com a correção; release 0.1.9 simulada) | `--check`/`--baixar` OK; `--instalar` → reboot em 11 s; `date -u` = **2026-12-28 00:51 UTC**, `/user/.giochi/relogio` = `2026-12-28 00:50:30`, RTC = 2026, `relogio: confiavel=sim fonte=rtc ano=2026 piso=2026`; estado `versao_instalada=0.1.9`; marcador intacto; `giochi-selftest` PASS 50 · WARN 2 · FAIL 0 · SKIP 2 |

Dois defeitos de sonda que a mesma noite mostrou, e as correções:

- **`api.github.com/zen` devolveu 403** (`x-ratelimit-remaining: 0`: 60 req/h
  por IP) com a internet funcionando — o `--check` respondia
  `erro: sem-internet` e o `giochi-net` diria "NÃO ALCANÇA". Trocado por
  `https://github.com/robots.txt` (200 na mesma medição) nos dois scripts;
- **o selftest lia `instalada=`** (a última consulta) em vez de
  `versao_instalada=` (o que o `--instalar` gravou): mostrava `instalada 0.1.7`
  num aparelho já em 0.1.8. Corrigido: `versao_instalada` primeiro, depois
  `instalada`, depois `/etc/giochi/os-version`.

**O que continua não medido:** o launcher chamando `--check --json` /
`--instalar` (`GIOCHI-APP#16`); baixar uma imagem do GIOCHI-OS pela internet
real (aqui foi do servidor do PC pelo cabo, e o `--check` contra o GitHub foi
por proxy); queda de energia no meio da gravação.

Por que assim: a imagem não tem initramfs (`CONFIG_INITRAMFS_SOURCE` vazio), o
U-Boot 2024.10 tem `ENV_IS_NOWHERE` (sem bootcount/alternância por ambiente) e
não existe A/B nem slot duplo no layout. Escrever p1+p2 de uma vez, com o
sistema em somente-leitura, é o caminho que não exige mudar partições (e,
portanto, não perde os dados de quem já usa o cartão).

## 5. Limites e riscos (o que ainda não existe)

- **Sem assinatura criptográfica.** A integridade é o `sha256` publicado no
  mesmo release, por HTTPS. Isso pega download truncado/corrompido; não protege
  contra o repositório de releases comprometido. O verificador Ed25519 da loja
  (`/opt/giochi/apps/bin/verificador-ed25519`) é outra chave e outra
  finalidade.
- **Sem A/B nem rollback.** A imagem velha é sobrescrita. Uma falha no meio da
  gravação (~1–2 min com a GPU/CPU do handheld) deixa o cartão para regravar
  pelo PC. Não desligue nem tire o cartão durante o `--instalar`.
- **Layout fixo.** Se uma imagem futura mudar o `DISK_ID`, o tamanho da p2 ou
  os offsets, o atualizador recusa (o MBR da imagem não casa com o do cartão) e
  pede regravação. O lugar disso mudar é o `make-sd-image.sh` — e o
  `giochi-update` junto.
- **Nada de downgrade.** Se a versão instalada for mais nova que a do canal,
  `--check` diz em dia.
- **A p3 sobrevive, mas não é redimensionada** por este caminho (o MBR é
  preservado; quem cresce a p3 é o `S20userdata` no boot).
- **Canal `giochi-system` compara `commit`**: qualquer push novo em `main`
  (build estável) já é "atualização". Para o usuário comum, o canal padrão
  (`giochi-os`) é o certo.
- **Estado na p3.** Se `/user` não estiver montado, o estado cai em
  `/run/giochi/update` e não sobrevive ao reboot; a versão instalada do OS
  passa a depender do `/etc/giochi/os-version` da imagem.

## 6. Contrato com o launcher (`GIOCHI-APP#16`)

O launcher chama o aplicador por caminho absoluto:

- `verificar()` → `/usr/bin/giochi-update --check --json` (ou `--status --json`
  para abrir rápido); `disponivel: true` ⇒ há atualização; `versao` e
  `tamanho_bytes` mapeiam para o `Atualizacao` do esqueleto
  `atualizacao.rs`.
- Confirmação do usuário → `aplicar()` → `/usr/bin/giochi-update --instalar`
  (só depois do overlay de aviso de reinício). O comando grava e reinicia; se
  `baixado: true`, funciona sem rede.
- O launcher **não** baixa nem instala sozinho: o download automático é do
  sistema (`S55update` / gancho do `giochi-net`).

O corpo completo do pedido está em
[`issues-para-outros-repos/APP-atualizacao-pelo-launcher.md`](issues-para-outros-repos/APP-atualizacao-pelo-launcher.md).

## 7. Pedido ao Giochi os (`GIOCHI-OS#8`)

Para a comparação de versão funcionar numa imagem recém-gravada, o GIOCHI-OS
precisa gravar a versão do OS no rootfs da imagem:

```text
/etc/giochi/os-version     (uma linha, ex.: 0.1.6)
```

O resto do `release.json` atual já basta (`system.version`, `system.image`,
`system.imageSha256` do `.img.xz` comprimido, `system.sizeBytes`), e o layout
do MBR tem de continuar o do `make-sd-image.sh`. Sem o arquivo, a imagem nova
aparece com `instalada: "desconhecida"` (oferece a própria versão como
atualização). O corpo do pedido está em
[`issues-para-outros-repos/OS-versao-na-imagem.md`](issues-para-outros-repos/OS-versao-na-imagem.md).

## 8. Testes e o que ainda não foi medido

`tests/update.test.mjs` (28 casos) executa o script de verdade com
`curl`/`mount`/`umount`/`sync`/`reboot`/`df` falsos no `PATH`, um disco
sintético de 256 KiB (MBR + p1 + p2 + p3) e imagens `.xz`/`.gz` pequenas:

- canal padrão, persistência do `--canal`, precedência de env e dos arquivos;
- `--check` do canal `giochi-os` (comparação numérica de versão, `version=`,
  versão instalada desconhecida, saída humana e JSON) e o erro sem-internet /
  relógio;
- download com sha256 do comprimido, reuso no `--check`, invalidação quando a
  release muda, sha errado descartado, falta de espaço;
- canal `giochi-system`: comparação de `commit`, hash do descomprimido,
  recusa de sha errado;
- **instalação** (`.xz` e `.gz`) com `dd` real: o disco resultante é comparado
  byte a byte — MBR e prefixo de 32 KiB intactos, região p1+p2 igual à imagem,
  p3 intacta, tamanho preservado; ordem `umount /boot` → `remount,ro` →
  `reboot -f`; estado atualizado e imagem apagada;
- recusas: layout de partições diferente, `/boot` que não desmonta, imagem
  corrompida depois do download, imagem sem MBR — o cartão fica intacto;
- raiz ocupada (`EBUSY`): encerra o dono de verdade (um processo com map
  `rw-s`), grava e explica; sem dono identificável ou com `EBUSY` teimoso,
  recusa sem gravar e retira o marcador `dev-free`;
- reinício: `reboot -f` que falha na hora usa o sysrq `b`; `reboot -f` preso
  (4 s) é interrompido pela reserva (1 s) e o sysrq `b` é escrito; falha no
  `dd` depois do `remount,ro` devolve `/` para `rw` e não reinicia;
- `--instalar` sem download (consulta e baixa; offline recusa), `--auto`
  (online baixa, sem internet sai 0), `--limpar`;
- `S55update` em segundo plano e ordem (depois de `S20userdata`/`S50hwclock`),
  gancho do `giochi-net`, `busybox ash` no check/baixar e o `dd` do busybox 1.37
  com `skip/seek/count iflag=fullblock conv=notrunc`;
- bloco de atualização no `giochi-selftest`.

**Medido no aparelho (28/12/2026):** o `--instalar` completo, duas vezes, com
reboot em 11 s, `/user` intacto e a versão do estado atualizada — §4-B. O
relógio voltou errado na primeira rodada; a correção (chamar o `S50hwclock
stop` antes do reboot) foi medida na segunda.

**Não medido ainda:**

- o launcher chamando `--check --json`/`--instalar` (depende de
  `GIOCHI-APP#16`);
- baixar a imagem do GIOCHI-OS pela internet real (as duas rodadas baixaram
  de um servidor HTTP do PC pelo cabo USB; o `--check` contra o GitHub foi
  por proxy);
- tempo de download por Wi-Fi e queda de energia no meio da gravação (é o
  risco documentado no §5, não há mitigação neste desenho).
