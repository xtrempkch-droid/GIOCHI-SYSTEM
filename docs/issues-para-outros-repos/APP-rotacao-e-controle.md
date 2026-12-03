O `GIOCHI-SYSTEM` fechou três frentes em 03/12/2026 que mudam o que a imagem
entrega ao app. Duas delas já são **defeito visível** no launcher de hoje; a
terceira é contrato novo que ainda não existe do lado de vocês. O pedido tem
duas partes: **adotar** e **documentar**. A segunda não é burocracia — o que não
está escrito no repo de vocês se perde na próxima troca de pessoa, e o sintoma
volta como "o sistema está quebrado".

## 1. Rotação: o device tree é a fonte, e cada app gira o próprio conteúdo

A rotação saiu da linha de comando e passou a vir do **DTB** (`panel@0/rotation`,
em graus anti-horários). O `post-build` confere o DTB contra a declaração e
**falha o build** se divergirem; o resultado fica em:

```text
/etc/giochi/rotacao
graus=270
fbcon=3
origem=dtb
```

O `giochi-init` exporta `GIOCHI_ROTATE` (0/90/180/270) para o launcher, se o
usuário não tiver o arquivo dele. O launcher **já gira** — medido no X55.

O que **não** existe, e não vai existir por configuração: rotação de hardware.
No RK3566 (VOP2) só os planos *Cluster* (AFBC) aceitam `ROTATE_90|270`; todo app
usa framebuffer linear, que só tem `REFLECT_Y`. E `video_rotation` do RetroArch
foi medido e **não gira**: 0..3 muda só o viewport, o texto continua horizontal
no buffer.

Consequência para vocês: **todo app de tela cheia que o launcher lançar precisa
girar o próprio conteúdo**, lendo `/etc/giochi/rotacao` (ou `GIOCHI_ROTATE`).
Hoje os jogos e o PortMaster saem **verticais** no X55, e o launcher — que gira
— deixa isso evidente ao voltar para ele.

O que pedimos que documentem: onde o app lê a rotação, o que ele faz quando o
arquivo não existe (default 0?), e que o valor é **graus anti-horários** (o
mesmo sentido do DT, e o complemento do que o fbcon usa — `fbcon = graus/90`).
Sem isso, o próximo app que entrar lê `270`, gira 270 e fica de cabeça para
baixo.

## 2. Entrada: o device canônico é o `Giochi Gamepad`, e há dois `event*` que não são controle

Medido no R35S em 15/11/2026: o launcher abre **três** devices de entrada —
`event0` (jack de fone, sem classe), `event1` (`gpio-keys-vol`, um **teclado** de
volume) e `event2` (o controle). Ler `event1` e tratar como navegação é
literalmente "os botões viram teclado" — só que são as teclas de volume. Junto
com isso aparece um cursor na tela que não tem o que mover.

O `S52gamepad` publica **um** device virtual (`Giochi Gamepad`) com 17 códigos
fixos e 4 eixos normalizados em `-32767..32767`, igual em todo aparelho — o
X55 separa botões e eixos em dois nós do kernel, o R35S junta os dois, e o
virtual elimina a diferença. A convenção do projeto é **A = `BTN_EAST`**, o
oposto do mapa automático do SDL2.

O que pedimos:

- enumerar o `Giochi Gamepad` e **ignorar** device sem classe de joystick — em
  particular `rk817_ext Headphones` e `gpio-keys-vol`;
- não somar fontes de input com mapas diferentes (é o defeito do `neon-drift`,
  corrigido no repo deles: `GIOCHI-GAMES#1`);
- documentar **qual device** o launcher abre e **por quê**, e o que ele faz se o
  `S52gamepad` não estiver no ar (imagem antiga).

## 3. Runtimes de terceiros: `/user`, e uma ferramenta para cada um

Nem o PortMaster nem o RetroArch entram na imagem — licença (§15 do nosso
`AGENTS.md`: GPL fora da imagem assinada). Eles vivem em `/user`, que agora é
**partição de dados** e sobrevive a regravar a imagem.

PortMaster, como já está na `APP-ports-e-loja` (`#2`): publicar
`/user/apps/<slug>/` com `metadata.json {"kind":"app"}` e um `entrypoint` que
faz `exec giochi-ports --rodar <nome>`.

RetroArch, e isto é novo: existe o `giochi-retro` em `/usr/bin`, com

```sh
giochi-retro --status                 # o estado, e o que cada item quebra
giochi-retro --instalar <pacote>      # tar.gz, conferindo o sha256
giochi-retro --controle               # escreve o mapa do controle no cfg
giochi-retro --cores                  # cores em /user + URL do Core Downloader
giochi-retro --menu [rgui|ozone]      # rgui funciona sem assets
giochi-retro --log [--seguir]
giochi-retro --rodar <core|port>
```

Dois achados que valem para qualquer app que embale um runtime, e que só
apareceram medindo:

- o `retroarch.cfg` que o próprio RetroArch gera traz
  `input_player1_a_btn = "nul"` e companhia: ele espera um perfil de autoconfig
  que não existe para o nosso pad, e **nenhum botão responde**;
- o `jsN` do sysfs **não é** o índice que ele usa (`js2` → índice `1`, porque o
  SDL descarta o device sem eixos). Cravar o número do nó entrega o device sem
  botão ao jogador 1.

O que pedimos que documentem: que o runtime mora em `/user`, **onde** o app
guarda o pacote e o que ele faz quando o runtime não está instalado (a mensagem
tem de dizer o comando, não "erro de drivers").

## 4. O contrato do DRM, que vocês já cumprem

O `app.encerrar()` do launcher libera o DRM master antes de lançar filho — está
certo e foi medido. O que pedimos é que isso fique **escrito**, porque é a linha
que separa "o port abre" de `kmsdrm not available`: quem mexer no ciclo de vida
do `Painter` amanhã precisa saber que ele não pode continuar vivo durante o
filho.

## O que documentar, e onde

Não pedimos um documento novo por item. Pedimos que o que já existe em
`docs/integracao.md` e `docs/controles.md` passe a cobrir, com **o commit em que
foi adotado**:

| Assunto | O que fica escrito |
| --- | --- |
| rotação | de onde o app lê, o sentido dos graus, e o comportamento sem o arquivo |
| entrada | qual device, quais ignorar, e o que acontece sem o `S52gamepad` |
| PortMaster | o caminho do wrapper, o `entrypoint` e o comando |
| RetroArch | o `giochi-retro` e os quatro subcomandos que o app usa |
| DRM | que o `Painter` tem de sair antes do filho |

Sem o commit, em duas semanas ninguém sabe se o documento descreve o que está
no aparelho ou o que se pretendia fazer. É a mesma regra que usamos aqui para a
imagem: **estado conferido carrega carimbo**.

## Como conferir do nosso lado

```sh
cat /etc/giochi/rotacao              # graus= fbcon= origem=
echo $GIOCHI_ROTATE                  # no ambiente do launcher
giochi-retro --status                # estado: pronto
input-diag.sh                        # o que o KERNEL classificou, por device
```

Se algum desses não existir na imagem que vocês estão testando, ela é anterior a
03/12/2026 — não é o app que está errado. O `commit=` do
`/etc/giochi/build-info.txt` diz de onde ela veio.
