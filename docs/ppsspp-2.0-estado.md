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
| **botões** | **RESOLVIDO** — a rotação interna do jogo girava o mapa de entrada; `RotateControlsWithScreen = False` (§3) |
| **gráfico** | **RESOLVIDO na 2.0.1** — era o depth clamp no fragment shader das draws com skinning (§11) |
| eliminado | efeitos de framebuffer, resolução interna, JIT de vértices, transform em software, arredondamento de profundidade, rotação interna, patch do SDL3, patch do PPSSPP, árvore adulterada |
| sobrou | os pequenos defeitos gráficos relatados (§11.4) — em aberto |
| depois (20/12) | botão de menu `Select + L1` (§13), rotação confirmada correta, e o blit do SDL2 corrigido (`AGENTS §12.100`) |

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
| `An.Up = 4003` invertido | `InputState.h:73` → `4000 + axis*2 + (dir<0)`; `KeyCodes.h:268` → `Y=1` ⇒ 4003 = Y **negativo**. **Corrigido em 19/12/2026:** o `adc-joystick` entrega `ABS_Y` 15..1023 (EVIOCGABS) — o DTS tem `<1023 15>` e o driver inverte; o mapa declarava 1023..15 e o `giochi-gamepad` invertia de novo | **estava errado** |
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

---

## 9. Rodada de 10/12/2026 (noite): o decoder caiu, o fallback apareceu

Três medições novas, feitas depois que o documento acima foi salvo. A primeira
**elimina** uma hipótese; a segunda **explica** por que as anteriores não
fechavam.

### 9.1 O decodificador de vértices está CORRETO — medido, não deduzido

O PPSSPP tem uma verificação interna desligada por padrão
(`VertexDecoderCommon.cpp:48`, `validateJit = false`): ela roda as **duas**
implementações do decode — o JIT ARM64 e o interpretador — e compara vértice por
vértice, escrevendo `Encountered vertexjit mismatch` quando divergem.

Compilado com `validateJit = true` e rodado no X55 na cena com personagens:
**zero divergências**, num log de 27 linhas. Ou seja, o JIT de skinning entrega
exatamente o que o interpretador entrega.

Isso fecha a família "o skinning está errado no ARM64", que era a hipótese mais
cotada — e fecha **com prova**, não por não haver sintoma.

Duas correções foram necessárias para o caminho funcionar (o upstream nunca o
compila, então os dois defeitos estão lá desde sempre):

| Defeito | Efeito |
| --- | --- |
| `CompareToJit(startPtr, decodedptr, count, …)` recebia `count` = 0, porque o laço acima já o consumiu | comparação vazia; não media nada |
| `std::vector<uint8_t>(stride * count)` exato, e o JIT escreve em blocos de 4 | estouro de heap → `SIGSEGV` |

E uma armadilha de recurso: com `validateJit` ligado o processo aloca um vetor
por draw e o aparelho, com 2 GB, aguenta — mas o log sai com `Killed` no fim.
É ferramenta de bancada, **não** de produção.

### 9.2 O panfrost roda o PPSSPP no caminho de FALLBACK

`GPUCommonHW::CheckGPUFeatures` (`:573`) decide três coisas, e o comentário do
próprio fonte chama as três de *"the critical features that let us correctly
emulate PSP behavior without fallbacks"*, com a nota *"old Mali has none of
clip distance, cull distance and depth clamp"*.

Medido no X55 com o `scripts/caps-probe.c` (contexto GLES **3.1**, não 1.1 —
a primeira execução pegou ES1 por falta de `EGL_CONTEXT_MAJOR_VERSION`):

| Capacidade | Valor no panfrost | Consequência |
| --- | --- | --- |
| `GL_EXT_clip_cull_distance` | **ausente** | `maxClipDistances` fica **0** → `GPU_USE_CLIP_DISTANCE` **desligado** |
| `GL_MAX_CLIP_DISTANCES` | 8 (mas nunca lido sem a extensão) | — |
| `GL_MAX_CULL_DISTANCES` | **0** | `GPU_USE_CULL_DISTANCE` **desligado** |
| depth clamp | extensão `GL_EXT_depth_clamp` presente, `ARB`/`NV` **ausentes** | `GPU_USE_DEPTH_CLAMP` **desligado** |

Ou seja: no X55 o PPSSPP usa **software clipping**, **software range culling** e
o **fallback de depth no fragmento**. É o caso que o upstream trata como
"GPU antiga" e que recebe menos teste que o caminho normal.

### 9.3 O `HardwareTransformDebug = False` não podia resolver — e agora se sabe por quê

O teste de transform em software (que já estava na tabela do §5) devolveu
"continua". A leitura do shader explica: o descarte por *range* **não** é
condicionado a `useHWTransform`.

```cpp
// GPU/Common/VertexShaderGenerator.cpp:968
if (!nanBug && rangeCulling) {     // sem `&& useHWTransform`
    if (!zClipped && (outPos.x < 0.0 || outPos.y < 0.0 || outPos.x >= 4096.0 ...))
        outPos = vec4(u_NaN, u_NaN, u_NaN, u_NaN);   // descarta o triângulo
}
```

Então, com transform na CPU, o vertex shader continua rodando e continua
podendo descartar a primitiva inteira. O que ficou provado no §5 ("transform em
software não resolveu") **não** elimina o caminho do shader — elimina só a
matemática de vértice.

O único elemento comum a **todos** os casos que falham, e ausente no único que
funciona (o software, que não usa vertex shader), é o **VS com o fallback de
range culling**. É a próxima hipótese a bater, via `[DisableRangeCulling]`.

### 9.4 Ferramentas novas desta rodada

| Arquivo | Para que |
| --- | --- |
| `scripts/caps-probe.c` | imprime as capacidades que o PPSSPP consulta, do mesmo jeito que ele consulta |
| `scripts/entrada-injetar.py` | cria um gamepad por `uinput` e aperta botões — sem ele, chegar a uma cena exige alguém com o aparelho na mão |

O injetor usa `UI_DEV_SETUP` (`_IOW('U', 3, struct uinput_setup)` = **92 bytes**).
O caminho antigo (escrever `struct uinput_user_dev` no fd) devolve `EINVAL`, e o
erro não diz qual argumento; o número mágico com o tamanho errado dá o mesmo
`EINVAL`.

O device tem os **17 botões + 4 eixos** de propósito: com só botões o
`SDL_EVDEV_GuessDeviceClass` o ignora (§12.74), e o teste não mediria nada.

### 9.5 Armadilha de bancada que me custou três comandos

Procurar o processo do PPSSPP pela **linha de comando** mata o próprio shell:

```sh
for p in /proc/[0-9]*; do c=$(tr '\0' ' ' < $p/cmdline)
    case "$c" in *PPSSPPSDL*) kill -KILL $(basename $p);; esac; done   # ERRADO
```

O `sh -c` que executa isso tem `PPSSPPSDL` **na própria cmdline**, casa o
padrão e se mata no meio — o `printf` seguinte nunca roda e o sintoma é
"comando não fez nada". O critério certo é o **nome do executável**:

```sh
[ "$(cat /proc/$p/comm)" = "PPSSPPSDL" ] && kill -KILL $(basename $p)
```

É a mesma armadilha que o `giochi-selftest` já evita pulando `$$` e `$PPID`
(§12.46), agora do lado de quem opera a bancada.

### 9.6 O que continua **não** medido

* se `[DisableRangeCulling]` faz os personagens aparecerem — o jogo foi deixado
  rodando com a flag, e a conferência é visual;
* a cena alinhada entre execuções: **98,6%** dos pixels diferem entre duas
  execuções do mesmo ponto, então A/B por captura só vale com a cena congelada.
  O caminho existe e foi encontrado (`--load-newest-state`,
  `--pause-screen-after N`), mas o save state ainda não foi criado.

---

## 10. Rodada de 10/12/2026 (fim): duas hipóteses a mais caíram, e o caminho de debug ficou pronto

Continuação do §9, com o aparelho na mão.

### 10.1 `[DisableRangeCulling]` — **eliminado** (conferência visual)

O laço de descarte do vertex shader (§9.3) era a hipótese mais bem ajustada:
`outPos = vec4(u_NaN, …)` mata o triângulo inteiro, e ele só existe porque falta
clip distance. Com `[DisableRangeCulling] ALL = true` no `compat.ini` do
aparelho e o jogo na cena de campo, **os personagens continuaram ausentes**.

### 10.2 Min/max de profundidade no fragmento — **eliminado, mas o teste quase mentiu**

O caminho que substitui o clip distance é o `MinMaxZDiscard`: o fragment shader
faz `DISCARD` por `u_minZmaxZ`, calculado **por draw** na CPU.

O primeiro build de diagnóstico comentou **um** dos quatro pontos que setam
`MinMaxZDiscard` (`DrawEngineCommon.cpp:590`) e concluiu "não é isso" — o que
seria uma conclusão **falsa**, porque as linhas 656, 667 e 736 continuavam
ligando a flag.

É a mesma família do §12.59/1: *o gate existia e não cobria o caso*. Antes de
riscar a hipótese, o ponto certo foi identificado: em `CheckSkinnedMinMaxZ`, a
linha

```cpp
const bool skinned = (gstate.vertType & GE_VTYPE_WEIGHT_MASK) != 0;
flags |= ClipInfoFlags::Valid | (skinned ? ClipInfoFlags::MinMaxZCheck : ClipInfoFlags::MinMaxZDiscard);
```

manda **todo draw com skinning** — que é o caso dos personagens — pelo caminho
`MinMaxZCheck`, e o comentário do próprio upstream diz que ele existe porque
*"skinned draws are rarely past the range"*. Ou seja: o caminho que processa
exatamente o que está invisível é o **menos exercitado** do arquivo.

Forçado `skinned = false` (todos pelo caminho comum) e testado no aparelho: os
personagens **não** apareceram. Hipótese eliminada **com** o caminho realmente
desligado, não com a aparência de desligado.

### 10.3 O caminho de debug definitivo: `--disable-gpu-features`

O `PPSSPPHeadless` (e o `PPSSPPSDL`, no modo headless) aceita:

```text
--disable-gpu-features  Act as if the GPU lacked these, to test the fallbacks:
   comma-separated clip-distance,cull-distance,depth-clamp,framebuffer-fetch,
   dual-source-blend,fragment-depth-write
```

Isso **reproduz o fallback em qualquer máquina** — inclusive no PC, onde há
`gdb`, `apitrace`/RenderDoc e quantas iterações se quiser. É o que faltava para
sair do ciclo "compila, copia 26 MB por USB, olha a tela".

O `PPSSPPHeadless` também tem `--screenshot-save` e `--depth-save`, então o par
`--disable-gpu-features=clip-distance` + screenshot determinístico dá um A/B
por **frame**, sem a ambiguidade do §9.6 (duas execuções do mesmo ponto
diferindo em 98,6% dos pixels).

O alvo não existe no build por padrão (`-DHEADLESS=OFF`); compila-se com:

```bash
cmake -S ppsspp-2.0 -B build-<device>-2.0 -DHEADLESS=ON
cmake --build build-<device>-2.0 --target PPSSPPHeadless -j$(nproc)
```

No aparelho ele **não terminou** um ISO: o headless roda o teste até o fim e o
`timeout` de 120 s cortou antes do screenshot. Para usar no X55 é preciso um
`--replay` de GE dump ou deixar rodar por muito mais tempo — no PC isso não é
problema.

### 10.4 Estado do aparelho ao fim (verificado)

| Item | Valor |
| --- | --- |
| `PPSSPPSDL` | md5 `3a79754edaf51fce1def690017e6ee48` — **o do pacote publicado** |
| `compat.ini` de bancada | **removido** |
| `PPSSPPHeadless` no aparelho | **removido** |
| `RotateControlsWithScreen` | `False` nas duas seções (a correção dos botões) |
| `InternalScreenRotation` | `2` nas duas seções |
| árvore do PPSSPP no host | `diff` contra o `v2.0.tar.xz`: **idêntica** |

### 10.5 O que sobra, para a próxima sessão

Com decoder, range culling e min/max Z descartados, o suspeito deixa de ser o
"fallback de geometria" e passa a ser o **fragmento/amostragem**:

1. `TextureCLUTInShader` — paleta de textura em shader; se o CLUT falhar, o alfa
   sai 0 e o desenho desaparece **sem erro**. Foi testado **junto** com outras
   quatro flags (resultado inconclusivo, §5), nunca isolado.
2. `TextureFiltering` / `TruncateBilinear` — as texturas dos personagens usam
   filtragem bilinear; o chão é repetitivo e tolera.
3. **A/B de verdade**: `--disable-gpu-features=clip-distance` no PC, com
   screenshot por frame (§10.3), e então `apitrace` no desenho que falta.

O que **não** se faz é continuar trocando flag e olhando a tela: cada rodada
custa um build de 4 min, 26 MB de `scp` e uma pergunta a quem está com o
aparelho — e o resultado é binário (apareceu/não apareceu), sem dizer **por
quê**. O §10.3 existe para trocar isso por uma medida.

---

## 11. RESOLVIDO — 2.0.1 (16/12/2026): os personagens aparecem

Saiu a **v2.0.1** em 16/12/2026 (376 commits sobre a 2.0). Compilada contra o
mesmo sysroot do X55 e instalada no aparelho: **os personagens aparecem**.

### 11.1 A causa: o depth clamp no fragment shader nas draws com skinning

O commit que fecha o caso é `f1be663a` (**11/12/2026**, dois dias depois da
2.0):

> *GPU: Don't emulate depth clamp in the fragment shader for skinned draws*
>
> On GPUs without depth clamp, skinned draws (which skip the bounding box test)
> got the fragment depth clamp whenever the game clamps depth, nearly always.
> Writing `gl_FragDepth` turns off early depth testing […] Characters rarely
> reach the near or far plane, and hardware depth clamp still does them.

O mecanismo, lido no fonte:

1. o panfrost **não tem depth clamp** (o `caps-probe` já tinha medido:
   `GPU_USE_DEPTH_CLAMP` desligado);
2. draws **com skinning** pulam o teste de bounding box e vão para
   `UncheckedClipInfoFlags()`, que em **2.0** fazia:

   ```cpp
   if (needFragmentDepthClamp() && !gstate_c.Use(GPU_USE_DEPTH_CLAMP)) {
       flags |= ClipInfoFlags::Valid | ClipInfoFlags::DepthClampFragment;
   }
   ```

   — ou seja, **toda** draw com skinning (os personagens) passava a escrever
   `gl_FragDepth` no fragment shader: `clamp(projZ / 65536, 0, 1)`, com
   `projZ = v_zw.x / v_zw.y`;
3. em **2.0.1** a mesma linha virou `… && !skinned` — e as draws com skinning
   voltam a usar o depth clamp do hardware (ou nenhum).

Por que isso deixava o personagem **invisível** na 2.0: o `gl_FragDepth`
calculado desse jeito (via `v_zw` interpolado) diverge do Z real da
rasterização, e o teste de profundidade descarta os pixels. O resto da cena
(não-skinned) nunca entrava nesse ramo — daí "só os personagens somem".

É exatamente o que os testes anteriores tinham delimitado: **software
renderer** (sem depth clamp de fragmento) desenhava; a árvore era pristina; o
decoder (validateJit) batia; e o fallback de geometria (clip/cull/minmax) não
era a causa — sobrava o **fragmento**. A 2.0.1 só tinha que tirar do
fragmento das draws com skinning um `gl_FragDepth` que a 2.0 passou a escrever.

### 11.2 O que foi feito

| Peça | Mudança |
| --- | --- |
| `scripts/ppsspp-build.sh` | `PP_VERSION` = **2.0.1**; `PP_SOURCE_SHA256` = `a06ddc78…0e196` (o do release) |
| `patches/ppsspp/0001-fbo-de-rotacao-do-painel.patch` | **aplica** na 2.0.1 (`patch --dry-run`: hunk a 21 linhas de offset) |
| pacote | `out/ppsspp/ppsspp-2.0.1-aarch64-r1.tar.gz` (22 MB, sha256 `82d2eeca…`) |
| aparelho | instalado por `giochi-psp --instalar`, `VERSION` = 2.0.1 |

### 11.3 Medido no X55 em 19/12/2026 (a captura pedida)

O aparelho tinha sido **zerado** (`/user` reformatado: 114,8 G livres) — o
PPSSPP foi reinstalado do zero (pacote 2.0.1), o ISO do MHP3rd recopiado, e a
captura refeita com a cena de campo carregada:

| Medida | **2.0** (§10) | **2.0.1** (esta rodada) |
| --- | --- | --- |
| cores distintas na região central (500×400) | 1 872 | **42 643** |
| pixels vermelhos do marcador do NPC | **0** | **3 578** |
| animação entre duas capturas (5 s) | — | **28,15 %** dos pixels mudaram |
| vista | 1280×720, sem tarja, sem costura | idem |

O `giochi-psp --status` confirma `versão: 2.0.1 (pacote instalado)`; o log
mostra `PPSSPP 2.0.1` no boot e o `Booted …iso`; os únicos `E[` são os de
sempre (sceAudio channel busy e o `sceVideocodecCopyYCbCr 0x0` das cutscenes
AVC sem ffmpeg).

Artefato: as duas capturas da vista girada estão em
`files/capturas-201/v201b-vista.png` e `v201c-vista.png` do estado da sessão.

### 11.4 Bug pequeno relatado pelo dono do projeto

Com a 2.0.1 os personagens aparecem, mas há **pequenos defeitos gráficos
restantes** que ainda não foram investigados (registrado aqui para não se
perder). O detector de costura do `captura-analisar.py` acusou linhas
horizontais em `y=29, 49, 56, 550, 710` na vista — podem ser elementos de UI
(barras) ou artefato real; a investigação fica para a próxima sessão, agora
com a cena certa para medir.

---

## 12. 19/12/2026 — o analógico vertical estava invertido (e o mapa lia o DTS cru)

Relato do dono do projeto: *"suspeito que o direcional cima e baixo estão
invertidos. ponho para cima o personagem vai para baixo"*.

**Causa:** o `buttons.map` do X55 e do X35H declarava `axis_y_min = 1023 /
axis_y_max = 15` (lido do `abs-range = <1023 15>` do DTS), e o
`giochi-gamepad` invertia — o que seria certo **se o evdev entregasse o range
cru**. O driver `adc-joystick` marca `inverted`, troca a faixa e reporta
`(max + min) - val`; o evdev entrega **min=15, max=1023** nos quatro eixos
(`EVIOCGABS` em `/dev/input/event1`, 19/12/2026). A inversão acontecia duas
vezes e o cima (evdev 15, pela convenção do kernel: "negative is left/up")
saía como +32767 = baixo.

**Correção:** `axis_y_min/max` e `axis_ry_min/max` = **15/1023** nos dois
mapas; o `fdt.mjs` passou a emitir a faixa do evdev (`Math.min/Math.max`) em
vez do `abs-range` cru; testes atualizados (`gamepad-virtual`,
`sdl-input-probe`, `fdt`). Prova no aparelho com `entrada-probe.py`:
`ABS_Y=15 → virtual -32767`, `ABS_Y=1023 → virtual 32767`.

Detalhe completo e a lição em `AGENTS.md` §12.99-D.

### 12.1 No mesmo dia, dois defeitos no daemon do controle virtual

Olhando o `giochi-gamepad` no aparelho enquanto a correção do eixo era testada:

1. **o poll de hotplug (2 s) abria um fd a mais do mesmo device** — comparava
   número de fd, e `open()` devolve um número novo; em ~30 min eram 14 cópias
   de `event1`/`event3`, 85 KB de log e cada evento traduzido 14 vezes.
   Corrigido com `fstat`/`st_rdev` (`mesmo_dispositivo`), teto `MAX_DEV` na
   varredura, e remoção do device quando o fd morre (`POLLHUP`/`ENODEV`).
2. **a faixa do mapa (`15..1023`, do adc-joystick) era aplicada a qualquer
   device** — num controle USB (`-32768..32767`) o centro virava `-32767` e o
   stick parado ficava em "cima". Agora a faixa de cada eixo vem do `EVIOCGABS`
   do device que gerou o evento; o mapa fica como reserva.

Medido no X55 com `scripts/entrada-usb-probe.py`:
`ABS_Y=-32768 → -32767`, `0 → 0`, `32767 → 32767`, `0 → 0`, e os fds do daemon
`[event1, event3, event5]` sem duplicata. O `entrada-probe.py` (faixa do mapa)
continua `PASS`.

Detalhe no `AGENTS.md` §12.99-D ("O `giochi-gamepad` duplicava os fds…").


## 13. 20/12/2026 — o botão de menu, e a rotação que já estava certa

Três pedidos do dono do projeto no mesmo dia, e o resultado medido no X55
(imagem `main-71fa755`, libSDL2 `b2092df0…`, PPSSPP 2.0.1 recém-instalado no
aparelho zerado em 19/12):

### 13.1 `Select + L1` abre o menu de pause

O PPSSPP 2.0.1 não tinha **nenhum** botão para abrir o pause: o `Pause` é um
VIRTKEY cujo default é a tecla ESC, e o `LoadFromIni` apaga o default de todo
botão cujo nome aparece em `psp_button_names` — como o nosso `controls.ini` não
citava `Pause`, não havia caminho. `giochi-psp` passou a escrever
`Pause = <device>-196:<device>-193` (Select + L1; `196`=Select, `193`=L;
`<device>` = 10 na 2.0, `padId=0`).

Medido com o MHP3rd rodando (`/tmp/entrada-injetar.py --combo "SELECT,L1"`):
o combo troca a tela pelo menu de pause (diferença média 9,3/255 contra a captura
do pause); **Select sozinho** (46,7) e **L1 sozinho** (38,2) continuam no jogo.
Detalhe e o porquê do `:` no valor: [`evaluacao-ppsspp.md`](evaluacao-ppsspp.md)
§4-C.6.

### 13.2 A rotação não precisou mudar (270 continua certo)

A suspeita ("mudar 270 → 90 já resolve") era sintoma de outra coisa: o blit do
patch de rotação do **SDL2** deixava o VBO do blit ligado, e os apps SDL2
(launcher, `cobrinha`, `neon-drift`) desenhavam com atributo apontando para
lixo → page fault na GPU / tela preta (`AGENTS §12.100`). O PPSSPP não passa
pelo SDL2 — o giro dele é o SDL3 embutido + `InternalScreenRotation` — e o menu
e o jogo estavam na vista 720p girada 270° correta o tempo todo. O painel é
retrato (`720×1280`, `panel.rotation: 270`); 90 continuaria errado.

### 13.3 `--rodar <número>` com espaço no nome do jogo

`_padroes_jogos` era consumido com `for _p in $(...)`, que faz *word splitting*:
um ISO chamado `Monster Hunter Portable 3rd.iso` virava quatro itens na
listagem e `--rodar 1` resolvia para `/user/ppsspp/jogos/Monster`. Trocado por
`while IFS= read -r`; teste em `tests/giochi-psp.test.mjs`.

### 13.4 Contraprova no RetroArch, e o panvk avaliado

- **RetroArch** (`glcore` do pacote não usa o SDL2; `gl` + `gl_sdl` usa e gira):
  medido no menu RGUI, 1280×720 na vista girada — ver
  [`retroarch.md`](retroarch.md) §5-A ("Contraprova").
- **panvk (Vulkan sobre panfrost)**: no Mesa 24.0.9 ficou **fora** (o driver se
  recusava a abrir sem `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1`, o clear por render
  pass sem draw não executava e o Buildroot 2025.02 não tinha símbolo para ele).
  Com o **Mesa 26.3.3** (26/12/2026) o PanVK 1.3.363 está **habilitado na Bifrost
  v7** (X55/X35H) e executa pipeline 1.3; o PPSSPP continua sem WSI Vulkan no
  KMSDRM (`DetermineVulkanWindowSystem`), então para ele o caminho segue sendo
  OpenGL. Ver [`avaliacao-panvk.md`](avaliacao-panvk.md) e `AGENTS §12.103`/`§12.109`.

---

## 14. 22/12/2026 — sair do app pelo controle: `Select + Start` (`Exit App`)

Relato do dono do projeto: *"o ppsspp demonstrou um bug interessante — não há
forma de sair do app; via terminal podemos dar Ctrl+C e cancelar o processo, mas
quando está no dispositivo não tem botão ou outra forma de sair"*.

**Três caminhos foram medidos no X55 (`main-d78628b`, PPSSPP 2.0.1):**

| Caminho | Situação medida |
| --- | --- |
| botão **Exit** do menu principal | **não existe** no layout retrato — o X55 usa a janela 720x1280 e o `MainScreen.cpp` só desenha esse botão no layout paisagem ("portrait: icon buttons only, and no exit button") |
| `VIRTKEY_EXIT_APP` no `controls.ini` | o `KeyMap.cpp` define `"Exit App"`, mas o **EmuScreen** era o único que o tratava (`ProcessVKey`); no menu nada acontecia |
| gesto **START+B** do launcher | existe desde o `GIOCHI-APP` (`Vigia`), e **matava o launcher com SIGSEGV** ao voltar do jogo — o `libSDL2` guardava ponteiros de GL de uma biblioteca já descarregada pelo `dlclose` do `SDL_EGL_UnloadLibrary` (segunda janela do processo; `pc` em `libGLESv2`, `x0 = 0x84e0 = GL_ACTIVE_TEXTURE`) |

### O que ficou

| Peça | O que faz |
| --- | --- |
| `patches/ppsspp/0002-sair-do-app-com-botao.patch` | `GlobalListener::OnVKey` trata `VIRTKEY_EXIT_APP` **fora do jogo** (`!PSP_IsInited()`) → `System_ExitApp()`; `IsExitAppKey` + `passKeyThrough` no `NativeKey` levam o combo ao `ControlMapper` no menu. No jogo quem trata continua sendo o `EmuScreen` (com a confirmação de progresso não salvo de sempre, `AskForExitConfirmationAfterSeconds = 300`) |
| `giochi-psp` | `Exit App = <device>-196:<device>-197` no `controls.ini` (**Select + Start**); `aplicar_controle` confere `Cross`, `Pause` **e** `Exit App`; `--status` reporta `saída: Select + Start … fecha o app — no jogo e no menu` ou avisa |
| `buildroot-external/patches/sdl2/…` e `patches/sdl3/…` | `KMSDRM_RotEsqueceGL()` zera `rot_gl_pronto`/`rot_bind_real`/`rot_fbo_ativo` **depois** do `SDL_EGL_UnloadLibrary` no `DestroyWindow`; a janela nova re-carrega os ponteiros da biblioteca nova |
| `scripts/ppsspp-build.sh` | revisão do pacote **`r2`** (conteúdo mudou: 0002 + o novo `controls.ini` no `--instalar`) |

**Medido no X55 em 22/12/2026**, com a libSDL2 `27121768…` (recompilada), o
`giochi-psp` novo e o pacote `ppsspp-2.0.1-aarch64-r2`

- **No menu** (launcher `--lancar ppsspp` → `SELECT+START` 1,5 s): PPSSPP sai com
  **código 0** (`sistema: ppsspp terminou (código 0)`), o launcher continua vivo,
  recria o FBO e a captura do scanout dá **100% de conteúdo** (1280x720, sem
  tarja).
- **No jogo** (MHP3rd via `giochi-psp --rodar 1` → `SELECT+START` 1,5 s):
  `PPSSPPSDL` sai, log termina em `Leaving main`.
- **Gesto START+B do launcher** (`--lancar ppsspp` → `START+0x130` por 8 s): o
  launcher mata o filho (`saída de emergência … START+B por 1.5 s`),
  **não morre mais com 139** — recria o FBO `1280x720` e volta desenhando
  (`renderer: opengles2 (acelerado, vsync)`, captura 100%).

**O que não foi medido:** a confirmação de "progresso não salvo" (o popup só
aparece depois de 300 s sem salvar) — nesse caso um aviso pede `Sim/Não` e o
`Cross` confirma; e a combinação do `Exit App` com o `InternalScreenRotation`
(no X55 o jogo usa rotação interna 2, e o combo é lido pelo `ControlMapper`
antes da rotação de tela).
