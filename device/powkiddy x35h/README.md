# Powkiddy X35H

Console portátil **Rockchip RK3566** com painel de **640×480**. Variante de
painel menor da X55, e irmão do X35S — os dois compartilham o mesmo hardware de
tela e o mesmo DTS.

| Campo | Valor |
| --- | --- |
| SoC | Rockchip RK3566 (4× Cortex-A55, Mali-G52) |
| Arch | `arm64` |
| Painel | **Sitronix ST7703**, 640×480, 4 lanes, rotação 0 |
| Bateria | 3000 mAh (`charge-full-design-microamp-hours`) |
| Entrada | 16 botões por `gpio-keys` + 4 eixos por `adc-joystick` |
| Rádio | **nenhum** — sem Wi-Fi, sem Bluetooth |
| Console | `ttyS2` @ 1500000 (pads; **não há TTL exposto**) |
| U-Boot | mainline 2024.10, `anbernic-rgxx3-rk3566` |
| Status | **`ready`** — bootou em hardware (tela, `usb0`, SSH) e entra na matriz do CI |

## Dongle USB: Wi-Fi funciona, Bluetooth não (lacuna conhecida)

O aparelho não tem rádio onboard, mas tem **duas portas USB** — uma delas
(`usb@fd000000`, `dr_mode=host`) é livre para acessório. Pela regra do §12.31 do
`AGENTS.md` — *hardware fornecido pelo usuário também se empacota, porque a
imagem é gravada uma vez e o hardware chega depois* — o suporte precisa estar na
imagem, não ser acrescentado depois.

| Acessório | Kernel | Userspace | Estado |
| --- | --- | --- | --- |
| Dongle **Wi-Fi** | `RTL8XXXU=m`, `RTL8192CU=m`, `MT7601U=m`, `ATH9K_HTC=m` | `wpa_supplicant`, `iw`, `wireless-regdb` | **OK** |
| Dongle **Bluetooth** | `BT_HCIBTUSB=m`, `BT_HCIBTUSB_RTL=y` (vem do defconfig arm64) | **ausente** | **lacuna** |

Medido nos `.config` dos três aparelhos: o kernel tem `CONFIG_BT=m`,
`CONFIG_BT_HCIBTUSB=m` e `CONFIG_BT_HCIBTUSB_RTL=y` em **todos** — inclusive neste.
O que falta é o **userspace**: sem `BLUEZ5_UTILS` não há `bluetoothd`, e um dongle
plugado cria `hci0` em `/sys/class/bluetooth/` sem ninguém para usá-lo. É o
§12.15 (nó que existe e não funciona é pior que ausente) na prática.

**Decisão pendente, e o custo é o motivo.** Ligar custa duas linhas no
`defconfig` **mais `dbus`**, que o `bluez5` seleciona — um daemon de IPC inteiro
num aparelho de 1 GB, para um rádio que não está lá. O Wi-Fi de dongle entrou
porque havia relato de uso da comunidade; o Bluetooth de dongle não tem relato.
Fica registrado com o número, para a decisão ser tomada com ele à vista:

```make
# device/powkiddy x35h/defconfig — se for ligar
BR2_PACKAGE_BLUEZ5_UTILS=y
BR2_PACKAGE_BLUEZ5_UTILS_CLIENT=y
```

Depois de ligar, `giochi-selftest` num aparelho **com** dongle deve mostrar
`hci0` e `Powered: yes`; sem dongle, nada muda.

## Defeito conhecido: a tela não acende em alguns boots frios

**Sintoma.** Em alguns boots a tela fica apagada; apertar o botão de reset faz a
tela funcionar. Não é sempre, e o mesmo cartão acende no reset.

**O que NÃO é.** Não é detecção de painel. Painel MIPI-DSI não se anuncia: não há
EDID nem DDC, e o modo vem de uma `drm_display_mode` escrita em C, casada por
`compatible`. Se o `compatible` estivesse errado, a tela **nunca** acenderia.

**Como diagnosticar, sem precisar de SSH** (a tela apagada é justamente quando
não há SSH):

```bash
# o marcador /etc/giochi/boot-log vem na imagem: o S96bootlog grava
# giochi-boot.log na FAT do cartão a cada boot
bash scripts/panel-diag.sh --log giochi-boot.log
```

O veredito diz em qual das quatro etapas o boot parou — controlador DSI, painel,
backlight ou trilho `vcc_lcd` — e compara com um boot bom:

```bash
diff <(bash scripts/panel-diag.sh --log ruim.log) \
     <(bash scripts/panel-diag.sh --log bom.log)
```

**Hipótese em aberto, NÃO aplicada.** O `vcc_lcd` deste aparelho (herdado da X55)
é `regulator-fixed` chaveado por GPIO **sem** `startup-delay-us`, e o
`st7703_prepare()` dá 10–20 ms entre ligar o trilho e soltar o reset. No R35S o
mesmo trilho é LDO de PMIC com rampa declarada. A hipótese concorrente é um
comando DCS que expira no boot frio (`accum_err` = `-110`). **As duas produzem o
mesmo sintoma**, e só o log separa — por isso não há correção aplicada: um atraso
que ninguém mediu troca "intermitente" por "raro", que é pior de achar.

Registro completo em `AGENTS.md` §31.

## Por que ele é derivado da X55

Porque é o único aparelho desta árvore que **boota de verdade**. O RK3566, o
layout de `gpio-keys`, o `adc-joystick`, o RK817 de áudio e até o `&rng` são os
mesmos. Divergir do que funciona só cria diferença sem motivo, e diferença sem
motivo é onde os bugs moram.

O que muda é pouco e foi medido:

| Item | X55 | X35H | Como foi sabido |
| --- | --- | --- | --- |
| Painel | Himax HX8394 720×1280, rotação 270 | Sitronix ST7703 640×480, rotação 0 | `device.conf` do antecessor (`GIOCHI_PANEL=640x480`, `GIOCHI_ROTATION=0`) + sequência de init do patch 0016 da ROCKNIX |
| Bateria | 4000 mAh | 3000 mAh | patch 0016 da ROCKNIX |
| Rádio | RTL8821CS (Wi-Fi + BT) | ausente | `GIOCHI_WIFI=none`, `GIOCHI_BT=none` no antecessor |

## O painel é ST7703, e isso foi deduzido — não adivinhado

A ROCKNIX usa o driver **fora da árvore** `rocknix,generic-dsi`, o que faz
parecer que o painel não tem driver mainline. Não é o caso: a sequência de
inicialização que o DTS do X35S publica usa **só** comandos que o
`panel-sitronix-st7703.c` do 6.12 já implementa:

```text
B9 B1 B2 B3 B4 B5 B6 B8 BA BC BF C0 C1 C6 C7 C8 CC E0 E3 E9 EA EF
```

Todos existem como `ST7703_CMD_*` no driver mainline, e o conjunto é o mesmo que
os outros Powkiddy RK3566 (`rgb10max3`, `rgb30`) usam por esse driver. Daí o
patch `0002`: um `compatible` novo (`powkiddy,x35h-panel`) com a sequência
transcrita e as temporizações medidas (30 MHz, 640×480, 58,5 Hz).

**O que isso ainda não prova:** que o painel acenda. A sequência é a mesma, mas
tela é a parte que só o hardware confirma.

## Os dois patches

| Patch | O que faz |
| --- | --- |
| `0001-...-x35h-dts.patch` | Cria `rk3566-powkiddy-x35h.dts`, que **inclui** o da X55 e troca `model`, `compatible`, bateria e painel. Registra o DTB no `Makefile` do `rockchip`. |
| `0002-...-panel-st7703.patch` | Acrescenta o painel `powkiddy,x35h-panel` ao driver mainline: modo 640×480 e sequência de init. |

Nenhum dos dois usa `rocknix-joypad` nem `rocknix,generic-dsi`. Ambos foram
verificados aplicando sobre o kernel **original do tarball**, sem fuzz e sem
rejeitos.

## Sem console: como este aparelho se diagnostica

Não há TTL, não há Wi-Fi, não há Bluetooth. O único canal é a tela — e se a tela
for justamente o que está quebrado, não sobra nada.

**A imagem traz o marcador** `/etc/giochi/boot-log` (overlay deste aparelho),
pedido do dono em 24/12/2026 para ter prova de que o aparelho está ligando. Com
ele o `S10bootlog`/`S96bootlog` rodam, montam a **partição FAT** do cartão,
gravam `giochi-boot.log` e desmontam; no fim do boot o `S96bootlog` chama o
`giochi-selftest`, que mostra o console de texto no `/dev/tty0` e roda o
`kmscube` (por isso o boot não é idêntico ao da X55). Para o boot "limpo" da
X55, apague o marcador no overlay do aparelho e reconstrua.

```text
1. liga o aparelho, espera ~40 s
2. desliga, tira o cartão, põe no PC
3. abre a partição GIOCHI_BOOT → giochi-boot.log
```

O log traz cmdline, `dmesg` completo, `/proc/bus/input/devices`, estado do DRM
(`/sys/class/drm/*/status`, `*/modes`), backlight, rede, partições e a saída do
`giochi-selftest`. É a diferença entre "não ligou" e "morreu no probe do painel
com `-517`".

Sem o marcador, os scripts `S10bootlog`/`S96bootlog` saem na primeira linha.

## Boot com eMMC antiga: o cartão SD manda

Este aparelho tem uma **eMMC interna** (mmc 0 no U-Boot) e o cartão SD em mmc 1;
o `boot_targets` do U-Boot 2024.10 é `"mmc1 mmc0 ..."` e o bootstd tenta o
`extlinux.conf` antes do `boot.scr`. Quando o boot vem pelo `boot.scr`, ele
prefere o dispositivo/partição que o carregou (`devnum`/`distro_bootpart`
exportados pelo `bootmeth_script`) e só cai no laço `mmc 0/1` como reserva.

O `root=` continua sendo `root=PARTUUID=47494f43-02` (o id do MBR fixado em
`make-sd-image.sh`). **Não troque por `root=UUID=`**: o kernel mainline sem
initramfs só entende `PARTUUID=`, `PARTLABEL=`, `/dev/...` e major:minor
(`block/early-lookup.c: early_lookup_bdev`). Quem resolve UUID é o userspace do
initramfs, e esta imagem não tem um. Medido em 24/12/2026: uma imagem com
`root=UUID=` não mostra **nada** na tela — o kernel não encontra o rootfs e
para antes de subir qualquer userspace (e o console está na UART, não no
painel).

## O que NÃO foi confirmado

Tudo abaixo exige o aparelho na mão:

1. **A tela acende** com o driver ST7703. Se não acender, o próximo passo é
   comparar o `dmesg` do log com a sequência do patch.
2. **A/B** na posição física esperada. A ROCKNIX troca os códigos de A e B no
   DTS do X35S, o que sugere plástico diferente do da X55.
3. **Inversão dos eixos** do analógico. A ROCKNIX usa `invert-absx`/`invert-absy`
   no driver fora da árvore; aqui a inversão viria da faixa do `adc-joystick`, e
   a herdada da X55 pode não servir.
4. **Baud da UART** (1500000 herdado). Não importa sem TTL, mas é o valor a
   tentar quando houver um.
5. **U-Boot** `anbernic-rgxx3-rk3566`: o mainline não tem defconfig para X35S/
   X35H. É o mesmo RK3566 de referência que o antecessor mediu como bootável
   nesta família — plausível, não provado neste aparelho.

## Como gerar a imagem

```bash
ALLOW_DRAFT=1 bash scripts/build-in-container.sh powkiddy-x35h
bash scripts/build-in-container.sh --sd-image powkiddy-x35h
```

Gravar (cartão de ~30 GiB, como na X55):

```bash
docker run --rm --privileged --user 0:0 -v /dev:/dev -v "$PWD:/work" -w /work \
  --entrypoint bash giochi-builder:2 -c \
  'bash scripts/flash-sd.sh out/powkiddy-x35h/giochi-system-powkiddy-x35h-sd.img /dev/sdX --expect-gib 30'
```

Login: `root` / `giochi-dev` (ou `ROOT_PASSWORD` no build).
