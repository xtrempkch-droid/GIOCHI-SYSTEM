#!/bin/sh
# ============================================================
# core-libretro.sh — a parte comum dos emuladores por core libretro
# ============================================================
#
# Existe para que `giochi-dc`, `giochi-scummvm` e `giochi-ps2` não repitam a
# mesma lógica três vezes — duas cópias do tratamento de core/jogo/log divergem
# na primeira correção (§12.49). Cada wrapper define os `EMU_*` abaixo, define
# os hooks que precisar e chama `emu_main "$@"`:
#
#   EMU_CMD         nome do comando (para as mensagens), ex.: "giochi-dc"
#   EMU_TITULO      título da tela de status
#   EMU_CORE        nome do .so em /user/retroarch/cores
#   EMU_ORIGEM      "buildbot" (baixa <n>_libretro.so.zip) ou "pacote" (.tar.gz)
#   EMU_BUILDBOT    nome do core no buildbot, sem `_libretro.so` (origem buildbot)
#   EMU_PACOTE      nome do pacote esperado (origem pacote), só para a mensagem
#   EMU_JOGOS_DIRS  pastas onde procurar jogos (separadas por espaço)
#
# Hooks opcionais (o wrapper define se precisar):
#   listar_candidatos   emite um caminho de jogo por linha (Onda o `--jogos` e
#                       o `--rodar <numero>` usam a MESMA função — se
#                       divergirem, `--rodar 2` abre outro jogo, §12.94)
#   status_extra        linhas extras do `--status` (BIOS, notas)
#   pos_instalar        mensagem depois de instalar o core
#   antes_rodar <jogo>  roda antes do RetroArch; devolver ≠ 0 cancela
#   jogo_efetivo <jogo> opcional: imprime o caminho que vai ao RetroArch (o
#                       `giochi-j2me` resolve um `.jad` para o `.jar` aqui);
#                       devolver ≠ 0 cancela
#   pacote_incompleto   opcional: devolve 0 quando o core está lá mas o pacote
#                       está incompleto (ex.: `giochi-j2me` sem jar/JRE) — força
#                       a reextração em vez de dizer "core já instalado"
#
# Variáveis de ambiente (sobreponíveis para teste e para outros aparelhos):
#   GIOCHI_RETROARCH_DIR     (padrão /user/retroarch)
#   GIOCHI_RETROARCH_ESTADO  (padrão /user/.giochi)
#   GIOCHI_RETRO_BIN         (padrão /usr/bin/giochi-retro)
#   GIOCHI_EMU_BUILDBOT      (padrão https://buildbot.libretro.com/nightly/linux/aarch64/latest/)
#   GIOCHI_EMU_JOGOS         (sobrepõe EMU_JOGOS_DIRS)
#   GIOCHI_INPUT_SYSFS       (padrão /sys/class/input)
#   GIOCHI_USER_DIR          (padrão /user) — para o pacote .tar.gz
#
# ## Por que aqui não há nada de imagem: são cores GPL
#
# Flycast (GPL-2.0), ScummVM (GPL-3.0-or-later) e LRPS2/PCSX2 (GPL-3.0-or-later)
# são de terceiros e moram em `/user` (§15). O que o `giochi-system` entrega é o
# wrapper e o `giochi-retro` que os carrega.

set -u

RA_DIR="${GIOCHI_RETROARCH_DIR:-/user/retroarch}"
CORES="$RA_DIR/cores"
CORE="$CORES/$EMU_CORE"
RA_BIN="$RA_DIR/bin/retroarch"
CAIXA="${GIOCHI_RETROARCH_ESTADO:-/user/.giochi}"
LOG="$CAIXA/retroarch.log"
RETRO="${GIOCHI_RETRO_BIN:-/usr/bin/giochi-retro}"
BUILDBOT="${GIOCHI_EMU_BUILDBOT:-https://buildbot.libretro.com/nightly/linux/aarch64/latest/}"
JOGOS_DIRS="${GIOCHI_EMU_JOGOS:-$EMU_JOGOS_DIRS}"
SYSFS_INPUT="${GIOCHI_INPUT_SYSFS:-/sys/class/input}"
USER_DIR="${GIOCHI_USER_DIR:-/user}"

aviso() { echo "$EMU_CMD: $*" >&2; }
ok()    { echo "  ok   $*"; }

# Tamanho por `ls -ln`, e **não** `wc -c`: o applet `stat` está DESLIGADO nesta
# imagem (§12.90, medido em 05/12/2026), e `wc -c` lê o arquivo inteiro para
# contar os bytes — 55 s num ISO de 1,8 GiB em exFAT (medido no R35S em
# 30/12/2026). `ls -ln` usa `stat(2)` (campo 5 = tamanho) e responde em ~10 ms.
tamanho() { ls -ln "$1" 2>/dev/null | awk 'NR==1 {print $5}'; }

# O ELF é lido nos offsets certos: byte 4 é `EI_CLASS` (02 = 64 bits) e
# `e_machine` fica no 18 (`b7 00` = AARCH64). Exigir `7f454c46b7` recusa o
# binário correto — foi o defeito da primeira versão do `giochi-psp` (§12.90).
e_elf_aarch64() {
    [ -f "$1" ] || return 1
    _m=$(dd if="$1" bs=1 count=5 2>/dev/null | od -An -tx1 | tr -d ' \n')
    case "$_m" in 7f454c4602*) ;; *) return 1 ;; esac
    _e=$(dd if="$1" bs=1 skip=18 count=2 2>/dev/null | od -An -tx1 | tr -d ' \n')
    [ "$_e" = "b700" ]
}

pad_presente() {
    for _e in "$SYSFS_INPUT"/event*/device/name; do
        [ -r "$_e" ] || continue
        case "$(cat "$_e" 2>/dev/null)" in
            *"Giochi Gamepad"*) return 0 ;;
        esac
    done
    return 1
}

# ── status ─────────────────────────────────────────────────────────────────
status() {
    echo "$EMU_TITULO"
    echo
    if e_elf_aarch64 "$CORE"; then
        ok "core: $CORE ($(tamanho "$CORE") bytes, ELF64 aarch64)"
    elif [ -f "$CORE" ]; then
        aviso "core: $CORE existe mas NÃO é ELF64 aarch64 — rode: $EMU_CMD --instalar"
    else
        aviso "core: ausente em $CORE — rode: $EMU_CMD --instalar"
    fi
    if [ -x "$RA_BIN" ]; then
        ok "runtime: $RA_BIN"
    else
        aviso "runtime: o RetroArch não está em $RA_DIR — é app de terceiros (loja)"
    fi
    if pad_presente; then
        ok "controle: Giochi Gamepad presente"
    else
        aviso "controle: 'Giochi Gamepad' AUSENTE — o S52gamepad subiu?"
        aviso "  sem o pad virtual o controle não responde (CONFIG_INPUT_UINPUT)"
    fi
    if command -v status_extra >/dev/null 2>&1; then
        status_extra
    fi
    return 0
}

# ── instalar ───────────────────────────────────────────────────────────────
instalar() {
    _arg="${1:-}"
    [ -x "$RA_BIN" ] || {
        aviso "o RetroArch não está em $RA_DIR — o core não tem quem o carregue"
        aviso "  ele é app de terceiros (GPL-3.0, §15): instale pela loja primeiro"
        return 1; }
    mkdir -p "$CORES" 2>/dev/null || {
        aviso "não consegui criar $CORES (o /user está montado?)"; return 1; }

    _completo=0
    # `--instalar <arquivo.tar.gz>` com o pacote explícito SEMPRE extrai: é o
    # caminho de ATUALIZAR o core (r1 → r2), e antes um core ELF já presente
    # fazia o script responder "core já instalado" e pular o r2 em silêncio
    # (medido em 30/12/2026 instalando o azahar r2 sobre o r1). Sem argumento,
    # o pacote próprio só instala o que falta — aí não há arquivo novo para ler.
    if [ -z "$_arg" ] && e_elf_aarch64 "$CORE"; then
        if command -v pacote_incompleto >/dev/null 2>&1 && pacote_incompleto; then
            _completo=0
        else
            _completo=1
        fi
    fi
    if [ "$_completo" -eq 1 ]; then
        ok "core já instalado ($(tamanho "$CORE") bytes)"
    else
        case "$EMU_ORIGEM" in
            buildbot)
                _url="${BUILDBOT}${EMU_BUILDBOT}_libretro.so.zip"
                echo "baixando $_url"
                _tmp="$CORES/.${EMU_BUILDBOT}.zip"
                if ! wget -q -T 180 -O "$_tmp" "$_url" 2>/dev/null; then
                    aviso "o download falhou"
                    aviso "  sem internet no aparelho? veja: giochi-net --status"
                    rm -f "$_tmp"; return 1
                fi
                if ! unzip -o -q "$_tmp" -d "$CORES" 2>/dev/null; then
                    aviso "o zip baixado não abriu"; rm -f "$_tmp"; return 1
                fi
                rm -f "$_tmp"
                ;;
            pacote)
                if [ -z "$_arg" ]; then
                    aviso "o core $EMU_CORE não vem do buildbot (pacote próprio deste projeto)"
                    aviso "  use o pacote $EMU_PACOTE (terceiro em /user) ou um arquivo local:"
                    aviso "  $EMU_CMD --instalar <arquivo.tar.gz>"
                    return 1
                fi
                [ -f "$_arg" ] || { aviso "não existe: $_arg"; return 2; }
                if [ -f "$_arg.sha256" ]; then
                    _esp=$(awk '{print $1}' "$_arg.sha256" | head -n 1)
                    _obt=$(sha256sum "$_arg" | awk '{print $1}')
                    if [ "$_esp" != "$_obt" ]; then
                        aviso "sha256 NÃO confere para $_arg"
                        aviso "  esperado: $_esp"
                        aviso "  obtido:   $_obt"
                        return 1
                    fi
                    ok "sha256 confere"
                fi
                mkdir -p "$USER_DIR" 2>/dev/null || true
                tar -C "$USER_DIR" -xzf "$_arg" || { aviso "a extração falhou"; return 1; }
                ;;
            *)
                aviso "EMU_ORIGEM inválida: $EMU_ORIGEM"; return 1 ;;
        esac
        e_elf_aarch64 "$CORE" || {
            aviso "o core instalado não é ELF64 aarch64 ($CORE)"; return 1; }
        ok "core instalado: $CORE ($(tamanho "$CORE") bytes)"
    fi

    # NEEDED: biblioteca ausente = core que não carrega (§12.15). O `ldd` desta
    # imagem é o do glibc (§12.66 item 3); se não existir, o gate não roda e a
    # mensagem diz isso, em vez de fingir PASS.
    if command -v ldd >/dev/null 2>&1; then
        _falta=$(LD_LIBRARY_PATH="$RA_DIR/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
            ldd "$CORE" 2>/dev/null | grep "not found" | awk '{print $1}' | tr '\n' ' ')
        if [ -n "$_falta" ]; then
            aviso "o core está em $CORE mas depende de biblioteca(s) AUSENTE(S): $_falta"
            aviso "  sem isso não carrega — é pior que ausente (§12.15)"
            aviso "  ponha a biblioteca em $RA_DIR/lib (o giochi-retro --rodar exporta LD_LIBRARY_PATH)"
            return 1
        fi
    else
        echo "  info: sem ldd nesta imagem — não deu para conferir as bibliotecas do core"
    fi

    if command -v pos_instalar >/dev/null 2>&1; then
        pos_instalar
    fi
    return 0
}

# ── jogos ──────────────────────────────────────────────────────────────────
candidatos() {
    if command -v listar_candidatos >/dev/null 2>&1; then
        listar_candidatos 2>/dev/null | LC_ALL=C sort -u
    fi
}

listar_jogos() {
    _achou=0
    _n=0
    while IFS= read -r _f; do
        [ -n "$_f" ] || continue
        _n=$((_n + 1))
        _achou=1
        if [ -d "$_f" ]; then
            printf '  %2d  %s/  (pasta)\n' "$_n" "$_f"
        else
            printf '  %2d  %s  (%s bytes)\n' "$_n" "$_f" "$(tamanho "$_f")"
        fi
    done <<EOF
$(candidatos)
EOF
    if [ "$_achou" -eq 0 ]; then
        echo "  (nenhum jogo encontrado)"
        echo "  procurei em: $JOGOS_DIRS"
        echo "  copie os jogos para /user/games pelo cabo USB, ou pela loja"
        return 1
    fi
    echo
    echo "  para jogar: $EMU_CMD --rodar <numero>   (ou o caminho completo)"
    return 0
}

# ── rodar ──────────────────────────────────────────────────────────────────
rodar() {
    _jogo="${1:-}"
    [ -n "$_jogo" ] || { aviso "uso: $EMU_CMD --rodar <jogo|numero>"; return 2; }
    e_elf_aarch64 "$CORE" || {
        aviso "sem o core $EMU_CORE — rode: $EMU_CMD --instalar"; return 1; }
    [ -x "$RETRO" ] || { aviso "sem $RETRO (é o gerenciador do RetroArch)"; return 1; }

    # Número → resolve pela MESMA ordenação do `--jogos` (§12.94).
    case "$_jogo" in
        ''|*[!0-9]*) ;;
        *)
            _n=0; _sel=""
            while IFS= read -r _f; do
                [ -n "$_f" ] || continue
                _n=$((_n + 1))
                if [ "$_n" -eq "$_jogo" ]; then _sel="$_f"; break; fi
            done <<EOF
$(candidatos)
EOF
            [ -n "$_sel" ] || {
                aviso "não há jogo número '$_jogo' — veja: $EMU_CMD --jogos"; return 2; }
            _jogo="$_sel"
            ;;
    esac

    if [ ! -e "$_jogo" ]; then
        aviso "não existe: $_jogo"
        aviso "  veja: $EMU_CMD --jogos"
        return 2
    fi
    if command -v jogo_efetivo >/dev/null 2>&1; then
        _jogo="$(jogo_efetivo "$_jogo")" || return 1
    fi
    if command -v antes_rodar >/dev/null 2>&1; then
        antes_rodar "$_jogo" || return 1
    fi
    # Delegar ao giochi-retro é o que evita a segunda cópia do tratamento de
    # DRM exclusivo, log com flush e órfão (§12.49). Ele também exporta o
    # SDL_GAMECONTROLLERCONFIG (a convenção A = BTN_EAST, §12.74).
    exec "$RETRO" --rodar "$CORE" "$_jogo"
}

# ── log ────────────────────────────────────────────────────────────────────
mostrar_log() {
    [ -f "$LOG" ] || { aviso "sem log em $LOG (nada rodou ainda)"; return 1; }
    if [ "${1:-}" = "--seguir" ]; then tail -f "$LOG"; else tail -n 40 "$LOG"; fi
}

uso() {
    awk '/^# giochi-system:help:begin$/ { dentro = 1; next }
         /^# giochi-system:help:end$/   { exit }
         dentro                         { sub(/^# ?/, ""); print }' "$0"
}

emu_main() {
    case "${1:-}" in
        ""|--help|-h) uso; exit 0 ;;
        --status) status; exit $? ;;
        --instalar) shift; instalar "${1:-}"; exit $? ;;
        --jogos) listar_jogos; exit $? ;;
        --rodar) shift; rodar "${1:-}"; exit $? ;;
        --log) shift; mostrar_log "${1:-}"; exit $? ;;
        *) aviso "opção desconhecida: $1"; uso; exit 2 ;;
    esac
}
