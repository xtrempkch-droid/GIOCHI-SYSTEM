#!/usr/bin/env python3
"""entrada-injetar.py — aperta botões num controle virtual, para bancada.

Por que existe: metade do diagnóstico de um emulador exige *chegar* a uma cena,
e o aparelho na bancada está do outro lado de um cabo USB. Sem isto, cada
"avança o diálogo e tira outra captura" vira um pedido para quem está com o
aparelho na mão.

O device criado é um gamepad completo (17 `BTN_*` + 4 eixos), e não um teclado,
por dois motivos medidos:

  * o `SDL_EVDEV_GuessDeviceClass` exige `ABS_X` e `ABS_Y` para aceitar o nó
    como joystick (AGENTS §12.74) — um device só de botões é ignorado;
  * o PPSSPP 2.0 mapeia **todo** pad para o jogador 1 (`SDLJoystick.cpp:226`,
    `const int padId = 0`), então um segundo controle virtual funciona como se
    fosse o primeiro.

Ele NÃO substitui o `giochi-gamepad`: aquele traduz o hardware para o layout
canônico; este injeta um layout já canônico. Rodar os dois ao mesmo tempo
deixa dois pads para o jogador 1 — o que é inofensivo para um teste de
captura, e é por isso que existe `--parar-o-gamepad`.

Uso:
    scripts/entrada-injetar.py --listar
    scripts/entrada-injetar.py --apertar START --vezes 3
    scripts/entrada-injetar.py --sequencia "START,START,A" --intervalo 0.4
    scripts/entrada-injetar.py --segurar A --segundos 2
    scripts/entrada-injetar.py --combo "SELECT,L1" --segundos 0.6

Sai 1 com mensagem quando `/dev/uinput` não existe ou não abre — nó que
existe e não funciona é pior que nó ausente (AGENTS §12.15).
"""

import argparse
import ctypes
import fcntl
import os
import struct
import sys
import time

# linux/uinput.h
# Os números mágicos são `_IOW('U', nr, struct)`, e o campo de tamanho é
# `sizeof` da struct — errar por 64 bytes dá `EINVAL` no ioctl, sem dizer qual
# argumento. Conferidos: `uinput_setup` = 92 bytes, `uinput_abs_setup` = 28.
UI_DEV_SETUP = 0x405C5503
UI_DEV_CREATE = 0x5501
UI_DEV_DESTROY = 0x5502
UI_SET_EVBIT = 0x40045564
UI_SET_KEYBIT = 0x40045565
UI_SET_ABSBIT = 0x40045567
UI_ABS_SETUP = 0x401C5504

EV_SYN, EV_KEY, EV_ABS = 0x00, 0x01, 0x03
SYN_REPORT = 0x00

ABS_X, ABS_Y, ABS_RX, ABS_RY = 0x00, 0x01, 0x03, 0x04

# O layout canônico do projeto (device/common/giochi-gamepad), na ordem em que
# o SDL numera: `b0` é o primeiro código declarado em ordem crescente.
BTNS = {
    "A": 0x130, "B": 0x131, "X": 0x133, "Y": 0x134,          # 304,305,307,308
    "L1": 0x136, "R1": 0x137, "L2": 0x138, "R2": 0x139,      # 310..313
    "SELECT": 0x13A, "START": 0x13B, "HOME": 0x13C,          # 314,315,316
    "L3": 0x13D, "R3": 0x13E,                                # 317,318
    "UP": 0x220, "DOWN": 0x221, "LEFT": 0x222, "RIGHT": 0x223,  # 544..547
}

ABS_RANGE = (-32767, 32767)
ABS_FLAT = 32


class InputId(ctypes.Structure):
    _fields_ = [("bustype", ctypes.c_uint16), ("vendor", ctypes.c_uint16),
                ("product", ctypes.c_uint16), ("version", ctypes.c_uint16)]


class AbsInfo(ctypes.Structure):
    _fields_ = [("value", ctypes.c_int32), ("minimum", ctypes.c_int32),
                ("maximum", ctypes.c_int32), ("fuzz", ctypes.c_int32),
                ("flat", ctypes.c_int32), ("resolution", ctypes.c_int32)]


class AbsSetup(ctypes.Structure):
    _fields_ = [("code", ctypes.c_uint16), ("absinfo", AbsInfo)]


class UinputSetup(ctypes.Structure):
    _fields_ = [("id", InputId), ("name", ctypes.c_char * 80),
                ("ff_effects_max", ctypes.c_uint32)]


LAST_EVENT = struct.Struct("llHHi")


class Controle:
    def __init__(self, nome, caminho="/dev/uinput"):
        self.nome = nome
        if not os.path.exists(caminho):
            falhar("--falta %s" % caminho)
        try:
            self.fd = os.open(caminho, os.O_WRONLY | os.O_NONBLOCK)
        except OSError as e:
            falhar("--nao abriu %s: %s" % (caminho, e.strerror))
        self._criar()

    def _ioctl(self, req, arg=0):
        # `arg` inteiro vira o valor do ioctl (UI_SET_*BIT); estrutura vira um
        # ponteiro para o buffer (UI_ABS_SETUP). Passar StructType direto
        # levanta TypeError, e com `True` (mutate) o fcntl exige um int.
        if isinstance(arg, ctypes.Structure):
            arg = bytes(arg)
        try:
            fcntl.ioctl(self.fd, req, arg)
        except OSError as e:
            falhar("--ioctl 0x%x falhou: %s" % (req, e.strerror))

    def _criar(self):
        self._ioctl(UI_SET_EVBIT, EV_KEY)
        self._ioctl(UI_SET_EVBIT, EV_ABS)
        self._ioctl(UI_SET_EVBIT, EV_SYN)
        for code in sorted(BTNS.values()):
            self._ioctl(UI_SET_KEYBIT, code)
        for code in (ABS_X, ABS_Y, ABS_RX, ABS_RY):
            self._ioctl(UI_SET_ABSBIT, code)
            setup = AbsSetup(code, AbsInfo(0, ABS_RANGE[0], ABS_RANGE[1],
                                           0, ABS_FLAT, 0))
            self._ioctl(UI_ABS_SETUP, setup)
        # `UI_DEV_SETUP` + `UI_DEV_CREATE` é o caminho moderno. O antigo
        # (escrever `struct uinput_user_dev` no fd) devolve EINVAL quando o
        # tamanho não é exatamente o da struct legada — foi o que aconteceu.
        setup = UinputSetup(InputId(0x03, 0x0, 0x0, 0x1), self.nome.encode(),
                            0)
        self._ioctl(UI_DEV_SETUP, setup)
        self._ioctl(UI_DEV_CREATE)

    def _evento(self, tipo, codigo, valor):
        os.write(self.fd, LAST_EVENT.pack(0, 0, tipo, codigo, valor))

    def _sincronizar(self):
        self._evento(EV_SYN, SYN_REPORT, 0)

    def apertar(self, nome, segurar=0.15):
        code = codigo(nome)
        self._evento(EV_KEY, code, 1)
        self._sincronizar()
        time.sleep(segurar)
        self._evento(EV_KEY, code, 0)
        self._sincronizar()

    def combo(self, nomes, segundos=0.5):
        # DOIS botoes no MESMO quadro (um SYN_REPORT depois de ligar os dois):
        # e' assim que o combo `Select + L1` do PPSSPP e' reconhecido — ele
        # avalia o `MultiInputMapping` com os dois membros apertados juntos.
        # Apertar um, esperar e apertar o outro nao dispara o combo.
        codes = [codigo(n) for n in nomes]
        for c in codes:
            self._evento(EV_KEY, c, 1)
        self._sincronizar()
        time.sleep(segundos)
        for c in reversed(codes):
            self._evento(EV_KEY, c, 0)
        self._sincronizar()

    def eixo(self, nome, valor):
        code = {"X": ABS_X, "Y": ABS_Y, "RX": ABS_RX, "RY": ABS_RY}[nome]
        self._evento(EV_ABS, code, int(valor))
        self._sincronizar()

    def fechar(self):
        try:
            self._ioctl(UI_DEV_DESTROY)
        finally:
            os.close(self.fd)


def codigo(nome):
    chave = nome.strip().upper()
    if chave in BTNS:
        return BTNS[chave]
    if chave.startswith("0X"):
        return int(chave, 16)
    falhar("--botao desconhecido: %r (use --listar)" % nome)


def falhar(msg):
    sys.stderr.write("entrada-injetar: %s\n" % msg)
    sys.exit(1)


def listar():
    print("botões (nome -> código evdev):")
    for nome, code in sorted(BTNS.items(), key=lambda kv: kv[1]):
        print("  %-7s %d" % (nome, code))
    print("eixos: X Y RX RY em %d..%d, flat=%d" % (ABS_RANGE + (ABS_FLAT,)))


def main():
    ap = argparse.ArgumentParser(
        add_help=False, description="aperta botões num controle virtual (bancada)")
    ap.add_argument("--listar", action="store_true")
    ap.add_argument("--apertar")
    ap.add_argument("--sequencia")
    ap.add_argument("--segurar")
    ap.add_argument("--combo", help="aperta dois ou mais botões juntos: \"SELECT,L1\"")
    ap.add_argument("--segundos", type=float, default=2.0)
    ap.add_argument("--vezes", type=int, default=1)
    ap.add_argument("--intervalo", type=float, default=0.35)
    ap.add_argument("--nome", default="Giochi Injetor")
    ap.add_argument("--espera", type=float, default=1.5,
                    help="segundos entre criar o device e o primeiro botão")
    ap.add_argument("-h", "--help", action="store_true")
    args = ap.parse_args()

    if args.help or (not args.listar and not args.apertar and not args.sequencia
                     and not args.segurar and not args.combo):
        print(__doc__)
        return 0
    if args.listar:
        listar()
        return 0

    controle = Controle(args.nome)
    try:
        time.sleep(args.espera)
        if args.combo:
            nomes = [n.strip() for n in args.combo.split(",") if n.strip()]
            if len(nomes) < 2:
                falhar("--combo precisa de dois ou mais botões: 'SELECT,L1'")
            controle.combo(nomes, args.segundos)
            print("combo %s (%ss)" % ("+".join(n.upper() for n in nomes), args.segundos))
        elif args.segurar:
            code = codigo(args.segurar)
            controle._evento(EV_KEY, code, 1)
            controle._sincronizar()
            time.sleep(args.segundos)
            controle._evento(EV_KEY, code, 0)
            controle._sincronizar()
        else:
            nomes = ([args.apertar] * args.vezes if args.apertar
                     else [n for n in args.sequencia.split(",") if n.strip()])
            for i, nome in enumerate(nomes):
                controle.apertar(nome)
                print("apertado %s (%d/%d)" % (nome.strip().upper(), i + 1,
                                               len(nomes)))
                if i + 1 < len(nomes):
                    time.sleep(args.intervalo)
    finally:
        controle.fechar()
    return 0


if __name__ == "__main__":
    sys.exit(main())
