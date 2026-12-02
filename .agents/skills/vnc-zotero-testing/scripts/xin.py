"""Minimal XTest input driver via ctypes (no third-party packages).

usage: DISPLAY=:N python3 xin.py CMD [CMD ...]

commands:
  move:X,Y            move pointer
  click:X,Y           left-click at X,Y
  rclick:X,Y          right-click at X,Y
  mclick:X,Y          middle-click at X,Y
  dclick:X,Y          double left-click at X,Y
  scroll:X,Y,N        scroll at X,Y (N > 0 up, N < 0 down)
  drag:X1,Y1,X2,Y2    drag with left button from X1,Y1 to X2,Y2
  type:TEXT           type ASCII text (\\n, \\t, \\\\ supported)
  key:NAME            press a keysym or combo (Return, Escape, Ctrl+q, Alt+F4)
  focus:WIN_ID        raise and focus window ID (decimal or 0x... hex)
  sleep:SEC           pause for SEC seconds
"""
from __future__ import annotations

import ctypes
import sys
import time

REVERT_TO_PARENT = 2
SHIFTED = {
    '@': 'at',
    '!': 'exclam',
    '#': 'numbersign',
    '$': 'dollar',
    '%': 'percent',
    '^': 'asciicircum',
    '&': 'ampersand',
    '*': 'asterisk',
    '(': 'parenleft',
    ')': 'parenright',
    '_': 'underscore',
    '+': 'plus',
    '?': 'question',
    ':': 'colon',
    '"': 'quotedbl',
    '<': 'less',
    '>': 'greater',
    '{': 'braceleft',
    '}': 'braceright',
    '|': 'bar',
    '~': 'asciitilde',
}
PLAIN = {
    ' ': 'space',
    '-': 'minus',
    '.': 'period',
    ',': 'comma',
    '/': 'slash',
    '=': 'equal',
    ';': 'semicolon',
    "'": 'apostrophe',
    '[': 'bracketleft',
    ']': 'bracketright',
    '\\': 'backslash',
    '`': 'grave',
    '\n': 'Return',
    '\t': 'Tab',
}
MODIFIER_ALIASES = {
    'ctrl': 'Control_L',
    'control': 'Control_L',
    'alt': 'Alt_L',
    'shift': 'Shift_L',
    'super': 'Super_L',
    'meta': 'Super_L',
    'win': 'Super_L',
}
ESCAPE_MAP = {'n': '\n', 't': '\t', '\\': '\\'}


def decode_escapes(text: str) -> str:
    """Decode \\n, \\t, and \\\\ in a single pass."""
    out: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        if text[i] == '\\' and i + 1 < n and text[i + 1] in ESCAPE_MAP:
            out.append(ESCAPE_MAP[text[i + 1]])
            i += 2
        else:
            out.append(text[i])
            i += 1
    return ''.join(out)


def char_to_keysym(ch: str) -> tuple[str, bool]:
    """Map an ASCII character to (keysym_name, needs_shift)."""
    if ch in SHIFTED:
        return SHIFTED[ch], True
    if ch in PLAIN:
        return PLAIN[ch], False
    if ch.isupper():
        return ch, True
    if ch.isascii() and (ch.isalnum() or ch in SHIFTED or ch in PLAIN):
        return ch, False
    raise SystemExit(f'xin: unsupported character {ch!r}')


def parse_key_combo(spec: str) -> tuple[list[str], str]:
    """Parse 'Ctrl+Shift+a' or 'Escape' into (modifier_keysyms, target_keysym)."""
    if not spec:
        raise SystemExit('xin: empty key specification')
    if '+' not in spec or spec == '+':
        return [], spec
    parts = spec.split('+')
    if any(not p for p in parts):
        raise SystemExit(f'xin: invalid key combo {spec!r}')
    mods = [MODIFIER_ALIASES.get(p.lower(), p) for p in parts[:-1]]
    target = MODIFIER_ALIASES.get(parts[-1].lower(), parts[-1])
    return mods, target


def load_x11_libs() -> tuple[ctypes.CDLL, ctypes.CDLL]:
    """Load libX11 and libXtst with explicit ctypes signatures."""
    x11 = ctypes.CDLL('libX11.so.6')
    xt = ctypes.CDLL('libXtst.so.6')
    c_int_p = ctypes.POINTER(ctypes.c_int)

    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XCloseDisplay.restype = ctypes.c_int
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    x11.XStringToKeysym.restype = ctypes.c_ulong
    x11.XStringToKeysym.argtypes = [ctypes.c_char_p]
    x11.XKeysymToKeycode.restype = ctypes.c_ubyte
    x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x11.XFlush.restype = ctypes.c_int
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XSync.restype = ctypes.c_int
    x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XRaiseWindow.restype = ctypes.c_int
    x11.XRaiseWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x11.XSetInputFocus.restype = ctypes.c_int
    x11.XSetInputFocus.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]

    xt.XTestQueryExtension.restype = ctypes.c_int
    xt.XTestQueryExtension.argtypes = [ctypes.c_void_p, c_int_p, c_int_p, c_int_p, c_int_p]
    xt.XTestFakeMotionEvent.restype = ctypes.c_int
    xt.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
    xt.XTestFakeButtonEvent.restype = ctypes.c_int
    xt.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
    xt.XTestFakeKeyEvent.restype = ctypes.c_int
    xt.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]

    return x11, xt


class XInputDriver:
    """Context-managed X11/XTest input driver that cleans up modifiers on exit."""

    def __init__(self, x11: ctypes.CDLL, xt: ctypes.CDLL, display_name: bytes | None = None):
        self.x11 = x11
        self.xt = xt
        self.display = x11.XOpenDisplay(display_name)
        if not self.display:
            raise SystemExit('xin: cannot open X display (is DISPLAY set?)')

        ev, err, maj, min_ver = ctypes.c_int(), ctypes.c_int(), ctypes.c_int(), ctypes.c_int()
        if not xt.XTestQueryExtension(
            self.display, ctypes.byref(ev), ctypes.byref(err), ctypes.byref(maj), ctypes.byref(min_ver)
        ):
            self.x11.XCloseDisplay(self.display)
            self.display = None
            raise SystemExit('xin: XTest extension is not available on this X display')

        self._held_modifiers: list[int] = []

    def __enter__(self) -> XInputDriver:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        if not self.display:
            return
        try:
            while self._held_modifiers:
                code = self._held_modifiers.pop()
                self.xt.XTestFakeKeyEvent(self.display, code, 0, 0)
            self.x11.XSync(self.display, 0)
        finally:
            self.x11.XCloseDisplay(self.display)
            self.display = None

    def _sync(self) -> None:
        self.x11.XSync(self.display, 0)

    def _keycode(self, keysym_name: str) -> int:
        sym = self.x11.XStringToKeysym(keysym_name.encode('utf-8'))
        if not sym:
            raise SystemExit(f'xin: unknown keysym {keysym_name!r}')
        code = self.x11.XKeysymToKeycode(self.display, sym)
        if not code:
            raise SystemExit(f'xin: no keycode for keysym {keysym_name!r} in current keymap')
        return int(code)

    def _key_event(self, code: int, down: int) -> None:
        self.xt.XTestFakeKeyEvent(self.display, code, down, 0)
        self._sync()
        time.sleep(0.03)

    def move(self, x: int, y: int) -> None:
        self.xt.XTestFakeMotionEvent(self.display, -1, x, y, 0)
        self._sync()
        time.sleep(0.1)

    def click(self, x: int, y: int, button: int = 1) -> None:
        self.move(x, y)
        # Small nudge so the target sees a hover before the press.
        self.xt.XTestFakeMotionEvent(self.display, -1, x + 1, y, 0)
        self._sync()
        time.sleep(0.05)
        self.xt.XTestFakeMotionEvent(self.display, -1, x, y, 0)
        self._sync()
        time.sleep(0.1)
        self.xt.XTestFakeButtonEvent(self.display, button, 1, 0)
        self._sync()
        time.sleep(0.08)
        self.xt.XTestFakeButtonEvent(self.display, button, 0, 0)
        self._sync()
        time.sleep(0.2)

    def dclick(self, x: int, y: int) -> None:
        self.click(x, y, 1)
        time.sleep(0.05)
        self.xt.XTestFakeButtonEvent(self.display, 1, 1, 0)
        self._sync()
        time.sleep(0.06)
        self.xt.XTestFakeButtonEvent(self.display, 1, 0, 0)
        self._sync()
        time.sleep(0.2)

    def scroll(self, x: int, y: int, steps: int) -> None:
        self.move(x, y)
        button = 4 if steps > 0 else 5
        for _ in range(abs(steps)):
            self.xt.XTestFakeButtonEvent(self.display, button, 1, 0)
            self._sync()
            time.sleep(0.03)
            self.xt.XTestFakeButtonEvent(self.display, button, 0, 0)
            self._sync()
            time.sleep(0.05)

    def drag(self, x1: int, y1: int, x2: int, y2: int, steps: int = 10) -> None:
        self.move(x1, y1)
        self.xt.XTestFakeButtonEvent(self.display, 1, 1, 0)
        self._sync()
        time.sleep(0.05)
        for i in range(1, steps + 1):
            nx = round(x1 + (x2 - x1) * i / steps)
            ny = round(y1 + (y2 - y1) * i / steps)
            self.xt.XTestFakeMotionEvent(self.display, -1, nx, ny, 0)
            self._sync()
            time.sleep(0.02)
        self.xt.XTestFakeButtonEvent(self.display, 1, 0, 0)
        self._sync()
        time.sleep(0.2)

    def press(self, keysym_name: str, modifiers: list[str] | None = None) -> None:
        mod_codes = [self._keycode(m) for m in (modifiers or [])]
        code = self._keycode(keysym_name)
        for mc in mod_codes:
            self._held_modifiers.append(mc)
            self._key_event(mc, 1)
        self._key_event(code, 1)
        self._key_event(code, 0)
        for mc in reversed(mod_codes):
            self._key_event(mc, 0)
            if self._held_modifiers and self._held_modifiers[-1] == mc:
                self._held_modifiers.pop()
            elif mc in self._held_modifiers:
                self._held_modifiers.remove(mc)
        time.sleep(0.03)

    def type_text(self, text: str) -> None:
        for ch in decode_escapes(text):
            keysym, shift = char_to_keysym(ch)
            self.press(keysym, ['Shift_L'] if shift else None)

    def focus(self, win_id: int) -> None:
        self.x11.XRaiseWindow(self.display, win_id)
        self.x11.XSetInputFocus(self.display, win_id, REVERT_TO_PARENT, 0)
        self._sync()
        time.sleep(0.1)


def _parse_ints(arg: str, count: int, cmd: str) -> list[int]:
    parts = arg.split(',')
    if len(parts) != count:
        raise SystemExit(f'xin: {cmd} expects {count} comma-separated integers (got {arg!r})')
    try:
        return [int(p.strip()) for p in parts]
    except ValueError as exc:
        raise SystemExit(f'xin: {cmd} invalid integer in {arg!r}: {exc}') from exc


def run_commands(driver: XInputDriver, cmds: list[str]) -> None:
    """Execute a sequence of xin command tokens against a driver."""
    for cmd in cmds:
        op, sep, arg = cmd.partition(':')
        if not sep:
            raise SystemExit(f'xin: expected OP:ARG, got {cmd!r}')
        if op == 'move':
            x, y = _parse_ints(arg, 2, cmd)
            driver.move(x, y)
        elif op == 'click':
            x, y = _parse_ints(arg, 2, cmd)
            driver.click(x, y, 1)
        elif op == 'rclick':
            x, y = _parse_ints(arg, 2, cmd)
            driver.click(x, y, 3)
        elif op == 'mclick':
            x, y = _parse_ints(arg, 2, cmd)
            driver.click(x, y, 2)
        elif op == 'dclick':
            x, y = _parse_ints(arg, 2, cmd)
            driver.dclick(x, y)
        elif op == 'scroll':
            x, y, n = _parse_ints(arg, 3, cmd)
            driver.scroll(x, y, n)
        elif op == 'drag':
            x1, y1, x2, y2 = _parse_ints(arg, 4, cmd)
            driver.drag(x1, y1, x2, y2)
        elif op == 'type':
            driver.type_text(arg)
        elif op == 'key':
            mods, target = parse_key_combo(arg)
            driver.press(target, mods)
        elif op == 'focus':
            try:
                win_id = int(arg, 0)
            except ValueError as exc:
                raise SystemExit(f'xin: invalid window id {arg!r}: {exc}') from exc
            driver.focus(win_id)
        elif op == 'sleep':
            try:
                sec = float(arg)
            except ValueError as exc:
                raise SystemExit(f'xin: invalid sleep duration {arg!r}: {exc}') from exc
            if sec < 0:
                raise SystemExit(f'xin: sleep duration must be >= 0 (got {sec})')
            time.sleep(sec)
        else:
            raise SystemExit(f'xin: unknown command {cmd!r}')


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if not args or any(a in ('-h', '--help') for a in args):
        print(__doc__.strip())
        return 0 if args else 2

    x11, xt = load_x11_libs()
    with XInputDriver(x11, xt) as driver:
        run_commands(driver, args)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
