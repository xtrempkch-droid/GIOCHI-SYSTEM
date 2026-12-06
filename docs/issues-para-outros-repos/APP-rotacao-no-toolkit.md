O `GIOCHI-SYSTEM` fechou a rotação do X55 **no toolkit**, e isso muda o que o
app tem de fazer. O pedido tem duas partes: **verificar** que o launcher e o app
de música continuam certos na imagem nova, e **remover** a rotação por software
quando puderem — ela passou a ser redundante, e hoje é o único caminho pelo qual
o app consegue ficar de cabeça para baixo.

## O que mudou, em uma frase

O `libSDL2` desta imagem lê a propriedade DRM `panel orientation` (que o kernel
deriva do device tree), apresenta o quadro girado e **entrega ao app uma janela
1280x720** onde o painel físico é 720x1280. Antes, o app recebia uma janela
**720x1280** e tinha de girar o próprio conteúdo.

```text
antes   painel 720x1280  ->  SDL entrega 720x1280  ->  app gira 270
agora   painel 720x1280  ->  SDL entrega 1280x720  ->  app NÃO gira
```

Onde não há `rotation` no device tree (R35S, X35H, qualquer painel paisagem), o
caminho antigo roda inteiro: nada muda, e o app não precisa saber que o patch
existe.

## O que vocês precisam fazer: uma guarda de três linhas

Medido nos dois apps de vocês (`app/device/launcher-star-dust/crates/ui-sdl` e
`app/device/musica`): a cadeia de decisão é

```text
GIOCHI_ROTATE  ->  /user/.config/giochi/rotation  ->  fbcon/rotate
               ->  /proc/cmdline  ->  dedução pelo formato da janela
```

O `giochi-init` exporta `GIOCHI_ROTATE` a partir de `/etc/giochi/rotacao`, e o
`post-build` passou a gravar **`graus=0`** quando a imagem tem o patch. Ou seja:
**na imagem nova, a cadeia já devolve 0 e o app não gira.** Se vocês não
mexerem em nada, o comportamento fica certo.

O que pedimos é a guarda que torna isso verdade em qualquer imagem, inclusive
numa de campo que ainda não tem o patch:

```rust
// A pergunta certa é o formato da JANELA, não o que o arquivo declara:
// se o toolkit já girou, ele entregou paisagem, e girar de novo dá 180° fora.
let rot = if janela_retrato && rot_declarada_em_graus_90_ou_270 {
    rot_declarada
} else {
    Rotation::None
};
```

Repare no detalhe: a guarda é sobre **90 e 270**, que são os que trocam os
eixos. Um `180` declarado num painel paisagem continua valendo — a janela é
paisagem antes e depois, e a guarda não pode engolir esse caso.

No launcher isso é uma linha em `draw::rotacao_configurada` (ela já recebe
`formato_retrato = oh > ow`, que é exatamente a pergunta); no app de música, o
equivalente no `pintor.rs`.

## O campo que vocês vão ver mudar

`/etc/giochi/rotacao` deixou de ter uma rotação e passou a ter duas, com nomes
que dizem a quem servem:

```text
graus=0            <- o que o APP precisa girar. É esta que vocês leem.
painel_graus=270   <- a rotação do painel, do DTB. Fato do hardware.
sdl=270            <- quanto o toolkit já aplica sozinho
fbcon=3
origem=dtb
```

Imagem anterior ao patch não tem as chaves novas, e ali `graus` **era** a do
painel. Os dois formatos funcionam; é por isso que a guarda pelo formato da
janela é melhor que confiar em qualquer uma das chaves.

**O que não fazer:** ler `painel_graus` para decidir rotação de app. É o fato do
hardware, e o app já recebe o conteúdo girado.

## O que já está pronto do lado do sistema

- `giochi-init` exporta `GIOCHI_ROTATE=0` na imagem nova (verificado rodando o
  bloco real do script).
- `giochi-orientacao` e `giochi-selftest` passaram a comparar o device tree com
  `painel_graus`, e a distinguir os dois casos na saída.
- O selftest **avisa** quando `sdl` e `graus` são ambos diferentes de zero:
  esse é o estado 180° fora, e ele aparece no diagnóstico em vez de virar
  "a interface está de cabeça para baixo" sem explicação.

## O que pedimos que documentem no repo de vocês

Não é burocracia — é o que evita a próxima pessoa "consertar" a rotação de
volta:

1. que o `libSDL2` desta imagem gira por conta própria, e que a janela entregue
   é a lógica (1280x720), não a do painel;
2. que `graus` é o que o app deve girar e `painel_graus` é o hardware;
3. a data e o commit da imagem em que adotaram isso.

## Como conferir na imagem nova

```sh
cat /etc/giochi/rotacao              # graus=0 painel_graus=270 sdl=270
giochi-orientacao                    # as camadas, e o veredito
giochi-launcher                      # a interface tem de abrir em paisagem
```

Se a interface abrir **de cabeça para baixo**, o app está girando 270 além do
que o toolkit girou: é a guarda acima faltando. Se abrir com tarja preta em
cima e embaixo, o app está desenhando num projeto 720x1280 dentro de uma janela
1280x720 — é o `projecao()` recebendo a rotação que já não se aplica.

## Por que no toolkit e não em cada app

Foi medido, não escolhido por gosto: no RK3566 (VOP2) só os planos *Cluster*
(AFBC) aceitam `ROTATE_90|270`; todo app usa framebuffer linear, que só tem
`REFLECT_Y`. Então rotação de hardware não existe para o caso real. A
alternativa era cada app girar, e a lista de apps que teriam de fazer isso
inclui o PortMaster (terceiro) e o PPSSPP (binário de fora) — que não são
nossos. Fazendo no SDL2, todos eles ficam certos sem uma linha.
