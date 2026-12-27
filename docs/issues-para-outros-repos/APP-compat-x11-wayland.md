Jogos `.giochi` para arm64 feitos para desktop (X11/Wayland) não abrem na imagem
do aparelho: o sistema tem apenas KMSDRM, sem servidor gráfico. O
`GIOCHI-SYSTEM` agora entrega o runtime (`GIOCHI_WITH_COMPAT=1`: cage +
Xwayland + Mesa GLX + bibliotecas X11) e o wrapper `giochi-compat`, e pedimos
que o empacotador do `Giochi app` insira esse wrapper no `.giochi` na hora de
montar o pacote.

## O que acontece hoje

O `.giochi` é um tar ustar assinado (`metadata.json` + `capa.png` + `bin/`), e o
`empacotar.mjs` grava `entrypoint: "bin/<binário>"`. O launcher executa esse
entrypoint diretamente (`Command::new(alvo.executavel()).current_dir(dir)`), sem
distinguir runtime. Quando o binário é um Godot 3 / itch.io / build X11+GLX (o
`satryn.arm64` é Godot 3.6.2 com `libX11`, `libXcursor`, `libGL` no `DT_NEEDED`),
ele morre no aparelho com `cannot open display` ou `libGL.so.1: cannot open
shared object file` — a imagem não tem X11 nem Wayland, só KMSDRM.

## O que pedimos ao empacotador

Para pacotes `arch: "aarch64"` (jogos e apps de `runtime: "native"` ou
`"godot"` — qualquer binário ELF), inserir dentro de `bin/` um script de
lançamento e apontar o `entrypoint` do `metadata.json` para ele:

```sh
#!/bin/sh
exec /usr/bin/giochi-compat -- "$(dirname "$0")/satryn.arm64" "$@"
```

- `entrypoint` continua batendo com `^bin/` (`bin/iniciar.sh`), então o schema
  `metadata.schema.json` e o launcher **não precisam de mudança de campo**;
- o binário original permanece em `bin/` com o nome que já tem; o script só o
  chama pelo caminho absoluto (`dirname "$0"` resolve para a pasta do pacote,
  porque o launcher executa o entrypoint com o caminho completo);
- o script tem de entrar no tar com modo `0755` (e ser incluído na assinatura
  como qualquer outro arquivo de `bin/`);
- o wrapper do sistema existe em **toda** imagem (`/usr/bin/giochi-compat`) e
  decide pelo `DT_NEEDED` do ELF: X11/Wayland → sobe `cage` + Xwayland; SDL2 ou
  binário nativo → executa direto no KMSDRM. Ou seja, aplicar o wrapper a todo
  `.giochi` arm64 não quebra os jogos nativos nem os de SDL2.

Alternativa, se preferirem campo em vez de script: um campo no `metadata.json`
(nome a decidir) que faça o launcher chamar `giochi-compat`. Um script no
pacote é mais simples e não exige rebuild do launcher.

## Como o wrapper se comporta no aparelho

```text
giochi-compat [--check] [--forcar-visual|--forcar-kmsdrm] [--] <jogo> [args]
```

- `--check` imprime o binário, o modo decidido (visual × KMSDRM), `cage`,
  Xwayland (`libX11`), GLX (`libGL`), udev, rotação e quem tem o DRM master;
- sem a imagem construída com `GIOCHI_WITH_COMPAT=1`, um jogo X11 sai **2** com
  a causa e a linha de reconstrução escritas — e um binário nativo/SDL2 continua
  funcionando normalmente (roda direto);
- se outro processo já tem `/dev/dri/card0`, sai **4** antes de tentar subir o
  cage (o launcher precisa ter liberado o DRM, como já faz no `encerrar()` do
  `Painter` para o PortMaster e outros);
- a rotação do painel (X55, 270°) é aplicada pelo compositor a partir da
  propriedade DRM `panel orientation`; o jogo recebe a tela em paisagem.

## O que pedimos para documentar no repo do app

1. registrar em `docs/pacote.md` (ou equivalente) que o `.giochi` arm64 pode ter
   um entrypoint de shell e que o launcher já o executa como qualquer executável
   (shebang `#!/bin/sh` funciona);
2. registrar em `docs/godot.md` que jogos Godot/desktop rodam via
   `giochi-compat` sobre imagem com `GIOCHI_WITH_COMPAT=1`, e que o wrapper não
   substitui o launcher nem exige mudança no `metadata.schema.json`;
3. citar o commit em que a adoção foi feita — combinado entre as equipes para
   que a decisão não fique só no chat.

Detalhe técnico completo do lado do sistema:
`docs/compat-x11-wayland.md` do `GIOCHI-SYSTEM`.
