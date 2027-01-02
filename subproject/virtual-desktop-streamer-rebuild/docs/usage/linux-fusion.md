# Linux X11 桌面、办公和 WPF 任务栏融合

适用于 x86-64 Linux 的本地 X11 图形会话。安装 .NET 10 运行时、FFmpeg 和支持 EWMH 的窗口管理器。需要 XCB、RandR、XTEST、xcb-keysyms、xcb-screensaver。桌面声音使用 PulseAudio 或 PipeWire 的 Pulse 服务及 `pactl`、`parec`。无监听源时音频为静音。安装 `libturbojpeg.so.0` 可以启用有损预览。手柄需要当前用户能访问 `/dev/uinput`。Wayland 原生应用无法作为 X11 窗口列出。

## 在 arch0 / 源码目录直接用 npm 启动与入网

在 `subproject/virtual-desktop-streamer-rebuild` 目录下可直接通过 `npm` 一键公网入网与启动（未显式设置 `DISPLAY`/`XAUTHORITY` 时自动发现当前用户的 `:0` `/tmp/xauth_*` 与 `:1` `~/.Xauthority`，连入后可在 WPF 客户端动态切换 `:0`/`:1`）：

```bash
cd /mnt/AASC/subproject/virtual-desktop-streamer-rebuild

# 1. 首次公网扫码入网（自动生成 plugin-token.txt 并配置同目录 BrowserMedia）
npm run start:linux -- --join --relay wss://c.aasc.us/vd-relay/devices --pin ca --name arch0

# 2. 启动原协议 + 插件 + 公网网关（仅给本机网关使用时填 127.0.0.1）
printf '%s\n' "你的本机局域网账号" | npm run start:linux -- --account-stdin --plugin-address 127.0.0.1
```

## 在 arch0 启动（发布包方式）

解压后进入 `virtual-desktop-linux-x64`，在已登录桌面的普通用户终端执行。先检查显示器列表，确认 `DISPLAY` 和 `XAUTHORITY` 指向希望共享的桌面。下例使用 Bash，其他机器需将地址换成本机私有 IPv4。

```bash
sha256sum -c SHA256SUMS.txt
./LinuxUnifiedHost --list
read -rsp '本次直连账号（建议使用随机长字符串） ' vd_account
printf '\n'
printf '%s\n' "$vd_account" | ./LinuxUnifiedHost --account-stdin --plugin-address 192.168.1.39
unset vd_account
```

程序保持在前台，按 Ctrl+C 停止。原协议发现用 UDP 38850，四通道使用 TCP 38810、38820、38830、38840。加上 `--plugin-address` 后才能使用融合和办公，插件默认 TCP 38960，未开管理端口。只在可信局域网使用，插件本地 WebSocket 为明文，切勿把端口映射到公网。如果只给本机网关使用，可改成 `--plugin-address 127.0.0.1`，这不会改变原协议监听。

## 在 Windows WPF 客户端使用

- 原协议直连时，主机填 `192.168.1.39`，账号填上述启动时输入的值。融合还需要同一台机器的辅助插件连接成功。
- 局域网办公选择「插件连接」，插件端口填 `38960`，凭据填相同的账号或有相应权限的委派令牌。仅支持办公传输的宿主在「自动」下选用办公。可选极致省流、均衡办公、无损高清，默认均衡办公。
- 已配置公网绑定的设备可在「公网」页点击「办公连接」。公网使用单独的设备证书和授权。只有已具备 `media`、`input` 和 `apps` 的设备可以开启融合。版本更新不会变更现有授权。
- 画面出现后打开「控制中心」，在视频按钮下勾选「融合模式 · 本机任务栏」。点击本机任务栏或 Alt+Tab 中的「[远程]」入口即可切换。关闭入口只会隐藏它，可在控制中心重新显示。停播或断开会清理入口。
- 宿主会在当前工作区激活远程应用，并尽量最大化。窗口管理器可能拒绝激活。单独的窗口管理器刚启动时请重新连接。桌面以一条流共享，若出现通知、弹窗或其他应用，接收者也会看到。

## 已绑定公网设备的组件位置

配置与程序分离。默认插件目录为当前用户应用数据下的 `aasc/linux-unified/remote-gamepad`，可用 `--plugin-dir` 指定专用目录，权限须为 0700。首次启动不生成公网身份。已有设备应保留原有的授权、配对、证书和网关配置，在该目录 `remote-gamepad.json` 中将 `browserMediaPath` 指向解压后的 `browser/BrowserMedia` 绝对路径，保留现有 `port`。配套的 `OfficeTransport` 要与 BrowserMedia 同目录。网关使用的 `plugin-token.txt` 为私密随机令牌文件，至少 32 字符、权限 0600，与原协议账号分开保管。请勿把凭据目录复制到分发目录。仅有程序包或局域网账号不能获得公网访问权。
