# 独立桌面快速入门

以下画面与控制步骤适用于与 789d2b3b 配套的旧版客户端。新版 WPF 与 Android 使用[统一原协议宿主](../../../virtual-desktop-streamer-rebuild/docs/usage.md)，继续支持 vd-server 的端口转发。旧版兼容性检查保留在 ServerTests。

Linux 需要图形用户已登录本机 X11。Windows 需要普通用户登录桌面。在该用户的终端中运行宿主，不要以 root、系统服务或管理员身份运行。无头转发保持可用，默认不提供桌面。

## 运行前检查

- Linux 使用 `vd-server-linux-x64.tar.gz` 或 `vd-server-linux-arm64.tar.gz`。按 [Linux 安装和入网](linux-server.md) 校验和解包。X11 需要 libxcb、xcb-randr、xcb-xtest、xcb-keysyms 和正确的 DISPLAY、XAUTHORITY。剪贴板需要 xclip。系统声音需要 pactl、parec 和可用的播放输出。
- Windows 使用 `vd-server-win-x64.zip`。用 PowerShell 的 `Get-FileHash .\vd-server-win-x64.zip -Algorithm SHA256` 比对同名校验文件。解包至仅当前用户可写的位置。在此目录执行 `.\vd-server.exe --help`。配置默认保存在 `%LOCALAPPDATA%\AASC\vd-server`，首次使用让程序创建该目录。不要选共享目录、重解析点或网络盘。
- 视频需要自备可信 FFmpeg，具备 x11grab 或 gdigrab、libx264、mjpeg 和 mp4 支持。默认 Linux 在 `/usr/bin/ffmpeg`，Windows 在 exe 同目录找 `ffmpeg.exe`。也可在 setup 中指定 `--ffmpeg` 的绝对路径。缺少 FFmpeg 时不提供视频和截图。

源码构建请保留同仓库的客户端与 Streamer 子项目。在 `subproject/virtual-desktop-server` 运行 `npm run publish:linux` 或 `npm run publish:windows`。Windows 包可在 Linux 上用 .NET 10 SDK、Node、zip 和 unzip 交叉打包。各平台目录均包含启动程序、运行时、许可清单及使用说明。外部工具与驱动由本机用户按需安装。

## 局域网

将示例地址改为宿主实际私网 IP。两端升级到有「独立桌面」入口的客户端。Linux 示例使用 PATH 内的 `vd-server`，Windows 用解包目录下的 `.\vd-server.exe` 替换它。

```sh
vd-server setup --lan-address 192.168.1.10 --desktop true --desktop-scopes media,input
vd-server doctor
vd-server status
```

打开 WPF 或 Android 的「转发 → 局域网直连」，填入宿主私网地址、端口（默认 38961）和宿主显示的网关 SHA-256 指纹。核对控制端证书指纹后，在宿主本地执行以下命令，把占位符替换为控制端显示的 64 位十六进制值。

```sh
vd-server desktop-trust add --pin <控制端指纹>
vd-server run
```

选择「独立桌面」。连接后自动开始视频，断开后返回来源页。只允许观看可将权限收窄为 `media`。如需同时转发，再执行 `lan-trust add --pin <控制端指纹>`。两份信任互不替代。运行中执行 `desktop-trust remove --pin <控制端指纹>` 可结束该证书的离线桌面访问。更改 setup 选项前先停服。

## 公网

复用现有扫码或一次性绑定入网。新设备可运行以下命令，在已登录的控制端按提示核对申请和确认码。自建目录、公钥校验及其他方式见[入网说明](linux-server.md)。

```sh
vd-server setup --join --relay wss://c.aasc.us/vd-relay/devices --pin ca --name my-pc --desktop true
vd-server doctor
vd-server run
```

已入网的宿主停服后执行 `vd-server setup --desktop true`，再执行 `vd-server run`。按目录权限配置授权，在「公网」选择同一台电脑的「独立桌面」。无需填写原厂 Streamer 账号。设备列表显示在线仅说明反向入口已连接。桌面还需要原协议准入、同一设备的插件授权和 `media` 权限。操作范围取目录与本机的交集。既有「原版」与「仅转发」继续使用原有流程。

公网优先 UDP 直达。移动网络无法打通时，可在宿主停服后执行 `vd-server setup --allow-turn true`，再在客户端勾选允许回退 Relay 中转。目录也需允许。默认关闭中转，局域网直连始终不使用公网 TURN。

两端允许中转后，工作台提供「重连并切至授权中转」或「重连并切回直达」。切换间隔至少 10 秒。确认前请先保存文件，结束临时副屏并取消「本次断开时锁屏」。这会释放旧会话、停止附带的转发并重新认证同一设备，协助模式需重新批准。手动切回直达的这次连接不会自动回退。断开后从列表重新连接仍采用列表中的设置。

## 本机接待与审批

需要每次在场确认时，先停止宿主并启用审批。控制端仍须先取得对应的静态或目录授权。

```sh
vd-server setup --require-consent true --max-sessions 2
vd-server run --panel true
```

1. 从本机终端打开提示路径中的 `desktop-panel.html`，使用支持 WebSocket 的浏览器。文件含一次性登录信息，请勿分享、另存或发布到网站。页面仅能连接本机回环地址，打开成功后文件会删除。页面关闭后从原路径重新打开新文件。
2. 点「开始接待」，请保持页面可见。控制端发起申请后，核对完整证书指纹和请求的权限，在 30 秒内同意或拒绝。切到其他浏览器页签、停止接待、关闭页面或心跳失联会结束本次协助。
3. 接待者可结束指定连接。有人正在协助时，另一位已授权控制者可以申请交接，至少要有两个会话名额。确认后先断开原控制者，核对输入、声音、画面和临时屏的释放结果，再接纳申请。无法确认回收就拒绝申请。

也可以只运行 `vd-server run`，在同一用户的第二个终端执行 `vd-server consent list`。核对后选择 `vd-server consent allow --id 申请编号` 或 `vd-server consent deny --id 申请编号`。结束时执行 `vd-server consent end --id 申请编号`。启用面板时，命令行不再同时审批。未启用逐次确认时也可用面板查看和断开普通桌面连接，此时隐藏页面不影响正常会话。

## 授权与工作台

`--desktop-scopes` 使用逗号分隔，重新指定会覆盖整组。启用桌面后的缺省值为 `media,input`。建议按需添加，特别是文件、应用与电源操作。示例为允许系统声音、键鼠、剪贴板、性能和多屏操作，并要求本机逐次同意。

```sh
vd-server setup --desktop true --require-consent true --desktop-scopes media,input,clipboard,telemetry,display
```

| 本机授权 | 实际能力与限制 |
| --- | --- |
| `media` | 必需。视频、截图与系统播放声音。用 `--audio false` 禁用回环音频。不会采集宿主麦克风 |
| `input` | 键盘、鼠标、相对移动、文字与手柄。当前按住的键、按钮和手柄由本连接独占，失焦或断开时释放 |
| `input.touch` | 还需 `input`，限支持的单屏桌面。Windows 使用系统触摸接口，Linux 需要可用的 uinput |
| `display` | 屏幕列表与切屏。主屏序号为 0，临时副屏另需 `--session-display true` |
| `settings` | 通过工作台调整编码分辨率和带宽档位。保存后下次开流生效，其他控制端会收到宿主确认的值 |
| `clipboard` | 手动或订阅同步文字与 PNG。文件另需方向授权和 `--clipboard-files true` |
| `files.read` / `files.write` | 分别从宿主发件箱下载、向宿主收件箱上传，不提供任意路径读写 |
| `telemetry` / `annotate` | 性能采样与共享标注。可用指标因平台、驱动和前台程序而异 |
| `apps` / `wake` | 只能请求已在本机登记、匹配控制端身份的应用或唤醒目标 |
| `power` | 受系统策略约束的休眠请求、最后一个会话退出后的自动睡眠设置 |
| `workstation.lock` / `audio.mute` | 两者都强制要求 `--require-consent true`。按本次会话锁屏或暂时静音，只恢复本会话更改过的输出设备 |

Linux 文字输入依赖支持 Ctrl+Shift+U 的应用或输入法。部分游戏、Qt 程序或终端不接受这个组合，可在已授予剪贴板权限时改用用户主动粘贴。Windows 仅操作当前登录用户可访问的桌面。手柄需要 Windows 已安装可用的 ViGEmBus，或 Linux 当前用户可访问 `/dev/uinput`。Linux 震动需要读写权限和力反馈支持。不要为此将宿主改为特权进程。

## 画面、声音与多屏

工作台优先使用同一 WebRTC 隧道的实时 H.264 和 Opus。也可停止画面后切到 fMP4 兼容播放。关闭播放声音会停用相应的系统声音采集。只有画面与声音会用媒体轨，控制与文件保持有序，转发使用独立通道。

- 本机上限由 `--fps`（5–60，默认 30）、`--bitrate-kbps`（256–50000，默认 6000）和 `--max-width`（320–7680，默认 1920）设置。工作台的源分辨率和自定义尺寸都保持比例并受本机上限约束。低带宽档再限制到 30 FPS、视频 1.5 Mbps、音频 48 kbps。面板帧率指编码输出，不能据此推断游戏本身的帧率。
- `--encoder libx264` 为默认软件编码。选 `--encoder auto` 时按系统和设备尝试可用硬件再回退软件。可指定 `h264_nvenc`、`h264_qsv`、`h264_amf` 或 `h264_vaapi`。自动回退只发生在首帧交付前。具体后端依赖 FFmpeg 的构建、硬件权限与驱动，指定单一后端不会再自动换用其他编码器。
- 保存屏幕选择后，发起者可自动重开画面。其他已播放的连接保留原来的画面。显示器拓扑意外改变时，请断开并重新确认。已保存的屏幕不存在时，停服后执行 `vd-server setup --monitor 0`。
- `--session-display true` 启用会话临时副屏。Windows 需同一用户会话已有可用的显示服务和驱动，宿主不会自行安装或启动。Linux 支持独立 Xvnc 单屏桌面，以及经本机指定的未占用虚拟输出，如 `--virtual-output DUMMY1`。实体接口不能用作临时输出。
- 创建和调整副屏前请独占桌面、停止画面和声音并暂停传输。先把窗口移回原屏，再结束副屏并恢复传输。外部程序更改拓扑、输出归属不明确或变更失败时，请在本机显示设置中核对。

## 文件、应用和手机共享

在数据目录 `transfer/user-*/` 下按控制端身份隔离 `inbox`、`outbox` 与 `staging`。单文件最多 256 MiB，收件与临时文件合计不超过 1 GiB。只在可信任的用户目录中放入待发送的普通文件。文件剪贴板默认关闭，启用后每次最多 8 个文件，总量须小于 32 MiB。WPF 可以按分向权限推送与拉取，其他客户端仍可使用收发箱。连接结束时临时剪贴板文件会被回收，需要保留请先复制到其他位置。

快捷操作读取本机私有数据目录的 `remote-shortcuts.json`。控制者标识为 `vd-` 加控制端证书 SHA-256 指纹前 40 个小写十六进制字符。示例使用虚构身份、MAC 和哈希，须换成本机核实的值。Linux 文件权限为 0600，Windows 仅当前用户可写。应用更新后须重新核对 SHA-256。

```json
{
  "version": 1,
  "items": [
    {
      "id": "editor",
      "title": "编辑器",
      "kind": "app",
      "profiles": ["vd-0123456789abcdef0123456789abcdef01234567"],
      "executable": "/usr/bin/your-editor",
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    },
    {
      "id": "office",
      "title": "唤醒工作站",
      "kind": "wake",
      "profiles": ["vd-0123456789abcdef0123456789abcdef01234567"],
      "mac": "02:11:22:33:44:55"
    }
  ]
}
```

应用必须是本地受信任的可执行文件，Linux 使用普通用户可执行的 ELF，Windows 用绝对路径的 EXE。客户端只能选择已登记的项目，不能指定命令行。网络唤醒由宿主在局域网内发送 UDP 广播。

接收 Android「共享本机」时，单独执行 `vd-server receive-mobile --lan-address 192.168.1.10 --lan-port 38962`。在本机浏览器打开提示的 `mobile-receiver.html`，生成一次性邀请，手机填写相同地址、端口和邀请。双方核对六位数字并同意。只接收手机主动共享的画面和可选麦克风，离开接收页会结束本次共享。此命令与桌面控制入口分开。

## 故障检查

- Windows 的默认目录如果已有目录联接，改用当前用户下没有联接的独立目录，例如在 PowerShell 中指定 `--dir "$env:LOCALAPPDATA\vd-server-private"`。所有命令必须指向同一目录。已有身份切勿随意换目录，先核对实际位置和证书指纹。
- Windows 首次导入证书提示拒绝访问时，确认是在同一登录用户下运行，系统用户配置文件与私钥存储可用，随后在**同一目录**重新执行原命令。保留现有的 `.pfx` 和 `.pwd`。不要扩大目录权限、改成全机共享私钥或关闭证书校验。重复出现请记录错误码与操作阶段，避免附带密钥和密码。

- `vd-server doctor` 检查当前用户所见的屏幕、下次开流的尺寸与上限、系统播放输出及 FFmpeg 列出的设备、封装和编码器。输出的 `findings` 给出缺项提示。它不抓屏、录音、读取剪贴板内容或注入输入。`canAttemptVideo` 为真只表示可尝试开流，实际后端请查看工作台的统计。
- `ffmpeg_missing` 表示程序不存在，`ffmpeg_probe_failed` 表示运行失败，`ffmpeg_probe_timeout` 表示本次能力查询超时且自动重试机会已用完。请检查磁盘和 CPU 负载，稍后重新执行 `doctor`。检查只补做一次超时的列表查询，不会延长实际播放的等待时间。
- 只有转发没有画面时，确认宿主已启用 `--desktop true`、客户端选择「独立桌面」，并核对 `desktop-trust list` 或目录中的 `media` 权限。检查审批页是否在前台。已启用桌面的控制端和旧版客户端不能相互代替。
- 没有声音时先核对 `--audio`、工作台播放开关和宿主默认播放设备。Linux 需要 PipeWire 的 PulseAudio 兼容端或 PulseAudio，且能读取默认输出对应的监视源。Linux 锁屏和睡眠需要当前用户拥有能被 logind 确认的本地会话。
- 如果只需要无头转发，停服后执行 `vd-server setup --desktop false`，再运行 `vd-server run`。再次启用前核对两份名单与本机权限。

## Linux 登录后自启动

无头服务模板和桌面服务模板只能选一个。桌面模式将 `virtual-desktop-server-x11.service` 复制到 `~/.config/systemd/user/`，确认用户管理器中包含当前 X11 环境，再启动用户服务。服务仅使用该用户现有的会话权限，登录界面、Wayland 原生捕获不在支持范围内。

```sh
systemctl --user import-environment DISPLAY XAUTHORITY
systemctl --user daemon-reload
systemctl --user enable --now virtual-desktop-server-x11.service
```

## 代发网络唤醒

反向宿主连接支持唤醒的 Relay 时自动登记活动私网 IPv4 有线及无线网卡的 MAC、网段与默认网关的匹配摘要。换网或换卡后重新连接以更新登记。两台电脑须使用同一账号并授权控制端，转发机须在线。代发时复核本地接口，只向匹配网段的广播地址发送三次 UDP 9 魔术包，无需新增公网监听端口。目标电脑需要网卡、固件和电源状态支持 WOL。发送成功不保证目标上线。
