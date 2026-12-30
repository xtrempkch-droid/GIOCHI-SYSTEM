Em 30/12/2026 testamos os emuladores no **R35S** (RK3326, Cortex-A35, ARMv8.0) e
os pacotes que estavam no catálogo/na release `emuladores-1` **morrem com SIGILL**
(`undefined instruction`, exit 132):

```text
retroarch[5144]: unhandled exception: undefined instruction in retroarch[56ab74,...]
PPSSPPSDL        -> undefined instruction in libSDL3.so.0[3d14c]
parallel_n64     -> undefined instruction no core (rc 132)
flycast          -> travava no handler de SIGSEGV do dynarec e morria em 133
```

Causa medida: os binários foram construídos com o toolchain do **X55**
(Cortex-A55, ARMv8.1) e contêm instruções LSE/RCpc (`ldapr`, `ldaddal`, `swpal`,
`casal`…) que o **Cortex-A35 (ARMv8.0)** não implementa. Contagem nos binários
anteriores: RetroArch r5 **34**, PPSSPPSDL **2803**, libSDL3 **11**, N64 **117**,
Azahar **17725**, Flycast **345**. O X55/X35H continuam funcionando; o R35S é
que não.

O GIOCHI-SYSTEM refez **todos** os pacotes de emulador com o toolchain de
ARMv8.0 (`r35s`) — a base comum que roda nos dois SoCs (A35 e A55). Os únicos
ARMv8.1 que sobram em cada binário são 2–18 instruções dentro das IFUNC
`__aarch64_*` do libgcc/glibc, escolhidas em tempo de execução por HWCAP (seguras
no A35). As revisões antigas **não devem mais ser usadas no R35S**.

## O que pedimos ao GIOCHI-APP

### 1. Subir os assets novos numa release (ex.: `emuladores-2`)

| arquivo | tamanho (bytes) | sha256 |
| --- | ---: | --- |
| `retroarch-1.22.2-aarch64-r6.tar.gz` | 6 470 238 | `7e76d462064d350b49f7427474e6edad4a6c56762671bf512598d0a485102c73` |
| `ppsspp-2.0.1-aarch64-r3.tar.gz` | 22 789 678 | `77dcc3a28b2eee860885fb76118ef7fc72158fdb0ffa0bd30f0e5f69e0152da0` |
| `parallel-n64-gles-aarch64-r2.tar.gz` | 2 423 000 | `edc194737f1f80e31f7cd160b3c2de54a2df236f2f7ae627ce2adefe3b52b67a` |
| `flycast-gles-aarch64-r2.tar.gz` | 2 702 797 | `0166454968689d12948e93fe44c75e9a7285476ce2ef085eba25a6e2aece477f` |
| `azahar-aarch64-r2.tar.gz` | 10 379 835 | `c3bd9c662bbb859dadf491c586338fb2b34f8d14d436bf6e28196751342813df` |
| `freej2me-aarch64-r3.tar.gz` | 45 960 674 | `7faf8e287165b44962b5c7605fb17f80dcc6226e59bf7f4b4ba5e5b9bb8d94f2` |

Todos saem de `GIOCHI-SYSTEM/out/`; a lista completa com o motivo de cada
revisão está em `GIOCHI-SYSTEM/docs/emuladores.md` §1.8 (e `docs/j2me.md` §7
para o J2ME). Eles são os mesmos pacotes que instalamos e testamos no R35S.

### 2. Atualizar o `emuladores.json` para as revisões ARMv8.0

- `retroarch`: `arquivo`/`url`/`sha256`/`tamanho_bytes` → **r6**
  (`versao: "1.22.2-r6"`). O r5 continua válido para o X55; o r6 é o que roda
  nos dois. O r6 mantém `--enable-opengles3_1`, `video_context_driver = ""` e
  o cfg do sistema do r5 — é a mesma árvore compilada com o toolchain r35s.
- `dc` (Flycast): `arquivo`/`url`/`sha256` → `flycast-gles-aarch64-r2.tar.gz`
  (`versao: "r2"`). O r1 do X55 tem 345 instruções LSE e morre no R35S.
- `3ds` (Azahar): `arquivo`/`url`/`sha256` → `azahar-aarch64-r2.tar.gz`
  (`versao: "2128.0-alpha1-r2"`). O r1 tem 17725 instruções LSE.
- `n64` (se estiver no catálogo): `parallel-n64-gles-aarch64-r2.tar.gz`
  (`versao: "r2"`), sha/tamanho da tabela acima.
- `ppsspp` (se estiver no catálogo): `ppsspp-2.0.1-aarch64-r3.tar.gz`
  (`versao: "2.0.1-r3"`), sha/tamanho da tabela acima.
- `j2me` (se estiver no catálogo): `freej2me-aarch64-r3.tar.gz`
  (`versao: "r3"`), sha/tamanho da tabela acima.

Se o catálogo já aponta para `retroarch-1.22.2-aarch64-r5.tar.gz`,
`flycast-gles-aarch64-r1.tar.gz` ou `azahar-aarch64-r1.tar.gz`, troque o `sha256`/`tamanho_bytes`/`arquivo` para os de cima — o
hash antigo **não** casa mais com o arquivo novo de mesmo sufixo, e o
`--instalar` do app confere sha256.

### 3. O que foi medido no R35S (30/12/2026)

Imagem `main-9a78acd` (27/12), DRM liberado, capturas por `drm-capture` e
`captura-analisar.py`:

- RetroArch r6 (`glcore`): NES Contra, GBA Minish Cap, MD UMK3 e NDS NSMB
  abrem e animam (NDS 256x384 · 59,9 fps);
- PPSSPP 2.0.1 r3: Monster Hunter Portable 3rd (ISO 1,8 GB) — `SDL video
  driver: kmsdrm`, SDL 3.4.22, 16:9 em 640x480, 75,3% dos pixels mudaram
  entre capturas;
- parallel-n64 r2: Super Mario 64 — `FPS 60.02`, 26,9% animado;
- Flycast GLES3 r2: Crazy Taxi 2 (reios) — `FPS 59.94`, tela cheia, sem o
  SIGSEGV do dynarec;
- Azahar r2 (software): 3DShell.3dsx — `Geometry 400x480`, desenha (imagem
  estática sem input; fps no R35S não medido);
- FreeJ2ME r3: MIDlet mínimo (240x320) abre e anima; `.jar` Java SE de desktop
  é recusado pelo `giochi-j2me` antes de chamar o RetroArch.

### 4. Duas mudanças de comportamento que o app pode notar

- O `giochi-j2me` agora recusa `.jar` que não é MIDlet (manifesto sem
  `MIDlet-N`/`MicroEdition-Profile`), com mensagem clara; antes o core
  segfaultava (rc 139). Um `.jar` Java SE de desktop não abre no FreeJ2ME.
- O `giochi-psp --jogos` não trava mais em ISO grande (trocou `wc -c` por
  `ls -ln`) e o `giochi-dc`/`giochi-3ds`/`giochi-j2me` listam em ~0,06 s.
