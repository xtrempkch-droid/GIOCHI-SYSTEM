# Emuladores por core libretro: Flycast, PCSX2, ScummVM, Vita3K, Azahar e Cemu

Medição de 22/12/2026 (X55 e host com `qemu-aarch64-static`). Todos são **apps
de terceiros**: GPL/MPL vão para `/user`, fora da imagem assinada (§15), e o
`giochi-system` entrega o runtime (RetroArch) e os wrappers, não os cores.

> **Resumo:** **Flycast** roda (core GLES3 próprio), **ScummVM** roda (core do
> buildbot; o runtime r5 corrige o `gl_sdl` que o quebrava), **PCSX2/LRPS2**
> carrega e só falta a BIOS do PS2 (conteúdo da Sony; o r5 aceita o ES 3.1 que
> ele pede). **Vita3K**, **Azahar (3DS)** e **Cemu** estão **bloqueados** por
> camada gráfica medida — os motivos estão abaixo, cada um com o número.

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
| `azahar` | — | — | **não existe no buildbot** (404) |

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
  `b0dfc2e4…`) e empacota `out/flycast/flycast-gles-aarch64-r1.tar.gz`
  (**2,7 MB**, core **33,5 MB**, sha256 `ea6537ed…` (tar determinístico: recompilar dá o mesmo hash)).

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
| **Vita3K** | Vulkan (1.1) ou OpenGL Core 4.4; firmware `psvita-*.PUP` | GLES 3.1; RetroArch `--disable-vulkan`; panvk experimental e desligado (§12.103) | **bloqueado** |
| **Citra** (buildbot) | OpenGL Core 4.3 | GLES 3.1 | **bloqueado** |
| **Azahar** (sucessor do Citra) | com `USING_GLES`: `RETRO_HW_CONTEXT_OPENGLES3` **3.2** (`src/citra_libretro/citra_libretro.cpp:579-581`); sem: OpenGL 4.3; Vulkan opcional | panfrost Mesa 24.0.9 reporta **OpenGL ES 3.1**; não há build Linux aarch64 do Azahar (releases `2128.0-alpha1`: linux-x86_64, android-arm64, macos, windows, ios, tvos — **sem** linux-aarch64); `USING_GLES` só é ligado no CMake para Android (`src/citra_libretro/CMakeLists.txt:72-73`) | **bloqueado** |
| **Cemu** | Vulkan ou OpenGL 4.5; `libudev.so.1`; não há release aarch64 oficial | `libudev` ausente; RetroArch sem Vulkan; GLES 3.1 | **bloqueado** |

O Cemu é MPL-2.0 (licença compatível com a imagem), mas a pergunta do dono do
projeto — "não sei se terá versão disponível" — tem resposta medida: **não há
build aarch64 oficial**, e o core do buildbot não carrega (`libudev.so.1`
ausente) nem teria contexto gráfico.

Para Azahar, mesmo compilando do fonte com `USING_GLES`, o pedido é ES **3.2**
e o panfrost desta árvore entrega **3.1** (`GL_VERSION = OpenGL ES 3.1 Mesa
24.0.9`, medido no §12.89); além disso o projeto é grande e o build não foi
tentado — "não foi medido" fica registrado como lacuna, não como promessa.

## 2. O RetroArch r5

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
| `device/common/rootfs-overlay/usr/lib/giochi/core-libretro.sh` | a lógica comum dos três wrappers (status, instalar, jogos, rodar, log) — uma cópia só (§12.49) |
| `giochi-dc` | Dreamcast/Flycast GLES3: `--instalar [pacote.tar.gz]`, `--jogos` (`.gdi/.cue/.chd/.cdi/.m3u`), `--rodar <jogo\|numero>`, `--status`, `--log` |
| `giochi-scummvm` | ScummVM: `--instalar` (buildbot), `--jogos` (pastas com dados e `.scummvm`), `--rodar`, `--status`, `--log` |
| `giochi-ps2` | PS2/LRPS2: `--instalar` (buildbot), `--jogos` (`.iso/.chd/.m3u/.cue/.img/.elf`), `--rodar` (recusa sem BIOS), `--status` (diz se a BIOS está lá), `--log` |
| `giochi-retro --instalar-core <nome\|zip\|tar.gz>` | instala um core avulso: baixa do buildbot aarch64, confere ELF64/aarch64 e NEEDED (`ldd`), ou extrai um pacote local; **recusa** nomeadamente `flycast` (buildbot), `vita3k`, `cemu`, `citra` e `azahar` com o motivo medido |
| `giochi-retro --status` | além do de sempre: acusa cfg sem `video_context_driver = ""` (o defeito do gl_sdl) e diz `giochi-retro --cores` |
| `giochi-retro --cores` | agora também escreve `video_context_driver = ""` (conserta cfg r4 sem reinstalar o runtime) |

Os três wrappers **delegam o `--rodar` ao `giochi-retro --rodar`** (DRM
exclusivo, log com flush, órfão, `SDL_GAMECONTROLLERCONFIG` e `HOME=/user/retroarch`
ficam num lugar só). O `--rodar <numero>` usa a **mesma** função de listagem do
`--jogos` — se divergissem, `--rodar 2` abriria outro jogo (§12.94).

`giochi-retro --rodar` usa o `glcore` (sem rotação no X55: 720×540 no buffer
retrato, §12.102); os cartões do launcher usam o overlay `gl` + `gl_sdl` que
gira pelo patch do SDL2. Os wrappers seguem o caminho `glcore`.

## 4. Como instalar e usar

```sh
# Flycast (pacote GLES3, gerado por scripts/flycast-gles-build.sh)
scp out/flycast/flycast-gles-aarch64-r1.tar.gz root@10.55.0.2:/tmp/
ssh root@10.55.0.2 'giochi-retro --instalar-core /tmp/flycast-gles-aarch64-r1.tar.gz'
ssh root@10.55.0.2 'giochi-dc --status && giochi-dc --jogos'
ssh root@10.55.0.2 'giochi-dc --rodar 2'

# ScummVM e PCSX2: core do buildbot, precisa de rede no aparelho
ssh root@10.55.0.2 'giochi-retro --instalar-core scummvm'   # 150 MB
ssh root@10.55.0.2 'giochi-retro --instalar-core pcsx2'     # 11 MB
ssh root@10.55.0.2 'giochi-scummvm --rodar "/user/games/bass"'
# PS2: antes, copie a BIOS para /user/retroarch/.config/retroarch/system/pcsx2/bios
ssh root@10.55.0.2 'giochi-ps2 --status && giochi-ps2 --rodar "/user/games/jogo.iso"'
```

O RetroArch tem de ser o **r5** para o LRPS2 (ES 3.1) e para o ScummVM
(`video_context_driver` vazio): `giochi-retro --instalar <r5.tar.gz>`.

## 5. O que NÃO foi medido

- **Nada disto rodou no aparelho nesta data** (o X55 estava desconectado sem
  bateria, 22/12/2026). As medições de core são do host com
  `qemu-aarch64-static` (carregamento, contexto, geometria); o ScummVM no
  aparelho é da medição anterior (com r4 + cfg sem gl_sdl).
- **Desempenho no RK3566** (fps de Flycast, ScummVM, PCSX2) — nenhum número.
- **PCSX2 com BIOS e jogo**: não havia BIOS. E as extensões GLES do panfrost que
  o renderizador GL do LRPS2 exige (`GL_EXT_shader_io_blocks`,
  `glDrawElementsBaseVertex`) não foram lidas no aparelho.
- **Flycast com jogo de verdade desenhando no aparelho** (só o carregamento no
  host com Crazy Taxi 2).
- **Azahar compilado do fonte** — não foi tentado; o bloqueio medido é o ES 3.2
  contra o GLES 3.1 do panfrost e a ausência de build Linux aarch64.
- **Vita3K/Cemu** — bloqueados antes de qualquer tentativa de jogo (Vulkan/GL e
  libudev/firmware).

O que fica preso nos testes: `tests/flycast-gles.test.mjs` (fonte/commit/hash,
patch, flags, gates no artefato, GPL fora da imagem) e
`tests/emuladores-libretro.test.mjs` (os três wrappers: status, jogos,
`--rodar <numero>` com espaços, BIOS do PS2, recusa do flycast do buildbot).
