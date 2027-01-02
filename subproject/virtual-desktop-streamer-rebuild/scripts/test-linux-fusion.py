#!/usr/bin/env python3
"""只在 test-unified-isolated.sh 创建的私有 Xvnc 中运行。需要 Tk 和 websocket-client。"""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import struct
import subprocess
import sys
import tempfile
import time
import tkinter as tk
import uuid

import websocket


def check(value, description):
    if not value:
        raise RuntimeError(description)
    print("通过", description, flush=True)


def until(condition, reason, seconds=12):
    end = time.monotonic() + seconds
    while not condition():
        if time.monotonic() >= end:
            raise TimeoutError(reason)
        time.sleep(.05)


@contextlib.contextmanager
def process(command, **kwargs):
    # 只回收测试亲自拉起的子进程，异常时也不触碰用户已有的宿主和窗口管理器。
    with subprocess.Popen(command, **kwargs) as child:
        try:
            yield child
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(8)
                except subprocess.TimeoutExpired:
                    child.kill()


def fixtures(folder):
    root = tk.Tk()
    root.withdraw()
    windows = {}
    for index, (name, color) in enumerate([("Blue", "#1e6dc7"), ("Green", "#198d55")]):
        window = tk.Toplevel(root, class_="FusionFixture")
        window.title("VD-" + name)
        window.geometry(f"320x240+{30 + index * 360}+60")
        window.configure(background=color)
        window.icon = tk.PhotoImage(width=32, height=32)
        window.icon.put(color, to=(0, 0, 32, 32))
        window.iconphoto(False, window.icon)
        windows[name] = window

    def actions():
        # 不由 socket 消息执行外部命令，测试窗口只接受本目录的两个固定动作。
        for name, operation in [("minimize", windows["Blue"].iconify), ("close", windows["Blue"].destroy)]:
            marker = folder / name
            if marker.exists():
                marker.unlink()
                operation()
        root.after(40, actions)

    actions()
    root.mainloop()


def prop(*args):
    result = subprocess.run(["xprop", *args], text=True, capture_output=True, timeout=5)
    return result.stdout.strip() if result.returncode == 0 else ""


def send(ws, message_type, **args):
    ws.send(json.dumps(dict(type=message_type, **args)))


@contextlib.contextmanager
def authenticated(url, credential):
    with contextlib.closing(websocket.create_connection(
            url, suppress_origin=True, timeout=8, http_no_proxy=["127.0.0.1"])) as ws:
        send(ws, "session.authenticate", protocol=2, token=credential)
        frame = json.loads(ws.recv())
        yield ws, frame


def request(ws, kind, **args):
    rid = "wf-" + uuid.uuid4().hex
    send(ws, "window." + kind, id=rid, **args)
    end = time.monotonic() + 10
    while time.monotonic() < end:
        msg = ws.recv()
        if isinstance(msg, str):
            reply = json.loads(msg)
            if reply.get("id") == rid:
                return reply
    raise TimeoutError(kind)


def first_frame(ws, extensions="vdf1.clear-rfx.4"):
    stream = uuid.uuid4()
    send(ws, "office.start", id=stream.hex, kind="balanced", data=extensions)
    ready = False
    for part in range(128):
        packet = ws.recv()
        if isinstance(packet, str):
            reply = json.loads(packet)
            if reply["type"] == "office.ready" and reply.get("id") == stream.hex:
                ready = True
            continue
        if packet[:5] != b"\x05VDF1" or packet[5:21] != stream.bytes_le:
            raise ValueError("办公帧标识不符")
        sequence, width, height, number, reset, last, count = struct.unpack_from("<iHHi??H", packet, 21)
        if not ready or (sequence, width, height, reset) != (1, 800, 600, True) or not count:
            raise ValueError("首帧必须是当前 Xvnc 的整屏")
        if last:
            send(ws, "office.ack", id=stream.hex, data="1")
            send(ws, "video.stop")
            print(f"通过 实时办公首帧 800×600 ({extensions})", flush=True)
            return
    raise TimeoutError("办公首帧")


def resolution_and_single_window(ws, hello):
    check(hello.get("officeRfx") and hello.get("windowSingle") and hello.get("windowMove")
          and hello.get("displayResolution") and bool(hello.get("hostName"))
          and hello.get("x11Display") == os.environ["DISPLAY"]
          and len(hello.get("x11Displays") or []) >= 1,
          "session.ready 宣告 officeRfx / windowSingle / windowMove / displayResolution / hostName / x11Displays")

    listed = request(ws, "list")
    items = {item["title"]: item for item in listed.get("windows", [])}
    blue = items["VD-Blue"]
    check(bool(blue.get("group")) and blue.get("width", 0) > 0, "window.list 返回匿名进程分组与边界")

    act = request(ws, "activate", target=blue["id"], noMaximize=True)
    check(act.get("type") == "window.activated" and act.get("windowBounds", {}).get("width", 0) > 0,
          "单窗口 noMaximize 激活返回边界")
    time.sleep(0.12)
    resized = request(ws, "resize", target=blue["id"], width=360, height=280)
    check(resized.get("type") == "window.resized" and resized.get("windowBounds", {}).get("width", 0) >= 350,
          "X11 单窗口远程缩放生效")
    cropped = request(ws, "crop", target=blue["id"])
    check(cropped.get("type") == "window.cropped", "单窗口聚焦裁剪生效")
    request(ws, "crop", target="")

    def rpc(msg_type, rid, **extra):
        send(ws, msg_type, id=rid, **extra)
        end = time.monotonic() + 10
        while time.monotonic() < end:
            raw = ws.recv()
            if isinstance(raw, str):
                reply = json.loads(raw)
                if reply.get("id") == rid:
                    return reply
        raise TimeoutError(msg_type)

    st = rpc("display.resolution.status", "res-st")
    check(st.get("type") == "display.resolution.current" and json.loads(st["data"])["width"] == 800,
          "X11 初始分辨率 800x600")
    matched = rpc("display.resolution.match", "res-m", width=1280, height=720, data="nearest")
    mdata = json.loads(matched["data"])
    check(matched.get("type") == "display.resolution.current" and mdata["active"] and mdata["width"] == 1280 and mdata["height"] == 720,
          "X11 虚拟分辨率动态切换至 1280x720")
    restored = rpc("display.resolution.restore", "res-r")
    rdata = json.loads(restored["data"])
    check(restored.get("type") == "display.resolution.current" and not rdata.get("active") and rdata["width"] == 800 and rdata["height"] == 600,
          "X11 虚拟分辨率还原至 800x600")


def desktop_guard(ws):
    def move():
        rid = uuid.uuid4().hex
        send(ws, "input.send", id=rid, kind="MouseMove", x=.3, y=.6)
        for _ in range(16):
            message = json.loads(ws.recv())
            if message.get("id") == rid:
                return message
        raise TimeoutError("未收到输入结果")

    # 屏保与登录检查只验证测试脚本新建的 Xvnc，绝不调整用户登录会话。
    try:
        subprocess.run(["xset", "s", "activate"], check=True)
        check(request(ws, "list").get("error") == "window_desktop", "屏保时不返回标题")
        check(move().get("error") == "input_busy", "屏保时不接受插件输入")
        stream = uuid.uuid4().hex
        send(ws, "office.start", id=stream, kind="balanced")
        for _ in range(16):
            reply = json.loads(ws.recv())
            if reply.get("id") == stream:
                check(reply.get("error") == "office_desktop", "屏保时拒绝办公采集")
                break
        else:
            raise TimeoutError("未收到屏保拒绝结果")
    finally:
        subprocess.run(["xset", "s", "reset"], check=True)
    check(move()["type"] == "input.accepted", "恢复后插件输入正常")


def activations(ws, folder):
    items = request(ws, "list")
    windows = {w["title"]: w for w in items["windows"]}
    # 繁忙时宿主优先发送标题，下一轮同步补图标。保持首次收到的短期标识。
    for _ in range(8):
        if all(w.get("icon") for w in windows.values()):
            break
        time.sleep(.5)
        items = request(ws, "list", revision=items["windowRevision"])
        for row in items.get("windows", []):
            item = windows[row["title"]]
            if item["id"] != row["id"]:
                raise ValueError("补图标时标识改变")
            item.update(row)
    check(set(windows) == {"VD-Blue", "VD-Green"} and
          all(len(w.get("icon", "")) == 3072 for w in windows.values()), "只枚举测试窗口和定长图标")
    selected = windows["VD-Blue"]["id"]
    for title in ("VD-Green", "VD-Blue"):
        time.sleep(.15)
        response = request(ws, "activate", target=windows[title]["id"])
        check(response["type"] == "window.activated" and response.get("maximized"), "切换并最大化 " + title)
        active = prop("-root", "_NET_ACTIVE_WINDOW").split()[-1]
        check(prop("-id", active, "WM_NAME").endswith('"' + title + '"'), "回读 X11 活动窗口 " + title)

    (folder / "minimize").touch()
    until(lambda: "Iconic" in prop("-name", "VD-Blue", "WM_STATE"), "等待最小化")
    time.sleep(.25)
    response = request(ws, "activate", target=selected)
    check(response.get("maximized") and "Normal" in prop("-name", "VD-Blue", "WM_STATE"), "从任务栏还原")
    (folder / "close").touch()
    until(lambda: not prop("-name", "VD-Blue", "WM_STATE"), "关闭目标")
    time.sleep(.15)
    check(request(ws, "activate", target=selected).get("error") == "window_gone", "关闭后旧标识失效")
    check(request(ws, "release")["type"] == "window.released", "清空清单")
    time.sleep(.15)
    check(request(ws, "activate", target=windows["VD-Green"]["id"]).get("error") == "window_gone",
          "释放后存活窗口的旧标识也失效")


def run(folder):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"ws://127.0.0.1:{port}/session"
    account, readonly = secrets.token_hex(12), "vda1." + secrets.token_urlsafe(32)
    (folder / "remote-gamepad.json").write_text(json.dumps({"port": port}))
    (folder / "remote-access.json").write_text(json.dumps({
        "version": 1, "allowLegacy": True,
        "profiles": [{"id": "view", "tokenSha256": hashlib.sha256(readonly.encode()).hexdigest(),
                      "expiresAt": int(time.time()) + 240, "allow": ["media", "input"]}]}))
    executable = Path("tools/LinuxUnifiedHost/bin/Release/net10.0/LinuxUnifiedHost").resolve()
    log = folder / "host.log"
    command = [executable, "--account-stdin", "--plugin-address", "127.0.0.1", "--plugin-dir", folder]
    with log.open("wb") as output, process(command, stdin=subprocess.PIPE, stdout=output,
                                           stderr=subprocess.STDOUT) as host:
        host.stdin.write(account.encode() + b"\n")
        host.stdin.close()
        until(lambda: host.poll() is not None or "discovery ready" in log.read_text(), "启动 Linux 宿主", 45)
        if host.poll() is not None:
            raise RuntimeError(log.read_text()[-400:])
        # 先没有 WM，再让窗口管理器接管同一个 X11 屏幕，验证宿主不必重启。
        with authenticated(url, "") as (_, hello):
            check(hello.get("error") == "unauthorized", "回环拒绝匿名")
        with authenticated(url, account) as (ws, hello):
            check(not hello.get("windowSwitch") and hello.get("office"), "无窗口管理器仍能办公")
            first_frame(ws)
        with process(["openbox", "--sm-disable"], stdout=output, stderr=output):
            until(lambda: "_NET_ACTIVE_WINDOW" in prop("-root", "_NET_SUPPORTED"), "启动 Openbox")
            with authenticated(url, readonly) as (ws, hello):
                check(hello["type"] == "session.ready" and not hello.get("windowSwitch") and
                      request(ws, "list").get("error") == "access_denied", "缺少 apps 拒绝读取标题")
            with process([sys.executable, __file__, "--fixtures", folder]):
                def visible():
                    return (prop("-root", "_NET_CLIENT_LIST").count("0x") == 2 and
                            all("Normal" in prop("-name", n, "WM_STATE") and
                                "_NET_WM_ICON(CARDINAL)" in prop("-name", n, "_NET_WM_ICON")
                                for n in ("VD-Blue", "VD-Green")))

                until(visible, "等待测试窗口、注册清单和图标就绪")
                with authenticated(url, account) as (ws, hello):
                    check(hello.get("windowSwitch"), "重连发现窗口管理器")
                    resolution_and_single_window(ws, hello)
                    desktop_guard(ws)
                with authenticated(url, account) as (ws, hello):
                    activations(ws, folder)


def main():
    # 防误操作检查必须先于创建任何窗口、桌面服务或操作文件。
    owner = Path("/proc") / str(int(os.environ["VD_ISOLATED_X_PID"]))
    args = (owner / "cmdline").read_bytes().split(b"\0")
    auth = Path(os.environ["XAUTHORITY"])
    check((owner / "exe").resolve().name == "Xvnc" and os.fsencode(os.environ["DISPLAY"]) in args
          and os.fsencode(auth) in args and os.fsencode(auth.parent / "rfb") in args and
          auth.parent.name.startswith("vd-isolated.") and auth.parent.stat().st_uid == os.getuid()
          and not auth.parent.stat().st_mode & 0o077, "私有 Xvnc 环境")
    if sys.argv[1:2] == ["--fixtures"]:
        fixtures(Path(sys.argv[2]))
        return
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="vd-fusion-") as folder:
        os.environ["XDG_CONFIG_HOME"] = folder
        run(Path(folder))


if __name__ == "__main__":
    main()
