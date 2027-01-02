# .NET 10 统一宿主

## 原生设备管理

使用 `LinuxUnifiedHost --native --help`。宿主先定位同包的 `browser/BrowserMedia`，不创建 X11 会话或请求插件账号。管理流程、端口和授权参数与 [BrowserMedia 使用说明](../../virtual-desktop-streamer/docs/usage.md#指定目标网关) 一致。只在本机运行命令，保持配置文件及私钥目录私有。使用 `--native list 目录` 查看目标和会话，`--native inspect 目录 手机ID` 只读检查显示器，`--native stop 目录 会话ID` 结束本轮。网页及办公注册原有操作保持不变。

[结构和端口](design/unified-host.md) · [会话伪代码](spec/unified-host.md) · [实测记录](self-test.md) · [旧版恢复步骤](usage/windows-streamer-rebuild.md)

## 准备

在本子工程目录执行。需要 .NET 10 SDK、Node.js、npm，以及本机已恢复的 `src/VirtualDesktop.Streamer`。恢复步骤应在拥有原版输入的开发机执行。已有可用恢复目录时从抽取开始即可。脚本优先使用已有补丁，原始依赖可通过 `VD_STREAMER_DEPENDENCIES` 选择。客户端和互操作测试需要本机的 `../virtual-desktop-client/artifacts/direct-protocol` 厂商程序集。抽取目录可以再生，长期修改写入 `tools/ProtocolCoreTemplates` 与 `scripts/extract-protocol-core.cjs`。

```sh
npm run extract:core
npm run build:core
npm run test:core
npm run build:linux
npm run test:unified
```

## Linux X11

使用办公连接或 WPF 任务栏入口时，请先看 [Linux X11 办公和融合](usage/linux-fusion.md)。`npm run package:linux` 生成 Linux x64 压缩包。解压后先核验 SHA256SUMS.txt，插件需要在启动参数中指定 `--plugin-address`。下方未指定该参数的命令只启动原协议。

在目标桌面所属用户的终端操作，保留该登录会话提供的 `DISPLAY` 和 `XAUTHORITY`。桌面需要 X11、RandR、XTEST 和 FFmpeg，游戏手柄需要可写的 uinput，剪贴板需要 xclip。音频通过 pactl、parec 选择默认播放端点的 monitor。设备缺失时按时钟发静音并重试，绝不选麦克风。

```bash
npm run start:linux -- --list
read -rs -p '本机授权账号 ' vd_account
printf '\n'
printf '%s\n' "$vd_account" | npm run start:linux -- --account-stdin --monitor 0 --fps 60 --kbps 16000
unset vd_account
```

授权账号多个时使用逗号分隔。可用 `VD_ACCOUNT` 启动进程。只在受信网络开放 UDP 38850 和 TCP 38810、38820、38830、38840。空闲时等待发现，收到有效唤醒才接入一组会话。客户端手动连接填写宿主地址和已授权的同一账号，选择原生视频。切换画质与屏幕沿用原连接。Ctrl+C 或 SIGTERM 结束宿主。

- `--encoder auto` 按实际可用的编码器选择，`--encoder libx264` 可指定软件编码。宽高是画面上限，输入使用显示器原始坐标。
- `--clipboard` 显式开放受限的文本、PNG 读写，默认关闭。只在信任客户端时启用。
- `--measure` 对支持原厂测速的客户端启用 6 MB 测速。旧 Android 默认使用关闭测速的合法零长度头。
- `npm run test:unified -- --live` 使用当前显示器和音频，启动并回收自己的宿主。先退出占用同一组端口的宿主。
- `npm run test:unified:isolated` 需要 Xvnc、xauth、xdpyinfo、xrandr、xclip、openssl，创建仅限本机的双屏 X11 和不可用的私有音频地址。不会在用户桌面写入剪贴板。
- `python3 scripts/x11-input-probe.py` 在被测 X11 展示动态时钟及键鼠累计数。窗口前台时从真机触控和输入测试键，按 Esc 关闭。它会占用桌面，按需启动。

## Windows 交叉编译与隔离验收

```sh
npm run build:windows
(cd ../virtual-desktop-client && npm run build)
```

在已登录的 Windows 交互桌面中使用管理员 PowerShell。需要 .NET 10 Desktop Runtime、独立 FFmpeg 运行目录和已安装的 GPU 插件包。图形会话、GPU 和 HTTP.sys 权限均须可用。脚本的 `-FfmpegRoot`、`-GpuRoot`、`-HostOutput`、`-ClientOutput` 支持显式路径，默认路径对应本地测试机。禁止将生产安装目录作为复制源或输出。

```powershell
# 仅备用端口，保留现有进程
.\scripts\run-net10-isolated.ps1 -PreflightOnly -CheckCompute -Seconds 16
# 经授权才允许正常退出空闲的生产进程，完整测试结束后自动恢复
.\scripts\run-net10-isolated.ps1 -AllowIdleExit -CheckCompute -Seconds 16
```

先在端口加 1000 的副本中运行插件和可选 D3D12 路径。检查空闲条件两次后才允许正常退出生产宿主。正式端口阶段分别运行 WPF `--direct-test` 和 `--native-test`。报告保存在 `%LOCALAPPDATA%\AASC\VirtualDesktop.Net10\Check-<轮次>\report.json`，必须检查 `passed`、实收帧与音频、插件清单、端口、恢复 PID 及生产文件校验数。协议会话期间发现可暂时让位于当前连接。测试脚本退出前清除本次测试账号、凭据和证书。

普通启动使用隔离输出中的 `WindowsUnifiedHost.exe`，在窗口维护授权账号、显示器、编码、帧率、码率、剪贴板及显示保活。使用单独的本机配置根目录和系统托盘。测试配置仅用于验收。保活默认关闭，不改变电源计划。管理面与身份材料限于本机用户，勿分享隔离根目录。
