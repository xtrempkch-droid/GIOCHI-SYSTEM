O pedido de 26/12/2026 deixou o esqueleto da atualização no launcher
(`crates/ui-sdl/src/atualizacao.rs`, linha de Config › Sistema no índice 4
comentada). Do lado do **Giochi System** o aplicador agora existe e está no
aparelho: `/usr/bin/giochi-update`. Falta o que só o launcher pode fazer —
mostrar a linha, pedir confirmação e chamar o aplicador por caminho absoluto.

## O que já acontece sem o launcher

O sistema já **verifica e baixa** a imagem nova sozinho:

- no boot, o init script `/etc/init.d/S55update` agenda
  `/usr/bin/giochi-update --auto` em segundo plano (20 s de atraso, depois do
  relógio e da rede; sem internet ele sai em silêncio);
- quando o usuário prova a internet por `giochi-net --wifi` ou `giochi-net --usb`,
  o `giochi-net` dispara o mesmo `--auto` em segundo plano.

O `--auto` é `--check` + `--baixar`, e **nunca instala**: o sistema não grava no
cartão nem reinicia sozinho. A política é: verifica e baixa automaticamente;
**instala só com confirmação** — que é o que o launcher (ou o comando
`giochi-update --instalar` no terminal) faz.

## O contrato do aplicador (linha de comando)

Tudo por caminho absoluto: `/usr/bin/giochi-update`. Não há dependência de
`PATH`, de terminal nem de variável de ambiente.

| Comando | O que faz | Código de saída |
| --- | --- | --- |
| `giochi-update --check --json` | consulta o canal e responde em uma linha JSON | `0` = consultou (havendo ou não atualização); `1` = sem internet/erro (o JSON traz `"erro"`) |
| `giochi-update --status --json` | estado local, **sem rede** | `0` |
| `giochi-update --instalar` | confere o `sha256`, grava a imagem no cartão e reinicia | `0` = gravou e está reiniciando; `1` = erro (mensagem no `stderr`) |
| `giochi-update --baixar` | baixa/confere a imagem do último `--check` | `0`/`1` |
| `giochi-update --canal giochi-os\|giochi-system` | persiste o canal em `/user/.giochi/update/canal` | `0` |

O canal padrão é `giochi-os` (release do Giochi os, `system.version`); o
alternativo é `giochi-system` (página `imagens` deste repositório, `commit` do
`build-info`).

### `--check --json` — o que o launcher lê

```json
{"ok":true,"canal":"giochi-os","instalada":"0.1.6","disponivel":true,"versao":"0.1.7","commit":"","tamanho_bytes":72277372,"baixado":true,"arquivo":"/user/.giochi/update/giochi-powkiddy-x55-0.1.7.img.xz"}
```

| Campo | Significado |
| --- | --- |
| `ok` | `true` = a consulta funcionou; `false` = veja `erro` (`sem-internet`, `relogio`, `consulta`, `download`) |
| `canal` | `giochi-os` ou `giochi-system` |
| `instalada` | versão instalada (`0.1.6` no canal do OS; os 8 primeiros do `commit` no do Sistema; `desconhecida` quando ainda não há registro) |
| `disponivel` | `true` só quando a versão do canal é mais nova (ou desconhecida) |
| `versao` | versão oferecida pelo canal (`0.1.7` no OS; `built_at_utc` no Sistema); no Sistema o `commit` completo vai em `commit` |
| `tamanho_bytes` | tamanho anunciado do arquivo (0 quando o canal não informa) |
| `baixado` | `true` = a imagem já está baixada e conferida em `/user`, pronta para instalar **sem rede** |
| `arquivo` | caminho da imagem baixada (vazio quando não há) |

Sem internet o comando sai `1` e imprime
`{"ok":false,"erro":"sem-internet","disponivel":false}` (ou
`"erro":"relogio"` quando o relógio está antes do piso do build — o HTTPS
falharia com `CERTIFICATE_VERIFY_FAILED`). O `--check` **não** baixa: quem baixa
é o `--auto` do sistema (no boot/rede) ou `--baixar`.

`--status --json` devolve os mesmos campos exceto `commit`/`tamanho_bytes`, sem
usar a rede — é o que serve para a tela abrir rápido e mostrar o que já se sabe.

### Mapeando em `atualizacao.rs`

- `verificar()`: procure `/usr/bin/giochi-update`, execute `--check --json`
  (ou `--status --json` para leitura sem rede) e devolva `Some(Atualizacao)`
  quando `disponivel=true`. O `Atualizacao` do esqueleto tem `versao`,
  `tamanho_bytes` e `notas`; `versao` e `tamanho_bytes` vêm direto do JSON
  (`notas` pode ficar vazio ou receber `canal`).
- Quando `disponivel=true` e `baixado=false`, a tela pode dizer "baixando…"
  (o `--auto` do sistema costuma ter baixado antes) ou chamar `--baixar` com o
  caminho absoluto.
- `aplicar()`: **só depois da confirmação do usuário** (o overlay de aviso de
  reinício que o esqueleto já descreve), execute `giochi-update --instalar`
  por caminho absoluto, sem encadear download. O comando confere o `sha256` de
  novo, grava a imagem no cartão e chama `reboot -f`; quando ele volta com `0`
  o aparelho está reiniciando. Grave a linha no `/user/.giochi/launcher.log`
  como as demais operações; em `Err`, mostre o `stderr` no toast.
- Se `baixado=true`, o `--instalar` funciona **sem rede** — é o caso comum de
  quem confirmou depois do download automático.

### O que não fazer

- **Não** implementar download/aplicação própria no launcher: o aplicador tem a
  conferência de hash, a validação do layout do cartão e a preservação de
  `/user` testadas; um segundo caminho divergiria em silêncio.
- **Não** chamar `--instalar` sozinho (boot, timer, revisão de catálogo): a
  política é instalar só com confirmação; o aparelho reinicia no fim.
- **Não** ler `/etc/giochi/build-info.txt` como versão do OS: no canal padrão
  (`giochi-os`) a versão instalada vem de `/etc/giochi/os-version` (pedido ao
  Giochi os) ou do estado `/user/.giochi/update/estado`, e é o campo `instalada`
  do JSON que já entrega o valor certo.

## O que pedimos neste repositório

1. Implementar o esqueleto que já existe (`atualizacao.rs`, linha de Config ›
   Sistema no índice 4, chaves de idioma `SetUpdate`,
   `SetUpdateNotImplemented`, toasts), chamando `/usr/bin/giochi-update` como
   descrito acima.
2. Documentar no `docs/usb-e-atualizacao.md` de vocês que a atualização passou
   a existir e qual comando/oção de interface foi adotada (com o commit).

O documento técnico do lado do sistema é `docs/atualizacao.md` do
`GIOCHI-SYSTEM`.
