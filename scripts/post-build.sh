#!/bin/sh
# ============================================================
# Giochi System — post-build do rootfs
# ============================================================
# Roda DEPOIS de o rootfs ser montado e ANTES da imagem ser gerada.
#
# ## Por que um post-build, e não um /etc/inittab no overlay
#
# O `giochi-init` está na imagem e precisa ser chamado por alguém. O caminho
# óbvio seria pôr um `/etc/inittab` no overlay comum — mas isso SUBSTITUI o que
# o Buildroot gerou, e defconfigs de placa real podem depender das linhas
# geradas (getty, shutdown, ctrlaltdel). O §7 do AGENTS existe justamente por
# isso.
#
# Aqui só se ACRESCENTA uma linha, se ela ainda não estiver lá. Idempotente: se
# já estiver, não faz nada. Nada do que o Buildroot escreveu é removido.
#
# ## Quando a linha entra: SEMPRE
#
# A primeira versão só punha a linha quando o launcher já estava na imagem. A
# intenção era não deixar um processo esperando por um binário que não existe.
#
# Isso estava errado por um motivo que só apareceu ao inspecionar a imagem da
# equipe do app: **o launcher não vem desta árvore**. Ele é empacotado por eles e
# entra no rootfs por overlay, sobre uma imagem nossa. Se a linha só existe
# quando o launcher já está presente, ela nunca existe na imagem que eles
# recebem — e o sintoma é o pior tipo: o binário está lá, ninguém o chama, e a
# interface não sobe sem SSH.
#
# Do lado do `giochi-init` não há custo: sem launcher ele ESPERA em intervalos de
# `GIOCHI_LAUNCHER_WAIT` (30 s), sem CPU e sem inundar o console — comportamento
# medido e testado (§11). E o getty da serial continua vivo: `::sysinit` e as
# demais linhas geradas pelo Buildroot não são tocadas.
#
# Detalhe que engana: com o campo `id` vazio, o busybox init dá ao processo
# `/dev/console` como stdio — que aqui é a serial (`console=ttyS2`), não a tela.
# Nada do `giochi-init` depende de stdio: ele fala com o DRM pelo launcher e
# escreve o diagnóstico em arquivo (§12.19).
#
# Regra que fica: o artefato entregue tem de estar pronto para receber o
# launcher. Não se condiciona a linha à presença de algo que o cliente da imagem
# é quem instala.
# ============================================================

set -eu

TARGET_DIR="${TARGET_DIR:-${1:-}}"
# O Buildroot chama o post-build com TARGET_DIR e BINARIES_DIR como $1 e $2.
# `BINARIES_DIR` também pode vir do ambiente; o fallback deriva do TARGET_DIR
# (`<O>/target` → `<O>/images`) para quem roda o script à mão.
BINARIES_DIR="${BINARIES_DIR:-${2:-}}"
# O .c do verificador mora ao lado deste script: device/common/verificador/.
POST_BUILD_DIR="$(cd "$(dirname "$0")/.." && pwd)/device/common"
if [ -z "$TARGET_DIR" ]; then
    echo "post-build: TARGET_DIR não definido" >&2
    exit 1
fi
if [ -z "$BINARIES_DIR" ]; then
    BINARIES_DIR="$(dirname "$TARGET_DIR")/images"
fi

# ── verificador de assinatura da loja ───────────────────────
#
# O instalador do `Giochi app` procura este binário em
# /opt/giochi/apps/bin/verificador-ed25519. Sem ele, o instalador AVISA que não
# verificou a assinatura e segue — o pacote entra sem prova de origem.
#
# Compilado aqui, com a toolchain do próprio build, e não versionado como
# binário: assim o `libcrypto` que ele pede é o que está nesta imagem, e não o de
# uma máquina que compilou meses antes. Fonte em device/common/verificador/,
# cedido pela equipe do app (única peça em C do repo deles).
# ── a toolchain do build ───────────────────────────────────
#
# ARMADILHA MEDIDA: o Buildroot NÃO exporta HOST_DIR, STAGING_DIR nem
# TARGET_CROSS para post-build. O `EXTRA_ENV` dele (package/Makefile.in:342)
# tem só PATH, BR2_DL_DIR, BUILD_DIR, CONFIG_DIR e O. A primeira versão
# procurava TARGET_CROSS e o script avisava "toolchain ausente (…/host/bin/gcc)"
# a cada build — o aviso funcionou, a variável é que nunca existia.
#
# O que existe é `O` (o diretório de saída) e `BUILD_DIR` (= $O/build, um nível
# fundo demais: usar ele dava "…/build/build/host"). A árvore é
#   <O>/target   <O>/host   <O>/host/<triple>/sysroot
# então dá para derivar tudo daí. O triple vem do nome do gcc, em vez de
# adivinhar a arquitetura.
#
# Esta derivação mora AQUI, na raiz do script, e não dentro de nenhum bloco.
#
# DEFEITO CORRIGIDO (§12.49): ela estava dentro do
# `if [ -f "$VERIFICADOR_SRC" ]`, então um build sem o fonte do verificador
# deixava `HOST_DIR` vazia — e todo bloco que depende dela sumia EM SILÊNCIO,
# inclusive o do `giochi-gamepad`. Trabalho que depende de outro item não pode
# morar dentro do bloco daquele item.
if [ -n "${O:-}" ]; then
    HOST_DIR="$O/host"
elif [ -n "${BUILD_DIR:-}" ]; then
    HOST_DIR="$BUILD_DIR/../host"
else
    HOST_DIR="$(cd "$TARGET_DIR/../.." && pwd)/host"
fi
STAGING_DIR="$(echo "$HOST_DIR"/*-buildroot-linux-gnu/sysroot 2>/dev/null | awk '{print $1}')"
GCC_BIN="$(echo "$HOST_DIR"/bin/*-buildroot-linux-gnu-gcc 2>/dev/null | awk '{print $1}')"

VERIFICADOR_SRC="$POST_BUILD_DIR/verificador/verificador-ed25519.c"
if [ -f "$VERIFICADOR_SRC" ]; then
    DESTINO="$TARGET_DIR/opt/giochi/apps/bin"
    if [ ! -x "$GCC_BIN" ]; then
        echo "post-build: toolchain ausente ($GCC_BIN) — verificador não compilado" >&2
        echo "post-build: a loja vai instalar sem verificar assinatura" >&2
    else
        mkdir -p "$DESTINO"
        if "$GCC_BIN" -O2 -Wall -Wextra \
                -o "$DESTINO/verificador-ed25519" "$VERIFICADOR_SRC" \
                -I"$STAGING_DIR/usr/include" \
                -L"$STAGING_DIR/usr/lib" -lcrypto 2>"$TARGET_DIR/.verif.log"; then
            chmod 0755 "$DESTINO/verificador-ed25519"
            echo "post-build: verificador-ed25519 compilado"
        else
            echo "post-build: FALHOU compilar o verificador:" >&2
            sed 's/^/  /' "$TARGET_DIR/.verif.log" >&2
            rm -f "$DESTINO/verificador-ed25519" "$TARGET_DIR/.verif.log"
            exit 1
        fi
        rm -f "$TARGET_DIR/.verif.log"
    fi
fi

# ── controle virtual: o mesmo formato de botão em todo aparelho ──
#
# `giochi-gamepad` cria o device "Giochi Gamepad" com os 17 botões do contrato e
# os 4 eixos numa faixa única, traduzindo o hardware de cada placa. É o que faz
# um jogo responder igual no R35S (um nó com botões + eixos) e na X55 (dois nós,
# um de cada) — sem `if` por console dentro de cada jogo (§12.74).
#
# Compilado aqui, e não versionado como binário, pela mesma razão do
# verificador: assim ele linka contra a libc DESTA imagem.
#
# `HOST_DIR` é derivada no topo do script, fora de condicional — de propósito,
# porque depender do bloco de outro item foi o defeito que este arquivo já teve.
GAMEPAD_SRC="$POST_BUILD_DIR/giochi-gamepad/giochi-gamepad.c"
GAMEPAD_DB="$POST_BUILD_DIR/giochi-gamepad/gamecontrollerdb.txt"
if [ -f "$GAMEPAD_SRC" ]; then
    GCC_BIN_G="$(echo "$HOST_DIR"/bin/*-buildroot-linux-gnu-gcc 2>/dev/null | awk '{print $1}')"
    if [ ! -x "$GCC_BIN_G" ]; then
        echo "post-build: toolchain ausente ($GCC_BIN_G) — giochi-gamepad não compilado" >&2
        echo "post-build: cada aparelho vai responder no seu formato de botão" >&2
    else
        mkdir -p "$TARGET_DIR/usr/bin" "$TARGET_DIR/etc/giochi"
        if "$GCC_BIN_G" -O2 -Wall -Wextra \
                -o "$TARGET_DIR/usr/bin/giochi-gamepad" "$GAMEPAD_SRC" \
                2>"$TARGET_DIR/.gamepad.log"; then
            chmod 0755 "$TARGET_DIR/usr/bin/giochi-gamepad"
            echo "post-build: giochi-gamepad compilado"
        else
            echo "post-build: FALHOU compilar o giochi-gamepad:" >&2
            sed 's/^/  /' "$TARGET_DIR/.gamepad.log" >&2
            rm -f "$TARGET_DIR/usr/bin/giochi-gamepad" "$TARGET_DIR/.gamepad.log"
            exit 1
        fi
        rm -f "$TARGET_DIR/.gamepad.log"
        # O mapeamento do SDL viaja junto: sem ele o `Button::A` do SDL é o
        # botão de BAIXO, e o `buttons.map` diz que `a` é o da DIREITA. As
        # duas vias discordariam — que é o defeito de origem.
        if [ -f "$GAMEPAD_DB" ]; then
            cp -f "$GAMEPAD_DB" "$TARGET_DIR/etc/giochi/gamecontrollerdb.txt"
            echo "post-build: gamecontrollerdb.txt instalado"
        else
            echo "post-build: AVISO — $GAMEPAD_DB ausente; o SDL usará o" >&2
            echo "            mapeamento automático e A/B ficarão trocados" >&2
        fi
    fi
fi

# ── giochi-compat: compatibilidade X11/Wayland (cage + Xwayland) ──
#
# Dois ajudantes em C para o `giochi-compat` (o wrapper shell mora no overlay
# comum e sempre existe; a decisão depende destes dois):
#
#   giochi-elf-needs    lê DT_NEEDED do ELF64 para saber se o jogo fala X11,
#                       Wayland, SDL2 ou nada disso — no aparelho não há
#                       readelf/ldd;
#   giochi-compat-filho executa o jogo com PR_SET_PDEATHSIG(SIGKILL), para o
#                       jogo não ficar órfão segurando o DRM quando o launcher
#                       mata o cage (START+B manda SIGKILL).
#
# Compilados com a toolchain desta imagem, como o giochi-gamepad. Cabeçalhos
# usados (elf.h, sys/prctl.h) são da libc do toolchain; se a compilação falhar
# o build para — sem estes binários o `giochi-compat` rodaria todo jogo direto
# no KMSDRM, e um jogo X11 aborta em "cannot open display" sem explicar nada.
COMPAT_DIR="$POST_BUILD_DIR/compat"
if [ -f "$COMPAT_DIR/giochi-elf-needs.c" ] && [ -f "$COMPAT_DIR/giochi-compat-filho.c" ]; then
    GCC_BIN_C="$(echo "$HOST_DIR"/bin/*-buildroot-linux-gnu-gcc 2>/dev/null | awk '{print $1}')"
    if [ ! -x "$GCC_BIN_C" ]; then
        echo "post-build: toolchain ausente ($GCC_BIN_C) — giochi-compat sem os ajudantes" >&2
        echo "post-build: jogos X11/Wayland não serão roteados para o cage" >&2
    else
        mkdir -p "$TARGET_DIR/usr/bin"
        if "$GCC_BIN_C" -O2 -Wall -Wextra \
                -o "$TARGET_DIR/usr/bin/giochi-elf-needs" \
                "$COMPAT_DIR/giochi-elf-needs.c" \
                2>"$TARGET_DIR/.compat.log" && \
           "$GCC_BIN_C" -O2 -Wall -Wextra \
                -o "$TARGET_DIR/usr/bin/giochi-compat-filho" \
                "$COMPAT_DIR/giochi-compat-filho.c" \
                2>>"$TARGET_DIR/.compat.log"; then
            chmod 0755 "$TARGET_DIR/usr/bin/giochi-elf-needs" \
                       "$TARGET_DIR/usr/bin/giochi-compat-filho"
            echo "post-build: giochi-compat (ajudantes ELF/pdeathsig) compilado"
        else
            echo "post-build: FALHOU compilar os ajudantes do giochi-compat:" >&2
            sed 's/^/  /' "$TARGET_DIR/.compat.log" >&2
            rm -f "$TARGET_DIR/usr/bin/giochi-elf-needs" \
                  "$TARGET_DIR/usr/bin/giochi-compat-filho" \
                  "$TARGET_DIR/.compat.log"
            exit 1
        fi
        rm -f "$TARGET_DIR/.compat.log"
    fi
fi

# ── giochi-opengl: suporte OpenGL ES medido por tecnologia ──
#
# Fonte em scripts/opengl-probe.c. Compila dinamicamente contra o EGL/GLES do
# sysroot; no aparelho ele resolve o libEGL/libGLESv2 da IMAGEM (Mesa/panfrost
# ou os links do libmali) e exercita cada tecnologia com shader + FBO + leitura
# de volta. Não precisa de DRM master (EGL surfaceless/device).
#
# Só compila onde há EGL/GLES no sysroot — o qemu-aarch64 não tem Mesa (o
# toolchain não liga C++), e ali o binário não serve para nada. Se o stack
# existe e a compilação falhar, o build para: uma ferramenta de diagnóstico
# que some em silêncio é pior que ausente.
OPENGL_SRC="$(cd "$POST_BUILD_DIR/../.." && pwd)/scripts/opengl-probe.c"
if [ -f "$OPENGL_SRC" ]; then
    if [ ! -f "$STAGING_DIR/usr/include/EGL/egl.h" ] || \
       [ ! -e "$STAGING_DIR/usr/lib/libGLESv2.so" ] || \
       [ ! -e "$STAGING_DIR/usr/lib/libEGL.so" ]; then
        echo "post-build: giochi-opengl não compilado — sem EGL/GLES neste aparelho"
    elif [ ! -x "$GCC_BIN" ]; then
        echo "post-build: toolchain ausente ($GCC_BIN) — giochi-opengl não compilado" >&2
    else
        mkdir -p "$TARGET_DIR/usr/bin"
        if "$GCC_BIN" -O2 -Wall -Wextra \
                -o "$TARGET_DIR/usr/bin/giochi-opengl" "$OPENGL_SRC" \
                -lEGL -lGLESv2 2>"$TARGET_DIR/.opengl.log"; then
            chmod 0755 "$TARGET_DIR/usr/bin/giochi-opengl"
            echo "post-build: giochi-opengl compilado"
        else
            echo "post-build: FALHOU compilar o giochi-opengl:" >&2
            sed 's/^/  /' "$TARGET_DIR/.opengl.log" >&2
            rm -f "$TARGET_DIR/usr/bin/giochi-opengl" "$TARGET_DIR/.opengl.log"
            exit 1
        fi
        rm -f "$TARGET_DIR/.opengl.log"
    fi
fi

# ── gate: a biblioteca presente PROVA que alguém a usa? ─────
#
# DEFEITO REAL, medido no R35S em 06/11/2026: `BR2_PACKAGE_HARFBUZZ=y` estava no
# `.config`, `libharfbuzz.so.0` estava em `/usr/lib`, e o `libSDL2_ttf` tinha
# sido configurado com `--disable-harfbuzz`:
#
#   $ grep TTF_USE_HARFBUZZ build/sdl2_ttf-2.22.0/config.log
#   #define TTF_USE_HARFBUZZ 0
#   $ grep -a libharfbuzz.so.0 libSDL2_ttf-2.0.so.0     -> nada
#
# Causa: o build incremental (§12.29). O `sdl2_ttf` já estava configurado quando
# a dependência foi acrescentada — e o Buildroot NÃO reconfigura pacote já
# construído. O `sdl2_ttf.mk` está certo (`ifeq ($(BR2_PACKAGE_HARFBUZZ),y)`),
# mas ele foi avaliado antes.
#
# O `giochi-selftest` pegava isso no APARELHO (com WARN, não FAIL). Aqui o build
# FALHA, que é o lugar certo: a imagem não deve sair com um recurso que a config
# diz que tem.
#
# A pergunta é a CONSEQUÊNCIA (o `.so` cita o soname?), não a intenção (o
# símbolo está no `.config`?). É a regra do §12.29 aplicada ao build.
#
# SEGUNDO DEFEITO, medido em 08/11/2026: a primeira versão desta função começava
# com `[ "${BR2_PACKAGE_HARFBUZZ:-n}" = "y" ] || return 0`, e **nunca rodou**.
# O Buildroot chama o post-build com `EXTRA_ENV` = PATH, BR2_DL_DIR, BUILD_DIR,
# CONFIG_DIR e O — nenhum `BR2_PACKAGE_*` chega ao ambiente (é a mesma armadilha
# do HOST_DIR, documentada no topo deste arquivo). Com `:-n` o teste era sempre
# falso e a função retornava antes de olhar a imagem.
#
# Gate que nunca dispara é pior que gate nenhum: ele dá a impressão de cobertura
# e não cobre. A versão abaixo pergunta pela CONSEQUÊNCIA e não depende de
# ambiente nenhum: se `libharfbuzz` está na imagem e o `libSDL2_ttf` não a cita,
# o `sdl2_ttf` foi configurado antes de harfbuzz existir. Isso é exatamente o
# que o `.mk` garante que não acontece num build limpo
# (`ifeq ($(BR2_PACKAGE_HARFBUZZ),y)` -> `--enable-harfbuzz`).
verifica_harfbuzz() {
    local ttf="" hb=""
    for d in "$TARGET_DIR/usr/lib" "$TARGET_DIR/lib"; do
        for f in "$d"/libSDL2_ttf-2.0.so.0.*; do
            [ -f "$f" ] && { ttf="$f"; break; }
        done
        [ -n "$ttf" ] && break
    done
    [ -n "$ttf" ] || return 0   # aparelho sem SDL2_ttf: nada a verificar

    # Sem harfbuzz na imagem não há o que exigir: um aparelho que não usa
    # escrita complexa legitimamente não o empacota.
    for d in "$TARGET_DIR/usr/lib" "$TARGET_DIR/lib"; do
        for f in "$d"/libharfbuzz.so*; do
            [ -f "$f" ] && { hb="$f"; break; }
        done
        [ -n "$hb" ] && break
    done
    [ -n "$hb" ] || return 0

    if grep -aq 'libharfbuzz\.so' "$ttf"; then
        echo "post-build: SDL2_ttf pede libharfbuzz (ok)"
        return 0
    fi

    echo "post-build: ERRO — $(basename "$hb") está na imagem mas $(basename "$ttf") NÃO pede harfbuzz." >&2
    echo "  O texto com escrita complexa (árabe, hindi, tailandês) sai errado," >&2
    echo "  sem erro em tempo de execução — o shaping simplesmente não acontece." >&2
    echo "  Causa: o build incremental não reconfigura pacote já construído (§12.29)." >&2
    echo "  Correção: remova o pacote e reconstrua:" >&2
    echo "    rm -rf \$(echo ~)/.cache/giochi-system/work/<device>/build/build/sdl2_ttf-*" >&2
    return 1
}

if ! verifica_harfbuzz; then
    exit 1
fi

# ── gate: o patch de rotacao do SDL2 chegou na imagem? ──────────────────────
#
# Patch que NAO aplica e' build VERDE (§12.1). O patch mora em
# `buildroot-external/patches/sdl2/` e chega por `BR2_GLOBAL_PATCH_DIR`; se
# alguem mexer no caminho, no `prepare-config` ou na versao do SDL2, o
# `pkg-patches-dirs` simplesmente nao o acha — e a imagem sai sem rotacao, com
# os apps deitados no X55, sem uma linha de erro.
#
# A pergunta e' pela CONSEQUENCIA: o `libSDL2` desta imagem sabe ler a
# propriedade DRM? A string literal `panel orientation` so' existe com o patch.
#
# E o resultado vira FATO para o resto do arquivo: `SDL2_GIRA=1` quando o
# toolkit gira sozinho. `/etc/giochi/rotacao` depende disso (ver mais abaixo).
SDL2_GIRA=0
verifica_rotacao_sdl2() {
    local lib=""
    for d in "$TARGET_DIR/usr/lib" "$TARGET_DIR/lib"; do
        for f in "$d"/libSDL2-2.0.so.0.*; do
            [ -f "$f" ] && { lib="$f"; break; }
        done
        [ -n "$lib" ] && break
    done
    [ -n "$lib" ] || return 0   # aparelho sem SDL2: nada a verificar

    # O patch mexe SO' no backend KMSDRM, entao a exigencia vale so' onde ele
    # foi compilado. `KMSDRM` e' o nome que o proprio backend registra
    # (`SDL_kmsdrmvideo.c:317`) — o hint `SDL_VIDEODRIVER` e' comparado sem
    # caixa, e por isso `kmsdrm` funciona. Sem essa string nao ha' caminho de
    # video KMSDRM: e' o caso do qemu-aarch64, que nao tem mesa/GBM, e la' o
    # patch e' inerte — a ausencia nao e' defeito.
    if ! grep -aq 'KMSDRM' "$lib"; then
        echo "post-build: SDL2 sem backend KMSDRM — o patch de rotacao e' inerte aqui"
        return 0
    fi

    if grep -aq 'panel orientation' "$lib"; then
        echo "post-build: SDL2 sabe girar o painel (patch de rotacao aplicado)"
        # Fato consumido por `/etc/giochi/rotacao`: este SDL gira sozinho, entao
        # o APP nao deve girar de novo. Ver o bloco da rotacao, mais abaixo.
        SDL2_GIRA=1
        return 0
    fi

    echo "post-build: ERRO — o libSDL2 desta imagem NAO tem o patch de rotacao." >&2
    echo "  Efeito: num painel retrato (X55, 720x1280) os apps SDL desenham" >&2
    echo "          720 de largura e o usuario ve tudo deitado; o console e o" >&2
    echo "          splash continuam certos, o que faz parecer bug do app." >&2
    echo "  Causa: o patch nao foi encontrado. Ele mora em" >&2
    echo "          buildroot-external/patches/sdl2/ e chega por" >&2
    echo "          BR2_GLOBAL_PATCH_DIR — 'buildroot-external/package/sdl2/' NAO" >&2
    echo "          e' lido para pacote que mora na arvore do Buildroot." >&2
    echo "  Conferir: grep BR2_GLOBAL_PATCH_DIR no .config do build, e o" >&2
    echo "            config.log do sdl2 para 'Applying ... 0001-kmsdrm-rotacao'." >&2
    return 1
}

if ! verifica_rotacao_sdl2; then
    exit 1
fi

# ## Por que este bloco vem ANTES do inittab
#
# A primeira versão ficou no fim do arquivo, e não rodava em build RETOMADO: o
# bloco do inittab termina em `exit 0` quando a linha já está lá ("inittab já
# chama giochi-init"), então tudo depois dele é código morto na segunda
# execução. Medido em 06/11/2026 — o `/etc/giochi/build-info.txt` não apareceu
# na imagem e o log não dizia nada, porque o `echo` também nunca rodou.
#
# É a mesma classe do §12.11 e §12.27 do AGENTS: trabalho que depende de "isto
# ainda não está feito" não pode ficar depois de um `exit 0` de outro item.

# ── /etc/giochi/build-info.txt (para o piso do relógio no aparelho) ──
#
# O `S50hwclock` grava a hora do sistema no RTC no desligamento, e se recusa a
# gravar quando o ano é anterior ao da construção da imagem — gravar um relógio
# de 1970 no RTC faria o aparelho NAScer em 1970 para sempre, e nenhum piso de
# tempo de licença conseguiria corrigir para trás.
#
# O piso tem de ser uma data que o BUILD garante, e o `build-info.txt` existe
# em `out/<device>/`, que NÃO está na imagem. Sem esta cópia, o script cairia
# no piso reserva (2024) — funciona, mas é um número escrito à mão que
# envelhece. Aqui ele vem do build.
#
# As variáveis chegam do `build-device.sh` por export, não por argumento: o
# post-build é chamado pelo próprio Buildroot, com só TARGET_DIR e
# BINARIES_DIR (a mesma armadilha do HOST_DIR documentada acima).
if [ -n "${GIOCHI_BUILD_INFO_LINHAS:-}" ]; then
    mkdir -p "$TARGET_DIR/etc/giochi"
    printf '%s\n' "$GIOCHI_BUILD_INFO_LINHAS" >"$TARGET_DIR/etc/giochi/build-info.txt"
    # Sem a senha: este arquivo vai para o cartão, e o `out/build-info.txt`
    # registra que ela existe sem registrá-la.
    echo "post-build: /etc/giochi/build-info.txt gravado"
fi

# ── rotação do painel: o DTB é a fonte, e a declaração é CONFERIDA ──
#
# O painel declara `rotation = <N>` (graus anti-horários) no device tree. O
# kernel entrega essa propriedade ao fbcon (`fbcon_rotate_hint`) e ao userspace
# (propriedade "panel orientation" do conector DRM). O `fbcon=rotate:N` da
# cmdline foi REMOVIDO em 03/12/2026: era uma segunda fonte que mascarava o DT
# (§12.88, issue #22).
#
# O `gerar-splash.mjs` roda ANTES de o kernel compilar, então ele lê a
# declaração `panel.rotation` do device.json. Aqui, com o DTB pronto, as duas
# são comparadas — divergir falha o build, em vez de gerar um splash girado
# errado ou um `/etc/giochi/rotacao` que mente.
#
# E o valor do DTB vira `/etc/giochi/rotacao`, o contrato estável para o
# userspace: um app não precisa saber ler device tree nem falar DRM ioctl.
REPO_DIR="$(cd "$POST_BUILD_DIR/../.." && pwd)"
ROT_HELPER="$REPO_DIR/scripts/rotacao.mjs"

ROT_DTB_FILE=""
if [ -d "$BINARIES_DIR" ]; then
    if [ -n "${GIOCHI_DEVICE_JSON:-}" ] && [ -r "$GIOCHI_DEVICE_JSON" ]; then
        # Um gate que não roda é o defeito do §12.59/1: se o `node` sumisse, a
        # comparação e o contrato sumiriam junto, e o build ficaria verde.
        command -v node >/dev/null 2>&1 || {
            echo "post-build: ERRO — sem node não dá para ler a rotação do DTB," >&2
            echo "            e /etc/giochi/rotacao é o contrato da interface (§12.88)." >&2
            exit 1
        }
        _nome_dtb=$(node "$ROT_HELPER" dtb-nome "$GIOCHI_DEVICE_JSON" 2>/dev/null || true)
        if [ -n "$_nome_dtb" ]; then
            if [ -f "$BINARIES_DIR/$_nome_dtb" ]; then
                ROT_DTB_FILE="$BINARIES_DIR/$_nome_dtb"
            else
                echo "post-build: ERRO — o device.json declara o DTB '$_nome_dtb' e ele" >&2
                echo "            não está em $BINARIES_DIR; sem ele não há como conferir" >&2
                echo "            a rotação nem gravar /etc/giochi/rotacao (§12.88)." >&2
                exit 1
            fi
        fi
    fi
    if [ -z "$ROT_DTB_FILE" ]; then
        # Fallback para build sem device.json (à mão): o primeiro .dtb que o
        # helper consegue ler. O NOME do DTB não é regra geral — o R35S usa
        # `rk3326-gameconsole-r36s-giochi.dtb`.
        for _dtb in "$BINARIES_DIR"/*.dtb; do
            [ -f "$_dtb" ] || continue
            if node "$ROT_HELPER" dtb "$_dtb" >/dev/null 2>&1; then
                ROT_DTB_FILE="$_dtb"
                break
            fi
        done
    fi
fi

if [ -n "$ROT_DTB_FILE" ]; then
    if ! ROT_DTB=$(node "$ROT_HELPER" dtb "$ROT_DTB_FILE"); then
        echo "post-build: ERRO — não consegui ler a rotação do DTB:" >&2
        echo "            $ROT_DTB_FILE" >&2
        exit 1
    fi

    if [ -n "${GIOCHI_DEVICE_JSON:-}" ] && [ -r "$GIOCHI_DEVICE_JSON" ]; then
        if ! ROT_DECL=$(node "$ROT_HELPER" declarada "$GIOCHI_DEVICE_JSON"); then
            echo "post-build: ERRO — panel.rotation inválida em:" >&2
            echo "            $GIOCHI_DEVICE_JSON" >&2
            exit 1
        fi
        if [ "$ROT_DTB" != "$ROT_DECL" ]; then
            echo "post-build: ERRO — a rotação do DTB não bate com a declaração:" >&2
            echo "            DTB  ($ROT_DTB_FILE): ${ROT_DTB}°" >&2
            echo "            device.json (panel.rotation): ${ROT_DECL}°" >&2
            echo >&2
            echo "            O DTB é a fonte da verdade; a declaração só existe" >&2
            echo "            porque o gerador do splash roda antes do kernel. Se as" >&2
            echo "            duas divergem, o splash sai girado errado — corrija a" >&2
            echo "            declaração ou o DTS, nunca silencie (§12.88)." >&2
            exit 1
        fi
    fi

    mkdir -p "$TARGET_DIR/etc/giochi"
    # ── o que o app TEM de girar, e por que pode ser 0 ──────────
    #
    # `graus` é a resposta acionável: "quanto VOCÊ precisa girar". Era a
    # rotação do painel, e continua sendo quando o toolkit não gira — no X55
    # com SDL2 de antes do patch, ou em qualquer app que fale DRM direto.
    #
    # Com o patch do KMSDRM (§12.95) o SDL2 apresenta girado e **entrega uma
    # janela de 1280x720** onde o painel é 720x1280. Um app que girasse de
    # novo ficaria 180° fora — e todos os apps de hoje leem esta chave ou o
    # `GIOCHI_ROTATE` que o `giochi-init` exporta dela, então `graus=0` é o
    # que os corrige SEM mudança de código do lado deles.
    #
    # O fato do hardware não se perde: `painel_graus` é o DTB, e `sdl` diz
    # quanto o toolkit aplica sozinho. Quem desenha no buffer cru (um app de
    # KMS direto, o `drm-capture`, o `giochi-orientacao`) lê `painel_graus`.
    #
    # `escala` é quanto o toolkit REDUZ o FBO antes de ampliar para o painel
    # (§12.108): 1 = nativo. O valor vem de `panel.renderScale` do device.json e
    # o `giochi-init` o transforma em `SDL_VIDEO_KMSDRM_ROTATE_SCALE`.
    ROT_ESCALA=1
    if [ -n "${GIOCHI_DEVICE_JSON:-}" ] && [ -r "$GIOCHI_DEVICE_JSON" ]; then
        if ! ROT_ESCALA=$(node "$ROT_HELPER" escala "$GIOCHI_DEVICE_JSON"); then
            echo "post-build: ERRO — panel.renderScale inválida em:" >&2
            echo "            $GIOCHI_DEVICE_JSON" >&2
            exit 1
        fi
    fi
    if [ "${SDL2_GIRA:-0}" = "1" ]; then
        ROT_APPS=0
        ROT_SDL="$ROT_DTB"
    else
        ROT_APPS="$ROT_DTB"
        ROT_SDL=0
    fi
    {
        echo "graus=$ROT_APPS"
        echo "painel_graus=$ROT_DTB"
        echo "sdl=$ROT_SDL"
        echo "fbcon=$((ROT_DTB / 90))"
        echo "escala=$ROT_ESCALA"
        echo "origem=dtb"
    } >"$TARGET_DIR/etc/giochi/rotacao"
    echo "post-build: /etc/giochi/rotacao — painel ${ROT_DTB}°, apps ${ROT_APPS}° (SDL gira ${ROT_SDL}°, fbcon $((ROT_DTB / 90)), escala ${ROT_ESCALA})"
fi

# ── /etc/os-release: o nome da distro é o que terceiros leem ──
#
# O Buildroot **sempre** regrava `/usr/lib/os-release` em `target-finalize`,
# com `NAME=Buildroot` cravado (Makefile, linha 772 do 2025.02). Um arquivo no
# overlay seria sobrescrito — mas o post-build roda DEPOIS daquela escrita
# (linha 808), então aqui é o lugar certo.
#
# Por que isto importa, medido no R35S em 20/11/2026 com o `control.txt` do
# PortMaster: ele resolve o nome do sistema por `OS_NAME` → `NAME` → `ID`, e
# com o `os-release` do Buildroot o resultado é `CFW_NAME=Buildroot` — um nome
# que colide com qualquer outra imagem Buildroot do mundo, e que fez o
# `source $controlfolder/mod_${CFW_NAME}.txt` procurar `mod_Buildroot.txt`.
#
# `OS_NAME` vem primeiro na lista deles justamente para quem tem nome de
# produto em cima de uma base genérica. É o nosso caso.
mkdir -p "$TARGET_DIR/usr/lib"
if [ -f "$TARGET_DIR/etc/giochi-system-release" ]; then
    # O nosso já tem NAME/ID/PRETTY_NAME com o produto. Só falta o OS_NAME, e
    # os campos que o Buildroot publica e que algum software pode ler.
    {
        cat "$TARGET_DIR/etc/giochi-system-release"
        echo "OS_NAME=\"Giochi\""
        echo "VERSION_ID=\"${GIOCHI_VERSION_ID:-1.0.0}\""
        echo "BUILDROOT_VERSION=\"${GIOCHI_BUILDROOT_VERSION:-2025.02}\""
    } >"$TARGET_DIR/usr/lib/os-release"
    # O /etc/os-release do Buildroot é symlink para cá; recria por garantia
    # (o `ln -sf` do Buildroot aponta para ../usr/lib/os-release a partir de /etc).
    rm -f "$TARGET_DIR/etc/os-release"
    ln -sf ../usr/lib/os-release "$TARGET_DIR/etc/os-release"
    echo "post-build: /etc/os-release com OS_NAME=Giochi (NAME/ID do produto)"
else
    echo "post-build: AVISO — /etc/giochi-system-release ausente;" >&2
    echo "post-build:         o os-release fica o do Buildroot (NAME=Buildroot)." >&2
fi

# ── /user e /roms → /user: o diretório de dados que existe sempre ──
#
# O contrato do app (§12.41) reserva `/user` para dados do usuário, e a
# partição de dados que monta ali ainda não está implementada. Enquanto ela não
# existe, `/user` é um diretório no rootfs — e é o que permite o PortMaster
# instalar e rodar hoje, sem esperar a partição.
#
# `/roms` é o nome que o PortMaster espera. Medido numa amostra de 25 ports do
# registry (20/11/2026): **7 citam `/roms/` literalmente** e 7 usam
# `$directory`. Reescrever `directory` no `mod_<CFW>.txt` conserta os 7 do
# segundo grupo e deixa os outros 7 apontando para um caminho inexistente — por
# isso o symlink, que conserta os dois. O `directory` fica `roms`, que é o
# default deles e o que menos surpreende código de terceiro.
#
# Os dois são aditivos: se a partição de dados passar a montar em /user, o
# symlink continua válido e o mkdir vira no-op sob a montagem.
mkdir -p "$TARGET_DIR/user"
ln -sfn /user "$TARGET_DIR/roms"
echo "post-build: /user criado e /roms -> /user (caminho que o PortMaster espera)"

# ── as quatro pastas que o usuário usa à mão ──
#
# Quem não usa a loja copia arquivo pelo cartão ou por SSH, e precisa saber onde.
# Medido nos fontes do `Giochi app` (26/11/2026) — são estes os caminhos que ele
# varre, e não há outros:
#
#   /user/games    jogos    (launcher: "jogos de /opt/giochi/games e /user/games")
#   /user/apps     apps     (launcher: "apps de /opt/giochi/apps e /user/apps")
#   /user/ports    ports    (giochi-ports: PORTS_DIR=/user/ports)
#   /user/musica   música   (app/musica: NO_APARELHO = "/user/musica")
#
# **Nenhum dos dois lados criava estas pastas** — nem o build, nem o launcher,
# nem o app de música (conferido: não há um `create_dir_all` para elas). O
# resultado seria o pior tipo de defeito: a pasta não existe, copiar um arquivo
# para dentro falha, e o app diz "a pasta /user/musica não existe" como se fosse
# problema do usuário. Criar vazias custa 4 inodes e faz o caminho existir antes
# de alguém precisar dele.
#
# O LEIA-ME é o que resolve a pergunta "onde eu ponho meus arquivos?" **no
# aparelho**, sem SSH e sem documentação: quem copia arquivo à mão vê esta pasta.
for pasta in games apps musica ports; do
  mkdir -p "$TARGET_DIR/user/$pasta"
done

# `/user/home` não é pasta do usuário — é o `$HOME` do sandbox do PortMaster
# (`--bind /user/home /root` no `giochi-ports`). O `bwrap` recusa fonte de bind
# que não exista ("Can't find source path") e o cartão do PortMaster não abre:
# medido no X55 em 01/12/2026, issue #10. A partição de dados ganha esta pasta
# pelo `S20userdata`; esta linha cobre o `/user` do rootfs — imagem antiga, ou
# cartão sem a p3, onde `/user` fica no próprio sistema.
mkdir -p "$TARGET_DIR/user/home"

# `/user/config` também saiu de um pedido medido, e é o caso espelho do de cima:
# o launcher atual grava em `/user/.config/giochi/` (lido no fonte deles em
# 03/12/2026) e o `GIOCHI-APP#10` propõe `/user/config/launcher.json` para o
# launcher novo. Duas convenções, uma pasta que ninguém cria. Criar vazia custa
# 1 inode e evita o §12.76 na forma de pasta: o app falha ao gravar a primeira
# configuração e o usuário vê "não foi possível salvar" sem causa aparente.
# Não entra no LEIA-ME: não é pasta que o usuário use à mão.
mkdir -p "$TARGET_DIR/user/config"
cat > "$TARGET_DIR/user/LEIA-ME.txt" <<'LEIAME'
Giochi — pastas do usuário
==========================

Você pode copiar arquivos para cá por SSH (root@10.55.0.2) ou tirando o cartão.
Não precisa da loja para nada do que está abaixo.

  games/    jogos. O launcher mostra o que estiver aqui.
  apps/     aplicativos avulsos (um diretório por app).
  musica/   músicas. O app de música lê esta pasta.
  ports/    ports do PortMaster. Ele instala em ports/PortMaster.

/roms aponta para cá: é o nome que o PortMaster espera.

COMO COPIAR ARQUIVO (sem a loja)
  Pelo cabo USB:  scp -r MeuJogo/ root@10.55.0.2:/user/games/
  Pelo cartao:    esta pasta e uma PARTICAO separada, e no Windows ela
                  aparece como uma unidade de disco. Basta copiar.
                  O sistema nao e afetado: regravar a imagem NAO apaga aqui.

ATENÇÃO — isto NÃO é uma partição separada:
  estas pastas vivem dentro do sistema, que ocupa o cartão inteiro quando a
  imagem é gravada com --grow. Regravar a imagem APAGA o conteúdo daqui.
  Faça backup do que não quiser perder.
LEIAME
echo "post-build: /user/{games,apps,musica,ports} criados com LEIA-ME (+ config e home)"

# ── script de init sem +x é serviço que não sobe, em silêncio ──
#
# `rcS` e `rcK` chamam cada `/etc/init.d/S??*` como `$i start` / `$i stop`.
# Sem o bit de execução isso é `Permission denied` — que num boot aparece no
# console entre outras 200 linhas e ninguém vê. O serviço simplesmente não
# existe, e o sintoma é "não tem hora", "não tem rede", sempre longe da causa.
#
# Medido em 06/11/2026: `S50hwclock` foi criado por ferramenta que não preserva
# modo, chegou ao `target/` como 0644, e o build ficou verde. O `giochi-init`
# já tinha guarda (abaixo); ela valia para UM arquivo, que é o mesmo erro de
# escopo do §12.34 — o teste perguntando por um caso quando o defeito é da
# classe inteira.
#
# Aqui a guarda é da classe: todo script em `/etc/init.d` que o overlay do
# Giochi System entregou tem de estar executável.
INIT_DIR="$TARGET_DIR/etc/init.d"
if [ -d "$INIT_DIR" ]; then
    INIT_NAO_EXEC=""
    for script in "$INIT_DIR"/S[0-9][0-9]*; do
        [ -f "$script" ] || continue
        [ -x "$script" ] || INIT_NAO_EXEC="$INIT_NAO_EXEC $(basename "$script")"
    done
    if [ -n "$INIT_NAO_EXEC" ]; then
        echo "post-build: script(s) de init sem bit de execução:$INIT_NAO_EXEC" >&2
        echo "post-build: o rcS/rcK chama \"\$script start\" — sem +x o serviço não sobe" >&2
        echo "post-build: corrija com: chmod +x no overlay de origem (e confira o modo no git)" >&2
        exit 1
    fi
    echo "post-build: todos os scripts de init estão executáveis"
fi

# O launcher com modo errado é o MESMO defeito, uma camada acima, e foi medido
# num aparelho em 08/11/2026:
#
#   /opt/giochi/apps/launcher/bin/giochi-launcher -> -rw-r--r--  (644)
#   giochi-init pid 178 -> hrtimer_nanosleep, sem filhos, sem marcador
#
# O `giochi-init` testa `[ -x "$LAUNCHER" ]` antes de executar; sem +x ele entra
# em `wait_for_launcher` e dorme em intervalos de 30 s PARA SEMPRE. O aparelho
# liga, a tela não mostra nada, e não há erro em lugar nenhum — nem no console,
# nem no marcador de desistência (que só existe para quedas, não para "nunca
# começou"). É o §12.50 na forma mais silenciosa: arquivo presente, serviço que
# não sobe.
#
# O launcher não vem desta árvore (é overlay da equipe do app), então esta guarda
# só dispara quando ele JÁ está no target — e nesse caso o build tem de parar,
# porque a imagem que sairia daqui é a que liga sem nada na tela.
LAUNCHER_BIN="$TARGET_DIR/opt/giochi/apps/launcher/bin/giochi-launcher"
if [ -e "$LAUNCHER_BIN" ] && [ ! -x "$LAUNCHER_BIN" ]; then
    echo "post-build: o launcher está na imagem SEM bit de execução: $LAUNCHER_BIN" >&2
    echo "post-build: o giochi-init testa [ -x ] e ficaria esperando para sempre — tela parada, sem erro" >&2
    echo "post-build: corrija o modo no overlay de origem (chmod +x) e confira com 'git ls-files -s'" >&2
    exit 1
fi

INITTAB="$TARGET_DIR/etc/inittab"
INIT_BIN="$TARGET_DIR/usr/bin/giochi-init"

[ -f "$INITTAB" ] || {
    echo "post-build: /etc/inittab não existe — o init não é BusyBox?" >&2
    exit 1
}

# A linha exata. `::` = roda em /dev/console. `respawn` tem dois motivos, e
# nenhum dos dois depende do launcher fazer exec (ele NÃO faz hoje — quem faz
# `fork`+`wait` é o `Command::status()` em poweroff/reboot):
#   1. recupera o launcher se ele morrer;
#   2. é pré-requisito de o launcher fazer exec no jogo no futuro, para não
#      haver dois processos disputando o DRM master.
ENTRADA='::respawn:/usr/bin/giochi-init'

if grep -qxF "$ENTRADA" "$INITTAB" 2>/dev/null; then
    # NÃO use `exit 0` aqui (§12.49): este arquivo tem outros blocos DEPOIS, e
    # sair cedo os transforma em código morto — que só não aparece no primeiro
    # build. Foi assim que o gate do SDL2/ALSA ficou inerte na primeira versão.
    echo "post-build: inittab já chama giochi-init"
else

[ -x "$INIT_BIN" ] || {
    echo "post-build: giochi-init não está executável — não vou pôr linha que falha" >&2
    exit 1
}

# Antes do getty: a tela do aparelho é do launcher, e um getty no console
# roubaria o echo dos primeiros segundos. Vai logo depois do rcS.
if grep -q '^::sysinit:/etc/init.d/rcS$' "$INITTAB"; then
    # `sed` com `a\` é a forma portátil no busybox (o GNU aceita `a` sem barra).
    sed -i "/^::sysinit:\/etc\/init.d\/rcS\$/a $ENTRADA" "$INITTAB"
else
    printf '%s\n' "$ENTRADA" >>"$INITTAB"
fi

echo "post-build: inittab agora respawna giochi-init"

fi  # fim do bloco do inittab — não use `exit 0` lá dentro (§12.49)

# ============================================================
# Gate: SDL2 tem de ter suporte a ALSA quando alsa-lib está na imagem
# ============================================================
# Medido em 07/11/2026 no R35S, rodando a GIOCHI-ENGINE no aparelho:
#
#   [WARN] áudio indisponível, seguindo sem som: não foi possível abrir o
#          dispositivo de áudio: dsp: No such audio device
#
# O SDL2 tinha caído no backend OSS (`dsp`), que não existe em kernel moderno
# sem emulação. Investigando: `strings libSDL2 | grep -c alsa` dava **0** no
# aparelho e **71** no build do X35H. Causa:
#
#   sdl2.mk:160   ifeq ($(BR2_PACKAGE_ALSA_LIB),y)
#                 SDL2_CONF_OPTS += --enable-alsa
#
# O `--enable-alsa` é decidido **no configure do sdl2**. No build do R35S o sdl2
# foi configurado às 06:20 e o `.config` com `BR2_PACKAGE_ALSA_LIB=y` é das
# 19:33 — treze horas depois. Buildroot não reconfigura pacote já construído
# quando uma dependência aparece (§12.29), então o `config.log` diz
# `--disable-alsa` e o `.config` diz que ALSA está ligado. Os dois estão
# "certos" e a imagem sai muda.
#
# Sintoma que isso produz: nenhum. Build verde, imagem boota, a UI funciona, e
# só o áudio falta — e "sem áudio" parece problema de driver de placa, não de
# flag de configure de uma biblioteca de terceiro.
#
# A checagem é sobre a CONSEQUÊNCIA: se alsa-lib está na imagem e o SDL2 não a
# menciona, o SDL2 foi configurado sem ela. Não importa o que o `.config` diz.
alerta_sdl2_alsa() {
    libasound=$(find "$TARGET_DIR/usr/lib" "$TARGET_DIR/lib" -maxdepth 1 -name 'libasound.so*' 2>/dev/null | head -1)
    sdl2=$(find "$TARGET_DIR/usr/lib" -maxdepth 1 -name 'libSDL2-2.0.so.0.*' 2>/dev/null | head -1)
    [ -n "$libasound" ] && [ -n "$sdl2" ] || return 0

    # `grep -a` porque é binário; `-c` porque só o número importa.
    #
    # ARMADILHA: `grep -c` imprime `0` **e** sai com status 1 quando não casa.
    # Com `|| echo 0` o valor vira "0\n0", o `[ -eq ]` falha em silêncio e o
    # gate passa exatamente no caso que ele existe para pegar. Medido: o caso
    # "SDL2 sem ALSA" passou como OK na primeira versão desta checagem.
    n=$(grep -ac "alsa" "$sdl2" 2>/dev/null) || n=0
    case "$n" in ''|*[!0-9]*) n=0 ;; esac
    if [ "$n" -eq 0 ]; then
        echo "post-build: ERRO — o SDL2 desta imagem foi compilado SEM ALSA" >&2
        echo "            alsa-lib está em $libasound, mas $sdl2" >&2
        echo "            não referencia ALSA nenhuma vez (esperado > 0)." >&2
        echo >&2
        echo "            Efeito: o SDL2 cai no backend OSS ('dsp: No such audio" >&2
        echo "            device') e TODO app SDL fica mudo — inclusive a engine." >&2
        echo >&2
        echo "            Causa: o sdl2 foi configurado ANTES de BR2_PACKAGE_ALSA_LIB" >&2
        echo "            existir no .config, e o Buildroot não reconfigura pacote" >&2
        echo "            já construído quando uma dependência aparece (§12.29)." >&2
        echo >&2
        echo "            Correção: limpe o pacote e rebuild." >&2
        # `${BUILD_DIR:-}`: o Buildroot chama o post-build com TARGET_DIR e
        # BINARIES_DIR apenas. `BUILD_DIR` NÃO vem no ambiente, e com `set -u`
        # a linha `rm -rf $BUILD_DIR/...` aborta o script com "unbound
        # variable" — antes de imprimir a própria instrução. O operador lê uma
        # mensagem cortada e o build falha pelo motivo errado (§12.53).
        echo "              rm -rf ${BUILD_DIR:-<build>}/build/sdl2-*" >&2
        return 1
    fi
    echo "post-build: SDL2 com suporte a ALSA ($n referências)"
    return 0
}

alerta_sdl2_alsa || exit 1

# ============================================================
# Gate: SDL2_image com os decodificadores que a imagem declara ter
# ============================================================
# Mesma familia do gate acima, e mesmo mecanismo do Buildroot:
#
#   package/sdl2_image/sdl2_image.mk
#   ifeq ($(BR2_PACKAGE_LIBPNG),y)  -> --enable-png
#   ifeq ($(BR2_PACKAGE_JPEG),y)   -> --enable-jpg
#   ifeq ($(BR2_PACKAGE_WEBP),y)   -> --enable-webp
#
# Duas formas de a imagem sair sem decodificador, e a segunda e a traicoeira:
#
#   1. o pacote da biblioteca nao esta no defconfig (facil de ver);
#   2. o pacote ESTA, mas o `sdl2_image` foi construido antes dele entrar no
#      `.config` — Buildroot nao reconfigura pacote existente quando uma
#      dependencia aparece (§12.29). Foi o que aconteceu no R35S: `libpng`
#      declarado no defconfig, `--disable-png` no `config.log`.
#
# O sintoma e do pior tipo: `IMG_isPNG` EXISTE e responde "PNG images are not
# supported". O erro aparece no app, nao no build, e parece bug de quem chamou.
# Medido em 07/11/2026: `giochi-demo` carregava `assets/player.png` no X55 e
# falhava no R35S; o `c_smoke` da engine ia de 2 para 7 falhas, todas do mesmo
# motivo.
#
# A checagem e sobre a CONSEQUENCIA, e a primeira versao dela estava ERRADA.
#
# Escrevi "se libpng esta na imagem e o libSDL2_image nao a referencia, foi
# configurado sem PNG" e o build falhou no R35S com PNG(libpng) JPEG(libjpeg)
# WebP(libwebp) — os tres "faltando" — enquanto o `config.log` dizia
# `--enable-png --enable-jpg --enable-webp`.
#
# Motivo: a partir do SDL2_image 2.8, PNG e JPEG sao decodificados pelo
# **stb_image EMBUTIDO** na biblioteca (`-DUSE_STBIMAGE=1`), nao por libpng ou
# libjpeg. A biblioteca NUNCA lista essas libs como NEEDED mesmo com o suporte
# ligado. Medido:
#
#   .so com --enable-png:  stbi_ = 1   libpng = 0   IMG_isPNG = 2
#   .so sem (--disable-png): stbi_ = 0   libpng = 0   IMG_isPNG = 1
#
# Entao o marcador correto e `stbi_`, nao `libpng`. E ha uma terceira
# armadilha: `stbi_` aparece so em SIMBOLOS, que o `strip` do `target-finalize`
# remove. Por isso a medicao e feita no sysroot do host, que nao e stripado. E o libpng continua sendo
# necessario no defconfig, mas como CHAVE: o `.mk` do Buildroot so passa
# `--enable-png` quando `BR2_PACKAGE_LIBPNG=y`. Sem libpng no defconfig o
# `--disable-png` desliga o LOAD_PNG de verdade.
#
# Licao de metodo, a mesma do `debugfs` ausente: o gate perguntou pela
# implementacao de um formato, e a implementacao mudou de biblioteca. Perguntar
# pela CONSEQUENCIA e o que funciona — aqui, "o decodificador foi compilado
# dentro?" — e nao "esta ligado na lib que eu esperava?".
alerta_sdl2_image() {
    # O `.so` do TARGET passou por `strip`, e `stbi_` e um SIMBOLO — o strip
    # remove. Medido: sysroot (nao stripado) tem 44 ocorrencias de `stbi_`;
    # o mesmo arquivo em target/ tem ZERO, e a primeira versao deste gate
    # reprovava um build correto por causa disso. O sysroot do host e o
    # artefato nao stripado do mesmo pacote, entao e nele que se mede.
    sdlimg=""
    sysroot_lib=$(find "$TARGET_DIR/.." -maxdepth 6 -type d \
                        -path '*/host/*/sysroot/usr/lib' 2>/dev/null | head -1)
    if [ -n "$sysroot_lib" ]; then
        sdlimg=$(find "$sysroot_lib" -maxdepth 1 -name 'libSDL2_image-2.0.so.0.*' 2>/dev/null | head -1)
    fi

    if [ -z "$sdlimg" ]; then
        # Sem o sysroot nao da para medir: o target esta stripado e o marcador
        # sumiu. "Nao deu para medir" NAO e falha (§12.30) — avisa e segue.
        tem_target=$(find "$TARGET_DIR/usr/lib" -maxdepth 1 \
                          -name 'libSDL2_image-2.0.so.0.*' 2>/dev/null | head -1)
        [ -n "$tem_target" ] && warn_img="sim"
        if [ -n "${warn_img:-}" ]; then
            echo "post-build: AVISO — SDL2_image presente, mas sem sysroot para"
            echo "            conferir os decodificadores (o alvo e stripado e o"
            echo "            marcador some). Nao reprovo sem poder medir."
        fi
        return 0
    fi

    # PNG e JPEG vem do stb_image embutido (2.8+). O marcador e `stbi_`.
    stb=$(grep -ac "stbi_" "$sdlimg" 2>/dev/null) || stb=0
    case "$stb" in ''|*[!0-9]*) stb=0 ;; esac

    # WebP e o unico que ainda precisa de lib externa, e via libwebpDEMUX.
    webp_ref=$(grep -aci "webp" "$sdlimg" 2>/dev/null) || webp_ref=0
    case "$webp_ref" in ''|*[!0-9]*) webp_ref=0 ;; esac
    tem_webp=$(find "$TARGET_DIR/usr/lib" "$TARGET_DIR/lib" -maxdepth 1 \
                    -name 'libwebp*.so*' 2>/dev/null | head -1)

    faltando=""
    if [ "$stb" -eq 0 ]; then
        # sem stb, PNG e JPEG dependem de lib externa — e a Buildroot nao liga
        for par in "libpng:PNG" "libjpeg:JPEG"; do
            lib="${par%%:*}"
            nome="${par##*:}"
            tem=$(find "$TARGET_DIR/usr/lib" "$TARGET_DIR/lib" -maxdepth 1 \
                       -name "${lib}*.so*" 2>/dev/null | head -1)
            [ -n "$tem" ] || continue
            grep -aqi "$lib" "$sdlimg" 2>/dev/null || faltando="$faltando $nome($lib)"
        done
    fi
    # WebP tem de estar referenciado quando a lib esta na imagem
    if [ -n "$tem_webp" ] && [ "$webp_ref" -eq 0 ]; then
        faltando="$faltando WebP(libwebp)"
    fi

    if [ -n "$faltando" ]; then
        echo "post-build: ERRO — SDL2_image SEM decodificador(es) que a imagem tem:" >&2
        echo "           $faltando" >&2
        echo >&2
        echo "            Efeito: 'IMG_isPNG' existe e responde 'PNG images are not" >&2
        echo "            supported'. O erro aparece no app, nao no build, e parece" >&2
        echo "            bug de quem chamou." >&2
        echo >&2
        echo "            Causa: o sdl2_image foi configurado ANTES de o pacote da" >&2
        echo "            biblioteca entrar no .config (§12.29). Confira:" >&2
        echo "              grep -oE '\\-\\-(enable|disable)-(png|jpg|webp)' \\" >&2
        echo "                ${BUILD_DIR:-<build>}/build/sdl2_image-*/config.log" >&2
        echo >&2
        echo "            Correção: limpe o pacote e rebuild." >&2
        echo "              rm -rf ${BUILD_DIR:-<build>}/build/sdl2_image-*" >&2
        return 1
    fi
    echo "post-build: SDL2_image com os decodificadores presentes na imagem"
    return 0
}

alerta_sdl2_image || exit 1

# ── GPU: driver EXPERIMENTAL libmali (GIOCHI_WITH_LIBMALI=1) ────────────────
#
# O padrão do projeto é Mesa/panfrost (embutido no kernel, sem nada a fazer
# aqui). Com GIOCHI_WITH_LIBMALI=1 o libmali-install.sh baixa/confere o blob da
# ARM, troca EGL/GLES/GBM por links para libmali.so.1, copia a licença e
# compila o mali_kbase.ko contra o kernel deste build. Sem a flag mas com o
# marcador presente (build retomado que desligou o modo), ele restaura o Mesa.
#
# As variáveis vão EXPLÍCITAS: o post-build roda em `sh`, e variável de shell
# não é herdada por um bash filho sem export — TARGET_DIR/HOST_DIR/BUILD_DIR
# ficariam vazios dentro do script e ele falharia sem saber por quê.
if [ "${GIOCHI_WITH_LIBMALI:-0}" = "1" ]; then
    TARGET_DIR="$TARGET_DIR" \
    HOST_DIR="$HOST_DIR" \
    O="${O:-}" \
    BUILD_DIR="${BUILD_DIR:-}" \
    BR2_DL_DIR="${BR2_DL_DIR:-}" \
    GIOCHI_DEVICE_ID="${GIOCHI_DEVICE_ID:-}" \
    GIOCHI_WITH_LIBMALI="1" \
    JOBS="${JOBS:-}" \
      bash "$REPO_DIR/scripts/libmali-install.sh" || exit 1
elif [ -f "$TARGET_DIR/etc/giochi/gpu-libmali" ]; then
    TARGET_DIR="$TARGET_DIR" \
    HOST_DIR="$HOST_DIR" \
    GIOCHI_WITH_LIBMALI="0" \
      bash "$REPO_DIR/scripts/libmali-install.sh" --desligar || exit 1
fi
