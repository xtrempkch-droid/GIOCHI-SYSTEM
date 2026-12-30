# Emuladores por core libretro: Flycast, PCSX2, ScummVM, Vita3K, Azahar e Cemu

Medição de 22/12/2026 (X55 e host com `qemu-aarch64-static`). Todos são **apps
de terceiros**: GPL/MPL vão para `/user`, fora da imagem assinada (§15), e o
`giochi-system` entrega o runtime (RetroArch) e os wrappers, não os cores.

> **Resumo:** **Flycast** roda (core GLES3 próprio), **ScummVM** roda (core do
> buildbot; o runtime r5 corrige o `gl_sdl` que o quebrava), **PCSX2/LRPS2**
> carrega e só falta a BIOS do PS2 (conteúdo da Sony; o r5 aceita o ES 3.1 que
> ele pede), e **Azahar (3DS)** roda pelo **renderizador de SOFTWARE** — core
> compilado do fonte, porque o release não tem Linux aarch64 e o caminho GLES
> pede ES 3.2 (acima do GLES 3.1 do panfrost); no X55 o 3DShell (homebrew
> 400×480) deu **13,7–14,5 fps** (§1.6) e jogos 3D ficam lentos. **Vita3K** e
> **Cemu** continuam **bloqueados** por camada gráfica medida — os motivos
> estão abaixo, cada um com o número. **Java ME (J2ME)** tem caminho próprio:
> `giochi-j2me` + pacote do FreeJ2ME (core + jar + JRE 17 embutido), em
> [`docs/j2me.md`](j2me.md) — medido no host, ainda não no aparelho.

## 1. Os cores do buildbot, medidos

`https://buildbot.libretro.com/nightly/linux/aarch64/latest/<core>_libretro.so.zip`
respondia 200 em 22/12/2026 para `flycast`, `pcsx2`, `scummvm`, `vita3k`,
`citra` e `cemu`; **`azahar` respondia 404**.

| Core (buildbot) | Tamanho | NEEDED que a imagem NÃO tem | Veredito |
| --- | ---: | --- | --- |
| `flycast_libretro.so` | 37,5 MB | **`libgomp.so.1`** | **não roda** — e com libgomp emprestado pede **GL de desktop** |
| `scummvm_libretro.so` | 150 MB | — (libstdc++/libgcc_s/libm/libc estão no target) | **roda** (render de software; `glcore` sem `gl_sdl`) |
| `pcsx2_libretro.so` | 11,0 MB | — | **carrega**; exige **BIOS de PS2**; contexto ES 3.1 pede RetroArch **r5** |
| `citra_libretro.so` | 29,3 MB | — | **não roda**: pede OpenGL de desktop 4.3 |
| `vita3k_libretro.so` | 26,4 MB | — | **não roda**: pede Vulkan ou OpenGL 4.4 |
| `cemu_libretro.so` | 25,3 MB | **`libudev.so.1`** | **não roda**: sem libudev, e exige Vulkan ou OpenGL 4.5 |
| `azahar` | — | — | **não existe no buildbot** (404); compilado do fonte em **software** — §1.5 |

Todos foram extraídos no host e lidos em `readelf -d` + executados com o
RetroArch do `retroarch-build.sh` sob `qemu-aarch64-static` (driver de vídeo
`null`, para provar o carregamento e o pedido de contexto sem GPU).

### 1.1 Flycast: o buildbot pede GL de desktop, então o core é compilado aqui

```text
$ flycast_libretro.so (buildbot)
error while loading shared libraries: libgomp.so.1: cannot open shared object file

(com um libgomp no LD_LIBRARY_PATH o core carrega e responde:)
[Environ] SET_HW_RENDER, context type: gl.
[ERROR] [HW] Requesting OpenGL context, but RetroArch is compiled against OpenGLES.
[Core] Failed to load content.
```

O fonte **`libretro/parallel-dc`** (ex-`libretro/flycast`, GPL-2.0) já tem o
caminho GLES3, mas o bloco `platform=arm64` só passa
`-DHAVE_OPENGLES -DHAVE_OPENGLES2` (`Makefile:1174-1175`) — o `glsm` pede
`RETRO_HW_CONTEXT_OPENGLES2` (`glsm.c:2944`), não ES3. Os dois arquivos:

- `patches/flycast/0001-gles3-no-arm64.patch` — acrescenta
  `CORE_DEFINES += -DHAVE_OPENGLES3` ao bloco `arm64`;
- `scripts/flycast-gles-build.sh` — compila (commit `af8f31fb…` + sha256
  `b0dfc2e4…`) e empacota `out/flycast/flycast-gles-aarch64-r2.tar.gz`
  (**2,7 MB**, core **33,5 MB**; no r2 — construído para ARMv8.0, §1.8 — sha256
  `0166454968689d12948e93fe44c75e9a7285476ce2ef085eba25a6e2aece477f`).

O build GLES3 usa `platform=arm64 ARCH=aarch64`, `CC/AS/AR/STRIP` do toolchain
(`AS=$CC`: o Makefile faz `CC_AS := ${AS}` e o `as` do host é x86_64 — sem isso
morre em `as: opção inválida -- "T"`), `HAVE_VULKAN=0 HAVE_LTCG=0`. Resultado:

```text
NEEDED: libGLESv2.so.2 libm.so.6 libc.so.6 ld-linux-aarch64.so.1
        (sem libGL e SEM libgomp — o build GLES não usa tools/rend/tile_geo.c)
```

Medido no host com o RetroArch r5 e **Crazy Taxi 2 (USA).gdi**:

```text
[Environ] SET_HW_RENDER, context type: gl.
[INFO] [HW] Requesting OpenGLES3 context.
[libretro WARN] Did not load bios, using reios
[Core] Geometry: 640x480, Aspect: 1.333, FPS: 59.83, Sample rate: 44100.00 Hz.
```

A BIOS do Dreamcast é opcional (`reios` é o HLE). Com BIOS, o caminho é
`/user/retroarch/.config/retroarch/system/dc/` (`dc_boot.bin`, `dc_flash.bin`).

### 1.2 ScummVM: o core funciona; o que quebrava era o contexto de vídeo

Medido no X55 em 22/12/2026, com o core do buildbot e o Beneath a Steel Sky
(`/user/games/bass`):

- **com `video_driver = glcore` e o cfg do usuário sem `gl_sdl`**: o core pede
  OpenGL de desktop, o RetroArch recusa, e o próprio core segue no renderizador
  de software — `Geometry: 1280x720` → `SET_GEOMETRY: 320x200`, imagem na tela
  (captura: 63% de largura, 71% de altura no buffer retrato 720x1280);
- **com `video_context_driver = "gl_sdl"` herdado do cfg do usuário** (o
  RetroArch grava o cfg no exit; um cartão do launcher abre com o overlay
  `gl` + `gl_sdl`): o `glcore` morre com
  `GLSL 0.00 is not supported` → `Cannot open video driver. Exiting...`.

O **r5** do RetroArch (`scripts/retroarch-build.sh`) põe
`video_context_driver = ""` no cfg do sistema — e o `giochi-retro --status`
acusa cfg antigo sem a chave (`--cores` escreve a linha vazia e conserta sem
reinstalar). No host, com o r5: `ScummVM` carrega e roda até o `timeout`
(`Geometry: 1280x720` → `320x200`).

O core tem **150 MB** e é GPL-3.0-or-later. Jogos: o core aceita a pasta com os
dados (ex.: `/user/games/bass`) ou um arquivo `.scummvm`.

### 1.3 PCSX2 (LRPS2): carrega, falta a BIOS — e o r5 aceita o ES 3.1

```text
$ pcsx2_libretro.so (buildbot, 11,0 MB; NEEDED: libm, libc, ld)
[libretro ERROR] Could not find any valid PS2 BIOS File in
                 "/user/retroarch/.config/retroarch/system/pcsx2/bios".
[ERROR] [Content] Falha ao carregar o conteúdo.
```

A BIOS é **obrigatória** e é conteúdo da Sony (dump do aparelho de quem joga) —
não vem na imagem nem no core. O caminho é
`<HOME>/.config/retroarch/system/pcsx2/bios`, que com o `HOME=/user/retroarch`
do `giochi-retro --rodar` é `/user/retroarch/.config/retroarch/system/pcsx2/bios`.

O core pede `RETRO_HW_CONTEXT_OPENGLES_VERSION` **3.1** (`libretro/main.c`),
depois de achar a BIOS. O RetroArch tem de ser compilado com
`--enable-opengles3_1`; medido com um core-sonda que faz o mesmo pedido:

| RetroArch | Resultado |
| --- | --- |
| r4 (antes) | `[ERROR] [HW] Requesting OpenGLES3.1 context, but RetroArch is compiled against a lesser version. Cannot use HW context.` → o LRPS2 cai no renderizador de software |
| **r5** (`--enable-opengles3_1`) | `[INFO] [HW] Requesting OpenGLES3.1 context.` |

O renderizador GLES do LRPS2 exige `GL_EXT_shader_io_blocks` (ou
`GL_OES_shader_io_blocks`) e `glDrawElementsBaseVertex` (`GSDeviceOGL.c:668`,
`:726`); se faltar, ele registra o erro e cai no software. **Não foi medido**
quais dessas extensões o panfrost Mesa 24.0.9 do X55 expõe (não havia BIOS nem
aparelho ligado) — quando houver, o log do core diz qual caminho foi usado.
Para forçar o software, a opção do core é `pcsx2_renderer = "Software (SW)"`
no `.opt` (`ParaLLEl PS2/ParaLLEl PS2.opt`).

### 1.4 Vita3K, Citra/Azahar e Cemu: os bloqueios medidos

| Emulador | O que o core pede | O que a imagem/RetroArch tem | Conclusão |
| --- | --- | --- | --- |
| **Vita3K** | Vulkan (1.1) ou OpenGL Core 4.4; firmware `psvita-*.PUP` | GLES 3.1; RetroArch da imagem é `--disable-vulkan`; PanVK 1.3 habilitado na Bifrost v7 desde 26/12/2026 (`docs/avaliacao-panvk.md`), mas ainda sem app que o use | **bloqueado** |
| **Citra** (buildbot) | OpenGL Core 4.3 | GLES 3.1 | **bloqueado** |
| **Azahar** (sucessor do Citra) | com `USING_GLES`: `RETRO_HW_CONTEXT_OPENGLES3` **3.2** (`src/citra_libretro/citra_libretro.cpp:579-581`); sem: OpenGL 4.3; Vulkan opcional; **tem renderizador de SOFTWARE** | panfrost Mesa 24.0.9 reporta **OpenGL ES 3.1**; não há build Linux aarch64 do Azahar (releases `2128.0-alpha1`: linux-x86_64, android-arm64, macos, windows, ios, tvos — **sem** linux-aarch64); `USING_GLES` só é ligado no CMake para Android (`src/citra_libretro/CMakeLists.txt:72-73`) | **bloqueado em GL; RODA em software** (§1.5) |
| **Cemu** | Vulkan ou OpenGL 4.5; `libudev.so.1`; não há release aarch64 oficial | `libudev` ausente; RetroArch sem Vulkan; GLES 3.1 | **bloqueado** |

O Cemu é MPL-2.0 (licença compatível com a imagem), mas a pergunta do dono do
projeto — "não sei se terá versão disponível" — tem resposta medida: **não há
build aarch64 oficial**, e o core do buildbot não carrega (`libudev.so.1`
ausente) nem teria contexto gráfico.

Para Azahar, mesmo compilando do fonte com `USING_GLES`, o pedido é ES **3.2**
e o panfrost desta árvore entrega **3.1** (`GL_VERSION = OpenGL ES 3.1 Mesa
24.0.9`, medido no §12.89). O fonte, porém, tem renderizador de **software** —
e foi assim que ele saiu do bloqueio: §1.5.

## 1.5 Azahar (3DS): compilado do fonte, em renderizador de SOFTWARE

Fechamento do bloqueio do §1.4. O release `2128.0-alpha1` (15/12/2026) não tem
binário Linux aarch64, o `citra` do buildbot pede OpenGL de desktop 4.3 e o
caminho GLES do Azahar pede **ES 3.2** (só Android, `USING_GLES`). O que o
fonte tem — e o aparelho suporta — é o **renderizador de software**
(`video_core/renderer_software`, opção `ENABLE_SOFTWARE_RENDERER`).

| Peça | O que faz |
| --- | --- |
| `scripts/azahar-build.sh` | baixa o `azahar-unified-source-2128.0-alpha1.tar.xz` (43,3 MB, sha256 `eb14904a…`; traz os submódulos), configura com `-DENABLE_LIBRETRO=ON -DENABLE_OPENGL=OFF -DENABLE_VULKAN=OFF -DENABLE_SOFTWARE_RENDERER=ON -DENABLE_LTO=OFF -DENABLE_TESTS=OFF`, compila o alvo `azahar_libretro` e empacota |
| `out/azahar/azahar-aarch64-r2.tar.gz` | `retroarch/cores/azahar_libretro.so` + `.sha256` + `LEIA-ME.txt` (tar determinístico) |
| `giochi-3ds` | o wrapper: `--status`, `--instalar [pacote]`, `--jogos` (`.3ds/.cia/.cci/.app/.3dsx`), `--rodar <jogo\|numero>`, `--log` |

O **gate das opções** lê o `CMakeCache.txt` e exige `ENABLE_SOFTWARE_RENDERER=ON`,
`ENABLE_OPENGL=OFF` e `ENABLE_VULKAN=OFF` — `-D` de variável inexistente vira
`UNINITIALIZED` no cache e passaria calado (§12.90). Os **gates do artefato**
perguntam pela consequência: o blitter do software está no binário (string de
`sw_blitter.cpp`), **nenhum** símbolo `gl*`/`egl*`/`vk*`/`SDL*`/`X11*`
indefinido sobrou, e o `NEEDED` é só `libstdc++.so.6 libm.so.6 libmvec.so.1
libgcc_s.so.1 libc.so.6 ld-linux-aarch64.so.1` — todas no `target/` do X55
(`libmvec` inclusive).

Medido no host (`qemu-aarch64-static`, 22/12/2026):

```text
# RetroArch 1.22.2 r5, 3DShell.3dsx (homebrew)
[Core] Geometry: 400x480, Aspect: 0.833, FPS: 60.00, Sample rate: 32728.00 Hz.
[Environ] SET_PIXEL_FORMAT: XRGB8888.
Shared Font file missing. Loading open source replacement from memory

# frontend mínimo (retro_init / retro_load_game / 60x retro_run)
frames=60 max=400x480 pixel_nao_preto=21598
```

O `3dsx` é carregado direto pelo core (`FileType::THREEDSX` em
`src/core/loader/loader.cpp:62`), e o Azahar substitui a fonte de sistema pela
embutida (open source) quando ela falta — não é preciso dump de NAND para
homebrew.

**O que isso significa na prática:** o core **não usa a GPU**. A emulação do
3DS fica toda na CPU (4× Cortex-A55 no X55) — jogos 2D e homebrew são o alvo;
jogos 3D ficam lentos. Medido no X55 em 22/12/2026 (§1.6): o 3DShell a 400×480
deu **13,7–14,5 fps** no renderizador de software.

## 1.6 Medido no X55 em 22/12/2026 (o aparelho foi conectado na mesma noite)

A imagem do X55 é a de 20/12 (`commit=d78628b`), anterior a estes commits: os
wrappers novos foram copiados por SSH (`.novo` + `mv`, atômico — §12.99-A) e o
RetroArch **r5** foi instalado com `giochi-retro --instalar` (o cartão tinha o
runtime de 03/12, cujo cfg ainda tinha `video_driver = "glcore"` sem o
`video_context_driver = ""`). Os cores foram instalados por
`giochi-3ds --instalar` / `giochi-retro --instalar-core`.

| Core | Como | Resultado no X55 |
| --- | --- | --- |
| **Azahar (3DS)** | `giochi-3ds --rodar 1` (3DShell.3dsx, 1 985 040 B) com o DRM liberado | roda: `[Core] Geometry: 400x480, Aspect: 0.833, FPS: 60.00`, `[KMS] New FB: 720x1280`, opções salvas em `/user/retroarch/.config/retroarch/config/Azahar/Azahar.opt`; ficou no ar até o `timeout` (rc 143) |
| **Azahar — throughput do software** | frontend mínimo (sem DRM, `clock_gettime`): `60` e `300` `retro_run()` | **60 quadros em 4 127 ms (14,5 fps); 300 em 21 908 ms (13,7 fps)**, 400×480, `pixel_nao_preto=21598` |
| **Flycast GLES3** | `giochi-dc --rodar 2` (Crazy Taxi 2 `.gdi`), `drm-capture` em 22 s | `[HW] Requesting OpenGLES3 context.`, `Did not load bios, using reios`, `REIOS: Booting up`, `OpenGL ES 3.1 Mesa 24.0.9`, `Geometry: 640x480, FPS: 59.83`; captura: `crtc 50: fb 56 720x1280 pitch=2880`, `conteudo: 540 de 1280 linhas, 720 de 720 colunas`, `bandas VERTICAIS` (o 4:3 em paisagem 720×540 no buffer retrato, sem rotação — igual ao `glcore` do RetroArch, §12.102); RGB médio 82/64/10, 59,7% escuro; ficou no ar até o `timeout` (rc 143). O `[libretro ERROR] Unable to find bios…` é do `msgboxf` do Flycast e é **não-fatal** — o core segue para o HLE |
| **ScummVM** | `giochi-scummvm --rodar 1` (`/user/games/bass`) | escolheu `sky:sky — Beneath a Steel Sky (v0.0372 CD/DOS)`; o core pediu GL de desktop, o RetroArch (GLES) recusou e ele seguiu no renderizador de software; `Geometry: 1280x720`, panfrost ES 3.1; ficou no ar até o `timeout` (rc 143) |
| **PCSX2 (LRPS2)** | `giochi-retro --instalar-core /tmp/pcsx2_libretro.so.zip` | core de 11 039 816 B instalado; `giochi-ps2 --status` OK e **BIOS ausente** (como esperado — sem ela o wrapper recusa o `--rodar`) |

Antes disto o cartão tinha `scummvm_libretro.so`, `pcsx2_libretro.so` e
`flycast_libretro.so` do buildbot com **0 byte** (o `--status` acusava "NÃO é
ELF64 aarch64" — e estava certo: um arquivo vazio não é ELF).

**O que o fps do Azahar diz:** ~14 fps no 3DShell (um menu 2D a 400×480) com a
CPU inteira. É o teto do renderizador de software no Cortex-A55; jogos 3D ficam
abaixo disso. O PPSSPP do X55 entrega 60 fps porque usa a GPU (G52). O homebrew
não tem a carga de um jogo comercial, e nenhum jogo comercial de 3DS foi
testado.

## 1.7 Java ME (J2ME): `.jar` e `.jad` pelo FreeJ2ME

Diferente dos demais, o FreeJ2ME **não está no buildbot** (`freej2me_libretro.so.zip`
→ 404 em 29/12/2026) e é **GPL-3.0-or-later**; além disso o core C precisa da
metade Java (`freej2me-lr.jar`) e de um **JRE embutido** (`jre.tar.gz`, Temurin
17 aarch64, 46,1 MB). Por isso há um pacote próprio
(`out/j2me/freej2me-aarch64-r3.tar.gz`, gerado por `scripts/j2me-build.sh`),
um wrapper próprio (`giochi-j2me`) e um documento próprio:
[`docs/j2me.md`](j2me.md).

O que foi medido no host (29/12/2026, JRE 17 x64):

- jar determinístico: 529 262 B (400 classes de 317 fontes, `javac --release 17`);
- core `freej2me_libretro.so` 115 080 B, `NEEDED` só com
  `libstdc++/libm/libgcc_s/libc/ld-linux-aarch64` (todas no `target/` do X55);
- pipeline core↔jar↔JRE: `+READY`, frame `0xFE`/240×320, 230 400 bytes RGB,
  76 703 pixels vermelhos e 97 brancos (MIDlet mínimo compilado com
  `javac --release 8`; com `--release 17` o ASM antigo do FreeJ2ME quebra com
  `ClassFormatError: Nest-host ...`);
- `.jad` **não** é lido pelo core (`valid_extensions = "jar"`): o `giochi-j2me`
  lê `MIDlet-Jar-URL` e passa o `.jar` resolvido ao RetroArch; URL remota é
  recusada.

Medido no R35S em 30/12/2026 com o pacote **r3** (JRE repacotado sem
symlink/hardlink + `lib/fontconfig.properties`, §1.8 e `docs/j2me.md` §7): o
MIDlet mínimo (`TestMidlet.jar`) abre, desenha em 240x320 e anima (2,34% dos
pixels mudaram entre duas capturas). O `.jar` Java SE de desktop do pack
(ShatteredPD) é **recusado** pelo wrapper antes de chamar o RetroArch. O que
segue sem medição: fps, RAM do JVM, áudio, controle e o tempo exato do
desempacotamento do JRE (~136 MB).

## 1.8 R35S (Cortex-A35, ARMv8.0): os pacotes refeitos com o toolchain ARMv8.0 (30/12/2026)

Os pacotes de emulador tinham sido construídos com o toolchain do **X55**
(`--with-cpu=cortex-a55`, ARMv8.1) e no **R35S** (RK3326, Cortex-A35, ARMv8.0)
morriam com `undefined instruction` (SIGILL, exit 132):

```text
retroarch[5144]: unhandled exception: undefined instruction in retroarch[56ab74,...]
  → ldapr x1, [x20]   (RCpc; spirv_cross::CompilerGLSL::replace_illegal_names)
PPSSPPSDL         → undefined instruction in libSDL3.so.0[3d14c] (swpa em SDL_LockSpinlock)
parallel_n64      → undefined instruction no core (rc 132)
flycast           → travava no handler de SIGSEGV do dynarec ("was not in a vram") e morria em 133
```

Contagem de instruções ARMv8.1+ (LSE/RCpc: `ldapr`/`ldadd*`/`ldclr*`/`ldset*`/`swp*`/`cas*`)
nos binários do X55: RetroArch r5 **34**, PPSSPPSDL **2803**, libSDL3 **11**,
N64 **117**, Azahar **17725**, Flycast **345**, FreeJ2ME **0**. O
`retroarch-build.sh`, `ppsspp-deps.sh`/`ppsspp-build.sh`, `parallel-n64-gles-build.sh`,
`flycast-gles-build.sh`, `azahar-build.sh` e `j2me-build.sh` aceitam o aparelho
como argumento; construir com **`r35s`** gera código ARMv8.0, que roda nos
**dois** SoCs (A35 e A55). As únicas instruções ARMv8.1 que sobram em cada
binário são 2–18 dentro das IFUNC `__aarch64_*` do libgcc/glibc, escolhidas em
tempo de execução por HWCAP (seguras no A35). Comando de verificação usado:

```sh
OD=~/.cache/giochi-system/work/r35s/build/host/bin/aarch64-buildroot-linux-gnu-objdump
$OD -d <binário> | grep -cE '^\s*[0-9a-f]+:\s+[0-9a-f]+ \s+(ldapr|ldapur|ldadd\w*|ldclr\w*|ldeor\w*|ldset\w*|swp\w*|stadd\w*|cas\w*)'
```

O gate `scripts/lib/verifica-lse.mjs` faz essa checagem em cada build e reprova
instrução LSE fora das IFUNC `__aarch64_*` (inclui o binário stripado do
Azahar, reconhecendo o padrão de fallback `cbz`+`ret` do libgcc) — ver
`AGENTS.md` §12.114-F.

Pacotes novos (todos construídos com `r35s`):

| Pacote | Revisão | Tamanho | sha256 |
| --- | --- | ---: | --- |
| `retroarch-1.22.2-aarch64-r6.tar.gz` | r5→**r6** | 6 470 238 B | `7e76d462064d350b49f7427474e6edad4a6c56762671bf512598d0a485102c73` |
| `ppsspp-2.0.1-aarch64-r3.tar.gz` | r2→**r3** | 22 MB | `77dcc3a28b2eee860885fb76118ef7fc72158fdb0ffa0bd30f0e5f69e0152da0` |
| `parallel-n64-gles-aarch64-r2.tar.gz` | r1→**r2** | 2 423 000 B | `edc194737f1f80e31f7cd160b3c2de54a2df236f2f7ae627ce2adefe3b52b67a` |
| `flycast-gles-aarch64-r2.tar.gz` | r1→**r2** | 2 702 797 B | `0166454968689d12948e93fe44c75e9a7285476ce2ef085eba25a6e2aece477f` |
| `azahar-aarch64-r2.tar.gz` | r1→**r2** | 10 379 835 B | `c3bd9c662bbb859dadf491c586338fb2b34f8d14d436bf6e28196751342813df` |
| `freej2me-aarch64-r3.tar.gz` | r1→r2→**r3** | 45 960 674 B | `7faf8e287165b44962b5c7605fb17f80dcc6226e59bf7f4b4ba5e5b9bb8d94f2` |

Medido no R35S em 30/12/2026 (imagem `main-9a78acd`, DRM liberado, capturas
pelo `scripts/drm-capture` + `captura-analisar.py`):

| Emulador | Jogo | Resultado |
| --- | --- | --- |
| RetroArch r6 (glcore) | NES Contra, GBA Minish Cap, MD UMK3, NDS NSMB (melonDS) | rodam e animam; NDS 256x384 · 59,9 fps |
| PPSSPP 2.0.1 r3 | Monster Hunter Portable 3rd (ISO 1,8 GB) | `PPSSPP 2.0.1`, `SDL video driver: kmsdrm`, SDL 3.4.22, 16:9 em 640x480 (362 linhas), **75,3%** dos pixels mudaram entre capturas |
| parallel-n64 r2 | Super Mario 64 (USA) | `SET_SYSTEM_AV_INFO: 640x480, FPS 60.02`, 26,9% animado, 94% de altura |
| Flycast GLES3 r2 | Crazy Taxi 2 (USA).gdi (reios) | `SET_SYSTEM_AV_INFO 640x480, FPS 59.94`, 0,67% animado, tela cheia, sem o SIGSEGV do dynarec |
| Azahar r2 (software) | 3DShell.3dsx | `Geometry 400x480`, tela desenhada (400 colunas de 640); imagem estática sem input (0,00% entre capturas) |
| FreeJ2ME r3 | `TestMidlet.jar` (MIDlet mínimo) | `SET_GEOMETRY 240x320`, animou 2,34%, rodou 52 s até o `timeout` (rc 143) |

Notas do caminho no R35S:

- **exFAT em `/user`**: não há symlink, e o `tar` do busybox **aborta** em
  symlink/hardlink. O JRE do FreeJ2ME era o único caso (r2: repacotado com
  `--dereference --hard-dereference`), e o `giochi-j2me --instalar` agora
  instala o pacote r3 que já leva o JRE sem links.
- **AWT sem fontconfig**: o Temurin aarch64 não traz `libfontconfig`, a imagem
  não tem `/etc/fonts`; o FreeJ2ME morre em `Fontconfig head is null` até o
  `lib/fontconfig.properties` (DejaVu de `/usr/share/fonts/dejavu`) entrar no
  JRE (r3).
- **`.jar` Java SE ≠ MIDlet**: o ShatteredPD do pack é Java SE de desktop
  (`Main-Class`), não MIDlet; o `giochi-j2me` recusa pelo manifesto antes de
  chamar o RetroArch (antes o core fazia NPE + segfault).
- **`wc -c` é leitura do arquivo inteiro**: em exFAT um ISO de 1,8 GB levava
  **55 s** em `wc -c` e o `giochi-psp --jogos` ficava pendurado. Trocado por
  `ls -ln | awk 'NR==1 {print $5}'` em `giochi-psp`, `giochi-ds`,
  `giochi-retro` e `core-libretro.sh` (teste `tests/tamanho-arquivo.test.mjs`).
- **`Crazy Taxi 2.zip` é 7z** (não zip): extraído com o `7zzs.aarch64` do
  PortMaster para `/user/roms/dc/Crazy Taxi 2 (USA)/`. As ROMs foram movidas de
  `/user/games/roms/<console>/` para `/user/roms/<console>/`, que é o caminho
  que o launcher e os wrappers leem.

## 1.9 Medido no X55 em 30/12/2026 com os pacotes ARMv8.0

Os mesmos pacotes do §1.8 (toolchain **r35s**, ARMv8.0 — base comum A35/A55)
instalados no **X55** (Cortex-A55, Mali-G52 r1, Mesa 24.0.9, painel 720x1280
retrato com `rotation = 270`, imagem `main-9a78acd` de 27/12) **rodam também
no A55** — a compatibilidade é para baixo, não para cima. Cada binário foi
conferido por sha256 contra o `out/` antes de rodar. Resultado com o DRM
liberado (`dev-free-console`) e capturas por `drm-capture` + `captura-analisar`:

| Emulador | Jogo | Resultado no X55 |
| --- | --- | --- |
| RetroArch r6 (`glcore`) | NES Contra (fceumm) | abre e anima, 2,72% dos pixels entre capturas |
| RetroArch r6 (`glcore`) | GBA Minish Cap (mgba) | `Geometry 240x160 · 59,73 fps`, animou 38,47% |
| RetroArch r6 (`glcore`) | MD UMK3 (genesis_plus_gx) | `Geometry 256x192 · 59,92 fps`, desenha |
| RetroArch r6 (`glcore`) | NDS NSMB (melonDS) | `Geometry 256x384 · 59,90 fps`, animou 74,75% |
| parallel-n64 r2 | Super Mario 64 | `Requesting OpenGLES3 context`, `Geometry 640x480 · 60,02 fps`, vista **1280x720 cheia**, animou 95,46% |
| Flycast GLES3 r2 | Crazy Taxi 2 (reios) | `Geometry 640x480 · 59,83 fps`, 540/1280 linhas no buffer (720 de largura), 0,28% animado, **sem SIGSEGV** do dynarec |
| Azahar r2 (software) | 3DShell.3dsx | 864/1280 linhas × 720 colunas (400×480), imagem estática sem input (0,00%) |
| FreeJ2ME r3 | `TestMidlet.jar` | **JRE sem links desempacotou no exFAT do X55**, `SET_GEOMETRY 240x320`, animou 3,01% |
| PPSSPP 2.0.1 r3 | Monster Hunter Portable 3rd | `SDL video driver: kmsdrm`, `PPSSPP 2.0.1`, vista **1280x720 cheia** (1270/1280 linhas, 720/720 colunas), animou **87,55%** |

O `ShatteredPD` (Java SE de desktop) também foi **recusado** pelo `giochi-j2me
--rodar` no X55 (manifesto sem `MIDlet-N`), e o `giochi-ps2` recusou o `.iso`
sem BIOS — os dois como esperado.

**A rotação que o `glcore` não faz, e o `gl` + `gl_sdl` que faz (jogo, não só
menu).** O `glcore` desenha no buffer retrato 720x1280 sem girar — o conteúdo
sai como 720x480 no buffer (paisagem escalada para caber na largura; o usuário
em paisagem vê deitado). É o comportamento documentado em `docs/retroarch.md`
§5-A: o `glcore` usa KMS/EGL próprio e não passa pelo patch de rotação do SDL2.
Medido agora com um **core rodando** (GBA, mgba) e o overlay
`video_driver = "gl"` + `video_context_driver = "gl_sdl"`:

```text
INFO: KMSDRM: painel 'Left Side Up' -> apresentar girado 270 graus
INFO: KMSDRM: apresentando em 1280x720 (o painel e' 720x1280)
INFO: KMSDRM: FBO de 1280x720 criado para o app
[INFO] [GL] Found GL context: "gl_sdl".
[INFO] [GL] Vendor: Mesa, Renderer: Mali-G52 r1 (Panfrost).
[INFO] [GL] Version: OpenGL ES 3.1 Mesa 24.0.9.
[INFO] [Core] Geometry: 240x160, Aspect: 1.500, FPS: 59.73
```

Captura da vista: 1280x720, **100% de conteúdo em x e em y**, animou 9,32%,
`rc=0` (o TERM do timeout encerrou limpo). O `giochi-retro --rodar` continua
com `glcore` (o cfg do pacote não muda): a receita para um jogo girado é o
cfg do usuário com `gl` + `gl_sdl` (ou o overlay do launcher), como o
`docs/retroarch.md` §5-A já dizia — a diferença é que agora está medido com
jogo, não só com o menu RGUI.

## 2. O RetroArch r5 (→ r6 para o R35S)

`scripts/retroarch-build.sh` passou de `r4` para **`r5`**:

| Mudança | Por quê |
| --- | --- |
| `--enable-opengles3_1` | o LRPS2 pede ES 3.1 versionado; sem `HAVE_OPENGLES3_1` o `runloop.c` recusa e o core cai no software |
| `video_context_driver = ""` no cfg do sistema | o `gl_sdl` do cfg do usuário vazava para o `glcore` e o core morria em `GLSL 0.00 is not supported` |
| `RA_PKG_REV` = `r5` | o nome do pacote carrega a revisão de empacotamento, como o PPSSPP (`-r1`/`-r2`) |

O pacote local `out/retroarch/retroarch-1.22.2-aarch64-r5.tar.gz` (sha256
`fbfe9432…`) foi gerado e conferido (`config.h` com `#define HAVE_OPENGLES3_1 1`;
cfg com `video_context_driver = ""`). O `--appendconfig` do RetroArch aceita
vários arquivos separados por `|` (`configuration.c:3875-3895`) — o overlay dos
cartões do launcher (`gl` + `gl_sdl`) continua vencendo, porque vem depois.

## 3. O que o `giochi-system` entrega no aparelho

| Peça | Papel |
| --- | --- |
| `device/common/rootfs-overlay/usr/lib/giochi/core-libretro.sh` | a lógica comum dos quatro wrappers (status, instalar, jogos, rodar, log) — uma cópia só (§12.49) |
| `giochi-dc` | Dreamcast/Flycast GLES3: `--instalar [pacote.tar.gz]`, `--jogos` (`.gdi/.cue/.chd/.cdi/.m3u`), `--rodar <jogo\|numero>`, `--status`, `--log` |
| `giochi-scummvm` | ScummVM: `--instalar` (buildbot), `--jogos` (pastas com dados e `.scummvm`), `--rodar`, `--status`, `--log` |
| `giochi-ps2` | PS2/LRPS2: `--instalar` (buildbot), `--jogos` (`.iso/.chd/.m3u/.cue/.img/.elf`), `--rodar` (recusa sem BIOS), `--status` (diz se a BIOS está lá), `--log` |
| `giochi-3ds` | 3DS/Azahar em **software**: `--instalar [azahar-aarch64-r2.tar.gz]` (pacote próprio), `--jogos` (`.3ds/.cia/.cci/.app/.3dsx`), `--rodar`, `--status` (diz que não usa a GPU e avisa do `citra_libretro.so` do buildbot), `--log` |
| `giochi-j2me` | Java ME (`.jar` e `.jad` pelo FreeJ2ME): `--instalar [freej2me-aarch64-r3.tar.gz]` (pacote próprio com core + jar + JRE 17), `--jogos` (`.jar`, e `.jad` sem `.jar` de mesmo nome), `--rodar` (resolve `MIDlet-Jar-URL` do `.jad`), `--tela/--fps/--teclado/--som/--rotacao/--reset` (`.opt`), `--status`, `--log` — ver [`docs/j2me.md`](j2me.md) |
| `giochi-retro --instalar-core <nome\|zip\|tar.gz>` | instala um core avulso: baixa do buildbot aarch64, confere ELF64/aarch64 e NEEDED (`ldd`), ou extrai um pacote local (e imprime o wrapper correspondente); **recusa** nomeadamente `flycast` (buildbot), `vita3k`, `cemu`, `citra`, `azahar` (agora com o ponteiro para o pacote de software) e `freej2me` (404; ponteiro para o pacote nosso) |
| `giochi-retro --status` | além do de sempre: acusa cfg sem `video_context_driver = ""` (o defeito do gl_sdl) e diz `giochi-retro --cores` |
| `giochi-retro --cores` | agora também escreve `video_context_driver = ""` (conserta cfg r4 sem reinstalar o runtime) |

Os cinco wrappers **delegam o `--rodar` ao `giochi-retro --rodar`** (DRM
exclusivo, log com flush, órfão, `SDL_GAMECONTROLLERCONFIG` e `HOME=/user/retroarch`
ficam num lugar só). O `--rodar <numero>` usa a **mesma** função de listagem do
`--jogos` — se divergissem, `--rodar 2` abriria outro jogo (§12.94).

`giochi-retro --rodar` usa o `glcore` (sem rotação no X55: 720×540 no buffer
retrato, §12.102); os cartões do launcher usam o overlay `gl` + `gl_sdl` que
gira pelo patch do SDL2. Os wrappers seguem o caminho `glcore`.

## 4. Como instalar e usar

```sh
# Flycast (pacote GLES3, gerado por scripts/flycast-gles-build.sh)
scp out/flycast/flycast-gles-aarch64-r2.tar.gz root@10.55.0.2:/tmp/
ssh root@10.55.0.2 'giochi-retro --instalar-core /tmp/flycast-gles-aarch64-r2.tar.gz'
ssh root@10.55.0.2 'giochi-dc --status && giochi-dc --jogos'
ssh root@10.55.0.2 'giochi-dc --rodar 2'

# ScummVM e PCSX2: core do buildbot, precisa de rede no aparelho
ssh root@10.55.0.2 'giochi-retro --instalar-core scummvm'   # 150 MB
ssh root@10.55.0.2 'giochi-retro --instalar-core pcsx2'     # 11 MB
ssh root@10.55.0.2 'giochi-scummvm --rodar "/user/games/bass"'
# PS2: antes, copie a BIOS para /user/retroarch/.config/retroarch/system/pcsx2/bios
ssh root@10.55.0.2 'giochi-ps2 --status && giochi-ps2 --rodar "/user/games/jogo.iso"'

# Azahar (3DS, renderizador de SOFTWARE — pacote próprio, gerado por scripts/azahar-build.sh)
scp out/azahar/azahar-aarch64-r2.tar.gz root@10.55.0.2:/tmp/
ssh root@10.55.0.2 'giochi-retro --instalar-core /tmp/azahar-aarch64-r2.tar.gz'
ssh root@10.55.0.2 'giochi-3ds --status && giochi-3ds --jogos'
ssh root@10.55.0.2 'giochi-3ds --rodar 1'

# Java ME (J2ME — pacote próprio com core + freej2me-lr.jar + JRE 17, gerado por scripts/j2me-build.sh)
scp out/j2me/freej2me-aarch64-r3.tar.gz root@10.55.0.2:/tmp/
ssh root@10.55.0.2 'giochi-j2me --instalar /tmp/freej2me-aarch64-r3.tar.gz'
ssh root@10.55.0.2 'giochi-j2me --status && giochi-j2me --jogos'
ssh root@10.55.0.2 'giochi-j2me --rodar 1'
```

O RetroArch tem de ser o **r5** (X55, ARMv8.1) ou o **r6** (r35s/ARMv8.0, que
roda nos dois) para o LRPS2 (ES 3.1) e para o ScummVM (`video_context_driver`
vazio): `giochi-retro --instalar <r5|r6.tar.gz>`.

## 5. O que NÃO foi medido

- **Desempenho no RK3566**: só o Azahar tem número (13,7–14,5 fps no 3DShell a
  400×480, renderizador de software, §1.6). Flycast, ScummVM e PPSSPP não
  tiveram fps medido no X55 — só carregaram e ficaram no ar até o `timeout`.
- **PCSX2 com BIOS e jogo**: não havia BIOS. E as extensões GLES do panfrost que
  o renderizador GL do LRPS2 exige (`GL_EXT_shader_io_blocks`,
  `glDrawElementsBaseVertex`) não foram lidas no aparelho.
- **Flycast com jogo desenhando até o menu** (só o boot do REIOS com Crazy
  Taxi 2, `Geometry 640x480`; sem captura de quadro).
- **Azahar com jogo comercial ou jogo 3D**: o número é do 3DShell (homebrew
  2D); um jogo 3D fica abaixo disso. Os dados do 3DS (nand/sdmc) ficam em
  `/user/retroarch/.config/retroarch/saves/Azahar/Azahar`.
- **Vita3K/Cemu** — bloqueados antes de qualquer tentativa de jogo (Vulkan/GL e
  libudev/firmware).
- **Java ME (J2ME) no aparelho**: o MIDlet mínimo abriu e animou no R35S e no
  X55 (§1.8 e §1.9, `docs/j2me.md` §7); fps, RAM do JVM, áudio, controle e um
  jogo MIDlet real continuam sem medição. No **X35H** nada rodou com o r6/r3.
- **A imagem de release não tem estes wrappers**: o cartão do X55 recebeu os
  wrappers e o r5 por SSH; ela é de 20/12 (`d78628b`). O próximo build do
  `main` os inclui.

O que fica preso nos testes: `tests/flycast-gles.test.mjs` (fonte/commit/hash,
patch, flags, gates no artefato, GPL fora da imagem), `tests/azahar-build.test.mjs`
(fonte/tag+hash, flags de software, gates de artefato, GPL fora da imagem, fecho
do build sem invocar o Azahar, wrapper `giochi-3ds`) e
`tests/emuladores-libretro.test.mjs` (os quatro wrappers: status, jogos,
`--rodar <numero>` com espaços, BIOS do PS2, recusa do flycast do buildbot).
