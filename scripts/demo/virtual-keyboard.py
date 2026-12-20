#!/usr/bin/env python3
"""A virtual keyboard for a headless Wayland compositor, driven over stdin by scripts/demo/record.ts.

wtype hands the compositor a keymap with made-up keycodes, so pages see KeyboardEvent.code values that do not match
the key (Ctrl+Alt+P arrives as some other code). This one uploads a keymap whose keycodes are the real evdev ones,
so Firefox reports code "KeyP" like it does for a physical keyboard. Standard library only.

stdin, one command per line (answered with "ok" when the keys have been sent):
  chord ctrl+alt+p     press the keys in order, release in reverse
  key End              tap one key
  text io              type lowercase letters
"""
import os
import socket
import struct
import sys
import time

# evdev keycodes; xkb keycodes are these plus 8.
EVDEV = {
    'ctrl': 29, 'alt': 56, 'End': 107, 'Return': 28, 'space': 57,
    **{letter: code for letter, code in zip('qwertyuiop', range(16, 26))},
    **{letter: code for letter, code in zip('asdfghjkl', range(30, 39))},
    **{letter: code for letter, code in zip('zxcvbnm', range(44, 51))},
}
KEYSYMS = {'ctrl': 'Control_L', 'alt': 'Alt_L', 'End': 'End', 'Return': 'Return', 'space': 'space'}
MODIFIER_BITS = {'ctrl': 4, 'alt': 8}     # xkb real modifiers: Control, Mod1


def keymap() -> bytes:
    keycodes = ''.join(f'<K{code + 8}> = {code + 8}; ' for code in EVDEV.values())
    symbols = ''.join(f'key <K{code + 8}> {{ [ {KEYSYMS.get(name, name)} ] }}; ' for name, code in EVDEV.items())
    return (
        'xkb_keymap { '
        f'xkb_keycodes "demo" {{ minimum = 8; maximum = 255; {keycodes} }}; '
        'xkb_types "demo" { include "complete" }; '
        'xkb_compat "demo" { include "complete" }; '
        f'xkb_symbols "demo" {{ {symbols} modifier_map Control {{ <K{EVDEV["ctrl"] + 8}> }}; modifier_map Mod1 {{ <K{EVDEV["alt"] + 8}> }}; }}; '
        '};\0'
    ).encode()


def word(value: int) -> bytes:
    return struct.pack('<I', value)


def string(value: str) -> bytes:
    raw = value.encode() + b'\0'
    return word(len(raw)) + raw + b'\0' * ((4 - len(raw) % 4) % 4)


def message(obj: int, opcode: int, *args: bytes) -> bytes:
    body = b''.join(args)
    return word(obj) + word(((8 + len(body)) << 16) | opcode) + body


class Wire:
    def __init__(self, path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(path)
        self.pending = b''
        self.next_id = 3

    def send(self, data: bytes, fds: list[int] | None = None) -> None:
        if fds:
            socket.send_fds(self.sock, [data], fds)
        else:
            self.sock.sendall(data)

    def events(self):
        """Yields (object, opcode, body) until the socket would block."""
        while True:
            self.pending += self.sock.recv(65536)
            while len(self.pending) >= 8:
                obj, header = struct.unpack('<II', self.pending[:8])
                size = header >> 16
                if len(self.pending) < size:
                    break
                body, self.pending = self.pending[8:size], self.pending[size:]
                if obj == 1 and header & 0xFFFF == 0:
                    raise RuntimeError('Wayland error: ' + body[12:].decode(errors='replace'))
                yield obj, header & 0xFFFF, body

    def roundtrip(self, globals_: dict | None = None) -> None:
        callback = self.next_id
        self.next_id += 1                                  # ids are not reused: the server's delete_id may not have arrived
        self.send(message(1, 0, word(callback)))
        for obj, opcode, body in self.events():
            if globals_ is not None and obj == 2 and opcode == 0:
                name, length = struct.unpack('<II', body[:8])
                interface = body[8:8 + length - 1].decode()
                version = struct.unpack('<I', body[8 + length + (4 - length % 4) % 4:][:4])[0]
                globals_[interface] = (name, version)
            if obj == callback and opcode == 0:
                return


def main() -> None:
    runtime, display = os.environ['XDG_RUNTIME_DIR'], os.environ['WAYLAND_DISPLAY']
    wire = Wire(display if display.startswith('/') else os.path.join(runtime, display))
    wire.send(message(1, 1, word(2)))                      # wl_display.get_registry -> 2
    advertised: dict = {}
    wire.roundtrip(advertised)
    wire.next_id = 7                                       # 4, 5, 6 are bound below; the server only accepts ids in sequence
    manager_name, seat_name = 'zwp_virtual_keyboard_manager_v1', 'wl_seat'
    for needed in (manager_name, seat_name):
        if needed not in advertised:
            sys.exit(f'compositor does not offer {needed}')
    wire.send(
        message(2, 0, word(advertised[seat_name][0]), string(seat_name), word(1), word(4))
        + message(2, 0, word(advertised[manager_name][0]), string(manager_name), word(1), word(5))
        + message(5, 0, word(4), word(6))                  # create_virtual_keyboard(seat 4) -> 6
    )
    text = keymap()
    fd = os.memfd_create('keymap')
    os.write(fd, text)
    wire.send(message(6, 0, word(1), word(len(text))), [fd])   # keymap(xkb_v1, fd, size): the fd travels as ancillary data, not in the body
    os.close(fd)
    wire.roundtrip()

    start = time.monotonic()
    clock = lambda: int((time.monotonic() - start) * 1000)
    mods = 0

    def key(name: str, down: bool) -> None:
        nonlocal mods
        wire.send(message(6, 1, word(clock()), word(EVDEV[name]), word(1 if down else 0)))
        if name in MODIFIER_BITS:
            mods = mods | MODIFIER_BITS[name] if down else mods & ~MODIFIER_BITS[name]
            wire.send(message(6, 2, word(mods), word(0), word(0), word(0)))
        time.sleep(0.04)

    for line in sys.stdin:
        command, _, argument = line.strip().partition(' ')
        if command == 'chord':
            names = argument.split('+')
            for name in names:
                key(name, True)
            for name in reversed(names):
                key(name, False)
        elif command == 'key':
            key(argument, True)
            key(argument, False)
        elif command == 'text':
            for letter in argument:
                key(letter, True)
                key(letter, False)
                time.sleep(0.12)
        else:
            sys.exit(f'unknown command {line!r}')
        wire.roundtrip()                                   # the compositor has read everything before it answers
        print('ok', flush=True)


if __name__ == '__main__':
    main()
