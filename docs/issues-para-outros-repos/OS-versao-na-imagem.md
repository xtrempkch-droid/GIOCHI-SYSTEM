Em 27/12/2026 o Giochi System passou a ter atualização (OTA) pelo próprio
aparelho: o `giochi-update` consulta a release **do Giochi os** por padrão
(`https://github.com/xtrempkch-droid/GIOCHI-OS/releases/latest/download/<aparelho>-release.json`),
compara `system.version` com a versão instalada, baixa a imagem `system.image`
conferindo `system.imageSha256` e só grava no cartão com confirmação do usuário.

Para a comparação funcionar numa imagem **recém-gravada**, o aparelho precisa
saber qual versão do Giochi os está rodando. Hoje ele não sabe: as imagens
publicadas por vocês não gravam a versão do OS em lugar nenhum do rootfs
(`/etc/giochi/os-version` não existe; o pipeline só escreve `release.json`,
`SHA256SUMS` e `README.txt` no staging). O `/etc/giochi/build-info.txt` que vem
do Giochi System tem o `commit` do sistema, não o `version` do OS.

Consequência medida: numa imagem v0.1.6 recém-gravada, `giochi-update --check`
responde `instalada: "desconhecida"` e oferece a 0.1.6 como atualização — o
usuário vê "atualização disponível" num aparelho que já está na última. Depois
de uma atualização feita pelo próprio aparelho o `giochi-update` guarda a
versão em `/user/.giochi/update/estado` (a p3 sobrevive à atualização), mas
regravar o cartão perde esse registro.

## Pedido 1 — gravar a versão do Giochi os na imagem

Coloque no rootfs da imagem de cada aparelho um arquivo:

```text
/etc/giochi/os-version
```

com a versão do release, uma linha só, por exemplo:

```text
0.1.6
```

(a forma `version=0.1.6` também é aceita pelo `giochi-update`). O conteúdo é o
mesmo `system.version` que já vai no `release.json` — gerar os dois do mesmo
valor, no mesmo lugar do pipeline, evita divergir. O caminho pode ser escrito
na imagem depois da injeção dos apps (rootfs p2) ou por overlay; o arquivo tem
de estar no sistema em execução (`/etc/giochi/os-version`), não só no
`release.json` da página.

Com o arquivo, a primeira consulta numa imagem nova já responde
`instalada: "0.1.6"` e `disponivel: false` para a mesma versão.

## Pedido 2 — manter o `release.json` com os campos que o atualizador lê

O `giochi-update` lê o `release.json` do aparelho na tag mais recente e espera
(é o formato atual, conferido na v0.1.6):

```json
"system": {
  "version": "0.1.6",
  "image": "giochi-powkiddy-x55-0.1.6.img.xz",
  "imageSha256": "<sha256 do arquivo .img.xz COMPRIMIDO>",
  "sizeBytes": 72277372
}
```

- `system.version` — versão do OS (a mesma de `/etc/giochi/os-version`);
- `system.image` — **só o nome do arquivo** (sem caminho, sem `/`), que o
  atualizador baixa de `https://github.com/xtrempkch-droid/GIOCHI-OS/releases/latest/download/<system.image>`;
- `system.imageSha256` — 64 hex minúsculos, sha256 do arquivo comprimido
  (`.img.xz`), não do `.img` descomprimido;
- `system.sizeBytes` — opcional para a lógica; é usado para checar espaço
  livre antes de baixar.

O JSON pode continuar indentado (é o que o parser do atualizador entende:
`"system": {` seguido de uma linha por campo). A consulta é feita por HTTPS a
`releases/latest/download/`, sem API do GitHub — não há limite de taxa nem
token.

## Pedido 3 — manter o layout do MBR das imagens

A atualização grava a imagem nova por cima do cartão **preservando o MBR e a
partição de dados (p3, `/user`)**: copia o trecho `[32 KiB, início da p3)` da
imagem para o mesmo offset. Para isso compara o MBR da imagem com o do cartão
(assinatura de disco `0x47494f43`, p1 em 64 MiB com 256 MiB, p2 de 1024 MiB e
emenda com a p3). Se o layout divergir (por exemplo, p2 maior que 1024 MiB), o
atualizador **recusa** e manda regravar pelo PC — a p3 seria perdida.

Ou seja: continue publicando a `.img.xz` gerada pelo `make-sd-image.sh` do
Giochi System (os mesmos offsets e o `DISK_ID`), sem redimensionar as
partições no lado do Giochi os. Se um dia o layout precisar mudar, avise antes:
o atualizador terá de ser revisto.

## Contexto

- O sistema verifica e baixa sozinho (`S55update` no boot e o gancho do
  `giochi-net` quando a internet sobe) e só instala com confirmação
  (`giochi-update --instalar` ou o launcher).
- Sem assinatura criptográfica hoje: a integridade é o `sha256` publicado no
  mesmo release por HTTPS.
- O documento completo está em `docs/atualizacao.md` do `GIOCHI-SYSTEM`.
