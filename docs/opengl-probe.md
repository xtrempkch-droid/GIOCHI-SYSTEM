# giochi-opengl — o suporte OpenGL ES real do aparelho

`giochi-opengl` responde **o que o OpenGL ES do driver instalado entrega de
verdade** — não o que ele declara. É a ferramenta para comparar Mesa/panfrost
(GLES 3.1, sem geometry shader) com o blob `libmali` (GLES 3.2, com geometry
shader) e para diagnosticar qualquer aparelho novo.

> Existe porque `GL_VERSION` e `GL_EXTENSIONS` já enganaram este projeto mais de
> uma vez: o `softpipe` responde a **mesma** `OpenGL ES 3.1` do panfrost
> (§12.51), e uma extensão pode estar na lista sem o shader compilar. A sonda
> perguntava pela intenção; esta pergunta pela consequência.

## Como rodar

No aparelho (binário da imagem, quando há EGL/GLES):

```sh
giochi-opengl                 # relatório completo, legível
giochi-opengl --resumo        # UMA linha (é o que o selftest usa)
giochi-opengl --json          # máquina: driver, limits, extensions, technologies, summary
giochi-opengl --extensoes     # todas as extensões GL do contexto
giochi-opengl --verbose       # log de shader que falhou
giochi-opengl --help
```

No host, compilando pelo toolchain do `work/<device>` e opcionalmente enviando
por SSH:

```sh
bash scripts/opengl-probe.sh powkiddy-x55                  # só compila -> out/powkiddy-x55/giochi-opengl
bash scripts/opengl-probe.sh powkiddy-x55 --run             # compila, envia e roda em 10.55.0.2
bash scripts/opengl-probe.sh powkiddy-x55 --run 10.55.0.3 --json
bash scripts/opengl-probe.sh powkiddy-x55 --run --resumo
```

Códigos de saída: **0** = contexto criado e zero `FAIL`; **1** = alguma
tecnologia declarada falhou; **2** = não conseguiu criar display/contexto
EGL/GLES (driver não subiu, sem `/dev/dri`).

### Não rouba a tela

O contexto vem de **EGL surfaceless** (preferido), plataforma device
(`renderD128`) ou display default — e todo desenho vai para **FBO**, sem
`pbuffer` obrigatório. A sonda pode rodar com o launcher no ar, sem DRM master
(§12.45/§12.72: ferramenta de diagnóstico que exige o produto desligado é
armadilha). Se o driver exigir uma superfície, há fallback para pbuffer 16×16.

## O que é testado

Sao **46 tecnologias**, cada uma com teste funcional: compila shader GLSL ES,
cria FBO/buffer, desenha, **lê pixel/buffer de volta** e classifica. Requisitos
vêm da versão do contexto (`requer_es`) ou da extensão (`tem_ext`); quando o
contexto não oferece a tecnologia, o resultado é `SKIP` com o motivo — não é
defeito.

| Família | Tecnologias |
| --- | --- |
| Básico (ES 2.0) | Shaders GLSL ES · FBO/RGBA8 · VAO\* · Derivadas `dFdx/dFdy` · `gl_FragDepth` · Índices de 32 bits · Vertex texture fetch · Sampler object\* · Swizzle\* · Program binary\* |
| ES 3.0 | Instanced drawing/`gl_InstanceID` · `gl_VertexID` · Atributo inteiro · MRT · Textura 3D · Array 2D · Float RGBA32F · Half RGBA16F · sRGB · Blend MIN/MAX · Depth texture/shadow sampler · MSAA renderbuffer+resolve · Transform feedback · Occlusion query · Fence/sync · Map buffer range · UBO · `glTexStorage2D` · `CopyImageSubData` · `ColorMaski` · ETC2 · Floating point color buffer (RGBA16F) |
| ES 3.1 | Compute shader · SSBO em shader gráfico · Atomic counters · Draw indirect · Shader image load/store · Texture buffer (`samplerBuffer`) |
| ES 3.2 / extensões | Geometry shader (`OES_geometry_shader` ou 3.2) · Tessellation shader (`OES_tessellation_shader` ou 3.2) |
| Compressão | ETC2 · ASTC · S3TC/DXT1 · ETC1 |
| Extensões | Filtro anisotrópico · Timer query (`EXT_disjoint_timer_query`) · Depth clamp (`EXT_depth_clamp`) |

\* VAO, sampler object, swizzle e program binary caem para a extensão OES/EXT
quando o contexto é 2.0.

O relatório também lista **limites** (`GL_MAX_TEXTURE_SIZE`, UBOs, MSAA,
workgroup, storage blocks, anisotropia, etc.) e **extensões relevantes** — a
tabela de extensões é informativa; o veredito vem dos testes funcionais.

### PASS × FAIL × SKIP

| Estado | Significado |
| --- | --- |
| `PASS` | a tecnologia foi exercitada agora e o resultado chegou (shader compilou E o pixel/buffer lido tem o valor esperado) |
| `FAIL` | o driver declara a tecnologia (versão ou extensão) mas o teste funcional falhou — é **bug de driver**, não "não suporta" |
| `SKIP` | o contexto não oferece a tecnologia (versão/limite) — ausência esperada, não é defeito |

## Como ler o resultado: panfrost × libmali

| Tecnologia | Mesa/panfrost (padrão) — **medido no X55** | `libmali` (experimental, `GIOCHI_WITH_LIBMALI=1`) |
| --- | --- | --- |
| `GL_VERSION` | **`OpenGL ES 3.1 Mesa 26.3.3`** (GLSL ES 3.10) — e desktop GL `3.3 (Core Profile)` | `OpenGL ES 3.2` (blob ARM, g29p1) — ainda não bootou |
| Compute/SSBO/image/atomics/indirect/texture buffer | **`PASS`** (ES 3.1) | `PASS` |
| Geometry shader | **`SKIP`** — `GL_OES_geometry_shader` ausente | `PASS` |
| Tessellation shader | **`SKIP`** — `GL_OES_tessellation_shader` ausente | `PASS` |
| Timer query (`EXT_disjoint_timer_query`) | **`PASS`** no Mesa 26.3.3 (era `SKIP` no 24.0.9) | a medir |
| `GL_EXT_shader_framebuffer_fetch` | **presente** | presente |
| `GL_EXT_texture_compression_s3tc` · ASTC · ETC1 · ETC2 | **`PASS`** (todos teste funcional) | `PASS` |
| `GL_EXT_depth_clamp` · anisotropia (16×) | **`PASS`** | `PASS` |

### MEDIDO no X55 em 26/12/2026 com o Mesa 26.3.3 (build do Buildroot)

```text
$ giochi-opengl --resumo
OpenGL ES 3.1 Mesa 26.3.3 | Mali-G52 r1 MC1 (Panfrost) | 44 PASS, 0 FAIL, 2 SKIP |
  ausentes: Geometry shader; Tessellation shader;
rc=0
```

Com o Mesa 26.3.3 o `EXT_disjoint_timer_query` passou a existir (o fallback de
CPU de timestamps destrava a extensão e o `ARB_timer_query` do desktop GL);
os 2 SKIP são só geometry e tessellation, que o hardware não tem. Os números
abaixo são da medição anterior, mantida como histórico.

### MEDIDO no X55 em 26/12/2026 (Mesa 24.0.9, panfrost)

```text
$ /tmp/giochi-opengl --resumo
OpenGL ES 3.1 Mesa 24.0.9 | Mali-G52 r1 (Panfrost) | 43 PASS, 0 FAIL, 3 SKIP |
  ausentes: Geometry shader; Tessellation shader; Timer query (EXT_disjoint_timer_query);
rc=0
```

| Medida | Valor |
| --- | --- |
| Driver | `Mali-G52 r1 (Panfrost)` · `OpenGL ES 3.1 Mesa 24.0.9` · GLSL ES 3.10 |
| EGL | `surfaceless (EGL_MESA_platform_surfaceless)` — **com o launcher no ar**, sem roubar DRM (§12.45) |
| Tecnologias | **43 PASS · 0 FAIL · 3 SKIP** (46) |
| SKIP | Geometry shader, Tessellation shader, Timer query (`GL_EXT_disjoint_timer_query` ausente) |
| Extensões | 128 no total; **37 de 50** relevantes presentes |
| Limites medidos | textura 8192 · MSAA 4 · UBO 45 · SSBO/compute 8 · workgroup 256 · shared 32 KiB · anisotropia 16× |
| Falhas no aparelho? | **nenhuma** — tudo que o driver declara foi exercitado e funcionou |

Ou seja: o panfrost do X55 **entrega de verdade** tudo o que declara no ES 3.1
(compute, SSBO, atomic, indirect, image load/store, texture buffer, float/half
target, sRGB, MSAA resolve, transform feedback, ASTC/S3TC/ETC1/ETC2, depth
clamp, anisotropia, program binary, CopyImageSubData…). O que falta face ao
GLES 3.2 do `libmali` são **geometry shader** e **tessellation** (e o timer
query, que é extensão e este Mesa não tem).

### Um defeito da SONDA que o aparelho desmentiu

Na primeira execução no X55 o `Compute shader` deu `FAIL` (`SSBO ficou
0xdeadbeef e 0`) — e o `gpu-bench` já tinha medido compute a 12,3 GFLOP/s nesta
placa (§12.63). A causa era o shader da sonda: sem `layout(std430)` explícito o
bloco de shader storage fica no layout default (`shared`), e o panfrost/Mesa
24.0.9 escreve só o `valor[0]` (o `valor[1]` fica 0); com `binding = 0` sem
`std430` falha igual; só com `std430` (com ou sem `binding`) os dois elementos
são escritos. O shader passou a `layout(std430, binding = 0) buffer Saida {…}` e
o teste **prende** o qualificador. Lição de método, de novo: era **bug do
teste**, não do driver — o FAIL apontava para o hardware e o aparelho desmentiu
em 2 min.

> **O que está medido**: no host (Mesa 26.2.4, AMD RX 580, GLES 3.2), **46 PASS,
> 0 FAIL, 0 SKIP**; **no X55 com panfrost (acima), 43 PASS, 0 FAIL, 3 SKIP**.
> **Não medido ainda**: o `libmali` (`GIOCHI_WITH_LIBMALI=1` ainda não bootou),
> o R35S (Mali-G31) e o X35H (Mali-G52, mesmo Mesa) — a sonda é a mesma, basta
> rodar `giochi-opengl --json` neles.

## No build e no aparelho

- **`scripts/post-build.sh`** compila `scripts/opengl-probe.c` para
  `/usr/bin/giochi-opengl` **só quando o sysroot tem EGL/GLES**
  (`$STAGING_DIR/usr/include/EGL/egl.h` + `libEGL.so` + `libGLESv2.so`). O
  `qemu-aarch64` não tem Mesa, então não recebe o binário. Se o stack existe e
  a compilação falha, o build **para** — ferramenta de diagnóstico que some em
  silêncio é pior que ausente.
- **`giochi-selftest`** chama `giochi-opengl --resumo`: `PASS` mostra
  renderer/versão/contagem; `FAIL` em tecnologia declarada vira **`WARN`** (o
  aparelho ainda desenha, mas o suporte não é o anunciado — `FAIL` falso ou
  severo demais ensina a ignorar o bloco, §12.34); exit 2 vira `WARN` com a
  causa ("sem contexto EGL/GLES"); binário ausente vira `SKIP`.
- **Vulkan não é testado**: o PanVK do Mesa 26.3.3 está habilitado na Bifrost
  v7 (X55/X35H) desde 26/12/2026 (`docs/avaliacao-panvk.md`), mas a sonda mede
  EGL + GLES apenas — para Vulkan existe `scripts/vulkan-probe.sh`. O `libmali`
  traz Vulkan/OpenCL no blob, sem loader/ICD na imagem.
- **Desempenho não é testado** — isto é suporte funcional. Para fps/throughput
  use `scripts/gpu-bench.sh` e `scripts/kmsdrm-flip-probe.sh`.

## Contrato de testes

`tests/opengl-probe.test.mjs` prende: toda função `teste_*` definida é chamada
pelo `executa_testes` e registra com `regista()`; as primitivas GL de verdade
(shader, draw, leitura, FBO, compute…) estão no fonte e não há `system`/`popen`;
o post-build só compila com EGL/GLES e falha alto; o selftest usa `WARN`/`SKIP`
e nunca `FAIL`; o wrapper tem sentinelas de ajuda; e, onde há gcc + headers
EGL/GLES, compila limpo com `-Wall -Wextra` e o `--json` é coerente com o exit
code e com a versão do contexto.
