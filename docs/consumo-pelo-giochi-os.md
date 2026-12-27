# Como o Giochi os usa as imagens deste repositório

O **Giochi os** não compila nada: ele pega o que o **Giochi System** buildou,
injeta os apps e publica. Este documento lista o que ele lê daqui, o que
mudou em **27/12/2026** com a pilha gráfica em dois níveis (Mesa 24.0.9 estável
× Mesa 26.3.3 ALFA) e o que isso muda no lado dele.

> Quem quiser o resumo de uma linha: **o build padrão continua sendo o mesmo
> workflow e a mesma página, e agora é sempre o estável. O ALFA mora em outro
> workflow e em outra página — ele não aparece na busca do Giochi os.**

## 1. O que o Giochi os já lê deste repositório

| O quê | Onde | Como |
| --- | --- | --- |
| Aparelhos habilitados | `device/devices.json` (checkout raso) | `devices[].enabled` |
| Build do sistema | Actions → run de **`build-linux-arm64.yml`** em `main`, `status=success`, o mais recente (ou `system_run_id`) | API de runs do Actions |
| Artefato do aparelho | `giochi-system-<aparelho>` desse run | `actions/download-artifact --run-id` |
| Metadados | `device.json`, `build-info.txt`, `SHA256SUMS` dos artefatos | `require` e `sha256sum -c` |
| Versão do Buildroot | `buildroot=` do `build-info.txt` | `release.json#system.buildroot` |

O `discover` do GIOCHI-OS faz a consulta do run assim (`.github/workflows/release.yml`):

```text
repos/<GIOCHI-SYSTEM>/actions/workflows/build-linux-arm64.yml/runs
    ?branch=main&status=success&per_page=1
```

**Ela não filtra por evento.** Um `workflow_dispatch` entra na resposta do mesmo
jeito que um push.

## 2. O que mudou em 27/12/2026

O Mesa 26.3.3 do fork `mesa-panfrost-rk3566` (OpenGL 3.3 Core + PanVK 1.3 na
Bifrost v7) entrou como **ALFA opt-in**, e o Mesa 24.0.9 do Buildroot 2025.02
voltou a ser o padrão. Ver [`gpu-drivers.md`](gpu-drivers.md) §11 e
[`avaliacao-panvk.md`](avaliacao-panvk.md).

| | Antes (até 26/12) | Agora (27/12 em diante) |
| --- | --- | --- |
| Build padrão | Mesa 24.0.9 | **Mesa 24.0.9** (igual) |
| Mesa 26.3.3 | estava **no lugar** do 24.0.9 | só com `GIOCHI_WITH_MESA_ALPHA=1`, na imagem ALFA |
| Workflows do build | um só (`build-linux-arm64.yml`) | **dois**: o estável e o ALFA |
| Release de imagens | uma (`imagens`) | **duas**: `imagens` (estável) e `imagens-alfa` (ALFA) |
| `build-info.txt` | 8 linhas | **+3 linhas**: `mesa=`, `mesa_alpha=`, `panvk=` |

### Os dois workflows

| Workflow | Arquivo | Como dispara | Pilha | Entra na busca do Giochi os? |
| --- | --- | --- | --- | --- |
| **Build Giochi System ARM64** | `build-linux-arm64.yml` | push em `main`; `workflow_dispatch` | **Mesa 24.0.9 (estável)** — sempre | **sim** |
| **Build Giochi System ARM64 (ALFA)** | `build-linux-arm64-alfa.yml` | `workflow_dispatch` apenas | Mesa 26.3.3 + PanVK | **não** (é outro workflow) |

O workflow ALFA não duplica nada: ele **chama** o `build-linux-arm64.yml` como
workflow reutilizável (`uses: ...`), com `mesa_alpha: "true"`. Matriz, cache,
validação e artefatos são os mesmos; os artefatos têm o mesmo nome
(`giochi-system-<aparelho>`).

**Por que separar, e não um input do dispatch.** Com o alfa como input do
`build-linux-arm64.yml`, o run alfa aparecia como o "último run bem-sucedido"
desse workflow — e a consulta do `discover` do Giochi os **o pegaria como a
imagem padrão**. Medido em 27/12/2026: os runs `52057882266` (estável, push) e
`52069961535` (alfa, dispatch) tinham o mesmo commit, e o segundo era a
resposta da consulta. Com o workflow separado isso não acontece mais: todo run
de `build-linux-arm64.yml` é estável.

## 3. O que o `build-info.txt` traz agora

O arquivo existe em dois lugares, com o mesmo conteúdo: no artefato
(`out/<aparelho>/build-info.txt`) e dentro da imagem
(`/etc/giochi/build-info.txt`).

```text
name=Giochi System
device=powkiddy-x55
device_name=Powkiddy X55
arch=arm64
buildroot=2025.02
version=main-<commit>
commit=<sha>
built_at_utc=2026-12-27T06:44:40Z
mesa=26.3.3            ← o que o Mesa tem dentro da imagem
mesa_alpha=1           ← 1 = pilha ALFA (Mesa 26.3.3); 0 = pilha ESTÁVEL (Mesa 24.0.9)
panvk=1                ← 1 = há PanVK (Vulkan) neste aparelho; 0 = não (ou estável)
runner=...
hostname=...
root_password=definida no build (não registrada)
```

- `mesa_alpha` é **0 ou 1** — é o mesmo valor da variável `GIOCHI_WITH_MESA_ALPHA`
  do build. `1` ⇒ a página de imagens é `imagens-alfa` e o workflow é o ALFA.
- `panvk=1` só em X55 e X35H (Mali-G52, Bifrost v7) com o Mesa 26.3.3. O R35S
  (Mali-G31, Bifrost v6) fica `panvk=0` mesmo no alfa.
- Artefato de build **anterior a 27/12/2026** não tem as três linhas: o
  Giochi os deve tratar "campo ausente" como estável (naquelas imagens o Mesa é
  o 24.0.9 do Buildroot).

### O que colocar no `release.json` (sugestão para o GIOCHI-OS)

O schema é de vocês; o que importa é **não perder os três campos**, porque o
site e o `README.txt` são a única janela de quem baixa a imagem:

```json
"system": {
  "buildroot": "2025.02",
  "graphics": {
    "mesa": "26.3.3",
    "alpha": true,
    "panvk": true
  }
}
```

Sugestões de como consumir (todas no lado do GIOCHI-OS):

- `README.txt`: uma linha `gráficos: Mesa 26.3.3 (ALFA) + PanVK` quando
  `alpha` for true; `Mesa 24.0.9 (estável)` quando false.
- site: um selo **ALFA** no card do aparelho quando `alpha` for true.
- `input.graphics`? Não é necessário — `system.graphics` já é o sistema.

## 4. Publicar um alfa de propósito

O fluxo normal do Giochi os **não precisa de mudança**: continuar pegando o
último run bem-sucedido de `build-linux-arm64.yml` já dá o estável.

Para publicar um build ALFA pelo Giochi os, o dispatch dele recebe
`system_run_id` com o id de um run do workflow **ALFA** (o número da URL de
Actions do run em "Build Giochi System ARM64 (ALFA)"):

```text
run_id do GIOCHI-SYSTEM = 52069961535   (run do workflow ALFA)
```

O download do artefato (`giochi-system-<aparelho>`) funciona igual — a API do
`actions/download-artifact` não olha o workflow de origem, só o `run-id`.

## 5. As páginas de imagens (deste repositório)

| Tag | Pilha | O que é |
| --- | --- | --- |
| `imagens` | Mesa 24.0.9 (estável) | **a página padrão** — e a origem do Giochi os |
| `imagens-alfa` | Mesa 26.3.3 + PanVK | **teste** do driver novo; não substitui a padrão |

As duas são releases **deste** repositório (imagem crua do sistema, sem apps).
A release do Giochi os é outra, com o recorte dele. O texto das duas páginas
(`scripts/notas-release.sh`) explica qual é qual, e o workflow recusa publicar
o alfa na tag `imagens` (e vice-versa) quando o `mesa_alpha` dos artefatos não
casa com a tag.

## 5-A. A atualização pelo aparelho e o que o Giochi os precisa entregar

Desde 27/12/2026 o aparelho tem o `giochi-update` (ver
[`atualizacao.md`](atualizacao.md)). O **canal padrão** é a release do
Giochi os, e o atualizador lê exatamente:

- `https://github.com/xtrempkch-droid/GIOCHI-OS/releases/latest/download/<aparelho>-release.json`
- `system.version` (versão do OS), `system.image` (**só o nome** do arquivo),
  `system.imageSha256` (sha256 do `.img.xz` **comprimido**) e `system.sizeBytes`;
- a imagem em `releases/latest/download/<system.image>`.

O `release.json` atual (schemaVersion 2) já tem todos esses campos. O que falta
é a **versão instalada dentro da imagem**:

- [ ] Gravar `/etc/giochi/os-version` no rootfs de cada imagem, com uma linha
      só (`0.1.6`; `version=0.1.6` também serve) — o mesmo valor de
      `system.version`. Sem isso, uma imagem recém-gravada aparece como
      `instalada: "desconhecida"` e o aparelho oferece a própria versão como
      atualização. Pedido registrado em `GIOCHI-OS#8`.
- [ ] Manter os campos `system.version`, `system.image`, `system.imageSha256` e
      `system.sizeBytes` nesse formato (JSON indentado; `image` sem `/`).
- [ ] Manter o layout do MBR gerado pelo `make-sd-image.sh` do Giochi System
      (`DISK_ID=0x47494f43`, p1 em 64 MiB com 256 MiB, p2 de 1024 MiB, p3 em
      seguida): a atualização preserva o MBR e a p3, e recusa a imagem se o
      layout divergir (pediria regravar pelo PC).
- [ ] Marcar em `release.json#notes`/`README.txt` quando a versão tiver a
      pilha ALFA? **Não** é necessário para o atualizador: ele só olha a tag
      `latest` do Giochi os, e um alfa do sistema não é publicado lá pelo
      fluxo normal.

O canal alternativo (`giochi-system`) lê `imagens` do **GIOCHI-SYSTEM** e
compara o `commit` do `build-info.txt`; ele não é usado pelo Giochi os.

## 6. Checklist para o lado do GIOCHI-OS

- [ ] Ler `mesa`, `mesa_alpha` e `panvk` do `build-info.txt` do artefato e
      gravar em `release.json#system.graphics` (nomes a critério de vocês).
- [ ] Mostrar no `README.txt` e no site quando `alpha` for true.
- [ ] Documentar em `docs/juncao.md` que **o build padrão é sempre o estável** e
      que a busca "último run bem-sucedido de `build-linux-arm64.yml`" continua
      correta; o alfa é outro workflow e só entra via `system_run_id`.
- [ ] Tratar `mesa_alpha` ausente como `false` (artefato anterior a 27/12/2026).
- [ ] Gravar `/etc/giochi/os-version` na imagem (ver §5-A e `GIOCHI-OS#8`).

## 7. Como conferir (sem rodar nada)

```bash
# qual foi o último run que o discover do Giochi os usaria, e qual pilha ele tem
gh api "repos/xtrempkch-droid/GIOCHI-SYSTEM/actions/workflows/build-linux-arm64.yml/runs?branch=main&status=success&per_page=1" \
  --jq '.workflow_runs[] | "\(.id) \(.event) \(.head_sha[0:10])"'

# a pilha da imagem que ele publicou (baixando o build-info do artefato, ou da release)
gh release download imagens --repo xtrempkch-droid/GIOCHI-SYSTEM \
  -p "giochi-system-powkiddy-x55-build-info.txt" -O - | grep -E '^mesa'
gh release download imagens-alfa --repo xtrempkch-droid/GIOCHI-SYSTEM \
  -p "giochi-system-powkiddy-x55-build-info.txt" -O - | grep -E '^mesa'
```

Esperado: `imagens` → `mesa=24.0.9`, `mesa_alpha=0`; `imagens-alfa` →
`mesa=26.3.3`, `mesa_alpha=1`, `panvk=1`.
