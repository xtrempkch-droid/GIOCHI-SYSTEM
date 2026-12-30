# Java ME (J2ME): `.jar` e `.jad` no Giochi System

O Java aqui é **Java ME / MIDlet** — os jogos de celular `.jar`/`.jad` que
rodam em `javax.microedition.*`. Não é uma JVM de desktop nem Java SE: um `.jar`
com `Main-Class` AWT/Swing não é o alvo.

Quem emula é o **FreeJ2ME** (`hex007/freej2me`, commit
`eb4ac87e9a0b212ba701691eb67ee4892b2b1173`), um core libretro em C
(**GPL-3.0-or-later**) que sobe o `freej2me-lr.jar` dentro de um JRE e fala com
ele por pipe. O `giochi-j2me` é o wrapper que o usuário chama.

## 1. Por que vive em `/user` (e não na imagem)

Pela mesma regra do RetroArch, do PPSSPP e do melonDS (§15): FreeJ2ME é
GPL-3.0-or-later e o JRE Temurin é OpenJDK GPL-2.0 com Classpath Exception.
Nenhum dos dois entra na imagem assinada — ficam em `/user`, como app de
terceiros, e o pacote é construído por `scripts/j2me-build.sh`.

O buildbot do libretro **não tem** o core:

```text
https://buildbot.libretro.com/nightly/linux/aarch64/latest/freej2me_libretro.so.zip
→ 404 (medido em 29/12/2026)
```

Por isso o `giochi-retro --instalar-core freej2me` recusa em vez de tentar
baixar um 404, e aponta o pacote próprio.

## 2. O pacote

`scripts/j2me-build.sh <aparelho>` gera
`out/j2me/freej2me-aarch64-r3.tar.gz` (**45 960 674 B**, sha256
`7faf8e287165b44962b5c7605fb17f80dcc6226e59bf7f4b4ba5e5b9bb8d94f2`), com:

```text
retroarch/cores/freej2me_libretro.so                    (core, ELF64 aarch64)
retroarch/cores/freej2me_libretro.so.sha256
retroarch/.config/retroarch/system/freej2me-lr.jar      (metade Java do FreeJ2ME)
retroarch/.config/retroarch/system/freej2me_system/jre.tar.gz  (Temurin JRE 17 aarch64)
LICENSE-FreeJ2ME.txt
LEIA-ME.txt
```

Medido no build r3 (30/12/2026, host):

| Peça | Tamanho | Observação |
| --- | ---: | --- |
| fonte FreeJ2ME | 452 424 B | tarball do commit; sha256 `a94aa6ea0cf86dc5165e54489e5c2406b5a4ee8d8defa41749c2d1b30842f06c` |
| `freej2me_libretro.so` | 115 080 B | sha256 `513caecd1ab444a387f33cbb461971121130f01b38482208a7109c7437e8220f` |
| `freej2me-lr.jar` | 527 918 B | 400 classes de 317 fontes `.java`; sha256 `ddbf5ae1558f309e…` |
| `jre.tar.gz` | 46 583 734 B | Temurin 17.0.21.1+2 aarch64 **repacotado** (sem symlink/hardlink) + `lib/fontconfig.properties`; sha256 `6690682500ed6ec6…` |
| pacote | 45 960 674 B | sha256 `7faf8e28…` |

### r1 → r2 → r3: por que o pacote foi refeito

- **r2 (29/12/2026)**: medido no R35S — o `tar` do busybox **aborta no exFAT**
  no primeiro symlink do JRE (`can't create symlink ... to
  '../java.base/LICENSE'`) e o core responde `Could not unpack ... (is tar
  available?)`. O tarball do Temurin tem 148 hardlinks além dos symlinks, e
  `--dereference` sozinho **não** resolve (`can't create hardlink`). O build
  agora repacota com `tar --dereference --hard-dereference` (determinístico:
  `--sort=name --mtime=@0`, `gzip -n`). Gate: o JRE empacotado tem de ter
  **zero** entradas `l`/`h` no `tar tvzf`.
- **r3 (30/12/2026)**: o Temurin aarch64 **não traz libfontconfig** e a imagem
  **não tem `/etc/fonts`** (medido no R35S). O AWT do FreeJ2ME (que desenha
  texto com `Graphics2D.drawString`) morre em
  `java.lang.RuntimeException: Fontconfig head is null, check your fonts or
  fonts configuration`, e o core segfaulta (rc 139). O JDK cai no caminho (2)
  quando `libfontconfig.so.1` falta: o arquivo
  `$JAVA_HOME/lib/fontconfig.properties`. O build copia
  `patches/j2me/fontconfig.properties` (DejaVu de `/usr/share/fonts/dejavu`,
  que a imagem já tem) para `lib/` do JRE extraído. Gate: o JRE empacotado tem
  de conter `lib/fontconfig.properties`.

O `NEEDED` do core é só `libstdc++.so.6`, `libm.so.6`, `libgcc_s.so.1`,
`libc.so.6` e `ld-linux-aarch64.so.1` — todas no `target/` do X55 (o build
falha se faltar alguma, uma por diretório, §12.34).

### Por que o JRE vai junto

O core `freej2me_libretro.c` procura `freej2me-lr.jar` em
`<system>/` (no RetroArch com `HOME=/user/retroarch`:
`/user/retroarch/.config/retroarch/system/`) e, se houver
`<system>/freej2me_system/jre.tar.gz`, usa o `java` de dentro — o
`bundled_jre.c` desempacota no primeiro uso com o `tar` do sistema para
`<system>/freej2me_system/jre`, e não precisa de um `java` no `PATH`. A imagem
não tem JVM de propósito.

O `tar` do busybox desta imagem tem `FEATURE_SEAMLESS_GZ=y` (medido em
`config/common.busybox.fragment`), então o `tar -xf jre.tar.gz` do
`bundled_jre.c` funciona. O JRE desempacotado ocupa ~136 MB (medido no JRE 17
x64; o aarch64 não foi medido em aparelho).

### Um `.jar` Java SE de desktop não é MIDlet (e o wrapper recusa)

Medido no R35S em 30/12/2026: o ShatteredPD desktop (`Main-Class:
...desktop.DesktopLauncher`, sem `MIDlet-1`/`MicroEdition-Profile`) faz o
`MIDletLoader` lançar `NullPointerException` (`this.suitename is null`) e o core
**segfaultar (rc 139)**. O `giochi-j2me`, no hook `antes_rodar`, lê o
`META-INF/MANIFEST.MF` com `unzip -p` (desdobrando continuações de 72 colunas),
e quando o manifesto existe e **não** tem `MIDlet-N` nem `MicroEdition-Profile`
recusa antes de chamar o RetroArch:

```text
giochi-j2me: /user/roms/j2me/ShatteredPD-v4.0.4-Java.jar NÃO é um MIDlet (Java ME):
  é um app Java SE de desktop (Main-Class: com.shatteredpixel.shatteredpixeldungeon.desktop.DesktopLauncher).
giochi-j2me:   o FreeJ2ME só roda MIDlets de celular; um .jar Java SE (desktop) não abre.
```

Sem `unzip` ou sem manifesto legível (zip inválido), o wrapper **não opina** —
a recusa por ferramenta ausente seria o falso negativo do §12.34.

### O jar é determinístico

Dois builds idênticos davam sha256 de pacote diferente porque o `jar` grava a
hora do build em cada entrada e a ordem de `-C dir .` é a ordem do diretório. O
script agora lista os arquivos com `LC_ALL=C sort`, entra com `-C` por arquivo e
usa `jar --date=2026-01-01T00:00:00Z` (opção do JDK 17+, conferido no fonte do
`jdk17u`); o tar já usa `--sort=name --mtime='@0' --owner=0 --group=0
--numeric-owner` e `gzip -n`. Verificado com dois builds seguidos: mesmo sha256
(`eafc6044…`).

## 3. Instalar e usar

```bash
bash scripts/j2me-build.sh powkiddy-x55          # gera out/j2me/freej2me-aarch64-r3.tar.gz
scp out/j2me/freej2me-aarch64-r3.tar.gz root@10.55.0.2:/tmp/
ssh root@10.55.0.2 'giochi-j2me --instalar /tmp/freej2me-aarch64-r3.tar.gz'
ssh root@10.55.0.2 'giochi-j2me --status'
```

O `--instalar` confere o `.sha256` ao lado do pacote (se existir), extrai em
`/user` e escreve o `.opt`. Mesmo que o core já esteja presente, se faltar o
`freej2me-lr.jar` ou o `jre.tar.gz` ele reextrai (o pacote é um só, com três
peças).

No aparelho:

```text
giochi-j2me --status               # core, app Java, JRE, controle e opções
giochi-j2me --jogos                # .jar e .jad em /user/games (e /user/roms/j2me, /user/j2me)
giochi-j2me --rodar <numero|arquivo.jar|arquivo.jad>
giochi-j2me --tela <WxH>           # 128x160, 176x220, 240x320, 320x240, 352x416, 640x360...
giochi-j2me --fps <Auto|60|30|15>
giochi-j2me --teclado <Standard|Nokia|Siemens|Motorola>
giochi-j2me --som <on|off>
giochi-j2me --rotacao <on|off>
giochi-j2me --reset                # volta as 5 chaves ao padrão
giochi-j2me --log [--seguir]
```

`--rodar` delega ao `giochi-retro --rodar freej2me_libretro.so <jogo>`, que já
trata DRM exclusivo, log com flush, órfão e o `SDL_GAMECONTROLLERCONFIG`.

### O `.jad`: quem resolve é o wrapper

O core declara `valid_extensions = "jar"` e o Java carrega o caminho com
`new File(path).toURI().toURL()` — **o FreeJ2ME não lê `.jad`**. O descritor
`.jad` é texto com `MIDlet-Jar-URL: ...`; o `giochi-j2me` lê essa linha no hook
`jogo_efetivo` e passa o `.jar` ao RetroArch:

- caminho relativo ao próprio `.jad` (o caso normal: `jogo.jad` e `jogo.jar`
  lado a lado);
- caminho absoluto, e `file://` absoluto/relativo;
- `%20` vira espaço;
- `http://`/`https://` (ou qualquer `*://*`) é **recusado**: o aparelho não
  baixa o `.jar` do celular; ponha o `.jar` ao lado do `.jad`;
- `.jad` sem `MIDlet-Jar-URL`, apontando para `.jar` ausente ou para não-`.jar`
  é recusado com a causa na mensagem.

O `--jogos` lista todos os `.jar` e os `.jad` **que não têm um `.jar` de mesmo
nome** na pasta (o par `jogo.jar` + `jogo.jad` não duplica); um `.jad` que aponta
outro `.jar` continua listado e funciona. `--rodar <numero>` usa a mesma função
de listagem do `--jogos` (§12.94).

### Onde ficam os jogos

`/user/games`, `/user/roms/j2me` e `/user/j2me` (com um nível de subpasta, para
`pasta/jogo.jar`). A pasta padrão é `/user/games`, a mesma dos demais jogos.

## 4. Opções do core (`FreeJ2ME.opt`)

O `library_name` do core é `FreeJ2ME`, então o RetroArch lê/grava as opções em
`/user/retroarch/.config/retroarch/config/FreeJ2ME/FreeJ2ME.opt`. O wrapper
gerencia **cinco** chaves e preserva o resto do arquivo:

| Chave | Padrão do projeto | Valores |
| --- | --- | --- |
| `freej2me_resolution` | `240x320` | 96x65, 96x96, 104x80, 128x128, 132x176, 128x160, 176x208, 176x220, 208x208, 240x320, 320x240, 240x400, 352x416, 360x640, 640x360, 480x800, 800x480 |
| `freej2me_fps` | `60` | Auto, 60, 30, 15 |
| `freej2me_phone` | `Standard` | Standard, Nokia, Siemens, Motorola |
| `freej2me_sound` | `on` | on, off |
| `freej2me_rotate` | `off` | on, off |

O `freej2me_resolution` é "Core Restart required" no próprio core: como o
wrapper grava o `.opt` **antes** de abrir o RetroArch, o valor já vale no
próximo `--rodar`. O `.opt` é escrito com `mv` a partir de `.novo` (troca
atômica; ver §12.99-A).

O painel do X55 é 720x1280 retrato — o padrão 240x320 retrato encaixa sem
rotação. No R35S/X35H (640x480 paisagem) a imagem fica em faixa central, como
qualquer conteúdo retrato (§12.102).

## 5. MIDlet tem de ser compilado para Java antigo

O ASM embutido no FreeJ2ME é antigo e não entende atributos de Java 17 (nest
host). Medido no host com um `HelloMIDlet` de teste:

- `javac --release 17` → `ClassFormatError: Nest-host class_info_index 47 has
  bad constant type` dentro do `MIDletLoader`;
- `javac --release 8` → funciona: o MIDlet pinta a tela.

Se um `.jar` moderno não abrir, recompile o MIDlet com `--release 8` (ou Java
≤ 8). Isto **não** é limitação do `freej2me-lr.jar` (que é compilado com
`--release 17` e roda no JRE 17), é do carregador de classes de MIDlet.

## 6. Medições no host (29/12/2026)

O pipeline inteiro foi exercitado no host com o **JRE 17 x64** (o mesmo 17 do
JRE embutido), sem `DISPLAY`/`WAYLAND_DISPLAY`:

```text
java -jar freej2me-lr.jar 240 320 0 0 60 0
+READY
save path (0x0B) + load jar (0x0A) + request frame (0x0F)
→ header 0xFE 00f0 0140 00  (240x320, rotate 0)
→ 230 400 bytes RGB, 76 703 pixels vermelhos, 97 brancos
```

O mesmo resultado com `-Djava.awt.headless=true`; com `DISPLAY` desligado o Java
17 entra em headless sozinho, sem precisar da flag (o core não a passa). O
`freej2me-lr.jar` determinístico (529 262 B) foi o usado nessa execução.

O core foi compilado pelo toolchain do Buildroot (`platform=unix
CC=aarch64-buildroot-linux-gnu-gcc`) e os `NEEDED` foram conferidos contra o
`target/` do X55.

## 7. Medido no R35S e no X55 (30/12/2026)

O R35S rodava a imagem `main-9a78acd` (27/12) com o RetroArch **r6**
(`retroarch-build.sh r35s`; o r5 do cartão era do X55/A55 e morria em SIGILL no
A35 — ver `docs/emuladores.md` §6). Com o pacote r3 instalado do zero
(`giochi-j2me --instalar`), um MIDlet mínimo (`TestMidlet.jar`, `javac
--release 8`, desenha barras que andam e texto):

```text
[INFO] [Environ] SET_GEOMETRY: 240x320, Aspect: 0.750.
[INFO] [KMS] New FB: 640x480 (stride: 2560).
... Content ran for a total of: 00 hours, 00 minutes, 52 seconds  (timeout -k 3 60; rc=143)
captura: 640x480, conteudo y[30..165] x[170..397] (MIDlet 240x320 em faixa central)
         animou 2.34% dos pixels (a barra vermelha andando; x[164..397] y[30..89])
```

Ou seja, no aparelho funcionam: o desempacote do `jre.tar.gz` **sem links** (o
`tar` do busybox no exFAT), o `java` aarch64, o AWT com
`lib/fontconfig.properties`, o pipe core↔jar e o desenho por `glcore`. O
`.jar` Java SE do pack (`ShatteredPD-v4.0.4-Java.jar`) foi recusado pelo wrapper
com a mensagem acima — é o comportamento esperado.

**No X55 (30/12/2026)**, com o mesmo pacote r3 e o RetroArch r6: o JRE sem links
desempacotou no exFAT do X55 sem erro (`Unpacking the Java runtime … into
…/freej2me_system/jre`), `SET_GEOMETRY: 240x320, Aspect: 0.750`, e a captura
mostrou o MIDlet desenhando e animando 3,01% dos pixels — o mesmo
`TestMidlet.jar`. O `ShatteredPD` foi recusado lá também. (O `glcore` do X55 não
gira a tela; ver `docs/retroarch.md` §5-A.)

## 8. O que NÃO foi medido

- **desempenho**: fps, uso de CPU/GPU e RAM do JVM no R35S e no X55; no X35H
  nada rodou;
- **um jogo MIDlet real** de celular (só o MIDlet mínimo de teste);
- **áudio** do JRE no aparelho (o ALSA do JVM via `javax.sound` e o pipe do
  FreeJ2ME);
- **controle**: o `Giochi Gamepad` pelo RetroArch e a opção `freej2me_phone`
  (o core só viu o `r36s_Gamepad`/`Giochi Gamepad` como joypad não configurado,
  `using fallback`);
- **tempo** exato do primeiro desempacote do JRE no aparelho (foi feito, não
  cronometrado);
- **X35H** com o r6 e o pacote r3 (painel paisagem).

O pacote é GPL-3.0-or-later (e o JRE OpenJDK GPL-2.0+CE): nada disso entra na
imagem; fica em `/user` e é removível por `rm -rf /user/retroarch/cores/freej2me* /user/retroarch/.config/retroarch/system/freej2me*`.
