# Virtual Desktop Server · Linux X11 与 Windows

`vd-server` 是 .NET 10 独立宿主。默认只转发 TCP / UDP，可在无桌面的 Linux 服务器上运行。启用桌面后，WPF 和 Android 能经局域网或公网 Relay 连接已登录的用户桌面，使用画面、系统声音、输入、剪贴板、收发箱、多屏和协助。本机可只授予查看权限，转发与桌面分别授权。

发布包面向 Linux x64、ARM64 与 Windows x64，带 .NET 运行时。画面需要用户自行安装 FFmpeg。普通桌面功能不依赖原厂 Streamer，Windows 临时副屏和虚拟手柄需要已有驱动。Linux 当前使用 X11。实机验证范围见自测记录。

- [独立桌面安装、权限与接待](docs/usage/standalone-desktop.md) · [桌面设计](docs/design/standalone-desktop.md) · [实现伪代码](docs/spec/standalone-desktop.md)
- [无头转发、目录入网与 systemd](docs/usage/linux-server.md)
- [双入口与权限设计](docs/design/linux-server-forward.md) · [协议伪代码](docs/spec/linux-server-forward.md)
- [自测与复现命令](docs/self-test.md) · [待办](docs/todo.md) · [变更记录](docs/changelog.md)

在仓库根目录构建，保留相邻的 `virtual-desktop-client`、`virtual-desktop-streamer` 和 `virtual-desktop-relay`。测试使用本机临时账号和证书。

```sh
npm --prefix subproject/virtual-desktop-server run restore -- --locked-mode
npm --prefix subproject/virtual-desktop-server run build
npm --prefix subproject/virtual-desktop-server test
npm --prefix subproject/virtual-desktop-server run publish:linux
npm --prefix subproject/virtual-desktop-server run publish:windows
```

发布包位于 `artifacts/`。首次运行请按使用说明显式启用入口。只需要访问本机服务时，可在初始化时加 `--loopback-only true --allowed-ports 8080` 将目标限定到回环地址的 8080 端口。
