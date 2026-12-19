#!/usr/bin/env python3
"""entrada-usb-probe — o eixo de um controle USB PADRÃO passa pelo daemon?

## A pergunta que ele responde

O `buttons.map` carrega a faixa do hardware onboard (o `adc-joystick` da X55
entrega `15..1023`). Um controle USB plugado na porta host entrega
`-32768..32767`. Se o daemon aplicasse a faixa do mapa a **todo** device, o
centro do USB (`0`) cairia no limite de baixo (`15`) e viraria `-32767`: o
stick parado em "cima" — medido em 19/12/2026 ao revisar a inversão do Y.

A correção foi o `giochi-gamepad` ler a faixa de cada eixo com `EVIOCGABS` no
device que gerou o evento, com o mapa como reserva. Este script exercita isso
com um uinput de faixa padrão (`-32768..32767`) e compara com o virtual.

## O que ele verifica

1. o daemon sobe, lê o device sintético e cria o `Giochi Gamepad`;
2. o **centro** (`0`) chega ao virtual como `0` — e não `-32767`;
3. as duas pontas (`-32768` / `32767`) chegam como `-32767` / `32767`;
4. depois do poll de hotplug (2 s), o daemon **não** abriu fd duplicado do
   mesmo device (medido em 19/12/2026: 14 cópias de `event1/event3` em 30 min,
   porque o dedupe comparava o número do fd, e `open()` devolve um número novo).

## Prerequisitos e degradação

Precisa de `/dev/uinput` gravável e de um `cc` (ou `--bin`). Faltando qualquer
um, imprime `SKIP` e sai **0** — "não deu para medir" não é "está errado"
(§12.34). Violação do contrato sai **1**.

```bash
python3 scripts/entrada-usb-probe.py
python3 scripts/entrada-usb-probe.py --mapa 'device/powkiddy x55/buttons.map'
python3 scripts/entrada-usb-probe.py --bin /usr/bin/giochi-gamepad   # no aparelho
```

`GIOCHI_UINPUT` troca o caminho de `/dev/uinput` (usado pelo teste para
exercitar o caminho de SKIP).
"""

import argparse
import ctypes
import fcntl
import os
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import time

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
EIXO_MIN, EIXO_MAX = -32767, 32767

# O layout canônico do projeto (device/common/giochi-gamepad): o daemon só
# abre o device se ele tiver códigos do contrato.
BTNS = [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139,
        0x13A, 0x13B, 0x13C, 0x13D, 0x13E,
        0x220, 0x221, 0x222, 0x223]

# `struct input_event` em aarch64/x86_64: timeval (2 x 8) + u16 + u16 + s32.
EVENTO = struct.Struct("<qqHHi")
NOME_FISICO = "entrada-usb-probe-fake"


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


def skippar(motivo):
    print(f"SKIP entrada-usb-probe: {motivo}")
    return 0


def criar_uinput(caminho, faixa):
    fd = os.open(caminho, os.O_WRONLY | os.O_NONBLOCK)
    fcntl.ioctl(fd, UI_SET_EVBIT, EV_KEY)
    fcntl.ioctl(fd, UI_SET_EVBIT, EV_ABS)
    fcntl.ioctl(fd, UI_SET_EVBIT, EV_SYN)
    for c in BTNS:
        fcntl.ioctl(fd, UI_SET_KEYBIT, c)
    for c in (ABS_X, ABS_Y, ABS_RX, ABS_RY):
        fcntl.ioctl(fd, UI_SET_ABSBIT, c)
        fcntl.ioctl(fd, UI_ABS_SETUP,
                    bytes(AbsSetup(c, AbsInfo(0, faixa[0], faixa[1], 0, 32, 0))))
    setup = UinputSetup(InputId(0x03, 0x1234, 0x5678, 1), NOME_FISICO.encode(), 0)
    fcntl.ioctl(fd, UI_DEV_SETUP, bytes(setup))
    fcntl.ioctl(fd, UI_DEV_CREATE)
    return fd


def emitir(fd, tipo, codigo, valor):
    os.write(fd, EVENTO.pack(0, 0, tipo, codigo, valor))


def achar_evento(nome, segundos=4.0):
    fim = time.time() + segundos
    while time.time() < fim:
        for i in range(32):
            try:
                with open("/sys/class/input/event%d/device/name" % i) as f:
                    if f.read().strip() == nome:
                        return "/dev/input/event%d" % i
            except OSError:
                pass
        time.sleep(0.1)
    return None


def drenar(fd):
    try:
        while True:
            os.read(fd, 4096)
    except BlockingIOError:
        pass


def ler_primeiro_abs(fd, codigo, segundos):
    """Primeiro EV_ABS do `codigo` na fila do virtual (o adc-joystick real
    também escreve no virtual; o nosso evento chega logo depois do emitir)."""
    fim = time.time() + segundos
    while time.time() < fim:
        r, _, _ = select.select([fd], [], [], max(0.0, fim - time.time()))
        if not r:
            continue
        try:
            dados = os.read(fd, 4096)
        except BlockingIOError:
            continue
        for off in range(0, len(dados) - 23, 24):
            _, _, t, c, v = struct.unpack_from("<qqHHi", dados, off)
            if t == EV_ABS and c == codigo:
                return v
    return None


def main():
    ap = argparse.ArgumentParser(description="o eixo de um controle USB padrão passa pelo daemon")
    ap.add_argument("--mapa", default="device/powkiddy x55/buttons.map")
    ap.add_argument("--bin", default="", help="binário do giochi-gamepad (senão compila)")
    ap.add_argument("--espera", type=float, default=0.6, help="segundos por leitura")
    args = ap.parse_args()

    uinput = os.environ.get("GIOCHI_UINPUT", "/dev/uinput")
    if not os.path.exists(uinput):
        return skippar(f"{uinput} não existe (CONFIG_INPUT_UINPUT no host)")
    if not os.access(uinput, os.W_OK):
        return skippar(f"{uinput} não é gravável por {os.environ.get('USER', 'este usuário')}")

    raiz = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    mapa = args.mapa if os.path.isabs(args.mapa) else os.path.join(raiz, args.mapa)
    if not os.path.exists(mapa):
        print(f"ERRO mapa não encontrado: {mapa}", file=sys.stderr)
        return 2

    tmp = tempfile.mkdtemp(prefix="entrada-usb-probe-")
    binario = args.bin
    if not binario:
        fonte = os.path.join(raiz, "device/common/giochi-gamepad/giochi-gamepad.c")
        binario = os.path.join(tmp, "giochi-gamepad")
        cc = shutil.which("cc") or shutil.which("gcc")
        if not cc:
            return skippar("sem cc/gcc para compilar o daemon")
        compila = subprocess.run([cc, "-O1", "-Wall", "-Wextra", "-o", binario, fonte],
                                 capture_output=True, text=True)
        if compila.returncode != 0:
            print(compila.stderr, file=sys.stderr)
            return skippar("o daemon não compilou no host")

    print(f"mapa: {os.path.relpath(mapa, raiz)} (faixa do mapa não vale para o USB)")

    problemas = []
    ufd = None
    daemon = None
    try:
        try:
            ufd = criar_uinput(uinput, (-32768, 32767))
        except OSError as erro:
            return skippar(f"não consegui criar o device sintético: {erro}")
        time.sleep(0.4)
        fisico = achar_evento(NOME_FISICO)
        if not fisico:
            return skippar("o device sintético não apareceu em /sys/class/input")
        print(f"físico sintético: {fisico} (eixos -32768..32767, faixa de USB padrão)")

        log = os.path.join(tmp, "daemon.log")
        daemon = subprocess.Popen([binario, "--mapa", mapa],
                                  stdout=open(log, "w"), stderr=subprocess.STDOUT)
        virtual = achar_evento("Giochi Gamepad", segundos=6.0)
        if not virtual:
            print("FALHA — o daemon não criou o `Giochi Gamepad` (veja o log)")
            return 1
        print(f"virtual: {virtual}")
        vfd = os.open(virtual, os.O_RDONLY | os.O_NONBLOCK)
        try:
            # dá tempo do poll de hotplug (2 s) rodar: é onde o daemon
            # comparava número de fd e abria cópias do mesmo device
            time.sleep(2.6)

            # O primeiro valor não pode ser 0: o kernel filtra EV_ABS igual ao
            # atual, e o virtual nasce com 0.
            for bruto, esperado, nome in ((-32768, -32767, "fundo (cima)"),
                                          (0, 0, "centro"),
                                          (32767, 32767, "topo (baixo)"),
                                          (0, 0, "centro de volta")):
                drenar(vfd)
                emitir(ufd, EV_ABS, ABS_Y, bruto)
                emitir(ufd, EV_SYN, SYN_REPORT, 0)
                obtido = ler_primeiro_abs(vfd, ABS_Y, args.espera)
                ok = obtido is not None and abs(obtido - esperado) <= 1
                print("  ABS_Y=%-6d (%s): virtual %s (esperado %d) %s" %
                      (bruto, nome, obtido, esperado, "OK" if ok else "FALHA"))
                if not ok:
                    if obtido == -32767 and esperado == 0:
                        problemas.append(
                            "ABS_Y=0 (centro) deu -32767 — o daemon aplicou a faixa do "
                            "mapa ao USB; é o eixo em 'cima' com o stick parado")
                    else:
                        problemas.append("ABS_Y=%d deu %s, esperado %d" % (bruto, obtido, esperado))

            fds = []
            for nome_fd in os.listdir("/proc/%d/fd" % daemon.pid):
                try:
                    alvo = os.readlink("/proc/%d/fd/%s" % (daemon.pid, nome_fd))
                except OSError:
                    continue
                if alvo.startswith("/dev/input/event"):
                    fds.append(alvo)
            print("fds de input do daemon: %s" % sorted(fds))
            if len(fds) != len(set(fds)):
                problemas.append("fd duplicado do mesmo device: %s" % sorted(fds))
        finally:
            os.close(vfd)
    finally:
        if daemon is not None:
            daemon.terminate()
            try:
                daemon.wait(timeout=3)
            except subprocess.TimeoutExpired:
                daemon.kill()
        if ufd is not None:
            try:
                fcntl.ioctl(ufd, UI_DEV_DESTROY)
            except OSError:
                pass
            os.close(ufd)
        shutil.rmtree(tmp, ignore_errors=True)
        time.sleep(0.2)

    if problemas:
        print("\nFALHA — o eixo do USB não sai na faixa certa:")
        for p in problemas:
            print(f"  - {p}")
        return 1
    print("\nPASS o eixo de um controle USB padrão sai na faixa certa (centro = 0), "
          "e o hotplug não duplica fd")
    return 0


if __name__ == "__main__":
    sys.exit(main())
