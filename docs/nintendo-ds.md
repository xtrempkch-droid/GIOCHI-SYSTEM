# Nintendo DS no Giochi System

O DS roda pelo **core libretro melonDS** dentro do RetroArch que a loja instala
em `/user` — não pelo melonDS standalone. Este documento registra por que essa é
a única forma que cabe neste aparelho, o que foi medido, e o que não foi.

Medições de **05/12/2026**, no X55 (RK3566, A55 + Mali-G52, painel 720x1280).

## 1. Por que não o melonDS standalone

As duas formas em que ele é distribuído foram baixadas e medidas:

| Forma | Tamanho | `NEEDED` |
| --- | --- | --- |
| `melonDS-1.1-ubuntu-aarch64.zip` | binário 4,1 MB | **Qt6** (Core, Gui, Widgets, Network, Multimedia) + **libX11** + libenet + libfaad |
| `melonDS-1.1-appimage-aarch64.zip` | **92 MB** extraídos | as mesmas, **embutidas**: 116 `.so`, Qt6 completo |

No `target/` da imagem, destas, existem **três**: `libSDL2`, `libarchive`,
`libzstd`. Faltam **oito**:

```text
libX11.so.6  libQt6Core.so.6  libQt6Gui.so.6  libQt6Widgets.so.6
libQt6Network.so.6  libQt6Multimedia.so.6  libenet.so.7  libfaad.so.2
```

Qt6 + X11 num aparelho de 1–2 GB é o mesmo que motivou a recusa do Quiver
Launcher (GTK3/WebKit, `docs/evaluacao-quiver-launcher.md`). E o AppImage ainda
depende de FUSE para se montar.

**O core libretro é a mesma emulação num `.so` de 2,4 MB** que o RetroArch — já
presente em `/user` — carrega. É o caminho.

## 2. O que o core entrega de específico de DS

Lido em `src/libretro/libretro_core_options.h` e `src/libretro/input.cpp` do
`libretro/melonDS`, não deduzido:

| Opção | Valores | Padrão do projeto |
| --- | --- | --- |
| `melonds_screen_layout` | Top/Bottom · Bottom/Top · Left/Right · Right/Left · Top Only · Bottom Only · Hybrid Top · Hybrid Bottom | **Top/Bottom** |
| `melonds_touch_mode` | Mouse · Touch · **Joystick** · disabled | **Joystick** |
| `melonds_console_mode` | DS · **DSi** | DS |
| `melonds_screen_gap` | pixels entre as telas | `0` |
| `melonds_swapscreen_mode` | Toggle · Hold | Toggle |
| `melonds_threaded_renderer` | enabled · disabled | disabled |

### O `Joystick` é o que faz o DS funcionar sem touchscreen

O X55 **não tem touchscreen** — medido: `/dev/input` com 6 nós, nenhum com
`ABS_MT_POSITION` nem `BTN_TOUCH`:

```text
rk805 pwrkey        kbd
adc-joystick        js0 event1
rk817_ext Headphones
gpio-keys-control   js1 event3
gpio-keys-vol       kbd
Giochi Gamepad      js2 event5
```

O default do core é `Mouse`, que num aparelho sem mouse nem touchscreen deixa o
touch **morto** — o jogo abre e não dá para avançar no diálogo. No modo
`Joystick`, `input.cpp:106-113` faz:

```c
case TouchMode::Joystick:
   int16_t joystick_x = input_state_cb(0, RETRO_DEVICE_ANALOG,
                        RETRO_DEVICE_INDEX_ANALOG_RIGHT, ...X) / 2048;
   int16_t joystick_y = input_state_cb(0, RETRO_DEVICE_ANALOG,
                        RETRO_DEVICE_INDEX_ANALOG_RIGHT, ...Y) / 2048;
   state->touch_x = Clamp(state->touch_x + joystick_x, 0, VIDEO_WIDTH - 1);
   state->touch_y = Clamp(state->touch_y + joystick_y, 0, VIDEO_HEIGHT - 1);
   state->touching = !!input_state_cb(0, RETRO_DEVICE_JOYPAD, 0,
                                      RETRO_DEVICE_ID_JOYPAD_R3);
```

Ou seja: **stick direito move o cursor, R3 toca**. O `Giochi Gamepad`
(`S52gamepad`) publica `ABS_RX`/`ABS_RY` e `BTN_THUMBR` — a peça existe.

Sem o pad virtual, o `--status` avisa: o `Joystick` promete um stick que não
existe no evdev, e o sintoma seria "o jogo abre e não responde ao toque".

### O painel do X55 é o encaixe natural

O painel é **720x1280 (retrato, 9:16)** e o DS é **duas telas de 256x384** uma
sobre a outra: 256x768, retrato **1:3**. O `Top/Bottom` cabe sem rotação — é o
único console desta árvore que não precisa do `GIOCHI_ROTATE` (§12.88).

Num painel paisagem (R35S, X35H, 640x480) o mesmo layout funciona, mas o DS ocupa
uma faixa no meio da tela. O `--status` mede a orientação pelo modo do conector e
diz qual dos dois casos é.

## 3. Uso

```bash
giochi-ds --status                    # core, runtime, tela, touch, painel
giochi-ds --instalar                  # baixa o core e escreve as opções
giochi-ds --jogos                     # o que há em /user/games e /user/roms/ds
giochi-ds --rodar /user/games/jogo.nds
giochi-ds --tela "Left/Right"         # ou Top/Bottom, Top Only, Hybrid Top…
giochi-ds --touch Joystick            # ou Touch, Mouse, disabled
giochi-ds --console DSi               # habilita jogos DSi
giochi-ds --reset                     # volta aos padrões do projeto
giochi-ds --log [--seguir]
```

O `--instalar` aplica os **padrões do projeto** nas três opções que gerencia
(tela, touch, console). Quem quiser outro valor usa `--tela`/`--touch`/`--console`
depois, e o `--rodar` respeita o que estiver no arquivo.

### Onde ficam as opções, e por que não em `/root`

O RetroArch monta tudo a partir de `$HOME/.config/retroarch`. Rodando como root,
isso é `/root/.config` — **partição do sistema**, reescrita ao regravar a imagem,
com ~1 GiB contra o cartão inteiro em `/user`.

O `giochi-retro --rodar` passou a exportar `HOME=/user/retroarch`, e as opções
nascem em:

```text
/user/retroarch/.config/retroarch/config/melonDS/melonDS.opt
```

Medido nos dois estados. Na primeira execução com o HOME novo, o que já existia
em `/root` é **migrado** (`cp -rn`, sem sobrescrever o destino): quem configurou
pelo menu antes da mudança não perde a configuração.

Só **três** chaves são geridas pelo `giochi-ds` — `screen_layout`, `touch_mode`
e `console_mode`. As outras (`language`, `audio_*`, `mic_input`, `screen_gap`…)
são do core e do usuário: quem mexeu no menu escolheu. Medido com
`language = "Portuguese"`, que a primeira versão sobrescrevia por `"English"`.

## 4. O que foi medido no aparelho

```text
giochi-ds --status
  ok   core: /user/retroarch/cores/melonds_libretro.so (2453312 bytes, ELF64 aarch64)
  ok   runtime: /user/retroarch/bin/retroarch
  tela:    Top/Bottom
  touch:   Joystick (stick direito move, R3 toca)
  console: DS
  ok   controle: Giochi Gamepad presente
  painel:  720x1280 (retrato — o Top/Bottom encaixa)

giochi-ds --rodar "New Super Mario Bros. (USA).nds"
  [Core] Geometry: 256x384, Aspect: 0.667, FPS: 59.90, Sample rate: 32768.00 Hz
  [GLCore] Renderer: Mali-G52 r1 (Panfrost).
  [KMS] New FB: 720x1280 (stride: 2880)
  [Playlist] Loading … "/user/retroarch/.config/retroarch/playlists/…"   ← HOME novo
```

**Desempenho** — `threaded_renderer` `disabled` × `enabled`, medido duas vezes
com 10 s de aquecimento e 6 s de janela:

| `threaded_renderer` | CPU | GPU | RSS |
| --- | --- | --- | --- |
| `disabled` | 99% de 1 núcleo | 200 MHz (ociosa) | 130 MB |
| `enabled` | 103% | 200 MHz | 130 MB |

É ruído. Fica no default do **core** (`disabled`) porque não houve ganho que
justifique a troca. **Zero underrun de áudio** em 20 s — o emulador acompanha.

O DS é **CPU-bound** nesta placa e a GPU fica ociosa: diferente do PPSSPP
(`docs/evaluacao-ppsspp.md`), que enche a GPU e roda a 60 fps.

## 5. O que NÃO foi medido

- **Um botão apertado com o jogo aberto.** Que o jogador 1 é o `Giochi Gamepad`
  está provado (`input_player1_joypad_index = "1"`, e o `--status` vê o pad);
  que o stick direito move o cursor e o R3 toca exige alguém com o aparelho na
  mão. É a mesma lacuna do §12.89 no RetroArch.
- **Jogo 3D** (Mario Kart DS, Pokémon Diamond, Mario 64 DS). O pack testado tem
  um jogo 2D, que é o caso leve — e é onde o `threaded_renderer` não muda nada.
  Num jogo 3D ele pode importar, e isso é pergunta aberta.
- **Modo DSi.** A opção existe e habilita os jogos DSi, mas nenhum foi testado.
- **Save state e save de cartucho.** O caminho é `$HOME/.config/retroarch`
  (`/user`), e o `.sav` nasce ao lado da ROM — não observado num ciclo completo.
- **O R35S.** Tudo aqui é do X55. No RK3326 (A35), que é mais fraco, o DS
  provavelmente não sustenta 60 fps.

## 6. O que prende este documento

`tests/giochi-ds.test.mjs` (11 casos):

| Caso | O que impede |
| --- | --- |
| o script cobre os oito subcomandos, com sentinelas de `--help` | ajuda recortada por linha quebra em silêncio (§12.60) |
| o standalone é recusado **com a medição** (Qt6, libX11, 92 MB) | a próxima sessão "tentar só para ver" |
| `Joystick` é o padrão, com o mecanismo do `input.cpp` escrito | voltar para `Mouse`, que é touch morto num aparelho sem mouse |
| o `--status` avisa quando o pad virtual falta | a promessa do `Joystick` sem o `S52gamepad` |
| o `giochi-retro` exporta `HOME` e migra o `/root` | configuração do usuário na partição que é apagada |
| o `.opt` é lido com `[[:space:]]*=[[:space:]]*` | o arquivo do RetroArch (`chave = "v"`) visto como vazio |
| só três chaves são geridas | `language = "Portuguese"` virando `"English"` |
| `while IFS= read -r`, nunca `for` | uma chave virando três linhas no `.opt` |
| os valores válidos casam com o core | layout inventado, aceito em silêncio |
| o `--rodar` delega e não reimplementa o DRM | duas cópias que divergem na primeira correção (§12.49) |
| nenhuma config pede o core na imagem | GPL-3.0 na imagem assinada (§15) |
