Em 22/12/2026 o GIOCHI-SYSTEM fechou a matriz de emuladores por core libretro
para a imagem atual (medido no X55 e em host com qemu; detalhe em
`GIOCHI-SYSTEM/docs/emuladores.md`):

- **Flycast (Dreamcast)** — core GLES3 próprio (`flycast_gles_libretro.so`),
  porque o do buildbot pede GL de desktop e `libgomp.so.1` (ausente);
- **ScummVM** — core do buildbot (`scummvm_libretro.so`, 150 MB) roda;
- **PCSX2/LRPS2 (PlayStation 2)** — core do buildbot (`pcsx2_libretro.so`) roda,
  exige BIOS do PS2 (conteúdo da Sony, o usuário fornece) e RetroArch r5;
- **Azahar (3DS)** — core compilado do fonte em **renderizador de SOFTWARE**
  (`azahar_libretro.so`), porque o release não tem Linux aarch64, o `citra` do
  buildbot pede OpenGL de desktop 4.3 e o caminho GLES do Azahar pede ES 3.2
  (o panfrost do X55 entrega 3.1). Sem GPU: homebrew e jogos 2D são o alvo,
  jogos 3D ficam lentos; **fps no aparelho não foi medido** (só no host com
  qemu: 400x480 a 60 fps, 60 quadros desenhados);
- **Vita3K e Cemu** — **bloqueados** (Vulkan/OpenGL 4.4/4.5 e sem build Linux
  aarch64 do Cemu; libudev ausente). Não pedimos entrada no catálogo para eles.

O que já está no Sistema (imagem construída a partir do commit desta rodada):

- wrappers no rootfs: `giochi-dc`, `giochi-scummvm`, `giochi-ps2`, `giochi-3ds`
  (`--status`, `--instalar`, `--jogos`, `--rodar <jogo|numero>`, `--log`);
- `giochi-retro --instalar-core <nome|zip|tar.gz>`: baixa do buildbot aarch64,
  confere ELF/NEEDED, e recusa nomeadamente `flycast` (buildbot), `vita3k`,
  `cemu`, `citra` e `azahar` com o motivo medido;
- `giochi-retro --status` passa a acusar cfg sem `video_context_driver = ""`
  (o `gl_sdl` herdado do cfg do usuário quebra o `glcore` com
  `GLSL 0.00 is not supported`); `giochi-retro --cores` conserta.

## O que pedimos ao GIOCHI-APP

### 1. Subir os assets na release `emuladores-1`

O repositório do app é somente leitura para o Sistema; os arquivos abaixo já
existem (ou foram baixados do buildbot em 22/12/2026) e devem ir para a release
`emuladores-1` com **estes** hashes (são os que o catálogo vai declarar):

| arquivo | tamanho (bytes) | sha256 | de onde sai |
| --- | ---: | --- | --- |
| `retroarch-1.22.2-aarch64-r5.tar.gz` | 6 471 835 | `fbfe94324f362a71f71fb795aba863e8c7f34b6f7510c4b60d595f10516b2df5` | `GIOCHI-SYSTEM/out/retroarch/` (`scripts/retroarch-build.sh`) |
| `flycast-gles-aarch64-r1.tar.gz` | 2 699 727 | `ea6537ed705ca86b7ce2d55ab511c07f4d682cbe90bc607664dea52ea9c0ba34` | `GIOCHI-SYSTEM/out/flycast/` (`scripts/flycast-gles-build.sh`) |
| `scummvm_libretro.so.zip` | 56 441 940 | `f600c8a4a0becb3985110a79d5ff46a027663dd0f06828b0a23fd48ef6262b4a` | buildbot aarch64 22/12/2026 |
| `pcsx2_libretro.so.zip` | 3 880 481 | `4f5c7a4c90cef2bcdaed04c609b3832de0046aaeae4d408304d86016b63eec6b` | buildbot aarch64 22/12/2026 |
| `azahar-aarch64-r1.tar.gz` | 10 380 104 | `d272ded2b4b768265b8fff61d3cfbf35851e6625bda3043abe354b645efee989` | `GIOCHI-SYSTEM/out/azahar/` (`scripts/azahar-build.sh`) |

(Os dois zips do buildbot mudam de conteúdo todo dia — subir a cópia com o hash
acima é o que fixa o que foi medido. O `r5` do RetroArch é obrigatório para o
PCSX2: o r4 recusa o contexto `OPENGLES_VERSION` 3.1 que o LRPS2 pede e o core
cai no renderizador de software; e é ele que traz `video_context_driver = ""` no
cfg do sistema.)

### 2. Atualizar o RetroArch no catálogo para o r5

Hoje `emuladores.json` aponta para `retroarch-1.22.2-aarch64-r4.tar.gz` com
`versao: "1.22.2"`. Trocar `arquivo`/`url` para o `r5`, `versao` para
`"1.22.2-r5"` (ou equivalente) e o `sha256`/`tamanho_bytes` para os de cima.
Sem isso, `pcsx2` e `scummvm` instalam e não rodam como medido.

### 3. Quatro entradas novas no `emuladores.json`

```json
{
  "id": "dc",
  "titulo": "Dreamcast (Flycast GLES3)",
  "versao": "r1",
  "licenca": "GPL-2.0",
  "url": "https://github.com/xtrempkch-droid/GIOCHI-APP/releases/download/emuladores-1/flycast-gles-aarch64-r1.tar.gz",
  "arquivo": "flycast-gles-aarch64-r1.tar.gz",
  "formato": "tar",
  "extrair_em": "",
  "instalador": "",
  "depois": [],
  "marcador": "retroarch/cores/flycast_gles_libretro.so",
  "status": "giochi-dc --status",
  "depende": ["retroarch"],
  "aviso": "GPL-2.0: core GLES3 de terceiro; precisa do RetroArch em /user/retroarch"
},
{
  "id": "scummvm",
  "titulo": "ScummVM",
  "versao": "2026-12-22",
  "licenca": "GPL-3.0-or-later",
  "url": "https://github.com/xtrempkch-droid/GIOCHI-APP/releases/download/emuladores-1/scummvm_libretro.so.zip",
  "arquivo": "scummvm_libretro.so.zip",
  "formato": "zip",
  "extrair_em": "retroarch/cores",
  "instalador": "",
  "depois": [],
  "marcador": "retroarch/cores/scummvm_libretro.so",
  "status": "giochi-scummvm --status",
  "depende": ["retroarch"],
  "aviso": "GPL-3.0-or-later: core de terceiro (150 MB); precisa do RetroArch r5"
},
{
  "id": "ps2",
  "titulo": "PlayStation 2 (LRPS2/PCSX2)",
  "versao": "2026-12-22",
  "licenca": "GPL-3.0-or-later",
  "url": "https://github.com/xtrempkch-droid/GIOCHI-APP/releases/download/emuladores-1/pcsx2_libretro.so.zip",
  "arquivo": "pcsx2_libretro.so.zip",
  "formato": "zip",
  "extrair_em": "retroarch/cores",
  "instalador": "",
  "depois": ["giochi-ps2 --instalar"],
  "marcador": "retroarch/cores/pcsx2_libretro.so",
  "status": "giochi-ps2 --status",
  "depende": ["retroarch"],
  "aviso": "GPL-3.0-or-later: exige BIOS do PS2 (conteúdo da Sony, fornecida pelo usuário) e RetroArch r5"
},
{
  "id": "3ds",
  "titulo": "Nintendo 3DS (Azahar, software)",
  "versao": "2128.0-alpha1-r1",
  "licenca": "GPL-3.0",
  "url": "https://github.com/xtrempkch-droid/GIOCHI-APP/releases/download/emuladores-1/azahar-aarch64-r1.tar.gz",
  "arquivo": "azahar-aarch64-r1.tar.gz",
  "formato": "tar",
  "extrair_em": "",
  "instalador": "",
  "depois": [],
  "marcador": "retroarch/cores/azahar_libretro.so",
  "status": "giochi-3ds --status",
  "depende": ["retroarch"],
  "aviso": "GPL-3.0: core em renderizador de SOFTWARE (sem GPU) — jogos 3D lentos; precisa do RetroArch"
}
```

O `extrair_em: ""` do `3ds` (como o do `dc`) extrai o tar em `/user`, porque o
pacote já traz `retroarch/cores/azahar_libretro.so`. O `id` `3ds` é usado como
nome de pasta (`/user/apps/3ds/`) — se algum código de vocês precisar de um
identificador que não comece com dígito, use `n3ds` nos dois lados (catálogo e
`CORES`)

O `depois` do `ps2` só imprime as instruções da BIOS (o core já foi extraído;
o `--instalar` detecta o core presente e não baixa de novo). O `status` do
`scummvm`/`ps2`/`dc` usa os wrappers do Sistema; em **imagem anterior** a esta
rodada eles não existem — nesse caso o `aparelho.sh` atual falha com "comando
não encontrado" (o que é correto: a imagem não entrega o wrapper), ou você pode
deixar `status` vazio como no `n64`.

### 4. Os cartões no launcher (`emuladores.rs`, `CORES`)

Acrescentar aos `CORES` (o `Tipo::Core` abre o RetroArch com `-L` e `--menu`,
já com o overlay `gl` + `gl_sdl` que gira pelo SDL2):

- `id: "dc"`, `Tipo::Core { arquivo: "flycast_gles_libretro.so" }`
  (o nome tem `_gles` de propósito: não sobrescreve o `flycast_libretro.so` do
  buildbot, que não roda nesta imagem);
- `id: "scummvm"`, `Tipo::Core { arquivo: "scummvm_libretro.so" }`;
- `id: "ps2"`, `Tipo::Core { arquivo: "pcsx2_libretro.so" }`;

- `id: "3ds"`, `Tipo::Core { arquivo: "azahar_libretro.so" }`.

As capas (`capa: include_bytes!`) e os textos do `tutorial-emuladores.md` são do
repo de vocês. O `markdown.mjs`/`build-help.mjs` ficam com o texto de vocês.

### 5. O que o usuário precisa saber (já está nos wrappers e no doc do Sistema)

- Dreamcast: `.gdi` (com os `.bin` ao lado), `.cue`, `.chd`, `.cdi`, `.m3u` em
  `/user/games`; BIOS opcional (sem ela usa `reios`).
- ScummVM: pasta com os dados (ex.: `/user/games/bass`) ou arquivo `.scummvm`.
- PS2: BIOS em `/user/retroarch/.config/retroarch/system/pcsx2/bios` — **não
  vem na imagem** (é dump do aparelho de quem joga); sem ela o core para em
  `Could not find any valid PS2 BIOS File`.
- 3DS: `.3ds`, `.cia`, `.cci`, `.app` e `.3dsx` em `/user/games`; o core é de
  **software** (não usa a GPU) — homebrew e jogos 2D são o alvo; os dados
  (nand/sdmc) ficam em `/user/retroarch/.config/retroarch/saves/Azahar/Azahar/`
  e o core cria o que falta (a fonte de sistema é substituída pela embutida).
- O desempenho no RK3566 **não foi medido** (o X55 estava sem bateria na data);
  o que está provado é carregamento, contexto e geometria no host com qemu.

Se quiserem, o doc completo com as medições (incluindo por que Vita3K e Cemu
estão bloqueados) está em `GIOCHI-SYSTEM/docs/emuladores.md` — o §1.5 descreve
o build do Azahar em software e o que não foi medido.
