# PPSSPP — avaliação (26/11/2026, atualizada em 10/12/2026)

> **Veredito curto, atualizado:** em 26/11 o suporte **não existia** em nenhum
> sentido. Em 05/12/2026 ele passou a **pré-pronto e desativado** (§4-A), e em
> 10/12/2026 foi atualizado para a **2.0** (§4-C) — a maior release em anos, e
> a que trouxe uma consequência de empacotamento: o PPSSPP passou a exigir
> **SDL3**, que o Buildroot 2025.02 não empacota. Ele viaja dentro do pacote do
> app (`ppsspp/lib/`), e a imagem continua com SDL2.
>
> **Nada disso entra na imagem**, porque o PPSSPP é **GPL-2.0-or-later** (regra
> do §15 do `AGENTS.md`). O caminho é o do PortMaster: **app de loja em
> `/user`**, nunca na imagem.
>
> O que continua faltando para dizer "funciona" é a medição que ninguém fez:
> **quantos fps um Cortex-A35 roda**, e um jogo de verdade rodando. Tudo abaixo é
> medido, e o que não foi está marcado.

---

## 1. Não existe nada hoje — medido

```console
$ grep -rin "ppsspp\|psp" --include="*.md" --include="*.mjs" --include="*.sh" \
      --include="*.fragment" --include="*.json" . | grep -vi splash
(nada)

$ ls -d $BR2/package/ppsspp $BR2/package/libretro-ppsspp
(nenhum dos dois)

$ gh api /repos/PortsMaster/PortMaster-New/contents/ports --jq length
1000
$ ... | grep -i psp
(nenhum port de PSP entre os 1000)
```

Três buracos independentes, e é importante que sejam três:

| Onde | Estado |
| --- | --- |
| `GIOCHI-SYSTEM` (esta árvore) | zero menção a PPSSPP ou PSP |
| Buildroot 2025.02 | **não tem** pacote `ppsspp` nem `libretro-ppsspp` |
| PortMaster (1000 ports) | **não tem** PPSSPP — não é um "port", é um emulador |

Ou seja: não adianta habilitar símbolo no `defconfig`, porque não há símbolo.
Quem quiser PPSSPP tem de **trazer o pacote**.

## 2. O bloqueio é de licença, e ele vem primeiro

O `LICENSE.TXT` do repositório oficial, linhas 328-329:

```text
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation; either version 2 of the License, or
    (at your option) any later version.
```

E a receita do ROCKNIX para o mesmo emulador confirma de forma independente:

```make
PKG_LICENSE="GPL-2.0-or-later"
```

A regra do projeto (`AGENTS.md` §15) é explícita: **GPL, AGPL e LGPL ficam fora
da imagem assinada**. O mesmo critério que barrou o `gptokeyb2` do PortMaster e o
`libmali` da ARM barra o PPSSPP.

Isso não é limitação técnica — é a mesma separação de três perguntas que o §32
registrou:

| Pergunta | Resposta |
| --- | --- |
| dá para **embarcar** na imagem? | **não** — GPL-2.0-or-later |
| dá para **instalar** em `/user`? | **sim** — o app baixa, e a licença é dele |
| dá para **rodar** neste hardware? | **não medido** (§5) |

## 3. O binário oficial existe, e as bibliotecas ele já tem

O PPSSPP publica, no release `v1.20.4` (16/05/2026), exatamente **um** pacote
Linux:

```text
PPSSPP-v1.20.4-anylinux-aarch64.AppImage       46,3 MB
PPSSPP-v1.20.4-anylinux-x86_64.AppImage        48,3 MB
ppsspp-1.20.4.tar.xz                           58,0 MB   (fonte)
```

E o que ele precisa **já está** na nossa imagem — medido no `target/` do R35S:

| Biblioteca | Na imagem? |
| --- | --- |
| `libSDL2-2.0.so.0` | **sim** |
| `libEGL.so` | **sim** |
| `libGLESv2.so` | **sim** |
| `libpng16.so` | **sim** |
| `libfreetype.so` | **sim** |
| `libzip` | pacote existe no Buildroot, **não** está ligado |
| `zlib` | idem |

E o backend gráfico: PPSSPP aceita **GLES 3.0** (o `GLFeatures.cpp` trata
`GLES3` e escolhe GLSL por versão de 3.0 a 3.3). O nosso panfrost entrega
**GLES 3.1 + GLSL ES 3.10**, medido no R35S em 06/11/2026 (§18, item 2).
**Compatível**, inclusive sem geometry shader — que o PPSSPP não usa.

## 4. Dois caminhos, e o que cada um custa

### A — AppImage em `/user` (zero build, o mais barato)

Baixar 46,3 MB, deixar em `/user/apps/ppsspp/`, e o launcher lança.

**O que falta:** `CONFIG_FUSE_FS` é **`=m`** no kernel dos três aparelhos, e
**nenhum deles carrega módulo por autoload** — o `S15modules` não está no overlay
comum, e o R35S não tem overlay com ele. É o §12.43/§12.51 de novo: módulo no
disco, ninguém o carrega, e o sintoma é `fusermount: fuse device not found`, que
não aponta para kernel.

Duas saídas, ambas de uma linha:

| Saída | Efeito |
| --- | --- |
| `CONFIG_FUSE_FS=y` no `linux.fragment` dos três | funciona sempre; ~40 KB de kernel |
| `S15modules` no overlay comum com `modprobe fuse` | sem rebuild de kernel, mas depende de script |

Terceira possibilidade, sem tocar em nada: `--appimage-extract-and-run`, que
descompacta em vez de montar. **Não verificado** — o runtime do AppImage aarch64
precisa executar, e isso só se mede no aparelho.

### B — compilar do fonte como pacote (o que o ROCKNIX faz)

A receita deles é curta e não tem surpresa:

```make
PKG_DEPENDS_TARGET="toolchain libzip SDL2 zlib"
PKG_CMAKE_OPTS_TARGET=" ... -DUSING_FBDEV=ON -DUSING_GLES2=ON \
                        -DBUILD_SHARED_LIBS=OFF -DUSE_SYSTEM_LIBPNG=OFF ..."
```

Custo: build de C++ grande (o tarball do fonte é 58 MB; o build ocupa alguns
GB e leva ~30-50 min num runner). Ganho: binário nativo, sem FUSE, sem AppImage
para explicar, e atualização pela loja como qualquer app.

**Onde ele NÃO pode morar:** em `config/`, `device/*/defconfig` ou em qualquer
fragmento da imagem. O teste (§6) reprova se alguém tentar.

## 4-A. Implementado em 05/12/2026: pré-pronto e desativado

A pedido do dono do projeto — *"queria deixar pré-pronto e desativado, para que
quando o sistema estiver pronto de verdade seja só liberar de forma simples"* —
o caminho B (compilar) deixou de ser proposta e passou a existir:

```sh
bash scripts/ppsspp-build.sh powkiddy-x55 --local    # compila e empacota
# no aparelho:
giochi-psp --instalar /tmp/ppsspp-1.20.4-aarch64-r1.tar.gz
giochi-psp --status
giochi-psp --rodar Jogo.iso
```

O que ficou pronto, e o que "desativado" significa na prática:

| Peça | Estado |
| --- | --- |
| `scripts/ppsspp-build.sh` | compila contra o sysroot do Buildroot, fixa fonte + sha256, confere as NEEDED e empacota |
| `device/.../usr/bin/giochi-psp` | instalador (com sha256), status, `--jogos`, `--log`, `--rodar` |
| pacote | **20 MB** (binário de 20,6 MB + 22 MB de `assets` comprimidos) |
| imagem | **nada muda** — nenhum fragmento, defconfig ou script de build invoca o PPSSPP |
| decisão | continua pendente: é GPL (§2) e o fps num A35 não foi medido (§5) |

### As quatro armadilhas do build, todas medidas

Cada uma custou uma rodada de configure/compilação, e nenhuma aparece numa
leitura:

| # | Sintoma | Causa | Correção |
| --- | --- | --- | --- |
| 1 | `Could NOT find FFmpeg` | **no 1.20.4** o `USE_FFMPEG=ON` exigia o ffmpeg do **sistema** (`find_package(FFmpeg REQUIRED avcodec avformat avutil swscale)`), que no Buildroot é GPL | `-DUSE_FFMPEG=OFF` — **revertido na 2.0**, ver abaixo |
| 2 | `target "native" links to SDL2_ttf::SDL2_ttf but the target was not found` | o `sdl2_ttf-config.cmake` do sysroot faz `EXISTS("/usr/lib/libSDL2_ttf.so")` — caminho **absoluto do host** — e declara `FOUND TRUE` sempre | `-DCMAKE_DISABLE_FIND_PACKAGE_SDL2_ttf=ON` → cai no `pkg_check_modules`, que resolve |
| 3 | `'XOpenDisplay' was not declared` | o bloco `#else` do `EGL_Open` chama X11 **sem guarda**, e o SDL2 da imagem não tem X11 | `-DUSING_EGL=OFF` |
| 4 | abre e morre em `EGL_BAD_NATIVE_WINDOW` | com `USING_FBDEV=ON` o PPSSPP passa `window = nullptr` ao `eglCreateWindowSurface` — que só o EGL do blob da Mali aceita; o Mesa recusa | idem: o contexto vem do SDL (`SDL_GL_CreateContext` + `SDL_GL_SwapWindow`), o mesmo caminho do launcher |

E duas **minhas**, pegas por medição e não por leitura:

- `-DENABLE_EGL=ON`, `-DUSING_WAYLAND=OFF` e `-DUSE_SYSTEM_ZLIB=ON` **não
  existem**: o CMake aceita `-D` desconhecido em silêncio, grava
  `UNINITIALIZED` e segue. O script passou a **conferir cada opção contra o
  `CMakeCache.txt`** e a falhar quando alguma ficou órfã;
- `stat -c%s` **não existe nesta imagem** (applet do busybox desligado): o
  `--status` imprimia o tamanho vazio e o `S05input` concluía "controle não
  registrado" num aparelho com 6 `event*`. Trocado por `wc -c` e `[ -e ]`.

### O que roda hoje, medido no X55 em 05/12/2026

```text
$ giochi-psp --status
PPSSPP
  ok   binário: /user/ppsspp/bin/PPSSPPSDL (20597 KiB)
  ok   arquitetura: ELF aarch64
  ok   assets: 31 arquivo(s)
  ok   /user é partição (o jogo e os saves sobrevivem a regravar)
estado: pronto
```

E o emulador **desenha**: rodando com o DRM liberado,

```text
=== clients do DRM:
             command  tgid dev master a   uid      magic
           PPSSPPSDL  1567   0   y    y     0          0
=== fds em /dev/dri: 6
```

`master = y` e `a = y` é o PPSSPP dono do scanout — não é "abriu e ficou
parado". E o caminho de jogo funciona até o fim: com um arquivo falso em
`/user/ppsspp/jogos/teste.iso`,

```text
[LOADER]: CPU_Init didn't recognize file. Not a PSP game
[BOOT]: Boot failed: Not a PSP game
[FILESYS]: ISO looks bogus, expected CD001 signature not present? Giving up...
```

**22 linhas de log, zero erro de asset.** Ele carrega a interface, abre o disco e
recusa o que não é PSP — que é o comportamento certo.

O que continua **não medido**: um jogo de PSP de verdade rodando (não há ISO
nesta bancada), e portanto o **fps**. É a lacuna que decide o produto (§5).

### Duas armadilhas a mais, e as duas dão "fechou sozinho"

| Sintoma | Causa | Correção |
| --- | --- | --- |
| abre e sai com `Leaving main`, sem erro | `--config` / `--save-data` / `--memstick` **não existem** neste build: o argumento sobra como `[FILE]`, e o PPSSPP tenta abrir a **pasta** como se fosse o jogo | `HOME=$RAIZ` (no Linux ele monta `$HOME/.config/ppsspp`) |
| `Failed to read file 'font_atlas.zim'` + `Failed to generate UI atlas!` (2918 linhas) | os assets são um prefixo VFS **relativo** (`assets`): de outro cwd ele não acha | `cd "$RAIZ"` antes de lançar |

## 4-B. Dois jogos de verdade no X55, e o que cada um mostrou (05/12/2026)

A lacuna do §4-A ("nenhum jogo de PSP rodando") foi fechada com dois ISOs
reais, e o resultado separa o que é do **emulador** do que é do **jogo**.

| Jogo | O que foi medido | Veredito |
| --- | --- | --- |
| `tekken8.cso` (864 MB, **CSO** e não ISO) | DRM master, **59,2–59,4 vblank/s em 6 janelas de 60 s**, 120 draws/s | **roda a 60 fps** |
| `mhp3rd.iso` (1,2 GB) | 1878 flips de framebuffer, `GraphicsBackend = 0 (OPENGL)`, `InternalResolution = 1`, **tela verde** | renderiza, mas não desenha o que devia |

### A medição de fps que **não** vale, e a que vale

A primeira tentativa comparava o **timestamp do log** com o relógio de parede, e
dava ~100% de aproveitamento em qualquer jogo. É tautológico:
`GetCurrentTimeFormatted` (`Common/TimeUtil.cpp`) usa `CLOCK_REALTIME`, então o
log carimba a hora real, não o tempo emulado — dividir um pelo outro sempre dá 1.

A pergunta que separa "emula" de "desenha" é outra: **quantos vblanks o jogo
pediu por segundo de parede**. Um jogo a 60 fps chama
`sceDisplayWaitVblankStart` 60 vezes por segundo. Medido no aparelho:

```text
tekken8.cso: 922 vblanks em 15,5 s = 59,5/s
             janelas seguintes: 59,4 · 59,3 · 59,2 · 59,3 · 59,4
mhp3rd.iso:  854 sceDisplaySetFrameBuf e ZERO sceDisplayWaitVblankStart
```

O `mhp3rd` **não espera vblank** — ele troca o framebuffer e segue. Por isso a
contagem dá 0 e, ao mesmo tempo, o jogo anda: são perguntas diferentes, e a
resposta "0 fps" sozinha teria sido um falso negativo (§12.34).

### A tela verde: o que está medido, e o que é hipótese

Medido, com o log de 292 622 linhas de uma execução de 5 min:

```text
scE DISP  Setting latched framebuffer 04000000 / 04044000    1878 vezes
FRAMEBUF  Display disabled, displaying only black               9 vezes
G3D       NotifyDisplayResized: 721x1281
LOADER    Importing Module sceMpeg ... (5008 linhas de sceMpeg)
BACKEND   GraphicsBackend = 0 (OPENGL) · InternalResolution = 1
```

Ou seja: **o jogo roda, aloca os dois framebuffers de 480x272 e os alterna 1878
vezes**. Não é travamento, e não é backend errado — as três primeiras suspeitas
caíram por medição.

O que **não** está decidido é por que o resultado na tela é verde. As duas
hipóteses que sobram, e o teste de cada uma:

| Hipótese | Por que é plausível | Como decidir |
| --- | --- | --- |
| **cutscene `sceMpeg`** (o jogo abre com vídeo AVC) | o módulo é importado e o vídeo é a primeira coisa que aparece; conversão YUV→RGB errada no GLES dá verde clássico | desligar o vídeo de abertura / pular a cutscene e ver se o menu do jogo aparece |
| **framebuffer não limpo** sendo escaneado | `Display disabled` só 9 vezes, e entre elas o buffer tem lixo de alocação | capturar o scanout por DRM (`drmModeGetCrtc` + `MAP_DUMB`) e olhar os pixels |

O que **não** se faz é "resolver" trocando `GraphicsBackend`, `RenderingMode` ou
`InternalResolution` por tentativa: as três são valores medidos e corretos no
`ppsspp.ini` desta instalação, e mexer nelas esconde a causa em vez de expô-la
(§12.68 na letra — o valor certo vem da medição, não da dedução).

> **A tela verde está EXPLICADA (10/12/2026), e não é driver nem GPU.** Com a
> 2.0 compilada com `-DUSE_FFMPEG=OFF`, o `sceVideocodecOpen` falha
> (`AvcDecoder::IsAvailable()` é `#ifdef USE_FFMPEG`), o contexto **nunca entra**
> em `g_videocodecCtxs`, e a cadeia inteira falha: `decode on a context that was
> never opened` (1769 vezes numa sessão), o descritor YCbCr fica zerado e
> `CopyYCbCr` responde `unreasonable frame size 0x0` (1770 vezes). O jogo então
> converte memória zerada:
>
> ```text
> YUV(0,0,0) pela BT.601 limitada -> R = 1.164(-16) + 1.596(-128) = -223 -> 0
>                                   G = 1.164(-16) - 0.813(-128) - 0.391(-128) = 135
>                                   B = 1.164(-16) + 2.018(-128) = -277 -> 0
>                                   = RGB(0, 135, 0)   ← VERDE UNIFORME
> ```
>
> O controle é que YUV(16,128,128) — o "preto" do YUV limitado — dá RGB(0,0,0).
> Ou seja: **a cor vem de croma zero, que na convenção YUV quer dizer tudo menos
> neutro**; preto é croma 128. Nenhuma das duas hipóteses da tabela acima estava
> certa: não era a cutscene nem framebuffer com lixo — era o decodificador
> ausente, e o verde é a assinatura aritmética disso.
>
> Com `-DUSE_FFMPEG=ON` (que na 2.0 usa o FFmpeg **vendorizado** em `ext/ffmpeg`,
> LGPL-2.1): `built without ffmpeg` 3→0, `context that was never opened`
> 1769→0, `frame size 0x0` 1770→**1**, `AT3+ NULL` 1271→0. O único que sobra é o
> primeiro quadro, que o próprio upstream documenta — no `type 0` o descritor só
> é preenchido quando um picture é publicado.



### O que isto muda no veredito do produto

O §5 dizia que o que decide é o hardware, e ninguém tinha medido. **Agora está
medido para um jogo**: `tekken8.cso` roda a 60 fps travados no G52 do X55, com
120 draws/s. Isso resolve a pergunta do caminho A × B (§4) a favor de **não**
precisar do FUSE nem do AppImage: o pacote compilado do `ppsspp-build.sh`
(20 MB) entrega o mesmo que o AppImage entregaria, sem `fusermount`.

Continua sem medição: **o R35S** (§5, o A35 + G31 é o pior caso da árvore) e o
**áudio** de um jogo de verdade.

## 4-C. Atualização para a 2.0 (10/12/2026): SDL3, e o que isso muda

A release **v2.0** saiu em 09/12/2026 — a maior em anos: XMB (com firmware
instalável), LLE de vídeo (`sceVideocodec`) e de fonte (`sceFont`), JITs
só-IR (os antigos foram removidos), **a emulação de CPU agora bate entre
arquiteturas** e um monte de correções de GPU. Para o nosso caso, três coisas
importam e foram lidas no fonte/na release, não deduzidas:

| Mudança | Consequência aqui |
| --- | --- |
| **exige SDL3** (`find_package(SDL3 QUIET)` + `FATAL_ERROR "SDL3 not found"`, sem caminho SDL2) | o Buildroot 2025.02 **não tem** `sdl3`; ele é compilado e viaja no pacote |
| `PPSSPP_NO_X11` existe (SDL/EGL) | o defeito do item 3 do §4-A deixa de poder acontecer por acidente |
| `SDLJoystick.cpp:226` crava `padId = 0` (*"for now we force all pads to pad0"*) | o `InputDeviceID` do `controls.ini` é **sempre 10** no 2.x (§4-C.2) |
| correções de GPU incluem "workarounds para driver bug em Adreno, Mali e PowerVR" | o panfrost é Mali; é exatamente a classe que nos interessa |

### 4-C.1 O SDL3 vai dentro do pacote, e o patch de rotação vai com ele

O pacote passou a ter `ppsspp/lib/` com `libSDL3.so.0` e `libSDL3_ttf.so.0`, e o
`giochi-psp --rodar` exporta `LD_LIBRARY_PATH=/user/ppsspp/lib`. Nada no rootfs
muda: a imagem continua com SDL2 (launcher, RetroArch, PortMaster), e remover
`/user/ppsspp` remove o emulador por inteiro. É o mesmo raciocínio do §15 que
manteve o `libmali` fora da imagem.

O SDL3 leva **o mesmo patch de rotação** que o SDL2 da imagem já carrega
(§12.95): detecta pela propriedade DRM `panel orientation` do conector — que vem
do device tree —, o app desenha num FBO do tamanho lógico e o swap apresenta
girado. **Sem lista de aparelhos**: sem a propriedade, ou com ela em `NORMAL`,
`panel_rotation` fica 0 e o caminho antigo roda inteiro, então R35S e X35H
(painel paisagem nativo) não mudam uma linha de comportamento.

O patch está em `patches/sdl3/0001-kmsdrm-rotacao-do-painel.patch` e é aplicado
pelo `scripts/ppsspp-deps.sh`, que confere a **consequência** (as strings do
patch dentro do `.so`) em vez do arquivo.

### 4-C.2 O `controls.ini` do 2.x usa o device **10**, e não `10+índice`

Medido no fonte da 2.0:

```cpp
// SDL/SDLJoystick.cpp:226 e :237
const int padId = 0;  // previously getDeviceIndex(...), but for now we
                      // force all pads to pad0 for config compatibility.
key.deviceId = DEVICE_ID_PAD_0 + padId;
```

No 1.20.4 o id era `10 + getDeviceIndex(...)`, e neste aparelho dava **11**
(índice 1 do SDL). Na 2.0 é **10** para todo pad. Um `controls.ini` com `11-…`
deixa de casar **em silêncio**, e o sintoma é o mesmo do §12.94: o jogo abre e
nenhum botão responde.

O `giochi-psp` resolve isso pela versão **instalada** (arquivo
`/user/ppsspp/VERSION`, que o pacote carrega), e o build antigo continua válido:
pacote sem o arquivo é tratado como 1.x — que é o que existe em aparelho hoje.
Um `--status` mostra a versão e o device resultante.

### 4-C.3 Medido no X55 em 10/12/2026: a 2.0 roda, e o giro está do lado certo

O aparelho foi liberado e a cadeia inteira foi exercitada. O pacote
`ppsspp-2.0-aarch64-r1.tar.gz` (21 MB, 201 entradas) foi instalado em `/user` e o
próprio `giochi-psp` o lançou:

```text
KMSDRM: painel 'Left Side Up' -> apresentar girado 270 graus
KMSDRM: apresentando em 1280x720 (o painel e' 720x1280)
KMSDRM: FBO de 1280x720 criado para o app
KMSDRM: FBO de rotacao ativo (1280x720)
Info: SDL video driver: kmsdrm
Info: We compiled against SDL version 3.4.22 and we are linking against SDL version 3.4.22. :)
```

**O log, porém, é a INTENÇÃO.** Um sinal trocado na fórmula dá 270 no sentido
errado, e o sintoma — tela de cabeça para baixo — parece idêntico a "não girou"
numa cena de jogo qualquer. Foi preciso medir o pixel.

#### O instrumento que faltava: `scripts/sdl-rotacao-probe.{c,sh}`

O §12.95 verificou o patch do **SDL2** com um probe de quatro quadrantes, mas
esse probe nunca foi versionado — e o patch do SDL3 é outro arquivo. Portar a
fórmula sem provar que ela apresenta igual é o §12.26 (herdar a conclusão de
outro artefato).

O probe desenha quatro quadrantes com cores nomeadas **mais uma barra branca no
topo do espaço lógico com uma marca preta no canto**: cor sozinha não separa 90°
de 270° quando os quadrantes são simétricos; a assimetria, sim. Ele linka no
SDL3 **do pacote** (`out/ppsspp/deps/usr`) porque é esse o objeto da medição — o
sysroot do Buildroot 2025.02 não tem SDL3.

Capturado com `drm-capture` e girado para a vista do usuário, amostrando 11×11
pixels em cada ponto:

| Ponto na vista do usuário | Medido | Esperado |
| --- | --- | --- |
| superior esquerdo | **VERMELHO** | VERMELHO |
| superior direito | **VERDE** | VERDE |
| inferior esquerdo | **AZUL** | AZUL |
| inferior direito | **MAGENTA** | MAGENTA |
| topo, meio | **BRANCO** | BRANCO (a barra) |
| base, meio | azul/roxo (divisa dos quadrantes) | **não** branco |
| canto 3%/3% | **PRETO** | PRETO (a marca) |

Quatro de quatro cantos, barra no topo e a marca no canto: **o SDL3 apresenta a
mesma transformação do SDL2**, e o giro do `panel orientation` está correto.

#### E o jogo: conteúdo girado, tela cheia

Com o MHP3rd rodando, a captura do scanout (`crtc 50`, `fb 55`, `720x1280`,
`pitch=2880`) deu, na vista girada, **1277 de 1280 linhas e 720 de 720 colunas** —
preenche a tela sem tarja — com as bandas de conteúdo no eixo vertical do
buffer, que é a assinatura de "girou" (§12.95).

#### O que o jogo mostrou de quebra, e não é desta mudança

Três mensagens no log, todas **anteriores** a esta atualização e agora com
evidência:

| Mensagem | O que é |
| --- | --- |
| `sceVideocodecOpen ... built without ffmpeg, can't decode video` | as cutscenes do MHP3rd são AVC; sem ffmpeg não decodificam. É uma das duas hipóteses da "tela verde" do §4-B, agora com prova |
| `sceAudiocodecDecode ... got NULL pointer` (AT3+) | o áudio do jogo é ATC3/AT3+, que esta build não decodifica |
| `ALSA underrun` | o áudio que sobra não sustenta o buffer nesta carga |

Nenhuma tem correção barata: ffmpeg é GPL (§15) e o AT3+ exigiria o decodificador
da Sony. As duas ficam registradas como **limite do caminho de app de loja**, não
como defeito de empacotamento — e é a diferença que a §4-B já fazia.

### 4-C.4 A 2.0 vendorizou o FFmpeg — e a mesma opção passou a significar o contrário

**O item 1 do §4-A foi revertido, e a lição é sobre nome de opção, não sobre
licença.**

No 1.20.4, `ext/ffmpeg/` **não existe**: `USE_FFMPEG=ON` caía em
`find_package(FFmpeg REQUIRED …)` e morria em `Could NOT find FFmpeg`. Desligar
era a única saída — e o custo, escrito na época, era "vídeo de cutscene não toca".

A 2.0 **vendorizou** o FFmpeg: `ext/ffmpeg/` traz o FFmpeg 3.0.2 com patches do
projeto, `config.h` mantido à mão e `sources.mk` com 165 arquivos. Com
`USE_SYSTEM_FFMPEG=OFF` e sem `FFMPEG_DIR`, o CMake o compila **estaticamente**
e não procura nada no sistema — `BUILD_BUNDLED_FFMPEG=ON` (`CMakeLists.txt:235`).
O nome da opção é idêntico; o que ela faz é o oposto.

Licença, conferida nos arquivos e não deduzida:

| Peça | Licença | Onde está escrito |
| --- | --- | --- |
| `ext/ffmpeg/LICENSE.md` | **LGPL-2.1+**, "nothing GPL or nonfree is enabled" | primeira seção do próprio arquivo |
| `CONFIG_GPL*` no `config.h` | **ausentes** (o `FFV1_ENCODER` que existe é LGPL, parte do libavcodec) | `grep CONFIG_GPL ext/ffmpeg-build/config.h` → nada |
| PPSSPP inteiro | GPL-2.0-or-later | `LICENSE.TXT:328-329` |

LGPL-2.1 dentro de um binário que **já é** GPL-2.0-or-later não acrescenta
obrigação: a §3 da LGPL v2.1 permite a conversão, e a única obrigação que sobra —
distribuir o fonte — é a que o pacote já tinha (o script fixa fonte e sha256). E
nada disso toca o §15: o pacote inteiro vive em `/user`, a imagem assinada não
muda um byte.

#### O custo de ter ficado OFF, medido no X55 em 10/12/2026

O dono do projeto relatou "a imagem bugou" e apontou o lugar certo
(`HLE/sceVideocodec.cpp`). A cadeia, lida no fonte:

```cpp
// Core/HW/AvcDecoder.cpp:127
bool AvcDecoder::IsAvailable() {
#ifdef USE_FFMPEG
	return true;
#else
	return false;
#endif
}

// Core/HLE/sceVideocodec.cpp:585
if (!AvcDecoder::IsAvailable())
	return hleLogError(Log::ME, -1, "built without ffmpeg, can't decode video");
g_videocodecCtxs[ctxAddr].type = type;   // ← nunca executado
```

Sem o `Open`, o contexto não existe; todo `Decode` cai em `g_videocodecCtxs.find()
== end()`; o descritor YCbCr fica zerado; `CopyYCbCr` responde `0x0`; e o jogo
converte **memória zerada**. Os números, no mesmo aparelho e no mesmo ISO:

| Mensagem | `USE_FFMPEG=OFF` | `USE_FFMPEG=ON` |
| --- | --- | --- |
| `built without ffmpeg` | 3 | **0** |
| `decode on a context that was never opened` | **1769** | **0** |
| `unreasonable frame size 0x0` | **1770** | **1** |
| `sceAudiocodecDecode … (AT3+) got NULL pointer` | **1271** | **0** |

O único que sobra é o **primeiro quadro**, e é desenho do upstream:
`sceVideocodec.cpp:769` diz que no `type 0` o descritor YCbCr só é preenchido
quando um picture é publicado — "saying 'one image decoded' and then failing to
allocate would have mpeg.prx convert from whatever the descriptor pointed at
last".

E o verde: **é a aritmética do croma zero** (ver a caixa do §4-B).

#### O PPSSPP não passa pelo toolkit — e por isso gira o próprio conteúdo

Três sintomas em sequência, cada um com uma causa diferente, todos medidos no
X55 em 10/12/2026. Ficam juntos porque a leitura errada de um manda a
investigação para o outro.

**1. Imagem congelada.** *"ouço o jogo executando mas continua o bug"*. Duas
capturas do scanout com 25 s de diferença: **`0,00%` dos pixels mudaram**,
idênticas byte a byte. O jogo rodava, a tela não.

O PPSSPP liga explicitamente ao framebuffer 0 (`g_defaultFBO = 0`,
`GLQueueRunner.cpp:38`), e o FBO de rotação do toolkit só vale para quem desenha
no framebuffer **corrente**. O jogo desenhava na janela, o swap apresentava o
FBO intocado, e o log não tinha um erro sequer.

**2. Tela preta.** Corrigido o bind, o resultado foi pior. O blit de rotação do
SDK faz `glClear` no framebuffer 0 antes de desenhar o quad — e com o
`glBindFramebuffer(0)` redirecionado, esse `glClear` **apagava o que o jogo
tinha acabado de desenhar**. Nenhum erro: `glGetError` devolvia `0x0`.

**3. Tela preta mesmo com o blit correto.** O diagnóstico que separou as
hipóteses foi um `glClear` magenta e um `glGetError` na mesma função: a tela
continuou preta, `err=0x0`, `fbo=1 tex=1 prog=3 vbo=4` — tudo criado, o blit
rodando, e **nada chegando ao scanout**. É o §12.30 na terceira roupa: o
instrumento respondeu, e a resposta não era a pergunta.

A causa é de arquitetura, e fecha os três: **em Linux o PPSSPP troca o buffer por
`eglSwapBuffers` direto** (`SetSwapFunction` em `SDL/SDLGLGraphicsContext.cpp`),
não por `SDL_GL_SwapWindow`. O `rot_apresenta` do patch do SDL3 só é chamado nos
caminhos de swap do SDL — para o PPSSPP ele **nunca roda**. O FBO onde o jogo
desenha não é o buffer que o EGL apresenta, e vice-versa.

#### A correção: o app gira o próprio conteúdo (§12.97)

Medido o A/B: com `SDL_VIDEO_KMSDRM_ROTATE=0` a imagem **aparece e anima**
(873 420 pixels mudaram entre duas capturas). A rotação então é do próprio
PPSSPP, que sabe fazer isso desde sempre (`iInternalScreenRotation` →
`CalculateDisplayOutputRect`).

O `giochi-psp` passou a aplicar três valores antes de abrir, nas **duas** seções
de layout (o PPSSPP escolhe pela orientação do jogo):

| Chave | Valor | Por quê |
| --- | --- | --- |
| `InternalScreenRotation` | `2` (`ROTATION_LOCKED_VERTICAL`) | gira 90°; `painel_graus` 270/90 → 2, 180 → 3, 0 → 1 |
| `DisplayOffsetX`/`Y` | `0.500000` | centraliza; o padrão de fábrica da seção Portrait é **`0.25`**, que ancora no topo |
| `DisplayStretch` | `False` | mantém a proporção 4:3 do PSP |

A fonte é **`painel_graus`**, não `graus`: nesta imagem `graus=0` porque o
toolkit gira, e o PPSSPP é justamente quem não pode confiar nisso.

Medido, antes → depois, no mesmo aparelho:

| | conteúdo no buffer 720x1280 | tarja |
| --- | --- | --- |
| padrão (`offsetY 0.25`) | 720x**954**, ancorado no topo | 326 px pretos só embaixo |
| `offsetY 0.5` | **1270 de 1280 linhas, 720 de 720 colunas** | 5 px em cima e 5 embaixo |
| rotação do SDL ligada | **0 de 1280**, tela toda preta | — |

Com os três valores e `SDL_VIDEO_KMSDRM_ROTATE=0`, o `--rodar` reproduziu
`1270 de 1280 linhas, 720 de 720 colunas` e **zero `E[`** no log.

O patch do SDL3 continua no repositório, com as duas correções que ele ganhou no
caminho (ligar a textura no unit 0 e apontar o sampler), porque ele **vale para
os outros apps** — o `sdl-rotacao-probe` desenha os 4 quadrantes certos por esse
caminho. E o patch do PPSSPP (ler a propriedade do FBO) fica como guarda: se
alguém religar o FBO do toolkit, o app acompanha em vez de congelar em silêncio.

#### O que continua sem medição

**Jogo 3D de verdade com o giro aplicado.** A medição acima é do menu/cutscene
do MHP3rd. O `tekken8.cso` (o do §4-B, 60 fps) não foi reexecutado depois da
correção.

### 4-C.5 A 2.0.1 (16/12/2026) resolveu o personagem invisível

Na **2.0** os modelos de personagem do MHP3rd ficavam invisíveis no X55
(software renderer os desenhava). A investigação está em
[`ppsspp-2.0-estado.md`](ppsspp-2.0-estado.md) e no AGENTS §12.99-B/§12.99-C.

A **v2.0.1** saiu em 16/12/2026 e traz o commit `f1be663a` (*Don't emulate
depth clamp in the fragment shader for skinned draws*): o panfrost não tem
depth clamp, e na 2.0 **toda** draw com skinning (os personagens) passava a
escrever `gl_FragDepth` no fragment shader — valor que divergia do Z real e
fazia o depth test descartar os pixels. Na 2.0.1 a linha ganhou `&& !skinned`.

O `scripts/ppsspp-build.sh` passou a fixar `PP_VERSION=2.0.1` e o sha256 do
tarball (`a06ddc78…0e196`); o patch de rotação do painel continua aplicando
(hunk a ~21 linhas de offset). Medido no X55 em 19/12/2026: com a 2.0.1 os
personagens aparecem (região central com 42 643 cores contra 1 872 na 2.0, e os
3 578 pixels vermelhos do marcador do NPC). Dois defeitos gráficos pequenos
relatados pelo dono do projeto ficam em aberto (§11.4 do documento de estado).

### 4-C.6 O botão de menu: `Pause = Select + L1` (20/12/2026)

O PPSSPP 2.0.1 não tinha **nenhum** botão para abrir o menu de pausa. O PSP não
tem botão de menu, e o PPSSPP abre o pause com um VIRTKEY (`VIRTKEY_PAUSE`,
`Core/KeyMap.cpp:489`) cujo padrão é a tecla **ESC** (`KeyMapDefaults.cpp`) —
que este aparelho não tem. E o `LoadFromIni` (`Core/KeyMap.cpp:855-880`)
**apaga** o default de todo botão cujo nome está em `psp_button_names` antes de
ler o valor: como o nosso `controls.ini` não citava `Pause`, o menu não abria
por **nenhum** caminho, com todos os outros botões funcionando.

O PPSSPP aceita **combo** no próprio valor: `MultiInputMapping::FromConfigString`
separa os membros por `:` e o `ControlMapper::UpdatePSPState` multiplica os
valores (`product`), então o `Pause` só dispara com os dois apertados. Enquanto
o combo está completo, o `UpdateComboSuppression` suprime o Select e o L
sozinhos — o que é o desejado num combo de menu.

A escolha foi do dono do projeto: **Select + L1** (`NKCODE` 196 e 193; device
10, o `padId=0` da 2.0 — §4-C.2):

```ini
Pause = 10-196:10-193
```

| Peça | O que mudou |
| --- | --- |
| `device/common/rootfs-overlay/usr/bin/giochi-psp` | `_controls_do_projeto` emite `Pause`; `aplicar_controle` confere `Cross` **e** `Pause` (um ini antigo com o Cross certo mas sem `Pause` é reescrito); `--status` reporta `menu: Select + L1` ou avisa (sem reprovar os botões) |
| `scripts/entrada-injetar.py` | `--combo "SELECT,L1"` — os dois `EV_KEY` no **mesmo** `SYN_REPORT` (é assim que o PPSSPP reconhece o `MultiInputMapping`) |

Medido no X55 em 20/12/2026, com o MHP3rd rodando (diferença média em 0-255
contra a captura do menu de pause; 100% dos pixels mudaram = é outra cena):

| Ação | Tela depois | Diferença média vs pause |
| --- | --- | --- |
| `SELECT` sozinho | o jogo (não abre o menu) | 46,7 |
| `L1` sozinho | o jogo (não abre o menu) | 38,2 |
| `SELECT + L1` (combo) | **o menu de pause** | **9,3** |

Só o combo abre o menu. O controle virtual (`S52gamepad`) já entregava Select e
L1; o que faltava era o `Pause` no `controls.ini`.

**A rotação não foi mexida, e por quê.** A suspeita ("mudar 270 → 90 já
resolve") partiu do sintoma "os jogos não abrem" — que era o blit do SDL2
deixando o VBO de rotação ligado (`AGENTS §12.100`), não o sentido do giro. O
PPSSPP não passa pelo SDL2: o giro dele é o SDL3 embutido + o
`InternalScreenRotation` do app (§12.99-A). Medido no X55 com a 2.0.1: o menu e
o jogo aparecem na vista 720p girada 270° correta, e o `sdl-rotacao-probe`
(SDL3 do pacote) desenhou os quatro quadrantes certos na vista girada. O painel
é retrato (`720×1280`, `panel.rotation: 270`), então 90 continuaria errado.

### 4-C.7 Sair do app pelo controle: `Exit App = Select + Start` (22/12/2026)

No X55 com o PPSSPP 2.0.1 aberto **não havia botão nem gesto para fechar o app**
— só pelo terminal (Ctrl+C / kill). As três razões, medidas no fonte:

- o menu principal em **retrato** (janela 720x1280) **não desenha o botão Exit**
  (`MainScreen.cpp`: "portrait: icon buttons only, and no exit button"; o botão
  só existe no layout paisagem);
- o `VIRTKEY_EXIT_APP` (`"Exit App"`, `Core/KeyMap.cpp:532`) só era tratado no
  `EmuScreen::ProcessVKey` — no menu o `ControlMapper` só recebe **solturas** de
  tecla (`NativeKey`), então o combo nem completava;
- o gesto **START+B** do launcher (que existe o `GIOCHI-APP`, `Vigia`) matava o
  filho e então o **launcher morria com SIGSEGV (139)** ao recriar a janela — o
  `libSDL2` guardava ponteiros de GL de uma biblioteca já descarregada pelo
  `SDL_EGL_UnloadLibrary` no `KMSDRM_DestroyWindow` (ver `AGENTS §12.104`).

O que ficou:

```ini
Exit App = 10-196:10-197      ; Select + Start, no controls.ini do projeto
```

`patches/ppsspp/0002-sair-do-app-com-botao.patch` leva o `VIRTKEY_EXIT_APP` ao
`GlobalListener` **fora do jogo** (`!PSP_IsInited()` → `System_ExitApp()`) e o
`NativeKey` passa o combo ao `ControlMapper` no menu. No jogo o `EmuScreen`
continua tratando (com a confirmação de progresso não salvo de 300 s).

Medido no X55 em 22/12/2026 (pacote `ppsspp-2.0.1-aarch64-r2`, libSDL2
`27121768…`):

| Onde | Ação | Resultado |
| --- | --- | --- |
| menu do PPSSPP | `SELECT+START` 1,5 s | PPSSPP sai com **código 0**; launcher continua vivo, FBO recriado, captura 100% |
| MHP3rd rodando | `SELECT+START` 1,5 s | `PPSSPPSDL` sai, log em `Leaving main` |
| menu do PPSSPP | launcher `START+B` (gesto de emergência) | filho morto, launcher **não** morre mais com 139, captura 100% |

**Atenção:** depois de 300 s sem salvar, o PPSSPP mostra o popup de confirmação
— `Cross` = Sim, `Circle` = Não.

## 5. O hardware: o X55 medido, o R35S não

O que decide "dá para jogar PSP nisto" é CPU e GPU, não a versão do emulador.

| Aparelho | CPU | GPU | RAM | PPSSPP? |
| --- | --- | --- | --- | --- |
| **R35S** | RK3326, 4× Cortex-**A35** @1,3 GHz | Mali-**G31** MP2 | 981 MiB | **não medido** |
| **X55** | RK3566, 4× Cortex-A55 | Mali-**G52** MP2 | ~2 GB | **60 fps** (`tekken8.cso`, §4-B) |
| **X35H** | RK3566, 4× Cortex-A55 | Mali-G52 MP2 | ~2 GB | não medido (mesmo SoC do X55) |

O R35S é o pior caso da árvore. O benchmark de 08/11/2026 (§12.63) mediu o
**G31 a 192 Mpix/s de fill** contra **260 Mpix/s** do G52 — 1,35× a menos por
pixel, e a CPU A35 é bem mais fraca que a A55. PPSSPP num A35 é o cenário em que
a comunidade relata **10-30 fps** nos jogos leves, e menos nos pesados.

**No R35S não medi, e não vou afirmar.** Medir exige o aparelho ligado (ele está
com outra equipe), um ISO de PSP e cerca de 20 minutos. O que já se sabe é o
**teto**, e ele é baixo: 981 MiB de RAM compartilhada com o launcher, e um G31
que entrega menos de 600 Mpix/s.

O que **deixou** de ser incógnita: no X55 o `tekken8.cso` roda a 59,3 vblank/s
com 120 draws/s (§4-B). A pergunta "o A55 + G52 dá conta?" está respondida para
um jogo de corrida de PSP — que é carga representativa.

## 6. O que prende este documento

`tests/ppsspp.test.mjs` (**23 casos**) fixa o que foi medido:

| Caso | O que impede |
| --- | --- |
| nenhum fragmento/defconfig cita PPSSPP | GPL na imagem assinada (§15) |
| o documento cita `GPL-2.0-or-later` **com** a fonte | alguém "esquecer" o bloqueio |
| o documento declara o que **não** foi medido | prometer fps que ninguém viu |
| os 3 aparelhos continuam com o caminho de app em `/user` | virar pacote da imagem pela porta dos fundos |
| `CONFIG_FUSE_FS=m` está registrado como pendência | o AppImage falhar sem que a causa esteja escrita |
| as opções CMake saem do `CMakeLists.txt`, com gate de `UNINITIALIZED` | `-D` inventado de memória, aceito em silêncio (§12.90) |
| `USING_EGL=OFF` com os dois erros medidos no comentário | alguém "consertar" para `=ON` e voltar o `EGL_BAD_NATIVE_WINDOW` |
| o ELF é lido nos offsets certos (classe 4, `e_machine` 18) | recusar o binário aarch64 correto |
| nenhum `stat -c` em script do rootfs | o applet não existe na imagem, e o script fica inerte |
| `SDL_GAMECONTROLLERCONFIG` exportado **antes** do binário | o SDL cair no `a:b0` automático (§12.74) |
| `USE_FFMPEG=ON` + `USE_SYSTEM_FFMPEG=OFF`, e o `=OFF` antigo proibido | voltar a imagem verde: 1769 "context never opened" (§4-C.4) |
| o SDL3 e o SDL3_ttf vão no pacote (`ppsspp/lib/`) | exigir uma ABI que a imagem não tem |
| o patch de rotação do SDL3 existe e é irmão do do SDL2 | portar sem provar (§12.26) |
| o probe de rotação mede os 4 cantos, não o log | "girou" sem saber para que lado |
| o `InputDeviceID` sai da versão instalada | o `11` do 1.20.4 deixar de casar em silêncio |

## 7. Resumo do que fazer, em ordem

1. ~~**Decidir o caminho** (A AppImage ou B compilar)~~ — **decidido por
   medição**: o pacote compilado (§4-A) roda a 60 fps e **não** precisa de FUSE.
   O AppImage sai do caminho crítico.
2. ~~**Medir fps**~~ — feito no X55 (§4-B). Falta o **R35S**, que é o pior caso.
3. ~~**Fechar a tela verde do `mhp3rd`**~~ — **fechada em 10/12/2026**: era o
   `USE_FFMPEG=OFF`, e o verde é YUV(0,0,0) → RGB(0,135,0). Ver §4-C.4.
4. **Ver a imagem com o jogo rodando** — bloqueado pela bateria do X55 (0%, não
   carrega). O log está medido; o pixel, não.
5. **Áudio de um jogo de verdade** — nunca medido. O AT3+ agora decodifica
   (`AT3+ NULL` 1271→0), mas ninguém ouviu.
6. **Só depois** considerar o R35S, onde o A35 muda a conversa.
