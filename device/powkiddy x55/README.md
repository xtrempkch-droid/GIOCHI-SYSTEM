# Powkiddy X55

Handheld Rockchip **RK3566** (4× Cortex-A55, Mali-G52, 2 GB de RAM) com painel
MIPI-DSI **720×1280**. É o único aparelho do projeto que já bootou em hardware
real — no antecessor `GIOCHI-KONSOL-OS`. Este diretório traz aquele
conhecimento para cá.

Status: **ready** — **boota em hardware real** com tela 720x1280 na
orientação certa, áudio, Wi-Fi, Bluetooth, console e **16 botões de gamepad +
4 eixos analógicos**. Relatório medido em
[`docs/x55-bringup.md`](../../docs/x55-bringup.md). O `enabled: true` no índice
foi ligado em 14/11/2026 para a build de release; a interface de jogos continua
sendo do `Giochi app`, e entra pela loja/overlay.

## De onde veio cada coisa

| Fonte | O que foi aproveitado |
| --- | --- |
| `GIOCHI-KONSOL-OS/buildroot/configs/giochi_x55_defconfig` | a base do `defconfig` deste diretório |
| `GIOCHI-KONSOL-OS/device/x55/device.conf` | SoC, DTB, painel, rotação, rádio, U-Boot, versões |
| `GIOCHI-KONSOL-OS/docs/hardware-e-drivers.md` | arquitetura de hardware, armadilhas medidas, receitas F1–F12 |
| DTS mainline | `buttons.map`: o mapa evdev dos botões (16 físicos + 1 declarado) |

Regra que continua valendo: é **antecessor, não verdade atual**. Nada aqui foi
copiado sem conferência, e o que não foi verificado está marcado como tal.

## Hardware que importa

| Bloco | Detalhe |
| --- | --- |
| Painel | Himax **HX8394**, `powkiddy,x55-panel`, 720×1280@~60 Hz, `rotation = <270>` |
| Backlight | PWM no `pwm4`, período 25000 ns |
| Entrada | **16 botões físicos + 4 eixos**, tudo por driver mainline (`gpio-keys-control` + `adc-joystick`); volume por `gpio-keys-vol` |
| Áudio | codec **RK817** em `i2s1_8ch`, placa `rk817_ext` |
| Wi-Fi | **RTL8821CS** por SDIO (`rtw88_8821cs`) |
| Bluetooth | o mesmo chip por UART (`hci_h5`, tratado como 3 fios) |
| USB | `dwc3` OTG, gadget `g_ether` → `usb0` **10.55.0.2/24** (sem DHCP) |
| Console | **`ttyS2` @ 1500000n8** |
| Bootsplash | Imagem gerada em paisagem a partir de `panel.rotation = <270>`; `S01splash` lê a mesma propriedade do DTB e aplica `psplash -a 90` (o `fbcon=rotate:` da cmdline saiu — §12.88) |

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `defconfig` | base Buildroot (kernel 6.12, U-Boot 2024.10, rkbin, DTS, gráficos, firmware) |
| `buildroot.fragment` | deltas deste repositório (tamanho do rootfs, e o que ficou fora) |
| `linux.fragment` | símbolos `CONFIG_*` do kernel — painel, áudio, entrada, rádio |
| `busybox.fragment` | desliga o applet `tc` do busybox, que não compila contra os headers do 6.12 |
| `buttons.map` | nome lógico → código evdev (vira `/etc/giochi/buttons.map`) |
| `rootfs-overlay/` | `motd`, `device-id` e `etc/init.d/S15modules` (autoload de `rtw88_8821cs`/`hci_uart`); e `etc/bluetooth/main.conf` (AutoEnable) |

## Três armadilhas que já custaram imagem quebrada

1. **PHY DSI tem de ser `=y`, nunca `=m`.** Como módulo ele carrega depois do
   controlador, o painel recebe `-517` (EPROBE_DEFER) e desiste: sem
   `/dev/dri/card0`, tela preta, nenhuma mensagem ligando sintoma à causa.
2. **`Playback Mux` do RK817 tem de ficar em `HP`.** O amplificador do falante é
   alimentado por `HPOL`/`HPOR`; em `SPK` o aparelho fica **mudo** (o `SPK DAC` é
   o class-D interno do RK817 e não está roteado nesta placa). É o default do
   driver, então esta placa **não** declara `asound.state` — só o R35S declara,
   e lá também é `HP` (§12.68).
3. **O `tc` do busybox não compila contra os headers do 6.12.** `TCA_CBQ_*` e
   `struct tc_cbq_lssopt` foram removidos junto com o qdisc CBQ, e o erro sai
   como uma parede de "undeclared identifier" em `networking/tc.c` que não cita
   kernel nem headers. Medido no primeiro build real deste aparelho: parou o
   rootfs inteiro. Corrigido em `busybox.fragment` (`# CONFIG_TC is not set`);
   o `tc` do iproute2, que está na imagem, cobre o uso.
4. **O `olddefconfig` descarta filho de pai unset em silêncio.** Sem
   `CONFIG_SND_SOC_ROCKCHIP`, o `I2S` some e o `simple-audio-card` fica em
   deferred probe para sempre. É exatamente o que o `assert-config` existe para
   pegar.

## O que falta para o aparelho sair do console

Nenhum item é configuração de símbolo — são código e layout:

1. ~~**`rocknix-joypad`**~~ — **desnecessário para a X55.** Medido no aparelho: o
   DTS mainline já declara 16 botões em `gpio-keys-control` (com os mesmos
   códigos `BTN_*` do mapa deste diretório), e o `adc-joystick` cobre os 4 eixos
   com `CONFIG_JOYSTICK_ADC=y`. O driver fora da árvore só seria necessário para
   algo que o DTS não declare.
   O patch `patches/0002-giochi-system-x55-btn-mode.patch` acrescenta um 17º
   botão (`BTN_MODE`, `gpio3 PB7`), mas **ele não existe no gabarito**: o mapa o
   marca como `OPCIONAL` e as ferramentas esperam 16. Nó mantido para revisões
   que tenham o botão; ver §12.22 do `AGENTS.md`.
2. **Patches de DTS** (receitas F2/F3/F4 da doc de hardware):
   - `&hdmi { status = "disabled" }` e `&hdmi_sound { status = "disabled" }`;
   - `&sdmmc1 { no-mmc; no-sd; sd-uhs-sdr50; }` — sem isso o probe do Wi-Fi falha
     com `-110`;
   - `&uart1 { dma-names = "tx", "rx" }` — sem isso o Bluetooth não sobe.
3. **`&rng { status = "okay" }`**: o TRNG do RK3566 fica desligado no
   `rk356x.dtsi` (quem liga é o `rk3568.dtsi`). Sem entropia o `crng` inicializa
   tarde e o `getrandom()` bloqueia — medido em 11 s num boot e **1024 s** em
   outro.
4. **Firmware do RTL8821CS** — **RESOLVIDO**. O `linux-firmware` traz
   `rtl_bt/rtl8821cs_fw.bin`, mas o Buildroot não instala a variante `cs`
   (`RTL_88XX_BT` só pega `rtl88*.bin`). Acrescentado por `LINUX_FIRMWARE_FILES`
   em `config/package-overrides.mk` e garantido por `firmware-required.txt`.
   Atenção ao **nome**: desde o linux-firmware de 2024-08 o `rtl8821cs_config.bin`
   é um LINK para `rtl8761b_config.bin` (conteúdo idêntico) e o tarball de
   release não carrega links — é o `rtl8761b_config.bin` que vai na lista, e o
   nome do chip é criado por hook (§12.67). Medido no aparelho:
   `fw version 0x75b8f098`, `Controller A8:4F:A4:C9:98:4C`, scan funcionando.
5. **`genimage`**: hoje o build entrega `Image`, `rootfs.ext4`, `idbloader.img` e
   `u-boot.itb` soltos. A imagem de cartão precisa do layout: p1 FAT 128 MB com
   `Image` + `dtbs/` + `extlinux.conf` (`FDT /dtbs/rk3566-powkiddy-x55.dtb`),
   p2 rootfs ext4, `idbloader.img` no setor 64.
6. **`giochi-init` no `/etc/inittab`** — hoje o script está na imagem e ninguém
   o chama. Ver `docs/giochi-init.md`.

## Como construir

O aparelho está `enabled: true` no índice desde 14/11/2026, então o CI o
constrói junto com o `qemu-aarch64` em todo push que toque `device/`, `config/`
ou `scripts/`:

```bash
# local, em Linux/WSL2 com caminho sem espaços
bash scripts/build-device.sh powkiddy-x55

# sem instalar nada no host (imagem giochi-builder)
bash scripts/build-in-container.sh powkiddy-x55

# retomar de onde parou, sem apagar work/
GIOCHI_SYSTEM_KEEP_WORK=1 bash scripts/build-in-container.sh powkiddy-x55

# no CI
Actions → Build Giochi System ARM64 → Run workflow
  device: powkiddy-x55        (ou "all", que agora inclui este aparelho)
  allow_draft: false
```

O `defconfig` é validado pelo `assert-config` a cada build: se algum símbolo não
existir no Buildroot 2025.02, o build falha com o nome na mão — e é assim que
deve ser.

## Depois de gravar, no aparelho

```sh
giochi-selftest        # do DTB ao render: DSI, backlight, entrada, ALSA, rádio
cat /proc/device-tree/model          # "Powkiddy x55"
cat /sys/class/drm/card0-DSI-1/modes # 720x1280
dmesg | grep -i joypad               # axes: 4, buttons: 17
amixer -c 0 sget "Playback Mux"      # Item0: 'HP'
```

Se a tela ficar preta com backlight aceso, o suspeito nº 1 é DTB errado — a X55
com o DTB da X35S usa o driver de painel errado. Foi essa regressão que originou
toda a documentação de hardware do antecessor.
