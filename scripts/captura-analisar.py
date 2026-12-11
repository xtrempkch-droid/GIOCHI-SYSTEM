#!/usr/bin/env python3
"""Le uma captura do scanout (PPM do `drm-capture`) e responde por MEDIDA:

  - a imagem esta no buffer (retrato, 720x1280) ou na vista do usuario?
  - quanto da tela tem conteudo, e onde ele comeca e termina;
  - ha costura (emenda) horizontal ou vertical — a assinatura de artefato;
  - duas capturas: a imagem ANIMOU? (a pergunta que separa "jogo travado" de
    "apresentacao travada", AGENTS 12.99-A).

Nao depende de PIL: PPM P6 puro, so stdlib. O host da bancada nao tem as
mesmas bibliotecas que o aparelho, e ferramenta que falta vira "dado ausente"
(AGENTS 12.30).

Uso:
  python3 scripts/captura-analisar.py cap.ppm
  python3 scripts/captura-analisar.py cap1.ppm --segunda cap2.ppm
  python3 scripts/captura-analisar.py cap.ppm --salvar-vista /tmp/vista.ppm
  python3 scripts/captura-analisar.py cap.ppm --texto
  python3 scripts/captura-analisar.py cap.ppm --recorte 0,0,640,360 --salvar-vista /tmp/x.ppm

Codigos de saida: 0 sempre que conseguiu ler; 2 se nao conseguiu (arquivo
ausente, PPM invalido). Nunca 1 por "achei um defeito": este programa mede,
quem julga e' quem olha a imagem.
"""

import sys
import os

# Abaixo disto o pixel e' considerado "sem conteudo" (borda preta do painel).
LIMIAR_CONTEUDO = 12
# Diferenca por canal que conta como "mudou" entre duas capturas.
LIMIAR_MUDANCA = 8
# Salto de luminancia media que conta como costura.
LIMIAR_COSTURA = 20


def ler_ppm(caminho):
    """P6 binario. Devolve (largura, altura, bytearray RGB)."""
    with open(caminho, "rb") as f:
        dados = f.read()
    if len(dados) < 15 or dados[:2] != b"P6":
        raise ValueError("%s: nao e' PPM P6 (cabecalho %r)" % (caminho, dados[:2]))
    i = 2
    campos = []
    while len(campos) < 3:
        while i < len(dados) and dados[i : i + 1].isspace():
            i += 1
        if dados[i : i + 1] == b"#":
            while i < len(dados) and dados[i : i + 1] != b"\n":
                i += 1
            continue
        inicio = i
        while i < len(dados) and not dados[i : i + 1].isspace():
            i += 1
        campos.append(int(dados[inicio:i]))
    i += 1
    largura, altura, maxval = campos
    if maxval != 255:
        raise ValueError("%s: maxval %d (so' 255)" % (caminho, maxval))
    pixels = dados[i : i + largura * altura * 3]
    if len(pixels) != largura * altura * 3:
        raise ValueError(
            "%s: faltam bytes (%d de %d)" % (caminho, len(pixels), largura * altura * 3)
        )
    return largura, altura, bytearray(pixels)


def gravar_ppm(caminho, largura, altura, pixels):
    with open(caminho, "wb") as f:
        f.write(b"P6\n%d %d\n255\n" % (largura, altura))
        f.write(bytes(pixels))


def para_vista(largura, altura, pixels):
    """Buffer (bx,by) -> vista do usuario.

    A relacao foi MEDIDA no X55 em 05/12/2026 (AGENTS 12.95): o conteudo logico
    (x,y), com largura logica LW = altura do buffer, mora em buffer (y, LW-1-x).
    Invertendo: x = LW-1-by, y = bx.  Para 720x1280 isso da 1280x720.

    Buffer ja' paisagem (largura > altura) e' devolvido como esta: o aparelho
    nao gira nada e girar aqui inventaria um defeito que nao existe.
    """
    if largura >= altura:
        return largura, altura, pixels
    nova_l, nova_a = altura, largura
    saida = bytearray(nova_l * nova_a * 3)
    for by in range(altura):
        x = nova_l - 1 - by
        base_dst = x * 3
        for bx in range(largura):
            src = (by * largura + bx) * 3
            dst = (bx * nova_l) * 3 + base_dst
            saida[dst : dst + 3] = pixels[src : src + 3]
    return nova_l, nova_a, saida


def luminancia(pixels, i):
    return (pixels[i] * 299 + pixels[i + 1] * 587 + pixels[i + 2] * 114) // 1000


def perfil_conteudo(largura, altura, pixels):
    """Para cada linha e cada coluna: fracao de pixels com conteudo (0..1)."""
    linhas = []
    for y in range(altura):
        base = y * largura * 3
        n = 0
        for x in range(largura):
            i = base + x * 3
            if luminancia(pixels, i) >= LIMIAR_CONTEUDO:
                n += 1
        linhas.append(n / float(largura))
    colunas = []
    for x in range(largura):
        n = 0
        for y in range(altura):
            i = (y * largura + x) * 3
            if luminancia(pixels, i) >= LIMIAR_CONTEUDO:
                n += 1
        colunas.append(n / float(altura))
    return linhas, colunas


def faixa(perfil, minimo=0.02):
    """Primeiro e ultimo indice com conteudo acima de `minimo`."""
    dentro = [i for i, v in enumerate(perfil) if v >= minimo]
    if not dentro:
        return None
    return dentro[0], dentro[-1]


def costuras(perfil, largura_ou_altura, eixo, limites=None):
    """Degrau PERSISTENTE no perfil — emenda de imagem, nao textura.

    A primeira versao comparava linhas vizinhas e acusava 12+ costuras numa tela
    com texto: uma letra muda a media da linha inteira em 20 niveis. Costura de
    renderizacao desloca uma FAIXA, entao a comparacao certa e' entre janelas
    (media das 6 anteriores contra a media das 6 seguintes): textura nao muda a
    media da vizinhanca, faixa deslocada muda.

    Faixas adjacentes viram uma so' (a de maior salto): uma borda de 2 px produz
    tres candidatos seguidos, e listar os tres esconde qual e' a emenda.
    """
    janela = 6
    n = largura_ou_altura
    # Borda do conteudo NAO e' costura: a transicao de preto para imagem e' o
    # proprio painel. Procurar emenda so' faz sentido dentro do que foi desenhado.
    ini, fim = (0, n) if limites is None else limites
    achadas = []
    for i in range(max(janela, ini + janela), min(n - janela, fim - janela + 1)):
        antes = sum(perfil[i - janela : i]) / float(janela)
        depois = sum(perfil[i : i + janela]) / float(janela)
        salto = abs(depois - antes)
        if salto >= LIMIAR_COSTURA:
            achadas.append((i, salto))
    if not achadas:
        return []
    grupos = [[achadas[0]]]
    for atual in achadas[1:]:
        if atual[0] - grupos[-1][-1][0] <= 3:
            grupos[-1].append(atual)
        else:
            grupos.append([atual])
    return [max(g, key=lambda c: c[1]) for g in grupos]


def medias_por_linha(largura, altura, pixels):
    """Luminancia media de cada linha — o sinal que denuncia faixa deslocada."""
    medias = []
    for y in range(altura):
        base = y * largura * 3
        soma = 0
        for x in range(largura):
            soma += luminancia(pixels, base + x * 3)
        medias.append(soma / float(largura))
    return medias


def estatisticas(largura, altura, pixels):
    n = largura * altura
    r = g = b = 0
    escuros = 0
    verdes = 0
    for i in range(0, len(pixels), 3):
        pr, pg, pb = pixels[i], pixels[i + 1], pixels[i + 2]
        r += pr
        g += pg
        b += pb
        if pr + pg + pb < 3 * LIMIAR_CONTEUDO:
            escuros += 1
        # Verde "de verdade" e' o que o YUV zerado produz: AGENTS 12.99,
        # YUV(0,0,0) por BT.601 limitada da' RGB(0,135,0) — G alto, R e B baixos.
        if pg > 90 and pr < 40 and pb < 40:
            verdes += 1
    return {
        "rgb_medio": (r // n, g // n, b // n),
        "pct_escuro": 100.0 * escuros / n,
        "pct_verde_yuv": 100.0 * verdes / n,
    }


def mapa_texto(largura, altura, pixels, colunas=64, linhas=32):
    rampa = " .:-=+*#%@"
    out = []
    for ly in range(linhas):
        y = min(altura - 1, ly * altura // linhas)
        linha = ""
        for lx in range(colunas):
            x = min(largura - 1, lx * largura // colunas)
            v = luminancia(pixels, (y * largura + x) * 3)
            linha += rampa[min(9, v * 10 // 256)]
        out.append(linha)
    return out


def comparar(largura, altura, a, b):
    """Percentual de pixels que mudaram, e onde a mudanca se concentra."""
    mudou = 0
    por_linha = [0] * altura
    xmin, xmax, ymin, ymax = largura, -1, altura, -1
    for y in range(altura):
        base = y * largura * 3
        for x in range(largura):
            i = base + x * 3
            if (
                abs(a[i] - b[i]) > LIMIAR_MUDANCA
                or abs(a[i + 1] - b[i + 1]) > LIMIAR_MUDANCA
                or abs(a[i + 2] - b[i + 2]) > LIMIAR_MUDANCA
            ):
                mudou += 1
                por_linha[y] += 1
                if x < xmin:
                    xmin = x
                if x > xmax:
                    xmax = x
                if y < ymin:
                    ymin = y
                if y > ymax:
                    ymax = y
    total = largura * altura
    return {
        "pct": 100.0 * mudou / total,
        "caixa": None if xmax < 0 else (xmin, ymin, xmax, ymax),
        "por_linha": por_linha,
    }


def linhas_com_mudanca(por_linha, largura, minimo=0.02):
    dentro = [i for i, n in enumerate(por_linha) if n >= minimo * largura]
    if not dentro:
        return None
    return dentro[0], dentro[-1]


def main(argv):
    if len(argv) < 2 or argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    caminho = argv[1]
    segunda = None
    salvar = None
    recorte = None
    texto = False
    i = 2
    while i < len(argv):
        a = argv[i]
        if a == "--segunda" and i + 1 < len(argv):
            segunda = argv[i + 1]
            i += 2
        elif a == "--salvar-vista" and i + 1 < len(argv):
            salvar = argv[i + 1]
            i += 2
        elif a == "--recorte" and i + 1 < len(argv):
            recorte = [int(v) for v in argv[i + 1].split(",")]
            i += 2
        elif a == "--texto":
            texto = True
            i += 1
        else:
            print("argumento desconhecido: %s" % a, file=sys.stderr)
            return 2

    try:
        largura, altura, pixels = ler_ppm(caminho)
    except (OSError, ValueError) as e:
        print("ERRO: %s" % e, file=sys.stderr)
        return 2

    print("arquivo : %s" % caminho)
    print("buffer  : %dx%d" % (largura, altura))

    if largura >= altura:
        print("forma   : paisagem no buffer — o aparelho nao gira (nada a inverter)")
    else:
        print("forma   : retrato no buffer — girando para a vista do usuario")

    vw, vh, vpix = para_vista(largura, altura, pixels)
    print("vista   : %dx%d" % (vw, vh))

    st = estatisticas(vw, vh, vpix)
    print(
        "cor     : RGB medio %d/%d/%d   escuro %.1f%%   verde-YUV %.2f%%"
        % (
            st["rgb_medio"][0],
            st["rgb_medio"][1],
            st["rgb_medio"][2],
            st["pct_escuro"],
            st["pct_verde_yuv"],
        )
    )

    linhas, colunas = perfil_conteudo(vw, vh, vpix)
    fy = faixa(linhas)
    fx = faixa(colunas)
    if fy is None or fx is None:
        print("conteudo: NENHUM — tela toda preta (ou o buffer nao e' o scanout)")
    else:
        print(
            "conteudo: y[%d..%d] de %d  (%.0f%%)   x[%d..%d] de %d  (%.0f%%)"
            % (
                fy[0],
                fy[1],
                vh,
                100.0 * (fy[1] - fy[0] + 1) / vh,
                fx[0],
                fx[1],
                vw,
                100.0 * (fx[1] - fx[0] + 1) / vw,
            )
        )
        acima = fy[0]
        abaixo = vh - 1 - fy[1]
        print(
            "tarja   : %d px em cima, %d px embaixo%s"
            % (
                acima,
                abaixo,
                "" if abs(acima - abaixo) <= 8 else "   <-- FORA DE CENTRO",
            )
        )

    medias = medias_por_linha(vw, vh, vpix)
    cost_h = costuras(medias, vh, "y", fy)
    if cost_h:
        print("costura : horizontal em %s" % ", ".join("y=%d(%.0f)" % (c[0], c[1]) for c in cost_h[:12]))
    perfil_col = [0.0] * vw
    for y in range(0, vh, 4):
        base = y * vw * 3
        for x in range(vw):
            perfil_col[x] += luminancia(vpix, base + x * 3)
    escala = float(len(range(0, vh, 4)))
    perfil_col = [v / escala for v in perfil_col]
    cost_v = costuras(perfil_col, vw, "x", fx)
    if cost_v:
        print("costura : vertical em %s" % ", ".join("x=%d(%.0f)" % (c[0], c[1]) for c in cost_v[:12]))
    if not cost_h and not cost_v:
        print("costura : nenhuma (nao ha' faixa deslocada na vista)")

    if segunda:
        try:
            l2, a2, p2 = ler_ppm(segunda)
        except (OSError, ValueError) as e:
            print("ERRO na segunda: %s" % e, file=sys.stderr)
            return 2
        if (l2, a2) != (largura, altura):
            print(
                "AVISO: segunda captura %dx%d difere do buffer %dx%d — comparando "
                "so' a parte comum" % (l2, a2, largura, altura)
            )
        w2, h2, vpix2 = para_vista(l2, a2, p2)
        if (w2, h2) == (vw, vh):
            d = comparar(vw, vh, vpix, vpix2)
            print("animou  : %.2f%% dos pixels mudaram" % d["pct"])
            if d["caixa"]:
                print("mudanca : x[%d..%d] y[%d..%d]" % (d["caixa"][0], d["caixa"][2], d["caixa"][1], d["caixa"][3]))
            faixa_m = linhas_com_mudanca(d["por_linha"], vw)
            if faixa_m:
                print("mudanca : y[%d..%d] de %d" % (faixa_m[0], faixa_m[1], vh))
            if d["pct"] < 0.01:
                print(
                    "VEREDITO: imagem CONGELADA — se o audio toca, quem travou foi a "
                    "apresentacao, nao o jogo (AGENTS 12.99-A)"
                )
        else:
            print("AVISO: segunda captura em outra forma; nao comparei")

    if texto:
        print("\n=== mapa de luminancia (vista %dx%d):" % (vw, vh))
        for n, linha in enumerate(mapa_texto(vw, vh, vpix)):
            print("%4d|%s" % (n * vh // 32, linha))

    if recorte:
        rx, ry, rw, rh = recorte
        if rw > 0 and rh > 0 and rx + rw <= vw and ry + rh <= vh:
            pedaco = bytearray(rw * rh * 3)
            for y in range(rh):
                src = ((ry + y) * vw + rx) * 3
                pedaco[y * rw * 3 : (y + 1) * rw * 3] = vpix[src : src + rw * 3]
            vpix, vw, vh = pedaco, rw, rh
            print("recorte : %d,%d %dx%d" % (rx, ry, rw, rh))
        else:
            print("ERRO: recorte fora da vista", file=sys.stderr)
            return 2

    if salvar:
        gravar_ppm(salvar, vw, vh, vpix)
        print("salvo   : %s (%dx%d)" % (salvar, vw, vh))

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
