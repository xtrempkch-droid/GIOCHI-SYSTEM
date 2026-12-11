# PPSSPP 2.0 — onde parou (10/12/2026)

Documento de **retomada**, não de referência. Tudo aqui foi medido no X55 nesta
data, salvo o que estiver marcado. Existe porque o diagnóstico passou por sete
camadas em que cada uma escondia a seguinte, e recomeçar custa uma sessão.

O que já foi corrigido está em [`evaluacao-ppsspp.md`](evaluacao-ppsspp.md) §4-C
e no `AGENTS.md` §12.99/§12.99-A. Aqui fica **o que falta**.

---

## 1. Resumo

| | |
| --- | --- |
| **botões** | **RESOLVIDO** — a rotação interna do jogo girava o mapa de entrada; `RotateControlsWithScreen = False` |
| **gráfico** | **ABERTO** — todos os modelos de personagem são invisíveis na GPU; no renderizador de software aparecem |
| eliminado | efeitos de framebuffer, resolução interna, JIT de vértices, transform em software, arredondamento de profundidade, rotação interna, patch do SDL3, patch do PPSSPP, árvore adulterada |
| sobrou | o caminho **GLES + panfrost**: shader de fragmento, amostragem de textura ou o driver |
| próximo passo | alinhar a captura do aparelho com a **do PC** no mesmo ponto — a referência já existe |

---

## 2. Ambiente medido

| | |
| --- | --- |
| aparelho | X55 (`giochi-system-x55-`), `10.55.0.2` |
| imagem | `commit=1263fc60da7c…`, `built_at_utc=2026-12-06T10:18:08Z` |
| pacote | `/user/ppsspp`, `VERSION` = `2.0`, SDL3 3.4.22 próprio em `lib/` |
| ID do jogo | **`ULJM05800`** (MHP3rd — vem do nome do `CACHE/ULJM05800.glshadercache`) |
| ISO | `Monster Hunter Portable 3rd (BR)`, o **único** em `/user/ppsspp/jogos/` |
| driver | `Mali-G52 r1 (Panfrost)`, `OpenGL ES 3.1 Mesa 24.0.9` |
| relógio | o aparelho acorda em 2017 até o NTP acertar (§12.80) |

O ISO do **Dante's Inferno** que o dono do projeto disse ter adicionado **não
está** no aparelho (procurado por `.iso/.cso/.chd/.pbp` em todo `/user`).

### Como falar com o aparelho

```sh
/tmp/ggio.sh '<comando>'                 # ssh root@10.55.0.2 (senha por askpass)
/tmp/ggio-cp.sh <local> root@10.55.0.2:/user/<nome>
```

O X55 está com **bateria 0% (`Not charging`)** e reinicia a cada poucos minutos;
`/tmp` é tmpfs e some. Artefato vai para `/user`, e script em `/usr/bin` se
instala com `cp` ao lado + `mv` (§12.99-A).

---

## 3. Botões: **resolvido**, e a causa não era o mapa

O relato foi "o map de botões mudou". O `controls.ini` e o `buttons.map` estavam
**certos** — conferido no aparelho:

```ini
[ControlMapping]
Up = 10-19   Down = 10-20   Left = 10-21   Right = 10-22
Cross = 10-190   Circle = 10-189   Square = 10-191   Triangle = 10-188
L = 10-193   R = 10-192   Start = 10-197   Select = 10-196
An.Up = 10-4003   An.Down = 10-4002   An.Left = 10-4001   An.Right = 10-4000
```

e `/etc/giochi/buttons.map` com md5 `20dca26d…`, idêntico ao do repositório.

Três verificações que custaram tempo e ficam registradas:

| Suspeita | Medição | Veredito |
| --- | --- | --- |
| BOM (`ef bb bf`) antes de `[ControlMapping]` | `Common/Data/Format/IniFile.cpp:480` remove BOM na leitura | não é defeito |
| `An.Up = 4003` invertido | `InputState.h:73` → `4000 + axis*2 + (dir<0)`; `KeyCodes.h:268` → `Y=1` ⇒ 4003 = Y **negativo**. O `adc-joystick` declara Y como `1023..15` (lido em `/proc/device-tree`) e o `giochi-gamepad` inverte | está certo |
| `An.Right = 4000` | `X=0` ⇒ 4000 = X positivo; `axis_x_min=15/max=1023` | está certo |

### A causa, lida no fonte

```c
// Core/ControlMapper.cpp:311
static int RotatePSPKeyCode(int x) {
    case CTRL_UP:    return CTRL_RIGHT;
    case CTRL_RIGHT: return CTRL_DOWN;
    case CTRL_DOWN:  return CTRL_LEFT;
    case CTRL_LEFT:  return CTRL_UP;
}
// :490   ROTATION_LOCKED_VERTICAL → rotations = 1
// :809   iInternalScreenRotationCached_ = bRotateControlsWithScreen ? rot : HORIZONTAL
// Config.h:91   bool bRotateControlsWithScreen = true;   ← padrão do upstream
```

A rotação que ligamos para o jogo ficar em pé girou **também a entrada**:
apertar cima entregava esquerda, e `SetPSPAnalog(rotation, …)` girava os eixos.

**O `true` existe para celular**, onde quem gira é a mão do usuário. Aqui é o
contrário: o aparelho é segurado em paisagem e quem gira é o **conteúdo** — logo
o "para cima" do plástico **é** o "para cima" do jogo.

### A correção (repositório e aparelho)

`aplicar_rotacao()` do `giochi-psp` passou a escrever, nas **duas** seções de
layout, `RotateControlsWithScreen = False` — nas três formas que a função já
usava (seção nova, `sed` da seção existente, chave ausente), então continua
idempotente. Confirmado no aparelho: linhas 485 e 502 do `ppsspp.ini`.

`tests/ppsspp.test.mjs` prende a chave **fora de comentário** (foi um comentário
que fez um gate deste repositório passar sem testar nada, §12.59/1) e proíbe
`= True`. Mutação verificada nos dois sentidos.

### Uma armadilha do caminho, que não é do usuário

Chamar o binário **direto** (sem o `giochi-psp`) deixa o
`SDL_GAMECONTROLLERCONFIG` vazio, e o PPSSPP cai num **mapeamento de PS3
inventado em runtime** (`SDL/SDLJoystick.cpp:59`):

```cpp
"...,lefttrigger:a2,righttrigger:a5,...,rightx:a3,righty:a4"
```

No nosso controle isso mata **L2/R2** (viram eixo) e troca o **analógico
direito**. O log avisa: `Control pad device N not supported by SDL game
controller database`. Pelo `giochi-psp` o aviso **não aparece** (o DB é exportado
na linha 622) — medido: `grep -c` = 0 num caminho e 1 no outro.

---

## 4. Gráfico: **aberto**, e o que já foi eliminado

### O sintoma, do dono do projeto

> "os personagens não aparecem; na imagem parada deveria ter 2 personagens. O NPC
> tem um triângulo invertido vermelho."

Ou seja: **modelos de personagem invisíveis**, e o **marcador** (billboard)
desenha. Cenário normal.

### O resultado que divide o problema em dois

**Com o renderizador de software, os personagens aparecem perfeitamente.**
Medido no X55 em 10/12/2026 (forçado por `[ForceSoftwareRenderer] ALL = true` no
`compat.ini` do usuário; confirmado pela GPU cair para **200 MHz**, o mínimo).

Logo: **geometria, skinning e lógica do jogo estão certos**. O defeito está no
caminho da GPU.

> Cuidado com a conclusão fácil: o renderizador de software **não** usa o mesmo
> decoder de vértices (tem `GPU/Software/TransformUnit.cpp` próprio). "Software
> desenha certo" não prova que o decode está certo — só prova que os dados do
> jogo estão certos. Por isso JIT e transform foram testados à parte.

### O que já foi eliminado — cada linha é medição, não suposição

| Hipótese | Como foi testado | Resultado |
| --- | --- | --- |
| efeitos de framebuffer | `SkipBufferEffects = True` | continua invisível |
| resolução interna (**auto = 2x** por causa da rotação; no PC é 1x) | `InternalResolution = 1` | continua invisível |
| JIT de vértices (skinning virou decode na 2.0) | `VertexDecJit = False` | continua invisível |
| transform de vértice no shader | `HardwareTransformDebug = False` | continua invisível |
| arredondamento de profundidade (**é o workaround que o upstream lista para este jogo**) | `[PixelDepthRounding] ALL = true` | continua invisível |
| a rotação interna em si | `InternalScreenRotation = 1` | continua invisível |
| patch do SDL3 girando a tela | log: `FBO de rotacao = 0` — inerte | não se aplica |
| patch do PPSSPP | idem (guarda `rotFbo > 0`) | não se aplica |
| árvore do PPSSPP adulterada | `diff` contra o `v2.0.tar.xz` pristino | **idêntica** |
| shader quebrado / erro de GL | log completo: 0 falha de compilação, 0 erro de GL | não é isso |

### O que sobrou

O caminho **GLES + panfrost**, e só ele:

1. **shader de fragmento** — personagem usa alfa; cenário é opaco;
2. **amostragem de textura** — CLUT/paleta de personagem;
3. **o próprio driver**.

O caso equivalente no upstream
([hrydgard/ppsspp#15149](https://github.com/hrydgard/ppsspp/issues/15149), "todos
os personagens invisíveis") foi rastreado até **NaN** na matemática de vértice e
ficou restrito a **ARM**. Não é a nossa causa — aqui o software desenha certo —
mas mostra que a classe existe e é de plataforma.

### Próximo passo, concreto e barato

**Alinhar a captura do aparelho com a do PC no mesmo ponto.** A referência já
existe:

```
/home/charles/Imagens/Capturas de tela/ppsspp.png     960x544 (2x), salva em 10/12
```

O `captura-analisar.py` gera o mapa de luminância das duas; alinhado o mesmo
cenário, a região que difere **é** o personagem — e a cor dele na captura do
aparelho diz se não foi desenhado (fundo) ou se foi desenhado errado (silhueta
preta).

Depois, nesta ordem:

| # | Teste | Por que |
| --- | --- | --- |
| 1 | `TextureFiltering` / `SkipGPUReadbackMode` | muda o caminho de leitura de textura — o suspeito mais próximo |
| 2 | mesma cena na GPU e no software, mesma posição | isola o pixel exato que falta |
| 3 | `git bisect` 1.20.4 → 2.0 no aparelho | se for regressão da 2.0, aparece o commit |

O teste 3 pede a 1.20.4 funcionando: o pacote existe
(`out/ppsspp/ppsspp-1.20.4-aarch64-r1.tar.gz`) e foi extraído em `/user/pp14`,
mas **para no menu** com a fonte embaralhada — não deu para entrar no jogo.
Investigar isso é meia hora e destrava o bisect.

---

## 5. Ferramenta que faltava: `scripts/captura-analisar.py`

Nesta sessão a análise de captura era feita com script solto, que se perdeu.
Agora é versionada:

```sh
python3 scripts/captura-analisar.py cap.ppm                     # resumo
python3 scripts/captura-analisar.py cap.ppm --segunda cap2.ppm  # animou?
python3 scripts/captura-analisar.py cap.ppm --texto             # mapa ASCII 64x32
python3 scripts/captura-analisar.py cap.ppm --salvar-vista /tmp/v.ppm
python3 scripts/captura-analisar.py cap.ppm --recorte 0,600,1280,120 --salvar-vista /tmp/f.ppm
```

Responde por medida:

* **forma** — buffer retrato é girado para a vista do usuário (1280x720) pela
  relação do §12.95; buffer paisagem **não** é girado;
* **cor** — RGB médio, % escuro e % de **verde-YUV** (o `RGB(0,135,0)` que o YUV
  zerado produz, §12.99);
* **conteúdo** — faixa ocupada e **tarja fora de centro** (o defeito do
  `DisplayOffsetY = 0,25`);
* **costura** — degrau persistente no perfil (janela de 6 px), que é emenda de
  faixa e não textura. A primeira versão comparava linhas vizinhas e acusava 12
  costuras numa tela com texto;
* **animou** — duas capturas: percentual alterado, caixa e faixa de linhas. É a
  medição que separa "o jogo travou" de "a apresentação travou".

Sete casos em `tests/captura-analisar.test.mjs`, todos com PPM sintético de
posição conhecida — inclusive o **negativo** da rotação (a marca aparecer na
coluna espelhada), que é o erro que parece certo.

---

## 6. Capturas e medições desta sessão

Do jogo em execução, vista do usuário 1280x720:

| | |
| --- | --- |
| cor | RGB médio `116/106/87`, escuro 1,2%, **verde-YUV 0,00%** |
| conteúdo | `y[0..719]` de 720 (100%) · `x[6..1275]` de 1280 (99%) |
| tarja | **0 px em cima, 0 px embaixo** — a centragem está certa |
| animou | 31,4% dos pixels em 2 s — **não** é imagem congelada |

E a faixa que **não** anima, investigada e descartada:

```text
vista y[660..719]  →  0,0% de mudança entre três capturas
```

`y` na vista é `x` no buffer, então é o **bordo direito do buffer** (60 px de
720). Poderia ser tile velho (§12.99-A). O que a descarta: a média RGB cai
**suavemente** de `154/133/107` até `55/53/51` (gradiente, não corte), o detector
não acha costura na fronteira, e contra a captura do menu de horas antes só
**2,3%** dos pixels batem — não é conteúdo velho reaproveitado.

---

## 7. O que **não** foi medido

* **o defeito gráfico comparado com o PC** — a referência existe, mas não foi
  alinhada com a captura do aparelho no mesmo ponto;
* **um botão apertado** depois da correção do `RotateControlsWithScreen`: o que
  está provado é a chave no `ppsspp.ini` do aparelho e a linha do fonte;
* **a 1.20.4 dentro do jogo** — para no menu com a fonte embaralhada;
* **o Dante's Inferno** — o ISO não está no aparelho;
* **modos 90/180** de rotação: o X55 usa 270.

---

## 8. Armadilhas de bancada que custaram tempo

1. **`drm-capture` usa `--out`, não `--saida`.** Com a flag errada ele imprime a
   ajuda e sai **0** — parece que capturou.
2. **`strings … | grep -q` sob `pipefail` dá falso negativo** (SIGPIPE 141).
   O certo é `grep -c` (§12.99).
3. **Rodar o binário direto pula o `giochi-psp`** e com ele o
   `SDL_GAMECONTROLLERCONFIG` — ver §3.
4. **`--loglevel=3` foi interpretado como nome de jogo**
   (`IsDirectory: stat failed on --loglevel=3`). O nível de log se ajusta pelo
   arquivo de configuração, não por essa flag na posição usada.
5. **`Did not switch failed backend! 0`** aparece depois de um `kill -9` no
   emulador: é o `sFailedGPUBackends` registrando a morte. **Benigno**, mas
   assusta.
6. **O `compat.ini` do usuário** em `PSP/SYSTEM/compat.ini` é lido **depois** do
   do sistema e aceita o atalho `ALL = true` (`Core/Compatibility.cpp:211`) — é a
   forma de forçar uma flag por um minuto sem rebuildar nada. Confirmado: com
   `[ForceSoftwareRenderer] ALL = true` a GPU caiu a 200 MHz.
