# PPSSPP — avaliação (26/11/2026, atualizada em 05/12/2026)

> **Veredito curto, atualizado:** em 26/11 o suporte **não existia** em nenhum
> sentido. Em 05/12/2026 ele está **pré-pronto e desativado** (§4-A): há script
> de build, pacote de 20 MB, instalador e status — e **nada disso entra na
> imagem**, porque o PPSSPP é **GPL-2.0-or-later** (regra do §15 do `AGENTS.md`).
> O caminho é o do PortMaster: **app de loja em `/user`**, nunca na imagem.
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
| 1 | `Could NOT find FFmpeg` | `USE_FFMPEG` é `ON` por padrão, e a imagem não tem ffmpeg (GPL) | `-DUSE_FFMPEG=OFF` |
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

### O que isto muda no veredito do produto

O §5 dizia que o que decide é o hardware, e ninguém tinha medido. **Agora está
medido para um jogo**: `tekken8.cso` roda a 60 fps travados no G52 do X55, com
120 draws/s. Isso resolve a pergunta do caminho A × B (§4) a favor de **não**
precisar do FUSE nem do AppImage: o pacote compilado do `ppsspp-build.sh`
(20 MB) entrega o mesmo que o AppImage entregaria, sem `fusermount`.

Continua sem medição: **o R35S** (§5, o A35 + G31 é o pior caso da árvore) e o
**áudio** de um jogo de verdade.

## 5. O hardware: o X55 medido, o R35S não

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

`tests/ppsspp.test.mjs` (15 casos) fixa o que foi medido:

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

## 7. Resumo do que fazer, em ordem

1. ~~**Decidir o caminho** (A AppImage ou B compilar)~~ — **decidido por
   medição**: o pacote compilado (§4-A) roda a 60 fps e **não** precisa de FUSE.
   O AppImage sai do caminho crítico.
2. ~~**Medir fps**~~ — feito no X55 (§4-B). Falta o **R35S**, que é o pior caso.
3. **Fechar a tela verde do `mhp3rd`** — as duas hipóteses e o teste de cada uma
   estão no §4-B. Não trocar configuração por tentativa.
4. **Áudio de um jogo de verdade** — nunca medido.
5. **Só depois** considerar o R35S, onde o A35 muda a conversa.
