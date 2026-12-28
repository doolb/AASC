#!/usr/bin/env python3
"""仅向已获准的测试机透传本轮信令和 UDP。固定端口仅存在于隔离网络内。"""
import asyncio
import os
import pathlib
import socket
import subprocess
import sys

LOCAL = "192.168.1.39"
PHONE = "192.168.1.6"
HERE = pathlib.Path(__file__).resolve()
ROOT = HERE.parent.parent


def outer(mode, directory, assembly, worker, admin):
    if mode not in ("phone", "check"):
        raise ValueError("无此验收模式")
    endpoints = []
    turn = turn_mode(pathlib.Path(directory))
    # 只在真机测试时绑定指定私网网卡。把已分配的三个套接字传给独立的网络空间。
    if mode == "phone":
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
            route.connect((PHONE, 5555))
            if route.getsockname()[0] != LOCAL:
                raise RuntimeError("未找到通向指定设备的测试网卡")
    for kind in (socket.SOCK_STREAM, socket.SOCK_STREAM, socket.SOCK_DGRAM):
        for _ in range(50):
            sock = socket.socket(socket.AF_INET, kind)
            sock.bind((LOCAL if mode == "phone" else "127.0.0.1", 0))
            port = sock.getsockname()[1]
            if port != 38960 and not 50000 <= port <= 50100 and all(other.getsockname()[1] != port for other in endpoints) and (
                    kind == socket.SOCK_STREAM or port % 2 == 0):
                break
            sock.close()
        else:
            raise RuntimeError("未能分配独立端口")
        sock.set_inheritable(True)
        endpoints.append(sock)
    if turn:
        # 限制 UDP 的用例需要同时保留两个协议的同一端口，确认没有把测试包发给现有服务。
        for _ in range(50):
            udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            udp.bind((LOCAL if mode == "phone" else "127.0.0.1", 0))
            addr = udp.getsockname()
            if addr[1] == 38960 or 50000 <= addr[1] <= 50100 or any(s.getsockname() == addr for s in endpoints):
                udp.close()
                continue
            if turn == "tcp":
                tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                try:
                    tcp.bind(addr)
                except OSError:
                    tcp.close()
                    udp.close()
                    continue
                tcp.set_inheritable(True)
                endpoints.append(tcp)
            udp.set_inheritable(True)
            endpoints.append(udp)
            break
        else:
            raise RuntimeError("没有可用的临时中转端口")
    args = ["unshare", "--user", "--map-root-user", "--net", "--pid", "--fork", "--kill-child", "--mount-proc",
            sys.executable, str(HERE), "inside", mode, directory, assembly, worker, admin]
    os.execvp("unshare", args + [str(sock.fileno()) for sock in endpoints])


async def tcp_proxy(incoming, external, port, stats):
    # 本函数只负责字节转交，证书和授权仍由实际网关与 Relay 校验。
    if external.get_extra_info("peername")[0] != PHONE:
        external.close()
        return
    stats[port] += 1
    internal = None
    try:
        reader, internal = await asyncio.wait_for(asyncio.open_connection(LOCAL, port), 3)

        async def copy(source, dest, direction):
            while chunk := await source.read(65536):
                dest.write(chunk)
                await dest.drain()
                if port == stats.get("turn"):
                    stats[direction] += len(chunk)
            if dest.can_write_eof():
                dest.write_eof()

        await asyncio.wait_for(asyncio.gather(copy(incoming, internal, "turn_up"), copy(reader, external, "turn_down")), 110)
    except (TimeoutError, OSError):
        pass
    finally:
        if internal:
            internal.close()
        external.close()


async def udp_proxy(outside, port, stats, drop=False):
    # 只为这台手机的实际 UDP 源端口创建同地址的隔离端点。没有通向其他内网设备的路由。
    loop = asyncio.get_running_loop()
    inside = {}
    replies = []
    target = (LOCAL, port)

    async def respond(peer, address):
        while True:
            data, source = await loop.sock_recvfrom(peer, 65536)
            if source == target:
                await loop.sock_sendto(outside, data, address)
                stats["down"] += len(data)
                if port == stats.get("turn"):
                    stats["turn_down"] += len(data)

    try:
        while True:
            data, address = await loop.sock_recvfrom(outside, 65536)
            if address[0] != PHONE or not data or address[1] < 1024:
                continue
            if drop:
                stats["drop_turn" if port == stats["turn"] else "drop_direct"] += 1
                continue
            if address not in inside:
                if len(inside) >= 12:
                    continue
                peer = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                peer.setblocking(False)
                peer.bind(address)
                inside[address] = peer
                replies.append(asyncio.create_task(respond(peer, address)))
            await loop.sock_sendto(inside[address], data, target)
            stats["up"] += len(data)
            if port == stats.get("turn"):
                stats["turn_up"] += len(data)
    finally:
        for task in replies:
            task.cancel()
        for peer in inside.values():
            peer.close()


def turn_mode(base):
    marker = base / "turn-mode"
    mode = marker.read_text() if marker.is_file() else ""
    if mode not in ("", "udp", "tcp"):
        raise RuntimeError("中转协议无效")
    return mode


async def start_turn(base, port, protocol, processes):
    # coturn 与回声服务同处无外网路由的网络空间，认证密钥仅存放在本轮权限受限的临时目录。
    path = base / "turn.conf"
    config = [
        "listening-ip=" + LOCAL, "relay-ip=" + LOCAL, "listening-port=" + str(port),
        "min-port=50000", "max-port=50100", "realm=phone.invalid", "fingerprint", "use-auth-secret",
        "static-auth-secret=" + (base / "turn.key").read_text(), "no-cli", "no-tls", "no-dtls", "no-tcp-relay",
        "no-tcp" if protocol == "udp" else "no-udp", "total-quota=8", "user-quota=2", "relay-threads=1",
        "no-software-attribute", "no-auth-pings", "no-multicast-peers", "pidfile=" + str(base / "turn.pid"),
        "userdb=" + str(base / "turn.db"), "log-file=stdout"
    ]
    path.touch(mode=0o600, exist_ok=False)
    path.write_text("\n".join(config) + "\n")
    server = await asyncio.create_subprocess_exec(
        os.environ.get("AASC_TURNSERVER", "turnserver"), "-c", str(path),
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    processes.append(server)
    await asyncio.sleep(.5)
    if server.returncode is not None:
        raise RuntimeError("隔离 TURN 未就绪")
    args = ["--turn-url", f"turn:{LOCAL}:{port}?transport=udp", "--turn-secret-file", str(base / "turn.key")]
    return args + (["--turn-tcp-fallback", "enabled"] if protocol == "tcp" else [])


async def inside(mode, directory, assembly, worker, admin, *fds):
    if os.getpid() != 1 or os.getuid() != 0 or socket.if_nameindex() != [(1, "lo")]:
        raise RuntimeError("拒绝在非隔离网络执行")
    for command in ("link set lo up", "link add vdphone type dummy", "addr add "+LOCAL+"/24 dev vdphone",
                    "link set vdphone up", "addr add "+PHONE+"/32 dev lo"):
        subprocess.run(["ip", *command.split()], check=True)
    os.environ["AASC_PHONE_LAB"] = "isolated"
    base = pathlib.Path(directory)
    sockets = [socket.socket(fileno=int(fd)) for fd in fds]
    ports = [sock.getsockname()[1] for sock in sockets]
    for sock in sockets:
        sock.set_inheritable(False)
        sock.setblocking(False)
    (base / "ports").write_text(" ".join(str(value) for value in ports[:3]))
    gateway, relay, media = ports[:3]
    protocol = turn_mode(base)
    turn = ports[-1] if protocol else 0
    stats = {gateway: 0, relay: 0, "up": 0, "down": 0}
    stats.update({turn: 0, "turn": turn, "turn_up": 0, "turn_down": 0, "drop_direct": 0, "drop_turn": 0})
    servers, workers, processes = [], [], []
    try:
        extra = await start_turn(base, turn, protocol, processes) if protocol else []
        account = await asyncio.create_subprocess_exec(
            "node", "scripts/create-turn-lab-account.cjs", str(base), cwd=ROOT)
        if await account.wait() != 0:
            raise RuntimeError("无法创建测试管理员")
        directory_process = await asyncio.create_subprocess_exec(
            "node", "src/server.cjs", "--listen", LOCAL, "--port", str(relay),
            "--cert", str(base / "server.crt"), "--key", str(base / "server.key"), "--admin", admin,
            "--auth-accounts", str(base / "lab-accounts.json"), "--data", str(base / "relay-state.json"), "--grant-key", str(base / "grant.key"),
            "--rendezvous", "enabled", *extra, cwd=ROOT, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        processes.append(directory_process)
        while output := await asyncio.wait_for(directory_process.stdout.readline(), 10):
            if "设备目录已启动" in output.decode():
                break
        else:
            raise RuntimeError("临时目录未就绪")
        fixture = await asyncio.create_subprocess_exec(
            "dotnet", assembly, "--phone-host", worker, directory, cwd=ROOT,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
        processes.append(fixture)
        if mode == "phone":
            for sock, port in zip(sockets, ports):
                if sock.type == socket.SOCK_DGRAM:
                    workers.append(asyncio.create_task(udp_proxy(sock, port, stats, protocol == "tcp")))
                    continue
                servers.append(await asyncio.start_server(
                    lambda stream, dest, port=port: tcp_proxy(stream, dest, port, stats), sock=sock))
        (base / "bridged").touch()
        while not (base / "complete").exists():
            if fixture.returncode is not None or directory_process.returncode is not None:
                raise RuntimeError("测试宿主或目录已退出")
            for task in workers:
                if task.done():
                    task.result()
                    raise RuntimeError("数据报转交意外结束")
            await asyncio.sleep(.1)
        if mode == "phone":
            if await asyncio.wait_for(fixture.wait(), 12) != 0:
                raise RuntimeError("测试宿主收尾失败")
            if protocol:
                if min(stats["turn_up"], stats["turn_down"]) < 131076:
                    raise RuntimeError("未在中转端口观察到完整双向数据")
                print(f"TURN {protocol} 端口，手机发送 {stats['turn_up']} B，接收 {stats['turn_down']} B")
            if protocol == "tcp":
                print(f"丢弃直达 UDP {stats['drop_direct']} 包，中转 UDP {stats['drop_turn']} 包")
                if min(stats["drop_direct"], stats["drop_turn"], stats[turn]) == 0 or stats["up"] or stats["down"]:
                    raise RuntimeError("未确认两次超时和 TCP 回退")
            if min(stats["up"], stats["down"]) < (0 if protocol == "tcp" else 262152) or stats[gateway] < (1 if protocol else 2) or stats[relay] < 3:
                raise RuntimeError("未观测到完整的手机信令与双向媒体流量")
            print(f"网关 TCP {stats[gateway]}，目录及反向信令 TCP {stats[relay]}，手机 UDP 发送 {stats['up']} B，接收 {stats['down']} B")
    finally:
        for server in servers:
            server.close()
        for task in workers:
            task.cancel()
        for process in processes:
            if process.returncode is None:
                process.kill()
        for sock in sockets:
            sock.close()


if __name__ == "__main__":
    if sys.argv[1] == "inside":
        asyncio.run(asyncio.wait_for(inside(*sys.argv[2:]), 159))
    else:
        outer(*sys.argv[1:])
