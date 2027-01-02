# Documentação — Giochi System

Índice da documentação técnica do projeto.

- **[Baixar imagens (ou compilar)](baixar-imagens.md)** — a imagem pronta numa
  página, sem login e sem expirar; ou build na nuvem; ou build no seu PC. Comece
  por aqui se o que você quer é **gravar e usar**. Não precisa pedir para
  ninguém compilar.
- [Notas da versão v0.2.0](release-v0.2.0.md) — o que mudou, o que foi **provado** e o
  que **não** foi. Comece por aqui se está chegando agora.
- **[Manifesto de portabilidade](manifesto-portabilidade.md)** — **para quem faz
  jogos**: o que o Giochi garante, o que não existe, a matriz dos três aparelhos
  (RAM, tela, GPU) e as dez regras para o jogo não pedir demais nem de menos.
- **[Tutorial: portar um jogo para o Giochi](tutorial-portar-jogo.md)** — passo a
  passo do código ao `.giochi` assinado: compilar aarch64 (ARMv8.0), janela e
  rotação, `Giochi Gamepad`, áudio, saves em `/user`, `metadata.json`,
  `forge.json`, empacotar, instalar e testar no aparelho.
- [Arquitetura](architecture.md) — como o Buildroot, os devices e o workflow se encaixam.
- [Adicionar um dispositivo](adding-a-device.md) — passo a passo para Powkiddy X55, Steam Deck ou novo hardware.
- [Build local](building-locally.md) — como compilar no Linux/WSL2 e quais variáveis usar.
- [GitHub Actions](github-actions.md) — matriz, entradas, cache, artefatos e segredos.
- [Gravação e boot](flashing.md) — QEMU, cartão SD, eMMC e primeiros passos.
- [Atualização pelo aparelho (OTA)](atualizacao.md) — `giochi-update`: os dois
  canais (release do Giochi os por padrão; `imagens` deste repo como
  alternativa), a política (verifica e baixa sozinho, instala só com
  confirmação), como a imagem é gravada preservando MBR e `/user`, e os limites
  (sem A/B, sem assinatura). Contrato com o launcher (`GIOCHI-APP#16`) e pedido
  ao OS (`GIOCHI-OS#8`).
- [Canal com o Giochi app](mensagem-giochi-system.md) — **ponteiro** para o
  arquivo de conversa, que fica fora do repositório: caminho, máquina e regras de
  uso. Contrato técnico fica no `launcher.md`; decisão vira documento de
  referência, nunca fica só no chat.
- [O launcher: o que o sistema entrega](launcher.md) — SDL2/KMSDRM, stack de texto
  (as duas armadilhas: `SDL2_TTF` é pacote à parte e `DEJAVU=y` sem família instala
  zero fontes), e o que falta para a interface subir.
- [Rotação de tela](rotacao.md) — o **DTB é a fonte** (`panel@0/rotation`), o
  `fbcon=rotate:` da cmdline saiu (§12.88, issue #22), e o contrato para os apps
  é `/etc/giochi/rotacao` + a propriedade "panel orientation" do conector DRM.
  Inclui a armadilha do `fb0/rotate` e o limite do VOP2 (sem 90/270 em plano
  linear).
- [O sistema base](sistema-base.md) — o que **todo** aparelho tem e por quê:
  SSH por cabo USB (RNDIS + DHCP), OpenSSH, e as ferramentas de diagnóstico.
  Leia antes de criar um aparelho novo.
- [Powkiddy X55: primeiro boot](x55-bringup.md) — registro medido no aparelho:
  layout do cartão, linha de comando do kernel, o que passou e o que falta.
- [Powkiddy X35H: definição e limites](x35h-bringup.md) — painel ST7703 deduzido da
  sequência de init, por que 800×600 não é parâmetro de build, e como diagnosticar
  um aparelho **sem TTL, sem Wi-Fi e sem Bluetooth**.
- [Solução de problemas](troubleshooting.md) — falhas comuns de build e configuração.
- [Segurança](security.md) — senha padrão, SSH, cadeia de suprimentos e limitações.
- [Manifesto de dependências](dependencies-manifest.md) — contrato `forge.json` com o Giochi app.
- [Quiver Launcher: viabilidade](evaluacao-quiver-launcher.md) — estudo de
  integração do launcher de terceiros: licença BSL 1.1, ausência de servidor
  gráfico, Rust 1.74 vs 1.90 e RAM. **Não integrar**; o encaixe é app de loja.
- [pyglet e arcade: viabilidade](evaluacao-pyglet-arcade.md) — jogos em Python com
  gamepad. Licença BSD-3/MIT e evdev **funcionam**; falta backend de janela em
  KMSDRM no pyglet (só há X11). O remendo de geometry shader foi **medido** em
  [`scripts/arcade-probe/`](../scripts/arcade-probe/README.md) e funciona.
- [PortMaster: dá para pôr?](evaluacao-portmaster.md) — implementado e **medido
  no R35S**: a GUI roda e desenha, o sandbox deixa o rootfs read-only, 22,9 MiB
  de runtime (opt-in). A GUI é **MIT**, mas o
  pacote traz `gptokeyb2` (**GPL-2.0**) e 7-Zip (**LGPL**): cabe como **app de
  loja** em `/user`, não na imagem. Números medidos (24,6 MB de pacote,
  614 MiB–1,87 GiB de runtimes) e as três peças de integração que faltam.
- [Sistema base: acesso antes de interface](sistema-base.md) — inclui a §3-A:
  o aparelho **não sai para a internet sozinho**, e `giochi-net` é o comando que
  responde "tem rede?" e oferece os dois caminhos (Wi-Fi no aparelho, sem PC; ou
  NAT no PC pelo cabo).
- [RetroArch: o runtime dos ports libretro](retroarch.md) — **não vai na
  imagem** (GPL-3.0, §15); vem pela loja para `/user/retroarch`. A imagem traz um
  **dispatcher** em `/usr/bin/retroarch` (MIT), porque os ports chamam esse
  caminho por absoluto. O build oficial aarch64 é de desktop (16 libs ausentes);
  `scripts/retroarch-build.sh` compila contra o sysroot do Buildroot, com
  `KMS: yes` e sem X11/Wayland/Pulse.
- [Emuladores por core libretro](emuladores.md) — Flycast, ScummVM e PCSX2
  (o que roda, o que falta: BIOS do PS2) e os bloqueios medidos de Vita3K,
  Azahar (3DS) e Cemu. Inclui o RetroArch r5 (`--enable-opengles3_1` e
  `video_context_driver = ""`), o core Flycast GLES3 próprio e os wrappers
  `giochi-dc`, `giochi-scummvm`, `giochi-ps2`.
- [Java ME (J2ME): `.jar` e `.jad`](j2me.md) — suporte a MIDlet pelo core
  **FreeJ2ME** (GPL-3.0, `/user`): pacote próprio com core + `freej2me-lr.jar` +
  JRE 17 embutido, o wrapper `giochi-j2me`, a resolução de `.jad`
  (`MIDlet-Jar-URL`), as opções do core em `FreeJ2ME.opt` e o que falta medir no
  aparelho.
- [Driver de GPU: a decisão](gpu-drivers.md) — o que acontece se o panfrost
  nunca tiver geometry shader. O driver bloqueia **exatamente uma** coisa
  (arcade sem patch); launcher e Godot Compatibility passam. As três saídas e
  a regra de licença do `libmali`: **fora** da imagem base. §11: o **Mesa 26.3.3
  é ALFA (opt-in, `GIOCHI_WITH_MESA_ALPHA=1`)**; o padrão estável é o **Mesa
  24.0.9** do Buildroot.
- [Como o Giochi os usa as imagens](consumo-pelo-giochi-os.md) — o que o
  **Giochi os** lê deste repositório para montar e publicar (`device/devices.json`,
  o artefato do run, o `build-info.txt`). Explica o que mudou em 27/12/2026 com
  os dois níveis gráficos, por que o ALFA mora num workflow separado
  (`build-linux-arm64-alfa.yml`), as duas páginas de imagens e como publicar um
  alfa de propósito (`system_run_id`).
- [panvk (Vulkan sobre panfrost): avaliado no 24.0.9 e habilitado no 26.3.3](avaliacao-panvk.md)
  — no Mesa 26.3.3 ALFA da Bifrost v7 (X55/X35H) o PanVK 1.3.363 abre a GPU sem
  override e executa pipeline 1.3 (`VK_KHR_dynamic_rendering` +
  `synchronization2`), descriptor indexing (com update-after-bind), `float16`
  e provoking vertex dinâmico; o R35S (v6) fica fora. O histórico do 24.0.9
  (o driver exigia `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1`, o clear por render
  pass sem draw falhava, o PPSSPP 2.0.1 não tem WSI Vulkan no KMSDRM)
  continua no mesmo doc. Medido com `scripts/vulkan-probe.sh --run`.
- [OpenXCloud (Xbox Cloud Gaming): avaliado](avaliacao-openxcloud.md) —
  promissor como app de loja (GPL-3.0, `/user`), sobre imagem com
  `GIOCHI_WITH_GODOT=1` (cage + eudev). Medido no host: release só amd64,
  dois bugs do upstream no Linux (present mode `Immediate` e limites webgl2
  no backend GL), decodificação em software (sem rkmpp) e keyring sem D-Bus.
- [O flip do KMSDRM](kmsdrm-flip.md) — por que o tempo de desenho **soma** ao
  vblank (issue #20). O fonte do SDL2 2.30.12 lido linha a linha, as quatro
  hipóteses que produzem o mesmo sintoma, e a sonda que as separa no aparelho:
  `scripts/kmsdrm-flip-probe.sh <aparelho> --run`.
- [Compat X11/Wayland: jogos de desktop no aparelho](compat-x11-wayland.md)
  — `GIOCHI_WITH_COMPAT=1` (cage + Xwayland + Mesa GLX + libs X11, opt-in) e o
  wrapper `giochi-compat`, que decide pelo `DT_NEEDED` do ELF se o jogo vai para
  o cage ou direto no KMSDRM; inclui o patch de rotação do cage e o pedido de
  integração ao empacotador `.giochi`.
- [Mapas de botões](button-maps.md) — de onde vêm os códigos evdev de cada aparelho.
- [Entrada para as equipes](entrada-para-equipes.md) — **como implementar** a
  leitura de botões: o controle virtual `Giochi Gamepad`, as regras (abrir pelo
  nome, nunca por índice; uma fonte só) e o que cada stack deve fazer.
- [Catálogo RK3326](rk3326-catalog.md) — 15 aparelhos extraídos de device tree.
- [Painéis do R35S/R36S](../device/r35s/panels/README.md) — os **cinco** painéis
  que saem de fábrica, em texto comparável: formato `panel_description`, a conta
  `refresh = clock ÷ (htotal × vtotal)` validada contra o comentário `# 60`, e o
  motivo de `size` ser (lado curto, lado longo). Ferramenta:
  `node scripts/panel-inspect.mjs`.
- `giochi-buttons` — ferramenta de teste de botões e eixos (`giochi-buttons --list`).
- `scripts/audio-validar.sh` — áudio **medido** no aparelho por SSH: card, mux
  derivado do DT, volume e PCM em `RUNNING` durante um tom. Responde "o som
  chegou ao DAC?", que o `giochi-selftest` não responde.
- [`giochi-init`](giochi-init.md) — a camada de boot e o que falta para ligá-la.

## Estado atual

- `qemu-aarch64`: device de referência **habilitado** para validar o pipeline ARM64.
- `powkiddy-x55`: **habilitado** — boota em hardware real (tela 720×1280, áudio,
  Wi-Fi, Bluetooth, 16 botões + 4 eixos) e é o alvo da build de release.
- `r35s`: **habilitado** (15/11/2026) — RK3326, outro SoC e outro pipeline de
  boot (idbloader TPL+SPL, `odroid-go2_defconfig` do U-Boot). Bootou em
  06/11/2026 com tela 640×480, 16 botões + 4 eixos e áudio.
- Drafts ARM64 **desabilitados**: `powkiddy-x35s` e `powkiddy-x35h` (ambos
  **RK3566**).
- `steamdeck`: placeholder x86_64 **desabilitado**.
- `generic-x64`: PC comum x86_64, **desabilitado** — rascunho com
  `pc_x86_64_efi_defconfig`, nunca compilado. Serve para separar defeito do
  sistema de defeito do aparelho.
- Buildroot fixado em `2025.02` (LTS) no arquivo [`buildroot.version`](../buildroot.version).
- O workflow principal gera imagens por device e publica artefatos no GitHub Actions.

O estado detalhado — o que está verificado, o que só o CI pode provar e o que
falta — fica em [`AGENTS.md`](../AGENTS.md), que é o documento a ler primeiro.

## Princípios

1. **Hardware é configuração, não código duplicado.** A pasta `device/` descreve o alvo; os scripts são compartilhados.
2. **Draft não quebra o CI.** Devices incompletos ficam com `enabled: false` até serem validados.
3. **Build reproduzível.** Versão do Buildroot, defconfig, fragmento, overlays e SHA256 ficam registrados.
4. **Nada de segredo no repositório.** Senhas vêm de variável de ambiente/secret.
5. **Caminhos com espaços são suportados.** A pasta `powkiddy x55` existe para provar isso; o build prepara overlays em um diretório sem espaços.
