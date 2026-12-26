# Virtual Desktop Server · Linux

`vd-server` 是 .NET 10 单进程宿主。WPF 或 Android 控制端可经离线 LAN、目录授权 LAN 或公网 Relay 转发 TCP / UDP。无需桌面环境，当前版本只提供端口转发。公网模式需已授权的 Relay 账号。

- [安装、配对与 systemd](docs/usage/linux-server.md)
- [双入口与权限设计](docs/design/linux-server-forward.md) · [协议伪代码](docs/spec/linux-server-forward.md)
- [自测与复现命令](docs/self-test.md) · [待办](docs/todo.md) · [变更记录](docs/changelog.md)

在仓库根目录构建，保留相邻的 `virtual-desktop-client`、`virtual-desktop-streamer` 和 `virtual-desktop-relay`。测试使用本机临时账号和证书。

```sh
npm --prefix subproject/virtual-desktop-server run restore -- --locked-mode
npm --prefix subproject/virtual-desktop-server run build
npm --prefix subproject/virtual-desktop-server test
npm --prefix subproject/virtual-desktop-server run publish:linux
```

发布包位于 `artifacts/`。首次运行请按使用说明显式启用入口。只需要访问本机服务时，可在初始化时加 `--loopback-only true --allowed-ports 8080` 将目标限定到回环地址的 8080 端口。
