O `GIOCHI-SYSTEM` fechou a rotação do X55 **no toolkit**: o `libSDL2` desta
imagem apresenta o quadro girado e entrega ao app uma janela em paisagem. Para
os jogos isso é boa notícia e um ajuste pequeno, e o ajuste pequeno é urgente —
sem ele o jogo fica **de cabeça para baixo**, que é pior que o problema
original.

## O que mudou

```text
antes   painel 720x1280  ->  SDL entrega 720x1280  ->  o jogo gira 270
agora   painel 720x1280  ->  SDL entrega 1280x720  ->  o jogo NÃO gira
```

O `libSDL2` lê a propriedade DRM `panel orientation` (que o kernel deriva do
**device tree**) e gira no `SwapWindow`. Onde o device tree não declara
`rotation` — R35S, X35H, qualquer painel paisagem — o caminho antigo roda
inteiro e nada muda.

## Quem já está certo e quem precisa mudar, por repo

Medido no código de vocês hoje:

| Repo | Como decide a rotação | O que acontece na imagem nova |
| --- | --- | --- |
| `cobrinha` | `crates/ui-sdl/src/video.rs`, `resolver()`: `GIOCHI_ROTATE` primeiro | **gira duas vezes** → 180° fora |
| `neon-drift` | mesmo `ui-sdl` | idem |
| `giochi-defender` | engine: `platform/sdl.rs` só **avisa**, não aplica | **certo**, mas imprime aviso falso |
| `giochi-tower` | idem | idem |

### `cobrinha` e `neon-drift`: a guarda de três linhas

`resolver()` consulta `GIOCHI_ROTATE` antes de olhar a janela, e o
`giochi-init` exporta esse valor a partir de `/etc/giochi/rotacao`. Na imagem
nova o arquivo passou a dizer **`graus=0`**, então a cadeia já devolve 0 e o
jogo não gira — **se vocês não mexerem em nada, o comportamento fica certo**.

O que pedimos é a guarda que vale em qualquer imagem, inclusive numa de campo
que ainda não tem o patch:

```rust
// A pergunta certa é o formato da JANELA que o SDL entregou, não o que o
// arquivo declara: se o toolkit girou, a janela veio paisagem, e girar de
// novo dá 180° fora.
let rot = if altura > largura && matches!(declarada, Cw90 | Ccw90) {
    declarada
} else {
    Rotacao::Nenhuma
};
```

Detalhe que não é preciosismo: a guarda é sobre **90 e 270**, os que trocam os
eixos. Um `180` declarado num painel paisagem continua valendo.

### `giochi-defender` e `giochi-tower`: remover um aviso que virou mentira

O `platform/sdl.rs` da engine (vendored em cada jogo, linha ~229) diz:

```rust
// the renderer does not apply the rotation yet (docs/KMSDRM.md §9)
if !rotation.is_identity() && video.current_video_driver() == "KMSDRM" {
    log::warn!("the panel reports rotation {rotation}; the engine draws upright, \
                so the picture will be turned.");
}
```

Esse aviso está **correto como leitura e errado como consequência**: ele lê
`/sys/class/graphics/fbcon/rotate` (=3 no X55, que é a rotação do **console**) e
conclui que a imagem sai girada. Agora ela não sai — o SDL2 gira. O aviso
aparece em todo boot no X55 e manda procurar um defeito que não existe.

A correção é remover o bloco, ou trocá-lo por uma linha informativa do tipo
"o toolkit gira; a engine desenha em paisagem". Aproveitem para corrigir o
comentário do `rotation.rs`, que descreve o mundo de antes.

## O que o sistema já garante, para vocês não precisarem fazer nada

- `GIOCHI_ROTATE=0` na imagem nova (verificado rodando o bloco real do
  `giochi-init`).
- `/etc/giochi/rotacao` com **duas** rotações, nomeadas por consumidor:

  ```text
  graus=0            <- o que o APP precisa girar (leiam esta, se lerem alguma)
  painel_graus=270   <- a rotação do painel, do DTB: fato do hardware
  sdl=270            <- quanto o toolkit aplica sozinho
  ```

- `giochi-orientacao` e `giochi-selftest` mostram as duas e **avisam** quando
  `sdl` e `graus` são diferentes de zero ao mesmo tempo — o estado 180° fora.

## O que pedimos que documentem no repo de vocês

1. que o `libSDL2` desta imagem gira por conta própria, e que a janela entregue
   é a lógica (1280x720), não a do painel;
2. que **nenhum jogo deve girar o próprio conteúdo** enquanto rodar por SDL2;
3. a data e o commit da imagem em que adotaram isso.

Sem esse registro, o próximo jogo copia o `ui-sdl` do `cobrinha` com a rotação
antiga dentro e volta a ficar de cabeça para baixo — e o sintoma vai parecer
regressão do sistema.

## Como conferir na imagem nova

```sh
cat /etc/giochi/rotacao        # graus=0 painel_graus=270 sdl=270
giochi-orientacao              # as camadas e o veredito
# e o jogo: precisa abrir em paisagem, ocupando a tela toda
```

Se o jogo abrir de cabeça para baixo: está girando 270 além do toolkit.
Se abrir com faixa preta em cima e embaixo: está desenhando num projeto 720x1280
dentro de uma janela 1280x720 — é o `projetar()`/`projecao()` recebendo uma
rotação que já não se aplica.

## O que isto muda no `render`/fps

Nada. A rotação acontece no `SwapWindow`, depois do desenho: o custo é uma
passagem de blit por quadro, e ela já era paga por quem girava em software — só
que agora é uma cópia de GPU em vez de centenas de quads girados um a um.

Medido no X55: o PPSSPP (que usa SDL2 e não gira nada) passou a preencher
**100% de 1280x720**, e o `kmscube` continua reportando `Mali-G52 r1
(Panfrost)`.
