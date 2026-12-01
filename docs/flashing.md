# Gravação e boot

> **Atenção:** gravar uma imagem apaga o conteúdo do cartão/eMMC de destino. Confira o dispositivo de destino com `lsblk` antes de usar `dd`. Nunca aponte o comando para o disco do sistema.

## QEMU AArch64

O device `qemu-aarch64` gera `Image` e `rootfs.ext4`.

```bash
cd out/qemu-aarch64

qemu-system-aarch64 \
  -M virt \
  -cpu cortex-a53 \
  -smp 2 \
  -m 512 \
  -kernel Image \
  -drive file=rootfs.ext4,if=virtio,format=raw \
  -append "root=/dev/vda rw console=ttyAMA0" \
  -netdev user,id=net0 \
  -device virtio-net-device,netdev=net0 \
  -nographic
```

- Login: `root`.
- Senha padrão: `giochi-system` (ou o secret configurado).
- Saída do console: `Ctrl+A`, depois `X`.
- Para acessar a rede do host, adicione `hostfwd` ao `-netdev user`, por exemplo `hostfwd=tcp::2222-:22`, e conecte com `ssh -p 2222 root@127.0.0.1`.

## Powkiddy X55

Handheld RK3566. O aparelho **boota pelo cartão SD** — não há eMMC nele: a
única memória de massa é o cartão.

### Layout medido no hardware

O BootROM do RK3566 não lê tabela de partição: ele busca o firmware em setores
fixos. Verificado no aparelho pelo console serial:

| Offset | Conteúdo | Evidência |
| --- | --- | --- |
| setor 64 (32 KiB) | `idbloader.img` | assinatura `RKNS` lida com `md.b` |
| setor 16384 (8 MiB) | `u-boot.itb` | cabeçalho FIT `d0 0d fe ed` |
| 64 MiB | p1 FAT32 `GIOCHI_BOOT` | `Image`, `dtbs/`, `extlinux.conf`, `boot.scr` |
| 320 MiB | p2 ext4 `GIOCHI` | rootfs |

Um cartão só com `Image` e `rootfs.ext4` — o que o build entrega hoje — não
boota: falta o firmware nos setores fixos e a partição de boot.

### Partição de dados do usuário (IMPLEMENTADA em 26/11/2026)

A loja não pode morar no rootfs — rootfs assinado é read-only por desenho, e
conteúdo comprado não pode depender de reimagem. O layout passou a ter **três**
partições:

```text
  64 MiB    p1  FAT32  256 MiB  GIOCHI_BOOT   Image, DTB, extlinux.conf, boot.scr
 320 MiB    p2  ext4  1024 MiB  GIOCHI        sistema — tamanho FIXO, nunca cresce
1344 MiB    p3  exFAT o resto  GIOCHI_USER   dados do usuário (= /user)
```

A p3 é **exFAT por padrão** para o usuário de Windows copiar arquivo pelo
Explorer. `--user-fs vfat` dá FAT32 (lido por tudo, teto de 4 GiB por arquivo) e
`--user-fs ext4` preserva permissão para quem só usa Linux. Detalhe em
[`pastas-do-usuario.md`](pastas-do-usuario.md).

A divisão que resolve o problema do arquivo de tamanho fixo: **o sistema é do
tamanho da imagem, os dados são do tamanho do cartão**. A `p3` nasce com o que
sobra da `.img` (704 MiB numa imagem de 2 GiB) e chega ao resto do cartão por um
de dois caminhos:

- **`--grow` na gravação**, quando a p3 é ext4 (`resize2fs` preserva);
- **o primeiro boot**, que cresce qualquer formato — `resize2fs` no ext4,
  reformatação no exFAT/FAT se a partição estiver vazia (não há ferramenta de
  resize para eles).

Medido em 26/11/2026: 704 MiB → ~115 GiB num cartão de 116. E o boot confere
**filesystem × partição** a cada inicialização — é o que conserta o caso em que
a partição cresceu e o filesystem ficou para trás (issue #8). Detalhe em
[`pastas-do-usuario.md`](pastas-do-usuario.md).

Desde 01/12/2026 o próprio aparelho resolve os dois casos, medidos em hardware
com a imagem `main-2459559`:

```text
X55 (o aparelho do relato) — partição certa, filesystem pequeno:
  antes:   mmcblk1p3 120761344 KiB   df /user     718848 KiB (702 MiB)
  depois:  mmcblk1p3 120761344 KiB   volume     120761344 KiB   df 120756224 KiB

R35S — mesmo estado, escala menor:
  antes:   mmcblk1p3  29789696 KiB   df /user     718848 KiB (702 MiB)
  depois:  mmcblk1p3  29789696 KiB   volume      29789696 KiB   df  29784576 KiB
```

E, num cartão novo (tabela e filesystem pequenos), o primeiro boot cresce os
dois — medido na X55 com o layout da imagem simulado: `704 MiB → 117931 MiB`
num só boot. Quando o kernel não consegue reler a tabela, o script **avisa e
adia** para o boot seguinte, em vez de formatar com o tamanho velho.

A diferença de ~5 MiB no `df` não é defeito: é o metadado do exFAT, que mora
dentro do volume. **A conferência certa é partição × volume do filesystem**, não
`/proc/partitions` × `df`.

| Antes (até 25/11/2026) | Agora |
| --- | --- |
| p2 ext4 "resto" e `--grow` crescia o **rootfs** | p2 fixa; `--grow` cresce a **p3 de dados** |
| `/user` era diretório no rootfs | `/user` é a p3, montada pelo `S20userdata` |
| regravar apagava tudo, inclusive os jogos | regravar reescreve p1+p2; **a p3 sobrevive** |

Duas consequências que continuam valendo, e uma que mudou:

1. ~~"A `.img` tem tamanho fixo"~~ — resolvido pela p3 + `--grow`: o arquivo
   publicado continua com 2 GiB, e quem dá o tamanho final é a gravação.
2. **Gravar com `dd` puro/`flash-dd.sh` APAGA a p3.** `flash-sd.sh` sem `--grow`
   também reescreve a p3 com a imagem (que a traz vazia). Para preservar os
   dados entre versões, o caminho é `--grow` (que só cresce, não reescreve) ou
   backup antes.
3. **Encher a p3 até o limite deixa o sistema sem espaço** para log, PID e
   `/tmp`: são partições separadas, mas o descritor de espaço do `df` confunde.

A montagem é feita pelo `/etc/init.d/S20userdata`, que também migra o conteúdo
do `/user` do rootfs no primeiro boot — se a p3 estiver vazia. Detalhe em
[`pastas-do-usuario.md`](pastas-do-usuario.md).

### O segundo cartão

O aparelho tem dois controladores SD. Um cartão de dados no segundo slot também
é montado em `/user`, desde que tenha o rótulo `GIOCHI_USER`. Com os dois
rotulados, a preferência é o do cartão do sistema — nome de device não serve
para decidir.

### O método tradicional: `dd` e nada mais

```bash
sudo bash scripts/flash-dd.sh out/<device>/giochi-system-<device>-sd.img /dev/sdX
pkexec bash scripts/flash-dd.sh <imagem> /dev/sdX --yes     # senha em diálogo
```

Existe porque o `flash-sd.sh` faz **mais** que gravar, e quando uma dessas coisas
extras falha o diagnóstico fica mais difícil que o problema: o `dd` grava, a
releitura diverge, e não dá para saber se o cartão está ruim ou se a conferência
está errada.

Este script é o mínimo: `dd bs=4M conv=fsync` e `sync`. **Sem** verificação de
SHA256, **sem** crescer partição, **sem** leitura de volta.

O valor dele é justamente esse: se o cartão não bootar com o método tradicional,
o problema **não é a gravação**. Isso responde metade das perguntas antes de
qualquer investigação.

Três guardas ficaram, e nenhuma é sobre o conteúdo — são sobre não apagar o
computador de quem está trabalhando, que não tem desfazer:

| Guarda | Por quê |
| --- | --- |
| o destino é dispositivo de bloco inteiro | `dd` numa partição grava no meio do disco |
| `removable == 1` | recusa disco interno |
| não é o disco de `/` nem de `/boot` | o sistema pode estar em USB, e aí "removível" não protege |

E recusa destino com partição montada — o `dd` escreve mesmo assim, mas o kernel
mantém o cache do sistema de arquivos antigo e a próxima leitura devolve lixo.

Sem `--yes`, pede o caminho do destino digitado.

**Custo medido (06/11/2026, cartão de 29,7 GiB, imagem de 2 GiB):** 61 s, 35 MB/s.
A gravação é rápida; o que demora num cartão grande é gravar zeros, e é por isso
que o `--grow` existe em vez de gerar imagem maior.

### Crescer a última partição até o fim do cartão (`--grow`)

```bash
sudo bash scripts/flash-sd.sh out/<device>/giochi-system-<device>-sd.img /dev/sdX \
     --expect-gib 116 --grow --yes
```

A `.img` tem tamanho fixo (2 GiB). Num cartão de 128 GB isso deixava 114 GB
**sem tabela de partição** — espaço que nenhum `mkfs` nem app enxerga, porque não
pertence a partição nenhuma.

A alternativa óbvia seria gerar uma imagem maior (`--size-mib 118000`), e ela é
pior por um motivo medido: `dd` escreve **todos** os bytes, inclusive os zeros.
115 GiB a ~30 MB/s passam de uma hora de gravação, contra ~2 min da imagem de
2 GiB mais alguns segundos de `resize2fs`. Gravar zeros não produz nada.

**A ordem não é acidental.** O `--grow` roda **depois** da verificação de
SHA256:

```text
1. dd da imagem                              (2 GiB, ~2 min)
2. relê e compara SHA256 com a da imagem     ← prova que a gravação está íntegra
3. sfdisk -N <última> ,+                     ← cresce a partição
4. e2fsck -f -p && resize2fs                 ← cresce o filesystem (só ext4)
```

Depois do passo 3 o cartão **deixa de ser byte a byte igual à imagem** — e é
correto que deixe. Verificar depois seria comparar com algo que já não existe, e
o veredito seria sempre "cartão defeituoso".

Só a **última** partição cresce (a que começa mais longe no disco), e só se for
ext4 — exFAT e FAT não têm ferramenta de resize, e reformatar no host apagaria
dados que o usuário já tivesse lá. Nesse caso o `flash-sd.sh` **não cresce** e
avisa; o primeiro boot faz o trabalho, com a guarda de "só se estiver vazio".
Crescer uma partição do meio exigiria mover as seguintes, que é a operação que
apaga dados.

Falha em crescer **não** derruba a execução: o cartão já está gravado e
verificado, o sistema boota, e o que falta é só o espaço extra. O script avisa e
segue — sair com erro aqui faria o operador regravar achando que a gravação
falhou.

Duas armadilhas do `sfdisk`, as duas com mensagem que esconde a causa, e as duas
encontradas testando num arquivo em vez de num cartão:

| Sintoma | Causa |
| --- | --- |
| `sfdisk: cannot open /dev/sdb2: No such file or directory` | `sfdisk -J` devolve o **nome** em `node`, não o número. `-N` espera o **número** — ele sai do índice na lista, escolhendo pelo maior `start` |
| `blockdev: Comando desconhecido: --getstart` | a opção **não existe**. O início em setores vem do próprio `sfdisk -J` |

`tests/flash-grow.test.mjs` fecha o contrato (7 testes): ordem, número pelo
índice, ausência de `--getstart`, `p` para `mmcblk0`, só a última e só ext4, e
falha que não derruba a gravação.

### Gerar a imagem de cartão

```bash
# monta out/<device>/giochi-system-<device>-sd.img a partir dos artefatos
bash scripts/build-in-container.sh --sd-image powkiddy-x55
```

A imagem inclui firmware nos offsets, as duas partições, `extlinux.conf` e
`boot.scr`. O `boot.scr` não é redundante: o U-Boot que está no aparelho tem
`bootcmd` que procura `boot.scr` em `mmc 1:1` e `0:1`, e para no prompt quando
não encontra.

### Gravar

```bash
# confirme o destino: só discos removíveis são aceitos
bash scripts/flash-sd.sh --list

# grava e confere o SHA256 relendo o cartão
sudo bash scripts/flash-sd.sh out/powkiddy-x55/giochi-system-powkiddy-x55-sd.img /dev/sdX

# melhor: passe o tamanho que o U-Boot reporta em `mmc info`
sudo bash scripts/flash-sd.sh <imagem> /dev/sdX --expect-gib 29
```

O script recusa disco fixo, partição em vez de disco, destino montado e cartão
menor que a imagem.

**Dois cartões SD ao mesmo tempo é a armadilha real.** O aparelho pode estar com
um cartão na gaveta e outro no leitor do computador; os dois aparecem como
`removable=1` e nada no nome do device distingue um do outro. Já aconteceu nesta
sessão: o aparelho tinha um `SE32G` de 29,7 GiB e o leitor tinha um cartão de
116 GiB — a gravação foi para o cartão errado e só o `mmc info` do U-Boot
revelou. Use `--expect-gib` com a capacidade que o aparelho reporta.

Quando o cartão é de outro tamanho, um `dd` no cartão errado também apaga o que
havia nele. Nesta sessão o cartão do leitor continha a imagem do antecessor; o
`extlinux.conf` e os logs de boot foram preservados antes em
`~/.cache/giochi-system/old-card/`.

### Console serial

O console do X55 é **`ttyS2` a 1500000 8N1** — não 115200. Um adaptador CH341
(`1a86:5523`) aparece como `/dev/ttyUSB0`; no host, o usuário precisa estar no
grupo `dialout`, ou use o container:

```bash
# logger em background, escreve em ~/.cache/giochi-system/serial/boot.log
docker run -d --name x55-serial --device=/dev/ttyUSB0 \
  -v "$HOME/.cache/giochi-system/serial:/work/log" giochi-serial:1 \
  /dev/ttyUSB0 1500000 /work/log/boot.log

# enviar comandos ao U-Boot
docker run --rm --device=/dev/ttyUSB0 --entrypoint python3 giochi-serial:1 \
  /work/uboot-serial.py /dev/ttyUSB0 1500000 /dev/null "mmc list"
```

Sequência de boot observada no aparelho: `U-Boot SPL 2024.10` → `Trying to boot
from MMC2` → hash dos FIT → `BL31 v2.3` → `U-Boot 2024.10` → `Model: Powkiddy
x55` / `DRAM: 2 GiB` / `PMIC: RK817` → `bootcmd`.

## Steam Deck (draft)

O Steam Deck é x86_64 e não entra na matriz ARM64 padrão. A pasta é um placeholder para uma futura variante; não há imagem inicializável ainda.

## Método genérico para cartão SD/eMMC

1. Identifique o disco:

```bash
lsblk -o NAME,SIZE,MODEL,TRAN
```

2. Confirme que o destino é o cartão/eMMC correto. Exemplo: `/dev/sdX`.
3. Desmonte as partições montadas do destino.
4. Grave a imagem:

```bash
sudo dd if=out/<device>/giochi-system-<device>-sd.img of=/dev/sdX bs=4M status=progress conv=fsync
sync
```

Ou, com as verificações de segurança: `sudo bash scripts/flash-sd.sh <imagem> /dev/sdX`.

5. Ejete com segurança.

Alternativas gráficas: balenaEtcher, Raspberry Pi Imager (quando o formato for compatível) e usbimager.

## Verificação de integridade

Antes de gravar:

```bash
cd out/<device>
sha256sum -c SHA256SUMS
```

Se o build veio do GitHub Actions, baixe o artefato `giochi-system-<device>` e confira o `SHA256SUMS` com o valor exibido no resumo do job.

## Primeiro boot

- Conecte o console serial. No X55 é `ttyS2` a **1500000 8N1**, não 115200 —
  em 115200 a saída sai ilegível.
- Verifique se o kernel encontrou o rootfs e o console correto.
- Faça login como `root`.
- Troque a senha imediatamente:

```sh
passwd
```

- Verifique a rede:

```sh
ip addr
ip route
ping -c 3 1.1.1.1
```

- Verifique o espaço:

```sh
df -h
```

## Ajustes antes de distribuir

- Troque a senha de root.
- Revise `/etc/ssh/sshd_config` e considere desabilitar login de root por senha.
- Remova ou restrinja serviços que não são necessários.
- Gere um `SHA256SUMS` novo se alterar a imagem.
- Documente as limitações de hardware no README do device.

## Segurança física

Uma imagem de cartão SD pode ser montada e lida em outro computador. Não coloque chaves privadas, tokens ou senhas de produção no rootfs. Use primeiro boot, provisionamento ou um cofre externo.
