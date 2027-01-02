# Compat X11/Wayland: rodar jogos de desktop no aparelho

Jogos `arm64` publicados fora da loja (Godot 3, builds de itch.io, binários
GLX/Xorg) são produzidos para **X11 e/ou Wayland**, e a imagem do aparelho só
tem **KMSDRM**. Sem servidor gráfico, o jogo abre, tenta falar com o display e
morre — sem que a mensagem (`cannot open display`, `libGL.so.1: cannot open
shared object file`) aponte para a camada certa.

Este documento descreve o caminho para rodar esses jogos **sem mudar o padrão da
imagem** e sem uma lista de aparelhos: um fragmento opt-in, um wrapper que decide
pelo próprio ELF e o contrato com o empacotador `.giochi`.

## O caso que originou

O `satryn` (`satryn.arm64`) é um Godot 3.6.2 com `DT_NEEDED`:

```text
libXcursor.so.1 libXinerama.so.1 libXext.so.6 libXrandr.so.2 libXrender.so.1
libX11.so.6 libXi.so.6 libGL.so.1 libpthread.so.0 libdl.so.2 libm.so.6 libc.so.6
```

Ele fala **X11 + GLX**. Na imagem original (só KMSDRM) não há `libX11`, `libGL`
nem servidor X. Testado com um Xorg temporário no X55: rodou com
`--video-driver GLES2` (a 60 fps com `vblank_mode=0`); com GLES3 pedia
OpenGL 3.3 Core, que o Mesa 24.0.9 do aparelho não expõe. O Mesa 26.3.3
**ALFA** desta árvore (`GIOCHI_WITH_MESA_ALPHA=1`, ver
[`gpu-drivers.md`](gpu-drivers.md) §11 e [`avaliacao-panvk.md`](avaliacao-panvk.md))
tem o patch de GL 3.3 Core na Bifrost v7, mas **ainda não foi medido com o
satryn no aparelho**; no build compat **estável** (Mesa 24.0.9) o caminho é o
`--video-driver GLES2`, que rodou a 60 fps com Xorg temporário.

## Como funciona

```text
launcher (GIOCHI-APP, KMSDRM) → entrypoint do .giochi → giochi-compat <jogo>
                                                         │
      lê DT_NEEDED com giochi-elf-needs                  │
      ├─ libX11 / libxcb / libGL / libwayland-client ───► cage -- giochi-compat-filho <jogo>
      │                                                     (cage abre o DRM, sobe o Xwayland,
      │                                                      o jogo vira cliente X11/Wayland)
      └─ libSDL2 (o do aparelho só tem KMSDRM) / nativo ──► exec <jogo> (KMSDRM direto)
```

### `GIOCHI_WITH_COMPAT=1` (imagem)

```bash
GIOCHI_WITH_COMPAT=1 bash scripts/build-device.sh powkiddy-x55
```

Liga dois fragmentos, nesta ordem:

| Fragmento | O que traz |
| --- | --- |
| `config/godot.fragment` | `cage` (compositor Wayland quiosque), `wlroots`, `wayland`, `wayland-protocols`, `libxkbcommon`, `eudev` (troca o `/dev` de mdev para udev) |
| `config/compat.fragment` | `BR2_PACKAGE_XORG7`, `WLROOTS_XWAYLAND`, `XWAYLAND`, `MESA3D_OPENGL_GLX`, `LIBEPOXY` (glamor), `LIBXCB`/`XCB_UTIL_WM`, `XORGPROTO` e as libs X11 (`libX11`, `libXext`, `libXcursor`, `libXinerama`, `libXrandr`, `libXrender`, `libXi`, `libXxf86vm`, `libXcomposite`, `libXdamage`, `libXfixes`) |

O `GIOCHI_WITH_COMPAT` liga o fragmento do Godot sozinho: sem cage/udev/Wayland
o Xwayland não tem compositor, e o `olddefconfig` descartaria os símbolos do
compat em silêncio (o `assert-config` reprovaria o build).

**Não é incremental.** Como o `godot.fragment`, troca o gerenciamento de `/dev`
para eudev; o build recusa `GIOCHI_SYSTEM_KEEP_WORK=1` junto com
`GIOCHI_WITH_COMPAT=1` (mesmo motivo do §12.27: o `target/` de um build com mdev
não tem `/lib/udev/`).

**Onde faz sentido:** nos handhelds com Mesa/panfrost (`powkiddy-x55`,
`powkiddy-x35h`, `r35s`). No `qemu-aarch64` (sem Mesa) os símbolos do GLX não
existem e o `assert-config` reprova o build — de propósito.

**Preço:** o `compat.fragment` acrescenta Xwayland + GLX + libs X11 (~10–15 MB
estimados; o godot.fragment já custa ~15–25 MB). O tamanho real sai no build do
CI — não foi medido numa imagem completa ainda.

Licenças: cage, wlroots, Xwayland, Mesa, libX11/Xlibs, libxcb e libepoxy são
MIT/permissivas; nada de GPL entra por aqui.

### `giochi-compat` (rootfs comum)

O wrapper mora em `device/common/rootfs-overlay/usr/bin/giochi-compat` e está
em **toda** imagem (é um script pequeno, como o `giochi-godot`). Sem o fragmento,
ele explica que a imagem não tem cage e sai 2.

```text
giochi-compat [--check] [--forcar-visual|--forcar-kmsdrm] [--] <jogo> [args]
```

| Modo | Quando |
| --- | --- |
| `auto` (padrão) | o `giochi-elf-needs` lê o `DT_NEEDED` do ELF64 do jogo (o aparelho não tem `readelf`/`ldd`) |
| `--forcar-visual` | força cage (`GIOCHI_COMPAT_MODO=visual` faz o mesmo) |
| `--forcar-kmsdrm` | roda direto (`GIOCHI_COMPAT_MODO=kmsdrm`) |
| `--check` | diagnostica: binário, modo decidido, cage, Xwayland (`libX11`), GLX (`libGL`), udev, rotação, dono do DRM |

Regra de decisão:

| `DT_NEEDED` contém | Vai para |
| --- | --- |
| `libX11` / `libxcb` / `libGL` / `libGLX` / `libwayland-client` / `libwayland-egl` | cage (Xwayland + Wayland) |
| `libSDL2` / `libSDL3` | direto no KMSDRM (o SDL2 do aparelho só tem KMSDRM) |
| nenhum dos acima (binário nativo, script) | direto no KMSDRM |

Detalhes que importam no aparelho:

- o jogo recebe **caminho absoluto** (o launcher executa o entrypoint com
  `cwd` = pasta do app, e o cage roda o filho depois de outro `chdir`);
- `XDG_RUNTIME_DIR` é criado em `/run/giochi/wayland` (tmpfs) — o cage exige a
  variável para criar o socket Wayland e o do Xwayland;
- `DISPLAY`, `WAYLAND_DISPLAY` e `SDL_VIDEODRIVER` herdados são **limpos** antes
  do cage: o `giochi-init` exporta `SDL_VIDEODRIVER=kmsdrm` para o launcher, e
  um jogo que traz o próprio SDL2 precisa escolher X11/Wayland pelo que o cage
  põe;
- se `/dev/dri/card0` já estiver aberto (o launcher ainda não liberou o DRM), sai
  **4** antes de subir o cage — um segundo master não existe;
- `--help` usa as sentinelas `# giochi-system:help:begin`/`:end` (regra do
  `tests/help-sentinels.test.mjs`).

### `giochi-compat-filho` (pdeathsig)

O cage é o filho direto de quem chama o wrapper (o launcher/entrypoint). A saída
de emergência do launcher (`START+B` envia **SIGKILL** no filho, para matar o
cage) mataria só o cage — o jogo, que é neto, ficaria **órfão segurando o
DRM** (o mesmo defeito do §12.45/§12.78, agora numa camada acima). O
`giochi-compat-filho` faz `prctl(PR_SET_PDEATHSIG, SIGKILL)` e depois `execvp` no
jogo: quando o cage morre, o kernel mata o jogo.

Compilados no `post-build.sh` com a toolchain da imagem:

| Binário | Fonte |
| --- | --- |
| `/usr/bin/giochi-elf-needs` | `device/common/compat/giochi-elf-needs.c` |
| `/usr/bin/giochi-compat-filho` | `device/common/compat/giochi-compat-filho.c` |

O `giochi-elf-needs` lê o ELF64 em Node puro: `e_phoff`/`e_phnum`, acha o
`PT_DYNAMIC`, percorre `DT_NEEDED`, resolve `DT_STRTAB` (vaddr → offset pelo
`PT_LOAD`) e imprime um nome por linha. ELF estático sai 0 sem linhas; arquivo
que não é ELF64 little-endian sai 1 com o motivo no stderr (um script `.sh` no
entrypoint cai em "rodando direto").

### Rotação do painel (patch do cage)

O X55 tem painel **retrato 720x1280** e o kernel expõe a propriedade DRM
`panel orientation` (`Left Side Up`, derivada do `rotation = <270>` do device
tree). O cage 0.2.0 lê o output e o habilita no modo preferido, mas não consulta
essa propriedade — os clientes receberiam 720x1280 em retrato.

`buildroot-external/patches/cage/0001-respeitar-orientacao-do-painel.patch`
aplica `wlr_drm_connector_get_panel_orientation()` em `handle_new_output` via
`wlr_output_state_set_transform`. Sem a propriedade (R35S e X35H, 640x480
paisagem) fica `WL_OUTPUT_TRANSFORM_NORMAL` — **não há lista de aparelhos**.
`GIOCHI_CAGE_ROTATE=0|90|180|270` força um valor para A/B de bancada.

O `wlroots` 0.18 já tem a função; o patch é só o glue no cage.

**A ordem do include importa** (medido no CI em 27/12/2026, run `52053546389`):
o macro `WLR_HAS_DRM_BACKEND` mora em `<wlr/config.h>`, então o
`#if WLR_HAS_DRM_BACKEND` que inclui `<wlr/backend/drm.h>` vem **depois** de
`#include <wlr/config.h>`. A primeira versão do patch o punha depois de
`<wlr/backend.h>` (antes do `config.h`), e o cage 0.2.0 — que compila com
`-Werror` e `-Wundef` — morreu com:

```text
output.c:20:5: error: "WLR_HAS_DRM_BACKEND" is not defined, evaluates to 0
output.c:80:13: error: implicit declaration of function 'wlr_output_is_drm'
output.c:81:24: error: implicit declaration of function 'wlr_drm_connector_get_panel_orientation'
```

O `#if` valia 0 (o `drm.h` nunca era incluído), e o segundo `#if` — já depois
do `config.h`, dentro de `rotacao_do_painel` — chamava as duas funções sem
declaração. `tests/compat.test.mjs` prende a ordem.

### O `.giochi`

O launcher do `Giochi app` executa o `entrypoint` do pacote diretamente
(`Command::new(alvo.executavel()).current_dir(dir)`), sem runtime dispatch. O
pacote `.giochi` (tar ustar assinado, `metadata.json` + `bin/`) é montado por
`GIOCHI-APP/scripts/empacotar.mjs`.

Para um jogo `arm64` que peça X11/Wayland, o empacotador pode inserir um
entrypoint de shell dentro de `bin/` que chama o wrapper do sistema:

```sh
#!/bin/sh
exec /usr/bin/giochi-compat -- "$(dirname "$0")/satryn.arm64" "$@"
```

`metadata.json` continua com `entrypoint: "bin/iniciar.sh"`, `runtime: "native"`
(ou `"godot"`), `arch: "aarch64"`. Um binário nativo, ou um jogo SDL2, passa
pelo mesmo wrapper e roda direto — sem custo e sem precisar de decisão por
pacote no aparelho. O pedido formal à equipe do app está em
[`issues-para-outros-repos/APP-compat-x11-wayland.md`](issues-para-outros-repos/APP-compat-x11-wayland.md) e aberto como
[`GIOCHI-APP#15`](https://github.com/xtrempkch-droid/GIOCHI-APP/issues/15).

## O que foi verificado (medido no host, 26/12/2026)

| Verificação | Resultado |
| --- | --- |
| Replay do pipeline (Buildroot 2025.02, `defconfig` → `prepare-config` → `olddefconfig` → `assert-config`) com `common` + aparelho + `godot` + `compat` + `portmaster` | **OK** nos três handhelds: `powkiddy-x55` 144 símbolos, `powkiddy-x35h` 141, `r35s` 136 |
| `giochi-elf-needs.c` e `giochi-compat-filho.c` contra a toolchain aarch64 do build | compilam limpos (`-O2 -Wall -Wextra -Werror`) |
| Patch do cage contra `cage-0.2.0/output.c` | `patch -p1 --dry-run -F0` limpo; a ordem dos includes compila limpa contra os headers reais do wlroots 0.18.2 (`-Werror -Wundef`), e a ordem errada reproduz os três erros do CI |
| `giochi-compat` (decisão, `--check`, DRM ocupado, `--forcar-*`, `SDL_VIDEODRIVER`) e `giochi-elf-needs` (ELF sintético com `DT_NEEDED`, estático, não-ELF) e `giochi-compat-filho` (morre com SIGKILL do pai) | `tests/compat.test.mjs` — 21 casos verdes |

## O que foi medido depois (27–30/12/2026)

- **O build com `GIOCHI_WITH_COMPAT=1` fechou nos quatro aparelhos.** O run
  `52053546389` (estável, 27/12) parou no include do `drm.h` (corrigido acima);
  depois da correção, o run `52057882266` (estável) e o `52069961535` (ALFA)
  saíram **4/4 success** com `GIOCHI_WITH_COMPAT=1` + `PORTMASTER=1` nos
  handhelds. Desde 29/12/2026 é assim que a imagem de release dos handhelds é
  construída (o `qemu-aarch64` continua sem compat).
- **O `satryn` rodou pelo cage no X55**, em 30/12/2026, com a imagem
  `main-9a78acd` (0.1.7.1), DRM liberado pelo `dev-free-console`:
  `giochi-compat --check` → `pede: visual=1 — X11 (libX11.so.6 libGL.so.1)`,
  cage/Xwayland/GLX/udev presentes; o jogo abriu com `--video-driver GLES2`
  (`OpenGL ES 2.0 Renderer: softpipe`), a captura mostrou conteúdo de tela cheia
  no buffer retrato (1241/1280 linhas, 705/720 colunas; bandas verticais), e
  botões injetados no `Giochi Gamepad` mudaram o quadro (10,78% → 27,25% →
  11,16% dos pixels); `dmesg` com **0** falhas de página do panfrost.
- **O tamanho da tela no Xwayland com o output girado** foi observado na mesma
  rodada: o jogo desenhou em tela cheia (o layout herdou a caixa girada).
- **Entrada dentro do cage** funcionou pelo `Giochi Gamepad` virtual (o Godot 3
  abriu com `JoypadLinux: udev enabled and loaded successfully` e respondeu aos
  botões injetados).

## O que **não** foi medido ainda

- **GLX acelerado / desempenho sob Xwayland**: no Mesa 24.0.9 estável o `glamor`
  do Xwayland não inicializou e caiu para software (`softpipe`); o jogo abriu e
  respondeu, mas não há número de fps com GPU nesse caminho. O Mesa 26.3.3 ALFA
  (GL 3.3 Core na X55/X35H) ainda não foi testado com um jogo X11 sob o cage.
- **Outros jogos X11/Wayland** além do `satryn` (Godot 4, Unity, etc.).
- **R35S e X35H** com o cage (a mesma imagem tem compat, mas a medição de
  30/12 foi só na X55).
- **Áudio dentro do cage** (o satryn não teve o som verificado nessa rodada).
