Em 27/12/2026 o Giochi System passou a publicar **duas pilhas gráficas** — a
**estável** (Mesa 24.0.9, o padrão de sempre) e a **ALFA** (Mesa 26.3.3 do fork
`mesa-panfrost-rk3566`, com OpenGL 3.3 Core e PanVK 1.3 na Bifrost v7). O que
muda para o **Giochi os** está abaixo; o fluxo normal de vocês **não quebra**,
mas há dois pedidos e uma armadilha que quase aconteceu.

## 1. O que quase aconteceu (e a correção que fizemos do nosso lado)

O `discover` de vocês resolve o build do sistema assim:

```text
repos/<GIOCHI-SYSTEM>/actions/workflows/build-linux-arm64.yml/runs
    ?branch=main&status=success&per_page=1
```

Essa consulta não filtra por evento. Enquanto o alfa era um input do dispatch
desse mesmo workflow, o run alfa (**52069961535**, Mesa 26.3.3) era a resposta —
ou seja, a próxima publicação do Giochi os teria pegado o driver de teste como
a imagem **padrão**, sem ninguém pedir.

A correção foi do nosso lado e **não exige mudança no Giochi os**:

| Build | Workflow | Pilha gráfica | Entra no "último run bem-sucedido" de `build-linux-arm64.yml`? |
| --- | --- | --- | --- |
| **estável** | `build-linux-arm64.yml` (push em `main`, ou dispatch manual) | Mesa 24.0.9 | **sim** — todo run dele é estável |
| **alfa** | `build-linux-arm64-alfa.yml` ("Build Giochi System ARM64 (ALFA)", só dispatch) | Mesa 26.3.3 + PanVK | **não** — é outro workflow |

O workflow do alfa chama o estável como workflow reutilizável
(`uses: .../build-linux-arm64.yml`, `mesa_alpha: "true"`). Matriz, cache,
validação e artefatos são os mesmos — o artefato continua se chamando
`giochi-system-<aparelho>`.

**Pedido 1:** documentar em `docs/juncao.md` que o build padrão é sempre o
estável, que a consulta "último run bem-sucedido de `build-linux-arm64.yml`"
continua correta, e que o alfa é um **outro workflow** (só entra via
`system_run_id`).

## 2. O que o artefato passou a dizer (o dado que o Giochi os precisa ler)

O `build-info.txt` (no artefato e em `/etc/giochi/build-info.txt` na imagem)
ganhou **três linhas**:

```text
buildroot=2025.02
mesa=26.3.3            ← a versão do Mesa que está na imagem
mesa_alpha=1           ← 1 = pilha ALFA; 0 = pilha ESTÁVEL (Mesa 24.0.9)
panvk=1                ← 1 = há PanVK (Vulkan) neste aparelho; 0 = não
commit=…
built_at_utc=…
```

- `mesa_alpha` é **0 ou 1** — é o mesmo valor de `GIOCHI_WITH_MESA_ALPHA` do
  build. `1` ⇒ a imagem veio do workflow ALFA e a página de imagens é
  `imagens-alfa`.
- `panvk=1` só em X55 e X35H (Mali-G52, Bifrost v7) com o Mesa 26.3.3. O R35S
  (Mali-G31, Bifrost v6) fica `panvk=0` mesmo no alfa.
- Artefato de build **anterior a 27/12/2026** não tem as três linhas: trate
  campo ausente como `mesa_alpha=0` (naquelas imagens o Mesa é o 24.0.9).

**Pedido 2:** ler `mesa`, `mesa_alpha` e `panvk` do `build-info.txt` e
propagar para o `release.json`, para quem baixa a imagem enxergar a pilha. O
nome do campo é de vocês; uma sugestão:

```json
"system": {
  "buildroot": "2025.02",
  "graphics": { "mesa": "26.3.3", "alpha": true, "panvk": true }
}
```

E no que vocês já publicam: uma linha `gráficos: Mesa 26.3.3 (ALFA) + PanVK` no
`README.txt` quando `alpha` for true (`Mesa 24.0.9 (estável)` quando false), e
um selo **ALFA** no card do site. Sem isso, a única forma de saber a pilha é
abrir o `build-info.txt` por dentro do artefato.

## 3. Publicar um alfa de propósito

Quando quiserem publicar a pilha ALFA pelo Giochi os, o dispatch de vocês
recebe `system_run_id` com o id de um run do workflow **ALFA** (o número na URL
do run em *Build Giochi System ARM64 (ALFA)*):

```text
system_run_id = 52069961535    (run do workflow ALFA, 4/4 success)
```

O `actions/download-artifact --run-id` não olha o workflow de origem — os
artefatos têm o mesmo nome (`giochi-system-<aparelho>`).

## 4. As duas páginas de imagens do GIOCHI-SYSTEM (para não confundir com a de vocês)

| Tag | Pilha | O que é |
| --- | --- | --- |
| `imagens` | Mesa 24.0.9 (estável) | página **padrão** — a mesma origem do Giochi os |
| `imagens-alfa` | Mesa 26.3.3 + PanVK | página de **teste** do driver novo — não substitui a padrão |

São imagens cruas do sistema (sem apps), de outra release; a de vocês é a que
leva os apps e o site. O texto das duas páginas sai de
`scripts/notas-release.sh`, e o workflow **recusa** publicar o alfa em `imagens`
(e vice-versa) quando o `mesa_alpha` dos artefatos não casa com a tag.

## 5. Referência e como conferir

Documento completo do nosso lado:
[`docs/consumo-pelo-giochi-os.md`](https://github.com/xtrempkch-droid/GIOCHI-SYSTEM/blob/main/docs/consumo-pelo-giochi-os.md)
(o que o Giochi os lê, o que mudou, checklist e comandos de conferência).

```bash
# qual run o discover de vocês usaria hoje
gh api "repos/xtrempkch-droid/GIOCHI-SYSTEM/actions/workflows/build-linux-arm64.yml/runs?branch=main&status=success&per_page=1" \
  --jq '.workflow_runs[] | "\(.id) \(.event) \(.head_sha[0:10])"'

# a pilha da imagem publicada em cada página
gh release download imagens --repo xtrempkch-droid/GIOCHI-SYSTEM \
  -p "giochi-system-powkiddy-x55-build-info.txt" -O - | grep -E '^mesa'
gh release download imagens-alfa --repo xtrempkch-droid/GIOCHI-SYSTEM \
  -p "giochi-system-powkiddy-x55-build-info.txt" -O - | grep -E '^mesa'
```

Esperado: `imagens` → `mesa=24.0.9`, `mesa_alpha=0`, `panvk=0`;
`imagens-alfa` → `mesa=26.3.3`, `mesa_alpha=1`, `panvk=1`.

**Pedido 3 (documentação no repo de vocês):** depois de adotar, escrevam em
`docs/` do GIOCHI-OS o commit em que a leitura dos campos passou a valer — como
combinado na regra de documentar cada mudança adotada.
