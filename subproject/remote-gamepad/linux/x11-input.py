#!/usr/bin/env python3
"""仅向指定 X11 会话注入受限的键鼠事件，退出时释放所有按键。"""
import ctypes
import json
import signal
import sys

if len(sys.argv) != 2:
    sys.exit("缺少 X11 display")
x11 = ctypes.CDLL("libX11.so.6")
xtst = ctypes.CDLL("libXtst.so.6")
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XStringToKeysym.argtypes = [ctypes.c_char_p]
x11.XStringToKeysym.restype = ctypes.c_ulong
x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
x11.XKeysymToKeycode.restype = ctypes.c_ubyte
x11.XFlush.argtypes = [ctypes.c_void_p]
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
xtst.XTestQueryExtension.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
conn = x11.XOpenDisplay(sys.argv[1].encode("ascii"))
if not conn:
    sys.exit("无法连接 X11 display；请检查 DISPLAY 和 XAUTHORITY")
version = [ctypes.c_int() for _ in range(4)]
if not xtst.XTestQueryExtension(conn, *(ctypes.byref(value) for value in version)):
    x11.XCloseDisplay(conn)
    sys.exit("所选 X11 会话不支持 XTest")
keys, buttons = set(), set()
SPECIAL = {
    "ShiftLeft": "Shift_L", "ShiftRight": "Shift_R", "ControlLeft": "Control_L", "ControlRight": "Control_R",
    "AltLeft": "Alt_L", "AltRight": "Alt_R", "MetaLeft": "Super_L", "MetaRight": "Super_R",
    "Enter": "Return", "NumpadEnter": "KP_Enter", "Escape": "Escape", "Tab": "Tab", "Backspace": "BackSpace",
    "Space": "space", "Delete": "Delete", "Insert": "Insert", "Home": "Home", "End": "End",
    "PageUp": "Prior", "PageDown": "Next", "ArrowUp": "Up", "ArrowDown": "Down", "ArrowLeft": "Left", "ArrowRight": "Right",
    "CapsLock": "Caps_Lock", "Minus": "minus", "Equal": "equal", "BracketLeft": "bracketleft", "BracketRight": "bracketright",
    "Backslash": "backslash", "Semicolon": "semicolon", "Quote": "apostrophe", "Backquote": "grave",
    "Comma": "comma", "Period": "period", "Slash": "slash",
}


def key_code(name):
    if len(name) == 4 and name.startswith("Key") and name[3].isalpha() and name[3].isascii():
        name = name[3].lower()
    elif len(name) == 6 and name.startswith("Digit") and name[5].isdigit() and name[5].isascii():
        name = name[5]
    elif name.startswith("F") and name[1:].isdigit() and 1 <= int(name[1:]) <= 12:
        pass
    else:
        name = SPECIAL.get(name, "")
    return x11.XKeysymToKeycode(conn, x11.XStringToKeysym(name.encode("ascii"))) if name else 0


def release_all():
    for key in tuple(keys):
        xtst.XTestFakeKeyEvent(conn, key, 0, 0)
    for button in tuple(buttons):
        xtst.XTestFakeButtonEvent(conn, button, 0, 0)
    keys.clear()
    buttons.clear()
    x11.XFlush(conn)


signal.signal(signal.SIGTERM, lambda _signum, _frame: sys.exit(0))
print(json.dumps({"ready": True}), flush=True)
try:
    for line in sys.stdin:
        try:
            event = json.loads(line)
            kind = event.get("type")
            if kind == "release":
                release_all()
            elif kind == "move" and all(isinstance(event.get(k), int) and 0 <= event[k] <= 65535 for k in ("x", "y")):
                xtst.XTestFakeMotionEvent(conn, -1, event["x"], event["y"], 0)
            elif kind == "key" and isinstance(event.get("code"), str) and type(event.get("down")) is bool:
                code = key_code(event["code"])
                if code and event["down"] and code not in keys:
                    xtst.XTestFakeKeyEvent(conn, code, 1, 0)
                    keys.add(code)
                elif code and not event["down"] and code in keys:
                    xtst.XTestFakeKeyEvent(conn, code, 0, 0)
                    keys.discard(code)
            elif kind == "button" and event.get("button") in (1, 2, 3) and type(event.get("down")) is bool:
                button = event["button"]
                if event["down"] and button not in buttons:
                    xtst.XTestFakeButtonEvent(conn, button, 1, 0)
                    buttons.add(button)
                elif not event["down"] and button in buttons:
                    xtst.XTestFakeButtonEvent(conn, button, 0, 0)
                    buttons.discard(button)
            elif kind == "wheel" and event.get("button") in (4, 5, 6, 7):
                xtst.XTestFakeButtonEvent(conn, event["button"], 1, 0)
                xtst.XTestFakeButtonEvent(conn, event["button"], 0, 0)
            x11.XFlush(conn)
        except (ValueError, TypeError, AttributeError):
            continue
finally:
    release_all()
    x11.XCloseDisplay(conn)
