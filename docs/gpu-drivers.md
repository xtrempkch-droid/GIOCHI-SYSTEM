# Driver de GPU: a decisão, e o que acontece se o panfrost nunca tiver geometry shader

Documento de decisão. A pergunta que ele responde: **"e se não for possível fazer
o driver funcionar?"** — com o que se perde, o que continua funcionando, e qual é
o caminho de escape.

Resumo em uma linha: **o driver bloqueia exatamente uma coisa** (arcade sem o
nosso patch), e essa coisa já tem solução medida.

---

## 1. O que existe hoje, e o que cada opção entrega

Medido no R35S em 06/11/2026 e conferido no fonte do Mesa 24.0.0 que está na
nossa árvore (`build/build/mesa3d-24.0.0/docs/features.txt`). **Atualização
(26/12/2026):** a árvore passou a manter o **Mesa 26.3.3** com os patches de
`buildroot-external/patches/mesa3d/26.3.3/`; o panfrost da Bifrost v7 (X55,
X35H) expõe **OpenGL 3.3 Core** (GLSL 3.30, `ARB_timer_query` por
fallback de CPU) e **PanVK 1.3** ([`avaliacao-panvk.md`](avaliacao-panvk.md)),
mas **continua sem geometry shader e sem tessellation** — `GLES 3.1` em
`giochi-opengl`, SKIP só nos dois. A decisão sobre o `libmali` não mudou.
Os patches e o guia de atualização do driver para versões futuras do Mesa
estão em [`mesa-panfrost-rk3566`](https://github.com/xtrempkch-droid/mesa-panfrost-rk3566).

**Atualização (27/12/2026): o Mesa 26.3.3 é ALFA (opt-in).** O padrão da
imagem voltou a ser o **Mesa 24.0.9** do Buildroot 2025.02 — o driver com mais
tempo de uso neste hardware. O 26.3.3 (e o PanVK) só entram com
`GIOCHI_WITH_MESA_ALPHA=1`; ver §11.

| Opção | Quem entrega | GLES | Geometry shader | Compute |
| --- | --- | --- | --- | --- |
| **Mesa 24.0.9 / panfrost** (padrão estável) | software livre | 3.1 | **não** | **sim** |
| **Mesa 26.3.3 / panfrost (ALFA, opt-in)** | software livre, fork nosso | 3.1 + GL 3.3 Core na v7 | **não** | **sim** |
| `libmali` da ARM (experimental, opt-in) | blob proprietário | 3.2 | **sim** | sim |
| `panvk` (Vulkan sobre panfrost) | software livre, experimental — **fora** no Mesa 24.0.9; **habilitado no Mesa 26.3.3 ALFA na Bifrost v7** (X55/X35H): [`avaliacao-panvk.md`](avaliacao-panvk.md) | — | improvável | parcial |

A linha que decide, copiada do `features.txt` real:

```text
GL_ARB_compute_shader    DONE (freedreno/a5xx+, softpipe, v3d, panfrost, crocus/gen7+, asahi)
GL_OES_geometry_shader   DONE (freedreno/a6xx, nvc0, r600, softpipe, v3d, asahi)
GL_ARB_tessellation_shader  DONE (freedreno/a6xx)
```

**`panfrost` aparece em compute e não aparece em geometry shader.** Isso não é
"falta de driver": é uma escolha do projeto Mesa — geometry shader em Bifrost
seria emulado por compute, com custo de desempenho e de manutenção, e ninguém
fez.

---

## 2. "Portar o driver" não é algo que nós possamos fazer

Vale ser explícito, porque a expressão engana. O `panfrost` é um driver do
**Mesa**, não nosso. Adicionar geometry shader a ele significa:

- escrever o suporte no Mesa (não no Buildroot, não neste repositório);
- manter isso contra a evolução do driver;
- convencer o upstream a aceitar — senão viramos donos de um fork de GPU.

O custo é de **projeto de driver gráfico**, não de integração. Nenhuma das três
tarefas cabe a este repositório, e é por isso que a pergunta certa não é
"conseguimos portar?" e sim **"o que fazemos sem isso?"**.

---

## 3. O que o panfrost NÃO entregar implica, item por item

| O que precisamos | Precisa de geometry shader? | Com panfrost | Bloqueado? |
| --- | --- | --- | --- |
| Launcher SDL2 + KMSDRM, GLES 3.x | não | **funciona** (provado na X55) | não |
| Godot 4 **Compatibility** (GLES3) | **não** — base é GLES 3.0 | funciona | não |
| Godot 4 **Forward+** | precisa Vulkan | recusado por contrato (`graphics_api_min`) | irrelevante |
| Compute shaders, GLES 3.1 | — | `GL_ARB_compute_shader` **DONE** | não |
| **arcade sem patch** | **sim** | `arcade.Window()` levanta | **sim** |
| **arcade com o nosso patch** | não | funciona (medido em ambiente fechado) | não |
| Tessellation (GLES 3.2) | sim | não | depende do jogo |

Conclusão: **o único item que o panfrost custa é o arcade sem patch.** Todo o
resto do roadmap — launcher, Godot 4 Compatibility, jogos SDL2, compute — passa.

Isso muda o peso da decisão: não estamos escolhendo entre "interface funciona" e
"interface não funciona". Estamos escolhendo se **um** framework Python precisa
de patch.

---

## 4. As três saídas, em ordem de custo

### 4.1 O patch do arcade (já feito — custo zero)

`~/.cache/giochi-system/arcade-pr/upstream`, commit `97633a1`:
*"Degrade gracefully when the platform has no geometry shaders"*.

O que ele faz, e é o ponto: o arcade **já tinha** o caminho sem geometry shader
escrito — `SpriteListTextureData`, criado para WebGL — e ele estava
**comentado**. O patch reativa esse caminho, usa colisão por CPU (hitbox em vez
de GPU) e detecta por tentativa (`try/except` no link), não por consulta de
extensão.

Por que detecção por consulta não serve: em contexto GLX, `ctx.extensions`
devolve as extensões **da plataforma**, não do driver (`GL_ARB_geometry_shader4`
estava ausente num contexto que suporta geometry shader). E um driver pode
anunciar a extensão e falhar no link. Tentar é o teste honesto.

**Custo de manter:** um patch de ~8 pontos, contra um alvo que muda de versão.
Se o upstream aceitar, custo zero. Se não aceitar, é patch carregado por nós — e
nesse caso ele precisa de teste (existe: `scripts/arcade-probe/`, que roda A/B em
ambiente fechado e mede o resultado, não a intenção).

### 4.2 `libmali` como pacote opcional da loja (custo médio, e é de licença)

Aqui a decisão **para de ser técnica**. O blob da ARM:

- resolve o geometry shader (medido: GLES 3.2, 104 extensões);
- são ~59 MB (`libmali-bifrost-g31-g29p1.so`);
- tem **termos próprios de redistribuição**, e o nosso artefato de CI é público.

A pergunta que precisa de resposta jurídica, não de engenharia: **podemos
redistribuir o `libmali` dentro de uma imagem que qualquer pessoa baixa?** Eu não
tenho essa resposta, e não vou assumir que sim.

Por isso a forma defensável é a que já está no contrato da loja:

| Onde o blob fica | Por quê |
| --- | --- |
| **fora** da imagem base | não redistribuímos o que não temos direito |
| **na loja**, como item que o usuário instala | quem aceita o termo é o usuário, não o projeto |
| com `distribution: store` no `forge.json` | já é o mecanismo previsto para jogo com runtime extra |

Custo real: duas pilhas de GLES na mesma máquina exigem seleção por variável de
ambiente (`LD_LIBRARY_PATH` ou `libmali-hook`), e o jogo passa a depender de um
binário que não atualiza junto com o sistema. É dívida, mas é dívida **contida**
em um pacote.

### 4.3 Recusar o jogo (custo zero, e é uma resposta legítima)

O `forge.json` tem `graphics_api_min`. Se um jogo exigir GLES 3.2 com geometry
shader, a loja recusa com mensagem clara — em vez de instalar e falhar no boot.

Regra: **recusar na loja é melhor que degradar em silêncio.** Um jogo que abre e
desenha errado é pior que um jogo que não instala.

---

## 5. A regra de decisão, para não rediscutir

```text
O recurso é necessário para a INTERFACE (launcher, Godot Compatibility)?
  → não. panfrost serve. Não abrir exceção.

O recurso é necessário para UM JOGO?
  → o jogo declara em forge.json.
    ├─ exige GLES 3.2 / geometry shader  → recusar na loja (4.3)
    └─ tem caminho alternativo            → patch ou versão compatível (4.1)

Só existe esse jogo e ele é o motivo do aparelho existir?
  → libmali como pacote DA LOJA, nunca na imagem base (4.2),
    e só depois de resposta sobre redistribuição.
```

O que **não** se faz:

- colocar `libmali` na imagem base "para garantir" — troca um problema de
  framework por um problema de licença em todo artefato público;
- anunciar GLES 3.2 no `forge.json` porque o blob consegue — a capacidade que
  declaramos tem de ser a da **imagem que entregamos**, com panfrost;
- tratar o patch do arcade como gambiarra. Ele usa o caminho que o próprio
  arcade escreveu para WebGL; é o mesmo código, sem a linha comentada.

---

## 6. O número — agora medido, não deduzido

Até 06/11/2026 tudo acima comparava o **hardware** (medido no R35S, mas com o
blob da ARM) com o **Mesa 24.0.0 da nossa árvore** (lido no `features.txt`). O
`panfrost` rodando nunca tinha sido medido.

**Foi medido.** R35S, nossa imagem (`commit=779fc64`), `panfrost` carregado,
`gles-probe.c` compilado pelo cross-toolchain do próprio build e enviado por SSH:

```text
GL_RENDERER         = Mali-G31 (Panfrost)
GL_VERSION          = OpenGL ES 3.1 Mesa 24.0.0
GLSL_VERSION        = OpenGL ES GLSL ES 3.10
GL_MAX_TEXTURE_SIZE = 8192
extensões GL        = 128

GL_OES_geometry_shader       = NÃO
GL_EXT_geometry_shader       = NÃO
GL_OES_tessellation_shader   = NÃO
GL_OES_texture_float         = SIM
GL_EXT_texture_filter_anisotropic = SIM
GL_KHR_debug                 = SIM
```

O quadro da seção 2 está **confirmado**: GLES 3.1 com compute, sem geometry
shader e sem tessellation. Launcher, SDL2 e Godot 4 Compatibility passam; o
arcade depende do patch que já existe.

O A/B que o documento pedia (`rmmod` do blob + `modprobe panfrost`) não foi
necessário: o blob da ARM não está na nossa imagem, então o "antes" foi obtido
tirando o panfrost — mesmo aparelho, mesmo stack, um driver a menos.

### A armadilha que quase transformou isso em "está tudo bem"

Sem panfrost a Mesa cai no `swrast`, e o probe responde:

```text
com panfrost:  GL_RENDERER = Mali-G31 (Panfrost)   GL_VERSION = OpenGL ES 3.1 Mesa 24.0.0
sem panfrost:  GL_RENDERER = softpipe              GL_VERSION = OpenGL ES 3.1 Mesa 24.0.0
```

**A `GL_VERSION` é idêntica** (`OpenGL ES 3.1 Mesa 24.0.0`). Todo teste que
pergunta "tem GLES 3.1?" — e todo `VEREDITO: GLES respondeu` — aprova um
aparelho renderizando na CPU. A única pergunta que separa os dois casos é
**`GL_RENDERER`**.

E era exatamente esse o estado da imagem do R35S: `CONFIG_DRM_PANFROST=m`, sem
`/etc/modules` e sem `modules-load`, o `.ko` no disco e ninguém para carregá-lo.
Na prática 3D na CPU, com build verde e selftest aprovando. Corrigido para `=y`
(`device/r35s/linux.fragment`), com gate em `kernel-required.txt` e teste em
`tests/gpu-drivers.test.mjs`.

Comando, para repetir em qualquer aparelho:

```bash
bash scripts/gles-probe.sh r35s              # compila (dinâmico, usa a Mesa do aparelho)
scp out/r35s/gles-probe root@10.55.0.2:/tmp/ && ssh root@10.55.0.2 /tmp/gles-probe
```

Leia `GL_RENDERER`, não `GL_VERSION`.

---

## 7. Desempenho: o throughput separado por parte (08/11/2026)

A seção 6 responde "que recursos o driver entrega". Ela **não** responde "quanto
ele entrega por segundo", e as duas coisas são perguntas diferentes: dá para ter
GLES 3.1 funcionando e ser lento, e dá para ser rápido no preenchimento e lento
no shader.

`scripts/gpu-bench.c` mede as partes separadas, porque um número só (`glmark2`)
não diz **onde** a diferença está. Mesmo fonte, mesmo toolchain, mesma Mesa
24.0.0, GPU e CPUs fixadas em `performance`, duas a três rodadas com variação
< 2% (08/11/2026):

| Medida | R35S — Mali-G31 @ 480 MHz | X55 — Mali-G52 @ 800 MHz | Razão |
| --- | --- | --- | --- |
| `fill 640x480` | 192 Mpix/s | **568 Mpix/s** | 2,96× |
| `fill 1280x720` | 260 Mpix/s | **941 Mpix/s** | 3,62× |
| `alu_fragment` | 8,90 GFLOP/s | **28,9 GFLOP/s** | 3,25× |
| `texture_bilinear` | 28,7 Mtexels/s | **78,6 Mtexels/s** | 2,74× |
| `blend_overdraw_x8` | 304 Mpix/s | **942 Mpix/s** | 3,10× |
| `many_draws_4000` | 49,0 kdraws/s | **90,7 kdraws/s** | 1,85× |
| `vertex_throughput` | 7,09 Mvert/s | **15,1 Mvert/s** | 2,13× |
| `compute_fma` | 3,77 GFLOP/s | **12,3 GFLOP/s** | 3,26× |
| `cpu_fma` | 1,28 GFLOP/s | **3,43 GFLOP/s** | 2,68× |
| `cpu_memcpy` | 0,78 GB/s | **3,07 GB/s** | 3,9× |

Imagens: R35S `commit=12b431d`, X55 `commit=60e326f`.

### A conta que fecha — e é o que dá crédito ao número

| | Lanes | Clock | Pico teórico | Medido | % do pico |
| --- | --- | --- | --- | --- | --- |
| Mali-G31 MP2 | 16 | 480 MHz | 15,4 GFLOP/s | 8,90 | **58%** |
| Mali-G52 MP2 | 32 | 800 MHz | 51,2 GFLOP/s | 28,94 | **56%** |

As duas GPUs entregam **a mesma fração do próprio pico** com o mesmo shader. A
razão de 3,25× é exatamente `2 (lanes) × 1,67 (clock) = 3,33` — ou seja, a
diferença é **só de silício**; não há penalidade de driver no R35S nem ganho
escondido na X55. Se um dos dois estivesse com o driver degradado, as duas
porcentagens não casariam.

**`many_draws` é o número que mais importa para o launcher**, e é o único que é
de CPU: 49 kdraws/s no R35S com 4000 draws por quadro dá **~12 quadros/s**; na
X55, **~23**. Um quadro com 4000 chamadas pequenas tem esse teto **mesmo com a
GPU parada** — o mesmo efeito da §12.34: a ferramenta responde uma pergunta (GPU)
e o gargalo está em outra (submissão). Fixar as CPUs em `performance` mudou este
número em **+31%** na X55; a GPU, em nada. Repare que é também o item de menor
ganho entre os dois aparelhos (1,85×), porque o que limita é a CPU, e A35→A55 é
2,68×

**`many_draws` é o número que mais importa para o launcher**, e é o único que é
de CPU: 90,7 kdraws/s com 4000 draws por quadro dá ~23 quadros/s. Um quadro com
4000 chamadas pequenas tem teto de 23 fps neste aparelho **mesmo com a GPU
parada** — o mesmo efeito da §12.34: a ferramenta responde uma pergunta (GPU) e
o gargalo está em outra (submissão). Fixar as CPUs em `performance` mudou este
número em **+31%**; a GPU, em nada.

### O que este número NÃO é

- **Não mede o R35S com o painel dele.** Tudo é offscreen, num FBO de 1280x720.
- **Não mede a tela.** Tudo é offscreen, num FBO de 1280x720; o painel da X55 é
  720x1280 e o do R35S é 640x480. De propósito: taxa de preenchimento não pode
  depender de qual painel o lote usou.
- **Não mede latência de exibição**, vsync, nem o caminho KMSDRM. Para isso
  existe `scripts/sdl-audio-probe.c` e o `--dump-frame` do launcher.

### As quatro maneiras de medir errado, todas cometidas na primeira versão

Ficam registradas porque nenhuma produziu erro — as quatro produziram número.

| Sintoma medido | Causa | Correção |
| --- | --- | --- |
| `cpu_memcpy = inf GB/s` | o compilador apagou a cópia: o destino nunca era lido | checksum com acumulador `volatile` |
| `fill 1280x720` **maior** que `640x480` (13406 vs 4426 Mpix/s) | cor constante ⇒ o panfrost troca o tile por `clear`; e tile com CRC igual não é escrito (transaction elimination) | shader lê `gl_FragCoord` e o conteúdo alterna por quadro |
| `alu = 15575 GFLOP/s` | recorrência afim (`a = a*k + c`) colapsada em forma fechada; e cálculo só de uniform é feito uma vez por quad | recorrência não-linear, semente de `gl_FragCoord` |
| `many_draws` medindo a Mesa, não o driver | `glGetUniformLocation` (busca por string) dentro do laço de 4000 desenhos | localizações resolvidas uma vez |

E a quinta, que é a mais cara de descobrir: **o driver elimina desenhos que
sobrescrevem o quadro inteiro.** Enfileirar 200 quadros e sincronizar no fim
devolve 49 ms para um trabalho que custa 44 ms **por quadro**; e nem
`glReadPixels` força a execução do lote.

A causa foi medida depois, com a curva t(K) no R35S (08/11/2026), usando o
shader de ALU, que custa **141,7 ms** por desenho:

```text
K=1  141,673 ms        K=8   141,992 ms
K=2  142,137 ms        K=16  141,960 ms
```

141 ms × 16 seria 2,3 s; mediram-se 142 ms. Isto é: **quinze desenhos foram
descartados.** Cada um sobrescreve o quadro inteiro e só o último determina a
imagem, então a eliminação é uma otimização correta — não falha de sincronização.

Consequência de método, e é uma armadilha que custou outra rodada: **não se pode
somar desenhos de tela cheia numa mesma passada**, e "tirar o custo fixo" por
diferença entre K=1 e K=4 mede desenho que o driver eliminou. Foi assim que uma
tentativa de correção produziu `fill` a 8,9 Gpix/s num G31 cujo pico é ~1 Gpix/s
(nove vezes o teto físico) e `alu`/`tex` como `INVALIDO`. Número acima do teto do
hardware não é descoberta: é erro de instrumento.

Por isso `gpu-bench` mede **um desenho por quadro, com `glFinish`**, que é o custo
de "desenhar e apresentar". E imprime `custo_glFinish_vazio` (0,081 ms no R35S,
contra 1,63 ms de um preenchimento) para que se veja que o tempo medido é de GPU
e não de sincronização.

**A trava contra as cinco:** todo teste limpa o FBO com cor sentinela e lê o
pixel de volta antes de publicar o número. Teste que não escreveu nada sai como
`INVALIDO`, não como número. Foi ela que denunciou três dos cinco defeitos.

---

## 7-A. O driver esperado, e o que acontece quando um app estoura o timeout

**O driver esperado é o panfrost, e só ele.** `CONFIG_DRM_PANFROST=y` (não `=m`)
nos três aparelhos com GPU, preso em `tests/gpu-drivers.test.mjs` e
`tests/onboard-drivers.test.mjs`. O `libmali` da ARM não está na imagem (§15 do
AGENTS), e o `softpipe`/`swrast` do Mesa só aparece como **sintoma** de que o
panfrost não assumiu — a `GL_VERSION` é a mesma nos dois casos (§12.51).

### Apps que trazem o próprio SDL2

Medido em 01/12/2026 com o SuperTuxKart do itch.io (build `linux-arm64`): o
pacote traz o próprio `libSDL2-2.0.so.0`, e ele **não tem KMSDRM**
(`grep -c kmsdrm` = 0 no binário). Mesmo assim o app cria contexto EGL — pelo
`renderD128`, sem nunca abrir o `card0`.

Consequência prática: **todo** app que usa GLES passa pelo panfrost, tenha ele
KMSDRM ou não. Não há "outro driver" para onde cair. O `opengles2` do launcher e
o GLES de um app empacotado são o mesmo driver e o mesmo hardware; o que muda é
quem é dono do `card0` (e o KMSDRM ser exclusivo, §12.72).

Isso importa para diagnosticar: "o jogo travou a GPU" não é "o jogo usou um
driver errado". É trabalho de GPU de verdade, e o que o sistema tem de garantir é
que **um app não derrube o kernel** — nem fique pendurado para sempre.

### O caminho de reset, depois da correção (issue #9)

Um job que estoura o timeout leva o driver a `panfrost_reset()`. Duas coisas
eram erradas ali, e as duas só apareciam **com hardware travado**:

| Defeito | Efeito medido no X55 | Correção |
| --- | --- | --- |
| o reset tocava registrador de GPU **desligada** | `synchronous external abort` em `panfrost_gpu_soft_reset+0x70` (a leitura de `GPU_INT_RAWSTAT`), matando o kworker do `panfrost-reset` | `pm_runtime_resume_and_get()` em volta do reset |
| o erro do reset era descartado | o driver seguia e ressubmetia jobs numa GPU morta, e a fence nunca era sinalizada | erro propagado; sem resubmissão, o `drm_sched_start()` cancela e sinaliza com `-ECANCELED` |

O efeito para quem usa: um app que travar a GPU agora **morre com erro** em vez
de ficar em `dma_fence_default_wait` para sempre. O sistema continua, e o
launcher volta pela `respawn` do `giochi-init`.

O patch é `panfrost-reset-pm-e-falha.patch`, em `device/<aparelho>/patches/`
(idêntico nos três, preso por hash em `tests/panfrost-reset.test.mjs`).

#### A referência de PM tem de durar até a ÚLTIMA escrita de registrador

A primeira versão do patch devolvia a referência logo depois do
`panfrost_device_reset()` — e **travava o aparelho inteiro** na rodada seguinte.
`pm_runtime_put_autosuspend()` com o atraso já vencido (50 ms) suspende o device
**na chamada**, e as escritas que vêm depois do reset — `JOB_INT_MASK`, a
resubmissão dos jobs, a reabilitação das interrupções — caem num device
desligado. É o mesmo abort, uma linha abaixo.

Regra que fica: em `panfrost_reset()`, nada toca registrador depois do `put`.

#### Como isso foi medido, e o que não foi

| Kernel | O que aconteceu no X55 |
| --- | --- |
| prístino | 24 tentativas de travar a GPU **sem** o abort aparecer — a corrida é estreita (o reset leva ~60 ms) |
| prístino + suspensão forçada antes do reset | sistema inteiro travou |
| patch, reset OK | `reset_ret=0`, device ativo com 1 referência, fence sinalizada em ~590 ms |
| patch, reset forçado a falhar | `GPU reset failed: -110` e o app volta em 568 ms |
| prístino, reset forçado a falhar | o app **nunca** volta, e o watchdog de hardware reiniciou o aparelho |

O "suspensão forçada" e o "reset forçado a falhar" são kernels de diagnóstico,
com uma linha inserida de propósito e **não** versionada: são a contraprova que
o caminho normal não dá, porque a corrida depende de o idle assíncrono cair
dentro dos ~60 ms do reset.

O que **não** foi provado: que um app de terceiro qualquer que estoure o timeout
passe a se comportar bem. O que se provou é o caminho de reset — com o job que
não termina, que é o mesmo estado em que o SuperTuxKart chegou.

---

## 8. Referências

- [`../scripts/gpu-bench.c`](../scripts/gpu-bench.c) — o benchmark e cada
  decisão de medição; `bash scripts/gpu-bench.sh <device> --run`.
- [`evaluacao-pyglet-arcade.md`](evaluacao-pyglet-arcade.md) — o estudo do arcade,
  com a medição no hardware e a correção da afirmação "a GPU é limitada".
- [`launcher.md`](launcher.md) — o contrato SDL2/KMSDRM que já funciona.
- `scripts/gles-probe.py` — o probe que mede (sem compilar nada).
- `scripts/arcade-probe/` — a prova em ambiente fechado de que o patch funciona.
- `AGENTS.md` §12.4 — pilha gráfica é opt-in por aparelho.

---

## 9. Modo experimental: `libmali` da ARM (opt-in, 27/12/2026)

O padrão continua sendo **Mesa/panfrost**. O que foi implementado é um modo
**experimental**, desligado por padrão, para medir e usar o stack da ARM que
entrega **OpenGL ES 3.2 com geometry shader** nos Mali Bifrost (G52 no RK3566,
G31 no RK3326):

```bash
GIOCHI_WITH_LIBMALI=1 bash scripts/build-device.sh powkiddy-x55
GIOCHI_WITH_LIBMALI=1 bash scripts/build-device.sh r35s
```

Aparelhos suportados e hashes pinados ficam em
[`config/libmali.json`](../config/libmali.json); a CLI
`node scripts/libmali-info.mjs --supported` lista a matriz. Hoje:

| Aparelho | SoC | GPU | blob | sha256 (prefixo) |
| --- | --- | --- | --- | --- |
| `powkiddy-x55`, `powkiddy-x35h` | rk3566 | Bifrost G52 | `libmali-bifrost-g52-g29p1.so` | `605e3a5caf1b…` |
| `r35s` | rk3326 | Bifrost G31 | `libmali-bifrost-g31-g29p1.so` | `9a931238bf5d…` |

Versão do userspace: `g29p1-12eac0` (GLES 3.2, `arm_release_ver: g29p1-12eac0,
rk_so_ver: 5`). Fonte do blob: `JeffyCN/mirrors` no commit pinado no JSON; a
licença é a **EULA `LES-PRE-20769`** (`END_USER_LICENCE_AGREEMENT.txt`), que é
copiada para `/usr/share/licenses/libmali/` na imagem experimental junto com o
aviso. A EULA permite redistribuir o Software inteiro acompanhado dos termos,
com as restrições de marcas da ARM e de engenharia reversa.

### O que o build muda com a flag

1. **Kernel sem panfrost.** `config/libmali-kernel.fragment` entra depois do
   fragmento do aparelho e pede `# CONFIG_DRM_PANFROST is not set` — o
   `mali_kbase` e o `panfrost` disputam o mesmo nó `gpu@…` e não podem conviver.
   O `assert-kernel-config` passou a entender `is not set` e confere o
   resultado no `.config` final. Os patches de kernel do SoC em
   `config/libmali/kernel-patches/<soc>/` ajustam o pmdomain (o `mali_kbase`
   assume os clocks da GPU) e o DTS (`resets`, `power_policy`, power model).
2. **Userspace da ARM.** `scripts/libmali-install.sh` (chamado no post-build)
   baixa e confere o blob + EULA + tarball do `mali_kbase`, guarda as
   bibliotecas do Mesa em `/usr/lib/mesa-compat`, instala `libmali.so.1` em
   `/usr/lib` e aponta `libEGL.so.1`, `libGLESv2.so.2`, `libGLESv1_CM.so.1` e
   `libgbm.so.1` para ele. A conferência de `NEEDED` do blob é feita contra o
   rootfs: biblioteca ausente falha o build em vez de deixar o aparelho cair em
   `softpipe`.
3. **`mali_kbase.ko` fora da árvore.** `scripts/libmali-kbase-build.sh` extrai o
   tarball de `rocknix/mali_kbase` (commit pinado), aplica os patches estritos
   do SoC e compila com o `KDIR` e o cross-compiler **do próprio build**. O
   `vermagic` é conferido contra o `kernel.release` do build; o `.ko` vai para
   `/lib/modules/<release>/extra/` e o `depmod` roda no target. `S16mali`
   (`rootfs-overlay`) carrega o módulo com `insmod` quando
   `/etc/giochi/gpu-libmali` existe — `modprobe` reclamaria do softdep
   `memory_group_manager`, que não é empacotado.
4. **Marcador e diagnóstico.** `post-build` grava `/etc/giochi/gpu-libmali` com
   versão, blob e sha256. O `giochi-selftest` reconhece o modo experimental e
   exige `/dev/mali0` + `/usr/lib/libmali.so.1`; sem o marcador (build padrão)
   continua cobrando `/dev/dri/renderD128` e `panfrost`, como antes. Um build
   retomado sem a flag restaura as bibliotecas do Mesa guardadas.

### O que não foi medido

- **Nenhum build completo com `GIOCHI_WITH_LIBMALI=1` rodou**. Os patches de
  kernel e do `mali_kbase` aplicam em dry-run estrito contra os tarballs do
  6.12 e o `mali_kbase.ko` compilou contra o kernel 6.12.0 do work local para
  os dois SoCs; falta o build real do Buildroot e o boot no aparelho.
- **Nada foi medido em hardware no modo libmali**: nem `kmscube`/`glGetString`
  com o blob, nem estabilidade do `mali_kbase` (o ROCKNIX usa esse mesmo
  driver, mas a comparação direta no X55/R35S ainda não foi feita).
- O `libmali` também traz Vulkan/OpenCL no blob; **não** há loader para o
  blob na imagem e o `panvk` do blob continua fora; o PanVK do Mesa 26.3.3 ALFA
  está habilitado só na Bifrost v7 (`docs/avaliacao-panvk.md`). Não usar o
  blob para anunciar Vulkan sem medir o stack inteiro.
- Outros aparelhos/soc — só `rk3566` e `rk3326` têm patches e blobs aqui.
  Quem quiser um aparelho novo adiciona entrada em `config/libmali.json` e os
  patches do SoC; sem entrada a flag recusa o build com o motivo.

### Invariantes dos testes

`tests/libmali.test.mjs` prende: o JSON tem os hashes/URLs bem formados, todo
aparelho suportado tem blob e patches para o SoC; os patches de kernel e de
`mali_kbase` aplicam com `patch --dry-run -F0 -g0`; o fragmento
`config/libmali-kernel.fragment` desliga `CONFIG_DRM_PANFROST`; o build só
ativa o modo com a flag e exporta `GIOCHI_WITH_LIBMALI`; o post-build só chama
a instalação no modo ligado; `S16mali` é executável e usa `insmod`; o selftest
reconhece `/etc/giochi/gpu-libmali` e `/dev/mali0`. O fragmento comum e os
defconfigs continuam sem qualquer referência a `libmali` — o padrão é panfrost.


## 10. `giochi-opengl` — medir o suporte real, não o declarado

`GL_VERSION`/`GL_EXTENSIONS` dizem o que o driver **anuncia**; a história do
projeto mostra que isso não é entrega (`softpipe` responde a mesma GLES 3.1 do
panfrost, §12.51). `giochi-opengl` (fonte em `scripts/opengl-probe.c`, compilado
pelo `post-build.sh` só onde há EGL/GLES) exercita **46 tecnologias** com
shader + FBO + leitura de volta e classifica PASS/FAIL/SKIP; `--json` e
`--resumo` servem ao selftest, à loja e a issues. Uso, tabela de tecnologias e
como ler panfrost × libmali em [`docs/opengl-probe.md`](opengl-probe.md).

Medido no host (Mesa 26.2.4, AMD RX 580, GLES 3.2): **46 PASS, 0 FAIL, 0 SKIP**.
**Medido no X55 em 26/12/2026 (panfrost, Mesa 24.0.9, Mali-G52 r1): 43 PASS,
0 FAIL, 3 SKIP** — `GLES 3.1`, SKIP só em geometry shader, tessellation e
`EXT_disjoint_timer_query`; tudo o resto do ES 3.1 é entrega funcional (compute,
SSBO, atomics, indirect, image, texture buffer, MSAA, transform feedback,
ASTC/S3TC/ETC, depth clamp). **Com o Mesa 26.3.3 (mesmo aparelho, 26/12/2026,
depois da integração): 44 PASS, 0 FAIL, 2 SKIP** — o timer query passou (o
fallback de CPU destrava `EXT_disjoint_timer_query`) e os 2 SKIP são só
geometry e tessellation. Em desktop GL o mesmo driver reporta
`3.3 (Core Profile) Mesa 26.3.3` com GLSL 3.30 (`giochi-opengl` continua sendo
GLES). Falta medir no `libmali` (experimental), no R35S (Mali-G31, Mesa 26.3.3
sem os patches de v7) e no X35H.


## 11. Mesa 26.3.3 ALFA (opt-in, 27/12/2026)

O driver novo — o fork [`mesa-panfrost-rk3566`](https://github.com/xtrempkch-droid/mesa-panfrost-rk3566)
(Mesa 26.3.3: OpenGL 3.3 Core e PanVK 1.3 na Bifrost v7) — **não é o padrão**.
O padrão continua o **Mesa 24.0.9 do Buildroot 2025.02**, que é o driver com
mais tempo de uso neste hardware.

Decisão do dono do projeto (27/12/2026): *"minha preocupação é que um novo
driver com pouco uso possa travar o sistema e o tornar obsoleto. Então uma
versão estável (padrão) e uma versão alfa (estável mas em fase de teste) deixa
o sistema mais seguro."* É a mesma família do `GIOCHI_WITH_LIBMALI=1` (§9):
quem testa o driver novo o liga de propósito; quem grava a imagem normal não
corre o risco.

| | Padrão (sem flag) | `GIOCHI_WITH_MESA_ALPHA=1` |
| --- | --- | --- |
| Mesa | **24.0.9** (Buildroot 2025.02) | **26.3.3** + patches `buildroot-external/patches/mesa3d/26.3.3/` |
| GL desktop (Bifrost v7) | 3.1 | **3.3 Core** (GLSL 3.30) |
| GLES | 3.1 | 3.1 |
| PanVK | fora (o 24.0.9 exige `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER` e quebra no render pass) | **1.3.363** nos aparelhos `arch == 7` (X55, X35H) |
| `wayland-protocols` | 1.39 (a do Buildroot) | **1.49** (`override`, exigida pelo 26.3.3 com Wayland) |
| `wayland` (scanner/DTD) | 1.23.1 (a do Buildroot) | **1.25.0** (`override` — o scanner 1.23.1/1.24.0 não valida o `color-management-v1.xml` da 1.49, que usa `frozen="true"`) |
| R35S (Bifrost v6) | igual a todo mundo | Mesa 26.3.3 **sem** GL 3.3 e **sem** PanVK (o patch 0001/0003 só destrava a v7) |

### Como ligar

```bash
GIOCHI_WITH_MESA_ALPHA=1 bash scripts/build-device.sh powkiddy-x55
```

- **No CI:** o workflow **`build-linux-arm64-alfa.yml`** ("Build Giochi System
  ARM64 (ALFA)"), só por dispatch. Ele chama o `build-linux-arm64.yml` com
  `mesa_alpha: "true"` — o workflow estável **não tem** esse input no
  `workflow_dispatch`, e por isso todo run dele é estável. O `qemu-aarch64`
  nunca recebe a flag (não tem Mesa). Motivo da separação: o `discover` do
  GIOCHI-OS pega o último run bem-sucedido de `build-linux-arm64.yml` em `main`
  **sem filtrar por evento**, e um dispatch alfa aparecia lá como o build mais
  recente — o driver de teste virava a imagem padrão do Giochi os. Ver
  [`consumo-pelo-giochi-os.md`](consumo-pelo-giochi-os.md) §2.
- **Publicação:** o build estável publica na tag `imagens`; o alfa, em
  `imagens-alfa`. A tag é escolhida pelo `mesa_alpha` dentro do workflow
  chamado (não é input manual), e o texto das duas páginas sai de
  `scripts/notas-release.sh` — que recusa quando a tag e o `mesa_alpha` do
  `build-info.txt` dos artefatos divergem.
- **O que o artefato diz:** o `build-info.txt` (do artefato e o de dentro da
  imagem) ganhou `mesa=`, `mesa_alpha=` (0/1) e `panvk=` (0/1). É o dado que o
  Giochi os lê para rotular o que publica.
- **Não é incremental:** troca a versão do `mesa3d`. O `build-device.sh` recusa
  `GIOCHI_SYSTEM_KEEP_WORK=1` junto com a flag (o `target/` estável tem
  `libgallium-24.0.9.so` e o Buildroot não apaga arquivo que sumiu da config,
  §12.27) e recusa aparelho sem `BR2_PACKAGE_MESA3D=y` no defconfig.
- **Como o gate funciona:** o `config/mesa-alpha.fragment` (staging no
  `$WORK_DIR`, passado ao `prepare-config` **e** ao `assert-config`) liga
  `BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y`. É esse símbolo, e só ele, que avalia:
  - `config/package-overrides.mk`: `override MESA3D_VERSION = 26.3.3`,
    `override WAYLAND_PROTOCOLS_VERSION = 1.49` e `override WAYLAND_VERSION =
    1.25.0` (dentro de `ifeq ($(BR2_PACKAGE_MESA3D_GIOCHI_ALPHA),y)`); os
    hashes das duas versões novas moram em
    `buildroot-external/patches/wayland-protocols/` e
    `buildroot-external/patches/wayland/` (achados pelo `BR2_GLOBAL_PATCH_DIR`
    no `check-hash`);
  - `buildroot-external/external.mk`: o bloco do 26.3.3 inteiro (PKGDIR
    vazio, `swrast`→`softpipe`, `filter-out` das opções de meson antigas,
    PanVK em `MESA3D_VULKAN_DRIVERS-y`, `host-python-pyyaml`,
    `host-mesa3d-tools`, hook dos SPIR-V do libpan) — também sob o mesmo
    `ifeq`;
  - `buildroot-external/Config.in`: `BR2_PACKAGE_MESA3D_GIOCHI_ALPHA`
    (`depends on BR2_PACKAGE_MESA3D`) e
    `BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST`, que agora **depende** do alfa.
- **O PanVK é por aparelho:** `device/powkiddy x55/mesa-alpha.fragment` e
  `device/powkiddy x35h/mesa-alpha.fragment` (só o `arch == 7`). O R35S não
  tem esse arquivo. Ele **não pode** morar no defconfig: o defconfig é lido
  antes dos fragmentos e o `olddefconfig` descartaria o símbolo em silêncio
  (§12.60).

### O que foi medido (X55, 27/12/2026, com o Mesa 26.3.3 instalado)

- `gl_ver_probe`: `3.3 (Core Profile) Mesa 26.3.3`, GLSL 3.30, 184 extensões;
  `gl33_test`: pixel `64,128,191,255`, `RESULTADO GL 3.3 Core: PASS`;
  `gl33_features`: `RESUMO: 0 falhas`;
- `giochi-opengl --resumo`: `OpenGL ES 3.1 Mesa 26.3.3 | Mali-G52 r1 MC1
  (Panfrost) | 44 PASS, 0 FAIL, 2 SKIP` (timer query passou; SKIP só em
  geometry e tessellation);
- `vk_info_probe`: `Mali-G52 r1 MC1`, `apiVersion=1.3.363`, 160 extensões;
  `vk_tri_test`/`vk_v7_test`/`vk_prov_test`/`vk_di_test` e `vulkan-probe`
  todos PASS; `dmesg` sem `JS_FAULT`/`DATA_INVALID_FAULT`/`Unhandled Page
  fault`;
- **o build completo do CI, nos dois modos, ficou verde nos quatro aparelhos**
  (27/12/2026, commit `449077c`):
  - **estável** (push = `mesa_alpha: false`): run **`52057882266`**, 4/4
    `success` — `qemu-aarch64`, `powkiddy-x55`, `powkiddy-x35h`, `r35s`;
  - **alfa** (dispatch `mesa_alpha: true`): run **`52069961535`**, 4/4
    `success` (`qemu-aarch64` ignora a flag, como projetado).
  O histórico até aqui é instrutivo: o run `52042308040` morreu no configure do
  mesa3d por `wayland-protocols` 1.39 < 1.49 (corrigido no commit `3c5a839`);
  o run `52049240029` passou do configure e morreu no **build** do
  wayland-protocols 1.49:
  ```text
  FAILED: include/wayland-protocols/color-management-v1-enum.h
  wayland-scanner --strict enum-header ... color-management-v1.xml ...
  WARNING: XML failed validation against built-in DTD
  ```
  O `color-management-v1.xml` da 1.49 usa `frozen="true"` em `<interface>`, e o
  DTD embutido no wayland-scanner 1.23.1 (e no 1.24.0) não conhece o atributo;
  o wayland **1.25.0** é a primeira release com
  `<!ATTLIST interface frozen CDATA #IMPLIED>` no `protocol/wayland.dtd`
  (conferido nos tarballs das três versões), e entrou como
  `override WAYLAND_VERSION = 1.25.0` no mesmo `ifeq`, com hash em
  `buildroot-external/patches/wayland/wayland.hash`.
  E o run estável do commit `113b419` (`52053546389`) morreu no `cage` porque o
  `#if WLR_HAS_DRM_BACKEND` vinha antes de `<wlr/config.h>` — corrigido em
  `07939df` (AGENTS §12.112), com o filtro `buildroot-external/**` nos
  `paths:` dos workflows (sem ele, o commit da correção não disparava build).

### O que o build alfa produziu (conferido lendo o artefato, não o log)

O artefato `giochi-system-powkiddy-x55` do run **`52069961535`** (commit
`449077c`, 226 292 390 B contra 213 728 448 B do estável = **+12,0 MiB**):

```text
/usr/lib/libgallium-26.3.3.so          21 148 728 B    (não existe o 24.0.9)
/usr/lib/libvulkan_panfrost.so         16 284 160 B
/usr/lib/libvulkan.so.1.3.262             579 376 B
/usr/share/vulkan/icd.d/panfrost_icd.cortex-a55.json   presente
/usr/lib/libwayland-client.so.0.25.0   + libwayland-server.so.0.25.0   (= wayland 1.25.0)
/usr/lib/dri/panfrost_dri.so (symlink)  — Mesa 26.3.3
/usr/bin/cage · /usr/bin/Xwayland · /usr/bin/giochi-opengl · /usr/bin/python3
/etc/giochi/rotacao = graus=0 painel_graus=270 sdl=270 fbcon=3 escala=0.5625 origem=dtb
buildroot.config: BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y, BR2_PACKAGE_MESA3D_VULKAN_DRIVER_PANFROST=y,
                  BR2_PACKAGE_MESA3D_VULKAN_DRIVER=y, BR2_PACKAGE_VULKAN_LOADER=y
```

O estável do mesmo commit (run `52057882266`): `libgallium-24.0.9.so`
(`strings` = `Mesa 24.0.9`), **sem** `libvulkan*`/ICD e **sem**
`BR2_PACKAGE_MESA3D_GIOCHI_ALPHA` no `buildroot.config`. Tamanhos dos
artefatos: alfa − estável = `+12,0 MiB` no x55, `+12,0 MiB` no x35h e
`+2,5 MiB` no r35s (que não leva o PanVK).

### O que NÃO foi medido

- **Nada rodou no aparelho com essas imagens.** O build verde prova a
  compilação e o conteúdo do ext4; o X55 continua com a imagem de `d78628b`
  (20/12) e o Mesa 26.3.3 instalado à mão. As duas imagens estão publicadas
  (27/12/2026, as duas de commit `449077c`, 51 assets cada):
  - **estável** (run `52057882266`) → tag **`imagens`**, a página padrão;
  - **alfa** (run `52069961535`) → tag **`imagens-alfa`**, que o workflow cria
    com o título *Imagens ALFA (imagens-alfa) — NÃO é a imagem padrão* e um
    aviso no topo das notas. `giochi-system-powkiddy-x55-sd.img.gz`: 103,7 MB
    (estável) × 109,8 MB (alfa); r35s 96,4 × 97,6 MB; x35h 99,7 × 105,7 MB.
  Para levar o alfa ao aparelho: baixar de `imagens-alfa` e gravar com o
  `flash-sd.sh` (ou, sem tocar no cartão, seguir com o X55 como está).
- **Nada rodou no R35S com o alfa** (Mesa 26.3.3 sem os patches de v7 — o
  build compila, o aparelho não foi testado).
- **Nada rodou no X35H** (mesmo Mesa e mesmo patch do X55, mas não medido).
- **Um emulador ou jogo Vulkan de verdade** — ver
  [`avaliacao-panvk.md`](avaliacao-panvk.md) §2.3.
- O caminho de fragmento/gate foi validado por replay (`make <defconfig>` →
  `prepare-config` → `olddefconfig` → `assert-config`) em quatro configurações:
  **estável** do x55 (com `godot`+`compat`+`portmaster`: `assert-config` OK 143
  símbolos, `MESA3D_VERSION=24.0.9`, `WAYLAND_PROTOCOLS_VERSION=1.39`,
  `WAYLAND_VERSION=1.23.1`, `MESA3D_PKGDIR=package/mesa3d`,
  `-Dgallium-drivers=panfrost,swrast`, `-Dvulkan-drivers=`) e **alfa** do x55
  (145 símbolos, `MESA3D_VERSION=26.3.3`, `WAYLAND_PROTOCOLS_VERSION=1.49`,
  `WAYLAND_VERSION=1.25.0`, `MESA3D_PKGDIR=<externo>/mesa3d/pkgdir`,
  `-Dgallium-drivers=panfrost,softpipe`, `-Dvulkan-drivers=panfrost`,
  `host-mesa3d-tools` nas dependências), do x35h (142 símbolos, PanVK) e do
  r35s (137 símbolos, `BR2_PACKAGE_MESA3D_GIOCHI_ALPHA=y` **sem** PanVK).

### Invariantes dos testes

`tests/mesa-alpha.test.mjs` prende: o `override MESA3D_VERSION = 26.3.3` e o
`WAYLAND_PROTOCOLS_VERSION = 1.49` só existem DENTRO do
`ifeq ($(BR2_PACKAGE_MESA3D_GIOCHI_ALPHA),y)` (e nada do bloco do 26.3.3
sobra fora no `external.mk`); o símbolo está no `Config.in` com
`depends on BR2_PACKAGE_MESA3D`; o PanVK depende do alfa; o
`config/mesa-alpha.fragment` liga o símbolo e não traz PanVK; os
`device/*/mesa-alpha.fragment` existem só nos Bifrost v7; o `build-device.sh`
entrega os fragmentos ao `prepare-config` **e** ao `assert-config` e recusa
`KEEP_WORK` e aparelho sem Mesa (executado de verdade, exit 2); o workflow
**estável** não tem `mesa_alpha` no dispatch (só em `workflow_call`, default
`"false"`, `type: string`), o `build-linux-arm64-alfa.yml` chama o estável com
`mesa_alpha: "true"` e não tem gatilho de push, e o `env` compara
`inputs.mesa_alpha == 'true'` (nunca no `qemu-aarch64`); o `build-info.txt` grava
`mesa=`, `mesa_alpha=` e `panvk=` lidos da receita/override; e os docs declaram
o alfa como opt-in.

`tests/release-e-gz.test.mjs` prende `scripts/notas-release.sh` (executado de
verdade): os dois títulos diferem, o corpo explica qual página é qual e qual é a
do Giochi os, o título não é literal em nenhum dos dois workflows, e o script
recusa a combinação tag × `mesa_alpha` divergente.
