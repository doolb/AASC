#!/usr/bin/env python3
"""在临时隔离 Xvnc 中验证 XTest 键鼠注入与退出释放，不操作用户桌面。"""
import ctypes
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

number = next((n for n in range(90, 190) if not Path(f"/tmp/.X11-unix/X{n}").exists()), None)
if number is None:
    sys.exit("无空闲测试 display")
display = f":{number}"
private_dir = tempfile.TemporaryDirectory(prefix="aasc-test-vnc-")
server = subprocess.Popen(["Xvnc", display, "-rfbport", "-1", "-rfbunixpath", str(Path(private_dir.name) / "vnc.sock"), "-localhost", "-ac", "-nolisten", "tcp", "-geometry", "320x240", "-noreset"], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
input_process = None
conn = None
try:
    for _ in range(100):
        if Path(f"/tmp/.X11-unix/X{number}").exists():
            break
        if server.poll() is not None:
            raise RuntimeError(f"测试 Xvnc 无法启动：{server.stderr.read().decode(errors='replace')}")
        time.sleep(0.05)
    else:
        raise RuntimeError("测试 display 启动超时")
    lib = ctypes.CDLL("libX11.so.6")
    lib.XOpenDisplay.argtypes = [ctypes.c_char_p]
    lib.XOpenDisplay.restype = ctypes.c_void_p
    lib.XStringToKeysym.argtypes = [ctypes.c_char_p]
    lib.XStringToKeysym.restype = ctypes.c_ulong
    lib.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    lib.XKeysymToKeycode.restype = ctypes.c_ubyte
    lib.XQueryKeymap.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    lib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    lib.XDefaultRootWindow.restype = ctypes.c_ulong
    lib.XQueryPointer.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_uint)]
    lib.XCloseDisplay.argtypes = [ctypes.c_void_p]
    for _ in range(100):
        conn = lib.XOpenDisplay(display.encode())
        if conn:
            break
        time.sleep(0.05)
    if not conn:
        raise RuntimeError("无法连接测试 display")
    code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(b"a"))
    def is_down():
        bits = (ctypes.c_ubyte * 32)()
        lib.XQueryKeymap(conn, bits)
        return bool(bits[code >> 3] & (1 << (code & 7)))
    def pointer():
        root, child = ctypes.c_ulong(), ctypes.c_ulong()
        x, y, win_x, win_y, mask = ctypes.c_int(), ctypes.c_int(), ctypes.c_int(), ctypes.c_int(), ctypes.c_uint()
        lib.XQueryPointer(conn, lib.XDefaultRootWindow(conn), ctypes.byref(root), ctypes.byref(child), ctypes.byref(x), ctypes.byref(y), ctypes.byref(win_x), ctypes.byref(win_y), ctypes.byref(mask))
        return x.value, y.value, bool(mask.value & 256)
    input_process = subprocess.Popen([sys.executable, str(Path(__file__).resolve().parents[1] / 'x11-input.py'), display], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if json.loads(input_process.stdout.readline()).get('ready') is not True:
        raise RuntimeError("XTest 未就绪")
    input_process.stdin.write(json.dumps({"type":"key", "code":"KeyA", "down":True}) + "\n")
    input_process.stdin.write(json.dumps({"type":"move", "x":73, "y":84}) + "\n")
    input_process.stdin.write(json.dumps({"type":"button", "button":1, "down":True}) + "\n")
    input_process.stdin.flush()
    for _ in range(100):
        if is_down() and pointer() == (73, 84, True):
            break
        time.sleep(0.02)
    else:
        raise RuntimeError("键盘或鼠标事件未注入")
    input_process.stdin.close()
    input_process.wait(timeout=5)
    if input_process.returncode != 0:
        raise RuntimeError(f"输入进程退出失败：{input_process.stderr.read()}")
    if is_down() or pointer()[2]:
        raise RuntimeError("连接断开后键盘或鼠标按键未释放")
    print("PASS 隔离 X11：键鼠事件与断线释放")
finally:
    if input_process and input_process.poll() is None:
        input_process.terminate()
        input_process.wait(timeout=5)
    if conn:
        lib.XCloseDisplay(conn)
    server.terminate()
    server.wait(timeout=5)
    private_dir.cleanup()
