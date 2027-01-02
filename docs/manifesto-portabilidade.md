# Manifesto de portabilidade do Giochi

> **Para quem faz jogos** — de quem exporta de um motor pronto a quem programa
> em C++, Rust ou outra linguagem.
>
> Este é o contrato do sistema: o que o Giochi garante, o que ele não tem, e o
> que o seu jogo deve (e não deve) pedir para rodar nos aparelhos.
>
> - **Passo a passo prático:** [Tutorial: portar um jogo para o Giochi](tutorial-portar-jogo.md)
> - **Entrada:** [Contrato de entrada](contrato-de-entrada.md) · [Entrada para as equipes](entrada-para-equipes.md)
> - **Tela:** [Rotação de tela](rotacao.md)
> - **Gráficos:** [GPUs e drivers](gpu-drivers.md) · [Compat X11/Wayland](compat-x11-wayland.md)
> - **Pacote `.giochi` e manifestos (Giochi app):** [pacote](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/pacote.md) · [metadata.json](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/metadata.md) · [forge.json](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/forge.md) · [adicionar um app](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/adicionar-app.md)

## A ideia em uma frase

**O Giochi não é um PC com janela.** É um console de tela cheia, sem mouse, sem
teclado, sem servidor gráfico, com um controle virtual fixo, GPU de celular e
1 GB de RAM (2 GB no X55). Portar para o Giochi é **pedir menos** do que o jogo
pede num PC — e **declarar** o que ele precisa em vez de deixar o sistema
adivinhar.

Quando um jogo não abre, quase sempre é uma destas três coisas:

| O que deu errado | Exemplo | Onde está a resposta |
| --- | --- | --- |
| **Pediu o que não existe** | Vulkan, OpenGL 3.3 de desktop, X11, mouse, 4 GB de RAM, Windows/x86_64 | [O que não existe](#o-que-não-existe-e-não-se-deve-pedir) |
| **Pediu mais do que o aparelho tem** | shader de geometria, 1920×1080 fixo, 2 GB de RAM, dois controles | [As dez regras](#as-dez-regras-do-manifesto) |
| **Esqueceu de declarar** | `forge.json` ausente vira `runtime: godot`/`gles3`, e o jogo nativo é classificado como incompatível | [Tutorial, passo 4](tutorial-portar-jogo.md#passo-4--preencha-os-dois-manifestos) |

## A matriz dos três aparelhos

Valores **medidos** (RAM real, não a nominal do SoC; painel e rotação vêm do
`device.json`/DTB de cada aparelho).

| | **Powkiddy X55** | **Powkiddy X35H** | **R35S** |
| --- | --- | --- | --- |
| SoC / CPU | RK3566 · 4× Cortex-A55 | RK3566 · 4× Cortex-A55 | RK3326 · 4× Cortex-A35 (**ARMv8.0**) |
| GPU (driver) | Mali-G52 (Panfrost, Mesa 24.0.9) | Mali-G52 (Panfrost, Mesa 24.0.9) | Mali-G31 (Panfrost, Mesa 24.0.9) |
| RAM disponível | **1968 MB** | **964 MB** | **981 MiB** |
| Painel físico | 720×1280 retrato, girado **270°** | 640×480 paisagem | 640×480 paisagem |
| O que um app SDL2 recebe | **720×405** (render scale 0.5625) ampliado | **640×480** | **640×480** |
| Espaço de projeto (comparação do `forge.json`) | 1280×720 | 640×480 | 640×480 |
| Wi-Fi / Bluetooth | Wi-Fi e Bluetooth integrados (RTL8821CS) | Wi-Fi por dongle USB; BT de dongle **sem `bluetoothd`** | **não tem**; USB é só device |
| Porta USB host (dongle/controle USB) | sim | sim | **não** |

O painel do X55 é retrato e o aparelho é usado em paisagem: o sistema gira a
imagem em 270° e, por padrão, manda o jogo desenhar em **720×405** e amplia para
o painel (medido: 36,8 → 57,9 fps no `neon-drift`; ver [rotacao.md](rotacao.md)
§7). Por isso o jogo **não deve fixar resolução** — pergunte à janela/DRM e
adapte o layout.

## O que o sistema garante

Isto você pode assumir numa imagem de release dos handhelds (o alvo virtual
`qemu-aarch64` tem menos coisas de propósito: é o smoke test do pipeline).

| Camada | O que está lá |
| --- | --- |
| Sistema | Linux 6.12 (aarch64), glibc **2.41** (Buildroot 2025.02), BusyBox 1.37 (`/bin/sh` POSIX), OpenSSH |
| Vídeo | Tela cheia por **KMSDRM**; SDL2 **2.30.12** com KMSDRM + OpenGL ES + patch de rotação/escala; EGL/GBM; `giochi-compat` (cage + Xwayland) nas imagens de release dos handhelds desde 29/12/2026 |
| GPU | Mesa 24.0.9 + panfrost: **OpenGL ES 3.1** (2.0 e 3.0 incluídos), compute ES 3.1, textura até 8192. **Sem** geometry shader, **sem** tessellation, **sem** Vulkan e **sem** OpenGL de desktop no caminho padrão |
| Áudio | **ALSA** (`libasound`), SDL2 áudio (ALSA), `SDL2_mixer`. **Sem** PulseAudio, JACK ou MIDI |
| Bibliotecas | SDL2 + `SDL2_image` (PNG/JPG/WebP via stb), `SDL2_mixer`, `SDL2_ttf` (com harfbuzz), FreeType, libpng/jpeg/webp, zlib, `libstdc++`, fontes DejaVu + Noto (zh/ja/ko/hi/bn) |
| Entrada | **`Giochi Gamepad`**: um nó virtual com 17 botões fixos e 4 eixos em -32767..32767; `SDL_GAMECONTROLLERCONFIG` exportado pelo `giochi-init`; volume fica fora do controle |
| Armazenamento | Partição `/user` (exFAT por padrão) que **sobrevive à atualização**; o `/` é o rootfs, substituído na atualização |
| Diagnóstico | `giochi-selftest`, `giochi-buttons`, `giochi-orientacao`, `giochi-opengl`, `giochi-compat --check`, `giochi-net`, `giochi-update` |

**Opcionais / só em `/user` (não fazem parte da imagem assinada):** RetroArch e
cores libretro, PPSSPP, melonDS, Flycast, Azahar, FreeJ2ME (Java ME), PortMaster
(o runtime opt-in `GIOCHI_WITH_PORTMASTER=1` traz python3 + bwrap na imagem das
imagens de release dos handhelds), apps de loja. O Mesa 26.3.3 **ALFA**
(`GIOCHI_WITH_MESA_ALPHA=1`, X55/X35H apenas) traz OpenGL 3.3 Core e PanVK; é
opt-in e **não** é a imagem padrão.

## O que não existe (e não se deve pedir)

| Pedido | Situação |
| --- | --- |
| Windows / DirectX / x86_64 / 32 bits / Wine / Proton / box64 | **Não** na imagem. O jogo precisa ser Linux **aarch64** |
| Vulkan | **Não** na imagem padrão. Só no Mesa 26.3.3 ALFA e só X55/X35H; o `forge.json` com `vulkan` é sempre Incompatível |
| OpenGL de desktop / GLX | Só pelo caminho `giochi-compat` (cage + Xwayland), que não é o padrão; na medição do `satryn` (30/12/2026, Mesa 24.0.9) o GLX caiu para **softpipe** (software). Para performance, use SDL2/KMSDRM |
| Geometry shader / tessellation shader | **Não** no GLES 3.1 do panfrost |
| Mouse, teclado, touchscreen | **Não**. O controle é o `Giochi Gamepad`; as teclas de volume são do sistema, não do jogo |
| Janela, múltiplas janelas, gerenciador de janelas, área de transferência | **Não**. Tela cheia, um cliente DRM master |
| PulseAudio / JACK / MIDI | **Não** (`snd_seq_open failed` foi medido) |
| Python / Java SE / .NET / navegador embutido / Electron | **Não** como dependência garantida. O `python3` existe no rootfs nas imagens de release dos handhelds por causa do runtime opt-in do PortMaster (não no `qemu-aarch64` nem em build sem a flag); Java ME é outro caminho (`giochi-j2me`); Java SE de desktop é recusado |
| Dois controles ao mesmo tempo | **Não hoje**: o `giochi-gamepad` funde os devices físicos num único `Giochi Gamepad` (multi-controle é pendência registrada) |
| 4K, 1080p nativo, 120 Hz | **Não**: os painéis e modos são 640×480 ou 1280×720 a ~60 Hz |
| Internet garantida / relógio certo no primeiro boot | **Não**: rede é opcional; sem NTP/RTC o relógio pode começar em 2017 e **todo HTTPS falha** com `CERTIFICATE_VERIFY_FAILED` (não é problema de CA) |

## As dez regras do manifesto

### 1. Arquitetura: aarch64, ARMv8.0 como base

Compile para **aarch64**. O R35S é Cortex-A35 (**ARMv8.0**) e os outros dois são
Cortex-A55 (ARMv8.1): o binário do R35S roda nos três, o do X55 pode usar
instruções LSE/RCpc que o A35 não entende e morrer com `SIGILL` (exit 132). Use
`-march=armv8-a` (ou o toolchain do R35S) e confira com
`node scripts/lib/verifica-lse.mjs <binário> --host <work/build/host>`.

### 2. Tela: tela cheia, resolução adaptável

Obrigatório rodar em **640×480** (X35H e R35S) e em **720×405** (X55, render
scale) — e também em 1280×720 se o usuário desligar a escala. Não fixe
1920×1080, não crie janela redimensionável esperando um gerenciador, não use
`glViewport` com tamanho hardcoded. Escale/letterbox a partir do tamanho que a
janela/DRM entregar.

### 3. Rotação: não gire duas vezes

O `libSDL2` **desta imagem já gira** o caminho KMSDRM pela propriedade DRM
`panel orientation` (X55: 270°). Um app SDL2 **não deve girar nada**; se ele já
tem lógica de rotação, use a guarda do toolkit ("gira só se a janela veio em
retrato", ver [rotacao.md](rotacao.md)). Já um app que fala **KMS/EGL puro**
deve girar o próprio conteúdo lendo `painel_graus` de `/etc/giochi/rotacao` (ou
a propriedade do conector) — o scanout do RK3566 não gira framebuffer linear.
**Nunca** use `/sys/class/graphics/fb0/rotate` como fonte: ele é sempre 0 e não
é a rotação do console.

### 4. Entrada: um controle, um caminho

Abra o **`Giochi Gamepad`** pelo nome (ou use `SDL_GameController`, que o
encontra pelo GUID estável e pelo `gamecontrollerdb.txt` do sistema). Ele tem 17
botões fixos e 4 eixos em -32767..32767, iguais nos três aparelhos. Regras:

- **uma fonte só**: não some o SDL com o evdev (o caso real do `neon-drift`:
  A e B trocados porque as duas máscaras foram somadas);
- **nunca abra os nós físicos** (`gpio-keys`, `adc-joystick`, `r36s_Gamepad`):
  o layout varia por aparelho; o virtual existe justamente para não variar;
- **ignore códigos desconhecidos** (o nó físico de volume também existe);
- **não use índice de joystick** (`jsN`/número) para escolher o controle; abra
  pelo nome ou use o `SDL_GameController` número 0;
- **não trate volume como botão de jogo**;
- para controle USB plugado depois do boot, **bombeie eventos** (o SDL detecta
  por inotify; `SDL_NumJoysticks()` sozinho não dispara a detecção).

A convenção do projeto é **A = botão da direita (`BTN_EAST`)** — o oposto do
mapeamento automático do SDL2 (`a = BTN_SOUTH`). O `gamecontrollerdb.txt` do
sistema já corrige isso; quem registra o próprio mapa precisa respeitar a
convenção.

### 5. Gráficos: GLES 3.1 é o teto

Use **OpenGL ES 2.0 ou 3.1** (SDL2 `SDL_GL_CONTEXT_PROFILE_ES` ou
`SDL_Renderer` acelerado). Não peça Vulkan, OpenGL 3.3 de desktop, geometry
shader ou tessellation. Se precisar de uma biblioteca que não está na imagem
(ex.: SDL3 ou um decodificador), **leve-a em `bin/lib/`** com `LD_LIBRARY_PATH`
no wrapper — mas **não** leve glibc, EGL/GLES ou uma SDL2 de desktop junto: a
SDL2 do sistema é a que tem KMSDRM e o patch de rotação.

### 6. Áudio: ALSA, e o jogo não pode morrer sem ele

O áudio é **ALSA** (SDL2 áudio ou `libasound`). Não existe PulseAudio, JACK nem
MIDI. Abra o dispositivo com calma e trate `0 dispositivos` como aviso, não como
erro fatal: o aparelho pode estar sem fone/som em algum estado, e o jogo não
pode fechar por isso. Não mexa no mixer de hardware do aparelho: o X55 e o R35S
chegam ao mesmo `Playback Mux` (`HP`) por caminhos de hardware diferentes (o
amplificador da X55 está em HPOL/HPOR; no R35S o class-D não entrega no falante),
e o sistema já aplica o valor medido de cada placa; faça o volume do jogo em
software.

### 7. Memória: 1 GB é o piso

O R35S e o X35H têm ~1 GB (981 MiB / 964 MB medidos) e o X55 tem ~2 GB. Meça o
pico de RAM do seu jogo e declare `ram_min_mb` no `forge.json`. O classificador
marca **Parcial** a partir de **80%** da RAM do aparelho. Evite alocar 1 GB,
texturas 4K (o máximo de textura é 8192) e caches sem limite; no X55 a GPU é
~3× a do R35S, mas a CPU e o número de draw calls continuam limitando (a 4000
draws pequenos, o teto medido foi ~12 fps no R35S e ~23 fps no X55).

### 8. Dados em `/user`, não no rootfs

O `/` é substituído na atualização; o `/user` é a partição de dados que
sobrevive. Grave saves e configurações em **`/user/.config/giochi/<slug>/`**
(crie com `mkdir -p`). **Não** use `$HOME` (pode resolver para `/` ou `/root`),
`/tmp` para arquivos grandes (é tmpfs de ~983 MB) nem a pasta do próprio jogo
(instalar/atualizar o pacote apaga e recria `/user/games/<slug>`).

A partição padrão é **exFAT**: não há symlink/hardlink, o mount entrega todos os
arquivos como `0777` (não guarde segredo achando que está protegido) e o sistema
de arquivos é **case-insensitive** (evite `Data/` e `data/` no mesmo pacote).
Use nomes de arquivo em minúsculas ASCII. O limite de 4 GiB por arquivo só vale
se o usuário escolher FAT32; no exFAT não há esse limite.

### 9. Um dono do DRM por vez; sair limpo; salvar cedo

O launcher libera o DRM antes de lançar o jogo, e o jogo é o único cliente DRM
master enquanto roda. Não abra uma segunda janela/processo que dispute o DRM;
não daemonize; não deixe processos filhos vivos depois de sair (se precisar de
um, use `giochi-compat-filho` ou `PR_SET_PDEATHSIG`). Saia com código 0 quando o
usuário pedir para sair, e trate `SIGTERM` para fechar arrumado.

O gesto de emergência do launcher (**START+B por 1,5 s**) manda `SIGKILL` no
filho direto: não há limpeza, arquivos abertos não são fechados. Por isso o
wrapper precisa usar `exec` (senão o `SIGKILL` mata o `sh` e deixa o jogo órfão
segurando o DRM) e o jogo deve **salvar cedo e com frequência** (preferencial-
mente gravando em arquivo temporário e renomeando).

### 10. Rede é opcional, licença é sua

O aparelho é **offline por padrão**: o USB serve para shell/transferência, não
para internet; Wi-Fi existe só na X55 (e por dongle no X35H); o R35S não tem
porta host. O jogo deve funcionar offline e não exigir login no primeiro
launch. Se precisar de rede, trate a ausência com mensagem clara. **Atenção ao
relógio:** no primeiro boot sem rede o relógio pode estar em 2017 e todo HTTPS
falha com `CERTIFICATE_VERIFY_FAILED` ("certificate is not yet valid") — não é
CA faltando; `giochi-net --wifi`/`--usb` acerta a hora via NTP, ou
`S50hwclock start` no aparelho.

Sua licença é sua. Jogos **GPL/AGPL/LGPL** são permitidos como **app de loja**
em `/user`, mas não entram na imagem assinada (regra do `AGENTS.md` §15);
inclua o arquivo de licença no pacote e declare `license` no `metadata.json`.
Não distribua ROMs, BIOS, assets ou músicas que você não tem direito de
redistribuir.

## Como declarar o que o jogo precisa

O pacote `.giochi` usa **dois** manifestos JSON, ambos à direita do Giochi app:

| Arquivo | Responde | Onde está a definição |
| --- | --- | --- |
| `metadata.json` | identidade: título, autor, versão semver, `arch: "aarch64"`, `runtime: "native"`, `entrypoint: "bin/..."`, `kind: "game"`, licença | [metadata.md](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/metadata.md) |
| `forge.json` | requisitos: `arch`, `runtime`, `graphics_api_min`, `graphics_api_fallback`, `ram_min_mb`, `vram_min_mb`, `display_min_width/height`, `touchscreen_required` | [forge.md](https://github.com/xtrempkch-droid/GIOCHI-APP/blob/main/docs/forge.md) |

**A armadilha dos defaults:** sem `forge.json`, o classificador assume
`runtime: godot` e `graphics_api_min: gles3`. Como nenhum aparelho medido tem
runtime Godot na imagem, um jogo nativo sem `forge.json` pode aparecer como
**Incompatível** mesmo rodando. Sempre inclua `forge.json` com
`"runtime": "native"` e a API real (`gles2`, `gles3` ou `none` se não desenha).

Exemplo mínimo para um jogo SDL2/GLES2:

```json
{
  "arch": "aarch64",
  "runtime": "native",
  "graphics_api_min": "gles2",
  "graphics_api_fallback": "gles2",
  "ram_min_mb": 128,
  "vram_min_mb": 16,
  "display_min_width": 640,
  "display_min_height": 480,
  "touchscreen_required": false
}
```

- `graphics_api_min`: `gles2` para renderer GLES2/SDL2 simples; `gles3` se usa
  recursos de ES 3.x; `none` só para ferramenta headless; **`vulkan` é sempre
  incompatível** no padrão.
- `display_min_width/height` são comparados em **maior × menor** (640×480 passa
  nos três; 1280×720 passa na X55 mas **não** no 640×480). Declare 640×480 se o
  jogo aceita 4:3.
- `runtime: native` = o jogo traz o próprio runtime/usa as bibliotecas do
  sistema. Não declare `godot`, `retroarch` ou `proton` a menos que a imagem
  realmente os forneça.

O passo a passo de preencher, empacotar, assinar e instalar está no
[tutorial](tutorial-portar-jogo.md).

## O que fazer se o jogo precisa de algo que não existe

Abra uma issue em
[`xtrempkch-droid/GIOCHI-SYSTEM/issues`](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/issues/new)
com o que foi **medido**:

1. o jogo (link/versão) e o aparelho (X55, X35H ou R35S);
2. o `commit=` de `/etc/giochi/build-info.txt` e o `giochi-selftest`;
3. o comando que falhou, a mensagem exata e o trecho de `dmesg`/log do jogo;
4. o que você já tentou (ex.: "roda no PC com GLES 2.0", "precisa de Vulkan").

O que **não** adianta pedir: "rodar x86_64", "trazer Windows", "Vulkan na
imagem padrão", "aumentar a RAM". O que pode ter solução: uma biblioteca
permissiva que caiba na imagem, um ajuste de driver, uma correção no toolkit
(SDL2/cage) ou um caminho de loja em `/user`. Toda mudança de capacidade passa
por licença, RAM e build — e só vale depois de medida no aparelho.
