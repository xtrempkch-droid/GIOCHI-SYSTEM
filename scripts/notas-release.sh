#!/usr/bin/env bash
# ============================================================
# Giochi System — título e notas das releases de imagens
# ============================================================
# giochi-system:help:begin
# Uso:
#   bash scripts/notas-release.sh --tag <tag> [opções]          # imprime as notas (markdown)
#   bash scripts/notas-release.sh --tag <tag> --title           # imprime só o título da release
#
# Opções:
#   --tag <tag>       `imagens` (pilha ESTÁVEL, Mesa 24.0.9) ou
#                     `imagens-alfa` (pilha ALFA, Mesa 26.3.3 + PanVK)
#   --title           imprime só o título, em vez das notas
#   --commit <sha>    commit do build (aparece nas notas)
#   --run-id <n>      id do run do Actions (o link do build)
#   --run-number <n>  número do run (texto do link; padrão: o run-id)
#   --assets <pasta>  pasta com os assets já preparados; dela saem a tabela de
#                     aparelhos e a pilha gráfica de cada um (build-info.txt)
#
# ## Por que existe
#
# Porque as mesmas notas são escritas por DOIS caminhos:
#
#   1. `build-linux-arm64.yml` (e o `build-linux-arm64-alfa.yml`, que o chama),
#      logo depois de compilar;
#   2. `publicar-release.yml`, que publica os artefatos de um build ANTERIOR.
#
# Duas cópias do mesmo texto em dois YAML divergem na primeira correção — e a
# página de download é justamente o que NINGUÉM deste repositório relê (§12.49).
#
# ## Por que as notas são longas
#
# Porque o leitor chega aqui sem contexto. Com a pilha gráfica em dois níveis
# (§12.111) existem DUAS páginas de imagens — `imagens` (estável, Mesa 24.0.9)
# e `imagens-alfa` (Mesa 26.3.3 + PanVK) — e quem abre a página pelo link não
# sabe qual das duas está lendo, nem que a outra existe. O texto tem de
# responder isso, o cabeçalho, sozinho.
#
# E tem de dizer o que o **Giochi os** usa: ele monta e publica o sistema a
# partir do último run bem-sucedido do `build-linux-arm64.yml`, que agora é
# sempre o ESTÁVEL (o alfa mora num workflow separado).
# giochi-system:help:end
# ============================================================

set -euo pipefail

TAG=""
TITULO=0
COMMIT=""
RUN_ID=""
RUN_NUMBER=""
ASSETS=""

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      sed -n '/^# giochi-system:help:begin$/,/^# giochi-system:help:end$/p' "$0" | sed '1d;$d;s/^# \{0,1\}//'
      exit 0
      ;;
    --tag)        TAG="${2:-}"; shift 2 ;;
    --title)      TITULO=1; shift ;;
    --commit)     COMMIT="${2:-}"; shift 2 ;;
    --run-id)     RUN_ID="${2:-}"; shift 2 ;;
    --run-number) RUN_NUMBER="${2:-}"; shift 2 ;;
    --assets)     ASSETS="${2:-}"; shift 2 ;;
    *)
      echo "ERRO: opção desconhecida: $1" >&2
      echo "Use --help para ver as opções." >&2
      exit 2
      ;;
  esac
done

case "$TAG" in
  imagens|imagens-alfa) ;;
  "")
    echo "ERRO: informe --tag imagens ou --tag imagens-alfa" >&2
    exit 2
    ;;
  *)
    # Tag fora dessas duas não tem texto escrito — e publicar uma página de
    # download com o texto da outra é o defeito que estas notas existem para
    # evitar. Melhor recusar.
    echo "ERRO: tag '$TAG' não é conhecida (só 'imagens' e 'imagens-alfa')." >&2
    echo "  'imagens'       = pilha ESTÁVEL (Mesa 24.0.9)" >&2
    echo "  'imagens-alfa'  = pilha ALFA (Mesa 26.3.3 + PanVK)" >&2
    exit 2
    ;;
esac

if [ "$TITULO" -eq 1 ]; then
  case "$TAG" in
    imagens)      echo "Imagens mais recentes — ESTÁVEL (Mesa 24.0.9)" ;;
    imagens-alfa) echo "Imagens ALFA — Mesa 26.3.3 + PanVK (não é a imagem padrão)" ;;
  esac
  exit 0
fi

# ── tabela dos aparelhos, lida dos `build-info.txt` dos assets ──────────────
#
# A pilha gráfica de cada aparelho é dado do BUILD (`mesa=`, `mesa_alpha=`,
# `panvk=` no build-info). Arquivo de build antigo (de antes dessa mudança) não
# tem os campos: aparece como `?`, e não derruba a publicação da página.
linhas_aparelhos() {
  [ -n "$ASSETS" ] && [ -d "$ASSETS" ] || return 0
  local n=0 bi dev mesa alfa panvk
  while IFS= read -r bi; do
    dev="$(sed -n 's/^device=//p' "$bi" | head -1)"
    mesa="$(sed -n 's/^mesa=//p' "$bi" | head -1)"
    alfa="$(sed -n 's/^mesa_alpha=//p' "$bi" | head -1)"
    panvk="$(sed -n 's/^panvk=//p' "$bi" | head -1)"
    mesa="${mesa:-?}"
    alfa="${alfa:-?}"
    panvk="${panvk:-?}"
    echo "| \`${dev:-?}\` | $mesa | $alfa | $panvk |"
    n=$((n + 1))
  done < <(ls "$ASSETS"/*build-info.txt 2>/dev/null | sort)
  [ "$n" -gt 0 ] || echo "| (sem build-info nos assets) | ? | ? | ? |"
}

# ── a conferência que fecha o erro mais caro ────────────────────────────────
#
# Publicar um build ALFA na página `imagens` poria o driver novo como padrão do
# Giochi os — o oposto do desenho. E publicar o estável em `imagens-alfa`
# deixaria uma página "ALFA" com o Mesa 24.0.9 dentro. Quando o build-info tem
# o campo `mesa_alpha`, os dois têm de casar com a tag.
if [ -n "$ASSETS" ] && [ -d "$ASSETS" ]; then
  while IFS= read -r bi; do
    alfa="$(sed -n 's/^mesa_alpha=//p' "$bi" | head -1)"
    [ -n "$alfa" ] || continue
    if [ "$TAG" = "imagens-alfa" ] && [ "$alfa" != "1" ]; then
      echo "ERRO: a tag é imagens-alfa mas $(basename "$bi") diz mesa_alpha=$alfa." >&2
      echo "  Publicar o estável numa página do alfa mostraria o Mesa 24.0.9 como ALFA." >&2
      exit 1
    fi
    if [ "$TAG" = "imagens" ] && [ "$alfa" = "1" ]; then
      echo "ERRO: a tag é imagens (página ESTÁVEL) mas $(basename "$bi") diz mesa_alpha=1." >&2
      echo "  Publicar o ALFA na página padrão o poria no lugar do estável para o Giochi os." >&2
      exit 1
    fi
  done < <(ls "$ASSETS"/*build-info.txt 2>/dev/null)
fi

roda=""
if [ -n "$RUN_ID" ]; then
  roda="Build [#${RUN_NUMBER:-$RUN_ID}](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/actions/runs/${RUN_ID})."
fi

if [ "$TAG" = "imagens" ]; then
  pilha_titulo="**ESTÁVEL** (Mesa 24.0.9)"
  banner="> **Esta é a página PADRÃO — pilha ESTÁVEL (Mesa 24.0.9).** É a imagem que
> o **Giochi os** pega para montar e publicar o sistema. Quem quer o aparelho
> no uso normal baixa daqui."
  papel_estavel="**padrão** — uso normal, e a origem do **Giochi os**"
  papel_alfa="**teste** do driver novo — opt-in"
  volta="Se você veio para testar o driver ALFA, a página das imagens do alfa é a
[**\`imagens-alfa\`**](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/releases/tag/imagens-alfa)."
else
  pilha_titulo="**ALFA** (Mesa 26.3.3 + PanVK)"
  banner="> **Esta é a página ALFA — não é a imagem padrão.** Pilha gráfica Mesa
> 26.3.3 do fork (OpenGL 3.3 Core + PanVK 1.3) para **teste**. Para o uso
> normal, e para o **Giochi os**, a página é a [**\`imagens\`**](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/releases/tag/imagens)."
  papel_estavel="**padrão** — uso normal, e a origem do **Giochi os**"
  papel_alfa="**teste** do driver novo — opt-in, e é **esta** página"
  volta="Para voltar ao padrão (Mesa 24.0.9), grave a imagem da página
[**\`imagens\`**](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/releases/tag/imagens). Não há
nada para desinstalar no aparelho: é só gravar a outra imagem no cartão."
fi

cat <<EOF
Imagens do Giochi System — $pilha_titulo — geradas pelo CI a partir do commit \`${COMMIT:0:12}\`.

$banner

**Não expiram** e o download **não exige login** (repositório público).
A tag é móvel: a cada publicação o conteúdo desta página é substituído.

## Duas páginas de imagens: a diferença é a pilha gráfica (Mesa)

Este repositório publica **duas** releases de imagens, com o mesmo layout, os
mesmos aparelhos e o mesmo resto do sistema (kernel, U-Boot, apps de sistema,
entrada, áudio, rotação). A diferença é **uma só**: o driver gráfico.

| Página | Pilha gráfica | Papel |
| --- | --- | --- |
| [\`imagens\`](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/releases/tag/imagens) | **Mesa 24.0.9** (Buildroot 2025.02) | $papel_estavel |
| [\`imagens-alfa\`](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/releases/tag/imagens-alfa) | **Mesa 26.3.3** do fork \`mesa-panfrost-rk3566\` (OpenGL 3.3 Core + PanVK 1.3) | $papel_alfa |

Você está na página **\`$TAG\`** ($pilha_titulo).

- **Não são "versão antiga" × "versão nova"**: é o mesmo sistema com dois
  drivers. Quem usa o aparelho normalmente fica na \`imagens\`.
- A \`imagens-alfa\` **não substitui** a \`imagens\`, e não há promoção
  automática: o driver alfa só vira padrão se o repositório for mudado de
  propósito (\`GIOCHI_WITH_MESA_ALPHA\`, §12.111 do \`AGENTS.md\`).
- **Trocar de uma para outra** é gravar a imagem da outra página no cartão,
  com o mesmo \`flash-sd.sh\`. $volta
- **Saber o que tem dentro**: o \`build-info.txt\` de cada aparelho (no artefato
  e em \`/etc/giochi/build-info.txt\` na imagem) traz \`mesa=\`,
  \`mesa_alpha=\` (0 ou 1) e \`panvk=\` (0 ou 1).

## Qual build o Giochi os usa

O **Giochi os** monta e publica a imagem do sistema a partir do **último run
bem-sucedido do workflow \`Build Giochi System ARM64\`** (\`build-linux-arm64.yml\`).
Com os dois níveis gráficos:

| Build | Workflow | Pilha | Entra na busca do Giochi os? |
| --- | --- | --- | --- |
| **estável** | \`build-linux-arm64.yml\` — push em \`main\`, ou dispatch manual | Mesa 24.0.9 | **sim** — todo run dele é estável |
| **alfa** | \`build-linux-arm64-alfa.yml\` ("Build Giochi System ARM64 (ALFA)") — só dispatch | Mesa 26.3.3 | **não** — workflow separado |

Os artefatos têm o mesmo nome nos dois (\`giochi-system-<aparelho>\`). Para
publicar um alfa pelo Giochi os, o dispatch dele recebe \`system_run_id\` com o
id de um run do workflow ALFA. O detalhe (e o que o Giochi os deve ler do
\`build-info.txt\`) está em
[\`docs/consumo-pelo-giochi-os.md\`](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/blob/main/docs/consumo-pelo-giochi-os.md).

## O que muda na pilha ALFA (\`imagens-alfa\`)

| | Estável (\`imagens\`) | ALFA (\`imagens-alfa\`) |
| --- | --- | --- |
| Mesa | 24.0.9 | 26.3.3 (fork) |
| OpenGL de desktop (Bifrost v7) | 3.1 | **3.3 Core** (GLSL 3.30) |
| Vulkan (PanVK) | — | **1.3.363**, nos Bifrost v7 (X55 e X35H) |
| wayland / wayland-protocols | 1.23.1 / 1.39 | 1.25.0 / 1.49 |
| R35S (Mali-G31, Bifrost v6) | igual | Mesa 26.3.3 **sem** GL 3.3 e **sem** PanVK |
| Tamanho do artefato | — | +12 MiB (X55/X35H), +2,5 MiB (R35S) |
| Risco | driver com meses de uso | driver novo: medido no X55 em 26/12/2026, sem uso em jogo Vulkan real |

## Como gravar

\`\`\`bash
# 1. baixe o .img.gz do seu aparelho e confira o SHA256
sha256sum giochi-system-<aparelho>-sd.img.gz

# 2. grave (o script aceita .gz direto, sem descomprimir)
sudo bash scripts/flash-sd.sh <arquivo>.img.gz /dev/sdX --expect-gib <N>
\`\`\`

O \`--expect-gib\` evita gravar no cartão errado quando há dois no PC
(§12.8 do AGENTS). O tamanho que vale é o que o aparelho reporta em \`mmc info\`.

## Conteúdo

| Arquivo | O que é |
| --- | --- |
| \`*-sd.img.gz\` | **a imagem para gravar no cartão** |
| \`*SHA256SUMS\` | hashes de tudo, para conferir o download |
| \`*Image\`, \`*.dtb\`, \`*u-boot*\` | as peças soltas, para diagnóstico |
| \`*build-info.txt\` | commit, instante e pilha gráfica (\`mesa=\`, \`mesa_alpha=\`, \`panvk=\`) |

### Aparelhos neste build

| Aparelho | mesa | mesa_alpha | panvk |
| --- | --- | --- | --- |
EOF
linhas_aparelhos

if [ -n "$roda" ]; then
  echo
  echo "$roda"
fi
