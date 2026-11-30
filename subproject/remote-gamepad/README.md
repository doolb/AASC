# 远程手柄（ViGEmBus）

Windows 命令行程序：发送端读取 XInput 手柄并可转发键盘和鼠标；服务端使用 ViGEmBus 创建 Xbox 360 虚拟手柄，并将震动、系统声音和性能数据返回发送端。

![远程手柄连接与操作速览](docs/remote-gamepad-quickstart.png)

## Linux 网页远程桌面

`linux/` 提供已登录 **X11** 桌面的网页远程控制：选择 X11 display（例如 `:0`、`:1`）和该会话内的显示器，连续观看 JPEG 画面并操作键盘、鼠标。画质和帧率可调，编码可选择 CPU JPEG 或 Intel VA-API MJPEG。切换目标时先结束原采集并释放输入；同一时刻仅允许一个控制连接。当前不支持 Wayland、音频、剪贴板或游戏手柄；键盘映射覆盖常用物理键，中文输入法和系统保留快捷键需实测。

要求 Node.js、Python 3、FFmpeg（含 `x11grab`，GPU 模式还需 `mjpeg_vaapi` 和对应 VA-API 驱动）、`xrandr`、`libX11.so.6`、`libXtst.so.6`，以及访问目标 X11 会话和 VA-API 节点的权限。从仓库子项目目录运行：

```bash
cd linux
npm install
read -r -s -p '设置至少 16 字符的访问令牌：' AASC_REMOTE_TOKEN; echo
export AASC_REMOTE_TOKEN
npm start
```

使用 Bash 执行以上 `read` 命令；浏览器打开 `http://127.0.0.1:26800`，输入令牌。默认监听 `0.0.0.0:26800`；可以用 `AASC_REMOTE_HOST` 和 `AASC_REMOTE_PORT` 指定监听地址及端口，用 `AASC_VAAPI_DEVICE` 指定显卡节点（默认 `/dev/dri/renderD128`）。令牌不提供传输加密，应使用可信网络、VPN 或 HTTPS 反向代理，切勿直接暴露公网。

`:0` 默认尝试在 `/var/run/sddm/` 中发现原始授权文件，并以 `sddm` 用户运行显示器查询、采集及输入子进程，直接读取原文件；整个服务仍以启动用户运行。这需要启动用户能够非交互式执行对应 `sudo` 命令，且 `sddm` 用户能访问采集脚本和核显节点。未找到或 sudo 不可用时尝试当前用户的授权，并在失败时显示错误。其他 display 继承启动用户的 `XAUTHORITY`；需要指定其他授权时可用 `AASC_XAUTHORITY_MAP='{":0":"/绝对路径/xauth-0",":1":"/绝对路径/xauth-1"}'` 显式配置，映射优先于自动检测。授权内容及路径不会发送给浏览器。

Android 控制端中选择“Linux 桌面”，输入 Linux 地址和端口后在页面输入令牌；画面页可打开触屏键盘，支持英文字母、数字、空格及常用特殊键。WPF 控制端点击“Linux 桌面”，输入相同地址后连接；需要 WebView2 Runtime。两者的 Linux 入口使用网页桌面协议，不影响原 Windows 手柄模式。关闭页面或 Android 应用进入后台时断开桌面连接。

测试命令为 `npm test`；`python3 tests/x11-input.integration.py` 使用隔离的临时 Xvnc 验证键鼠释放，不操作现有桌面。

## 要求

- 两端为 Windows 10/11；发送端需要 XInput 兼容手柄，服务端需要安装 [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases)。ViGEmBus 已停止维护，请自行确认其适用性。
- 从源码构建需要 [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)；运行需要 .NET 6 x64 运行时。如果 SDK 不在 PATH 中，请使用其 `dotnet.exe` 的完整路径。为了兼容现有机器，本项目暂时面向 .NET 6；该版本已停止安全支持。
- 程序使用 [Nefarius.ViGEm.Client](https://www.nuget.org/packages/Nefarius.ViGEm.Client/1.21.256)、[NAudio](https://github.com/naudio/NAudio) 和 [Terminal.Gui](https://github.com/tui-cs/Terminal.Gui)，首次构建需要连接 NuGet。声音采集和播放分别需要可用的 Windows 默认输出设备。

## 运行

### Android 控制及音频客户端

Android 项目位于 `android/`，最低 Android 6.0。安装调试包后，在横屏界面填写 Windows 服务端 IP 和控制端口（默认 26760），点击连接；音频使用控制端口加 1。手机与服务端应位于同一可信网络，服务端启动时监听可访问的地址，且防火墙放行相应 TCP 端口。连接状态分别显示手柄、键鼠和音频，断线后自动重连；应用进入后台会断开并释放输入。

界面支持多点触控的双摇杆、方向键、ABXY、肩键、扳机和开始/返回键。中间空白区域滑动可移动鼠标，轻点发送鼠标左键；“键盘”打开手机输入法，当前仅转发英文字母、数字、空格和删除键，使用服务端键盘布局。手柄震动反馈暂不驱动手机振动。当前音频支持单声道或立体声、16/24/32 位 PCM 或 32 位浮点 PCM，其他格式显示错误；音频为服务端输出设备的未压缩系统混音。此版不提供远程画面、UDP 打洞或剪贴板。

从 Android 项目目录构建：

```sh
gradle assembleDebug
```

产物为 `android/app/build/outputs/apk/debug/app-debug.apk`。需要 Android SDK、与项目兼容的 Gradle 和 Android Gradle Plugin；这不是签名发布包。服务端的 TCP 协议无认证和加密，切勿直接暴露到公网。真实 Android 设备、Windows 声卡及游戏兼容性需实机验证。

在服务端电脑安装 ViGEmBus，然后在本子项目目录（`/mnt/AASC/subproject/remote-gamepad` 对应的工作目录）打开 PowerShell。项目此前位于 HIE 的 `subprojects/remote-gamepad`，现由 AASC 主仓库管理：

```powershell
dotnet run --project src/Server -- 0.0.0.0
```

`0.0.0.0` 表示监听所有 IPv4 网卡；也可指定某个本机 IPv4 地址。省略参数时只监听本机。服务端默认开启 **26760 控制端口**（手柄和键鼠）、**26761 音频端口**、**26762 聚合端口**（一条连接承载控制与音频）以及 **26763 画面端口**。普通直连需要 26760 和 26761；使用聚合模式只需要 26762，截图单独使用 26763。按需在服务端防火墙中允许所用端口。

服务端另提供独立画面端口 **26763**（控制端口加3）：使用 GDI 捕获 Windows 交互桌面的主显示器，并按请求输出 CPU 编码 JPEG。自定义控制端口大于 65532 时画面端口不可用。该单帧协议也可通过新版聚合连接转发。可在有 Python 3 的客户端直接调用：

```sh
python3 tools/capture-frame.py 192.168.1.101 --port 26763 --quality 85 --output frame.jpg
```

画质范围为 1–100。采集方式可用 `--capture bitblt|dxgi|wgc` 指定，编码方式可用 `--encoder cpu|gpu|default` 指定；`default` 使用窗口设置，不指定编码参数时仍保持旧版 CPU 默认值。例如：

```sh
python3 tools/capture-frame.py 192.168.1.101 --port 26763 --capture dxgi --encoder gpu --quality 85 --output frame.jpg
```

`gpu` 使用 NVIDIA CUDA 12 nvJPEG 实际编码，不是 CPU 编码或专用 JPEG 硬件编码；编码器探测会先实际编码小图。DXGI/WGC 与 GPU 模式依赖运行目录下的 `screen-worker` 组件；缺少组件或 CUDA 运行库时能力协商会显示不可用，显式请求不可用方式将报错。采集先拷贝到系统内存，编码时再上传显存，并非零拷贝，实际耗时需要实测。WGC/DXGI、GPU 及目标游戏目前尚未在 Windows 实机验证。

协议握手为 `VDF1`，随后以 4 字节小端长度加 UTF-8 JSON 交换能力和请求；帧响应元数据包含实际采集方式、编码、尺寸、序号与时间戳，之后为完整 JPEG 数据。当前仅支持单帧，没有视频流。服务端必须运行在已登录的交互桌面；受保护画面、独占游戏、显示设置切换和权限可能影响采集。此端口继承服务端监听地址，未加密且无认证，仅限可信网络；截图可能包含私人内容。

自定义控制端口时，音频端口为控制端口加 1，聚合端口为控制端口加 2。控制端口为 65534 或 65535 时聚合不可用；为 65535 时音频也不可用。

在连接了物理手柄的发送端电脑运行，将地址替换成服务端的地址：

```powershell
dotnet run --project src/Sender -- 192.168.1.10
```

只需填写服务端 IP，控制端口默认 26760，音频端口默认 26761，XInput 槽位默认 0。控制端会在 `settings.json` 中记住上次使用的地址；下次可直接运行 `dotnet Sender.dll`，不带 IP 时自动使用上次地址。手动传入新 IP 会更新记录；首次使用且没有记录时，交互式控制台会提示输入。此功能只记住地址，端口、XInput 槽位和 `--aggregate` 仍按启动参数或默认值确定。手柄和键鼠使用同一个控制端口，但在普通直连模式中仍是两条独立 TCP 连接。如需覆盖默认值，可在 IP 后依次填写控制端口和 XInput 槽位（0–3）；服务端也可在监听 IP 后填写控制端口。使用控制端界面的“退出”按钮、Q 或 Ctrl+Q 退出。发送端会在网络中断后自动重连；物理手柄断开时发送中性状态。服务端超过 1 秒未收到完整状态、连接断开或退出时会移除虚拟手柄。发送端连接中断或 1 秒未收到完整震动状态时会将两个马达归零。

## 聚合端口与 SSH 转发

聚合端口默认开放，不需要在服务端添加参数。普通直连仍按上面的方式使用；需要只转发一个端口时，在控制端电脑建立 SSH 转发，将示例中的用户名和 IP 换成游戏电脑上可登录 SSH 的账户和地址：

```powershell
ssh -N -L 26762:127.0.0.1:26762 用户名@游戏电脑IP
```

保持 SSH 命令运行，在另一个终端运行控制端：

```powershell
dotnet .\Sender.dll 127.0.0.1 --aggregate
```

服务端可以用 `dotnet .\Server.dll` 默认只监听本机，由同一台游戏电脑上的 SSH 服务连接聚合端口。SSH 服务需要事先配置并可登录；游戏服务端仍需运行在已登录的交互式 Windows 桌面，才能使用声音和键鼠注入。`--aggregate` 的端口参数表示实际连接的**聚合端口**，默认 26762；例如将本地转发端口改为 36762 后运行 `dotnet .\Sender.dll 127.0.0.1 36762 --aggregate`。可同时添加 `--relative`。

聚合模式通过一条 TCP 连接复用手柄、键鼠、声音、性能数据和单帧画面；连接中断时会释放已按住的输入并自动重连。新版连接时日志会显示“聚合截图入口 127.0.0.1:端口”，该端口每次运行可能变化。在控制端本机用下列命令，将端口替换为日志中的值即可通过同一聚合连接截图：

```sh
python3 tools/capture-frame.py 127.0.0.1 --port 日志中的截图端口 --output frame.jpg
```

新服务端同时接受旧 `VGM2` 客户端；新控制端会优先协商支持画面的 `VGM3`，若连接旧服务端则自动回退 `VGM2`，原有控制和声音仍可用，但聚合截图不可用。控制端与服务端均需新版才能使用聚合截图。共享 TCP 链路在丢包、拥塞或发送大图时可能同时增加声音和控制延迟；当前画面仍仅支持 JPEG 单帧，不是视频流。

## 服务端性能信息

控制端 TUI 每秒以横向进度条显示服务端 CPU、物理内存、GPU 和显存占用，并显示具体数值及前台进程 FPS。`#` 表示已用，`-` 表示剩余；百分比或总量不可用时用 `?` 标记进度条，不会误显示为零。性能数据复用现有控制端口；聚合模式依旧只转发聚合端口。断线或数据过期时数值显示 `--`。

CPU 为两次采样间的系统总占用；内存为系统物理内存。NVIDIA 显卡优先使用 `nvidia-smi` 的第一张 GPU 和专用显存数据。其他显卡尝试 Windows GPU 性能计数器：GPU 占用为所有 GPU 中最繁忙引擎的占用，显存为各适配器报告的专用显存用量之和；不支持读取总量时显示 `--`，不可用时不会显示虚构值。

CPU 和 GPU 行同时显示功耗（瓦特）。CPU 读取 LibreHardwareMonitor 的封装功耗；NVIDIA GPU 优先读取 `nvidia-smi` 的功耗，其他显卡尝试 LibreHardwareMonitor。硬件监控可能需要管理员权限和传感器驱动，硬件或驱动不支持时显示 `-- W`。在非 NVIDIA 显卡上，GPU 占用和显存计数器可能汇总多个适配器，功耗则来自检测到的单个显卡。

FPS 优先读取已运行的 RivaTuner Statistics Server（RTSS）为前台进程或其子进程提供的实时帧率；控制端标记 `RTSS`，无需修改 RTSS 或向游戏注入组件。RTSS 不可用时使用 [PresentMon 2.6.0](https://github.com/GameTechDev/PresentMon/releases/tag/v2.6.0) 的呈现事件，按服务端前台窗口进程及其子进程最近约 2 秒统计；优先显示前台进程，有多个交换链时采用最近样本最多的一条。若使用子进程的样本，控制端会标记。前台应用或其子进程没有可采集帧、实际渲染进程不在该进程树中，或权限不足时显示 `--`，不是显示器刷新率。请确保游戏窗口处于前台。服务端需要运行在已登录的交互式桌面；PresentMon 可能需要管理员权限或 Performance Log Users 组权限。

服务端发布目录包含经 SHA-256 校验的 `PresentMon.exe` 和其许可文件。源码仓库不存放该二进制；在新开发机发布前，可从项目目录运行 `powershell -ExecutionPolicy Bypass -File tools/get-presentmon.ps1` 下载官方版本。也可设置服务端环境变量 `REMOTE_GAMEPAD_PRESENTMON` 指向已有的兼容 PresentMon 可执行文件。未提供工具时其他指标仍可用，FPS 显示未找到工具。

键鼠首次使用默认关闭。在发送端按 **Ctrl+Esc** 同时开启键盘和鼠标，再按一次同时关闭；控制台会显示状态。控制端下次启动并首次连接时恢复上次的转发开关状态；如果上次开启，连接后键鼠将立即转发。开启期间键盘按键、鼠标按钮和滚轮发送到服务端，不在本机触发；Ctrl+Esc 用于切换，不会发送到服务端。支持左右键、中键、两个侧键及横向和纵向滚轮。关闭、断线或心跳超时后，服务端释放已接收的键盘和鼠标按键；同一次运行中断线重连后转发保持关闭，需重新按 Ctrl+Esc。要在发送端使用 Ctrl+C 退出，先关闭键鼠转发。

控制端使用终端界面显示连接状态和事件；鼠标或 Tab/Enter 可操作“绝对模式”“增量模式”和“退出”按钮。**先按 Ctrl+Esc 关闭键鼠转发，再点击模式按钮**；切换立即生效，无需断开重连。非交互式终端或输出重定向时自动使用普通日志，不显示按钮。

在 Windows Terminal 中，控制端会自动使用虚拟终端绘制方式，并在退出后恢复原来的终端设置。应用日志和终端控制序列分别处理；如遇终端鼠标兼容问题，可使用 Tab 和 Enter 操作按钮。

终端界面的“唤醒”发送 Wake-on-LAN 魔术包，“睡眠”让服务端进入睡眠并保留唤醒事件。控制端启动连接时也会尝试唤醒。请先用“设置 MAC”填写服务端有线网卡的 MAC 地址；局域网直连且服务端在线时会尝试通过 ARP 自动识别。唤醒包发往 UDP 7 和 9 端口，短暂重试三次，支持本地广播和与目标同网段的定向广播；实际唤醒需要目标网卡、驱动和 BIOS/UEFI 已启用 WOL。跨网段时需由网络设备转发 WOL，睡眠后的目标无法自行响应 SSH 转发。睡眠按钮仅表示服务端接受请求，实际能否睡眠取决于 Windows 权限和电源设置。

也可以在启动时传入 MAC，程序会将它保存到当前目标的设置中：

```powershell
dotnet Sender.dll 192.168.1.101 --mac 30-9C-23-6D-0D-BE
```

MAC 支持冒号、短横线或不带分隔符的写法，也可使用 `--mac=30-9C-23-6D-0D-BE`。聚合模式和自定义端口仍可与该参数一起使用。

“断开 60 秒后睡眠”开关只控制自动睡眠，默认关闭。开启后，服务端检测到自动电源连接断开会启动 60 秒倒计时；倒计时内重新连接会取消。主动关闭开关会通知服务端取消倒计时，如果网络已经中断而通知失败，界面会显示错误。手动睡眠期间不会因连接断开再安排一次自动睡眠。

上次地址、MAC 地址、自动睡眠、鼠标模式和键鼠转发状态统一保存在控制端 DLL 所在目录的 `settings.json`，其中各目标的开关独立保存。首次启动时会从同目录或旧的 `%LOCALAPPDATA%\RemoteGamepad` 目录读取 `wol.json`、`auto-power.json` 并合并到新文件；旧文件保留，新文件存在后不再读取它们。较早版本的 `settings.json` 也可直接读取。

睡眠命令复用现有控制端口，聚合模式同样经现有聚合连接传输；服务端和控制端均需更新。现有控制协议没有身份验证，能够访问控制端口或聚合端口的设备也能发出睡眠和输入指令，请仅在可信网络使用或通过 SSH 转发。

也可以通过启动参数设置初始鼠标模式：

```powershell
dotnet .\Sender.dll 192.168.1.10             # 恢复已保存模式，首次默认为绝对模式
dotnet .\Sender.dll 192.168.1.10 --absolute  # 显式选择绝对模式
dotnet .\Sender.dll 192.168.1.10 --relative  # 增量模式
```

启动参数指定的鼠标模式优先于保存值，并更新保存的模式。绝对模式将本地指针在整个虚拟桌面中的位置映射到服务端虚拟桌面，本地指针也会移动；它适合桌面操作，两端显示器排列或比例不同时位置可能有偏差。增量模式读取鼠标设备的原始相对位移，本地普通鼠标指针在转发开启时保持不动；它不受本地屏幕边缘限制。增量模式需要提供相对位移的鼠标设备；数位板等以绝对坐标报告的设备请先尝试绝对模式。驱动通过注入方式合成的鼠标事件可能被忽略；本程序不读取 WinTab 笔数据，也不传输压感和倾斜。服务端使用 Windows 模拟鼠标移动，可能受到服务端鼠标速度设置影响；直接读取原始设备或限制模拟输入的游戏不一定支持，需要实测。键鼠协议升级为 `VGK3`，请同时更新两端。

键鼠使用 Windows `SendInput`，需要服务端运行在交互式桌面；受 Windows 权限隔离限制，普通权限的服务端无法控制以管理员权限运行的程序，必要时以管理员身份运行服务端。Ctrl+Alt+Delete 等受系统保护的组合无法转发，目标程序使用原始输入、反作弊或更高权限时也可能无法接收。键盘布局、输入法由服务端决定。

普通模式下手柄、音频和键鼠各自连接并自动重连；聚合模式使用一条外部连接。音频从服务端默认播放设备的系统混音采集，在发送端默认播放设备播放；不传输麦克风，不会自动跟随会话中切换的默认设备，切换设备后请重启两端。两端在同一台电脑上运行会形成声音反馈，应使用两台电脑测试。

三个 TCP 端口均没有应用层加密和身份验证：连接者可以控制虚拟手柄、监听系统声音、向服务端输入键鼠或读取性能信息，网络中的其他人也可能读取传输的按键和前台进程名。**只在可信局域网、受保护的 VPN 或 SSH 隧道中使用，不要直接暴露到公网**。控制端口分别只处理一个手柄、一个键鼠和一个性能监控客户端；音频和聚合端口各处理一个客户端。直连和聚合的身份不绑定，抢占已有通道时后来的连接会被拒绝。

## WPF 图形控制端

WPF 和终端控制端发布到同一个 `publish/dll/sender` 目录，共用目录中的 `settings.json`，包括上次的 IP、各目标的 MAC、鼠标模式、键鼠转发和断线后自动睡眠设置。运行 WPF 版需要安装 .NET 6 x64 Desktop Runtime（`Microsoft.WindowsDesktop.App`）：

```powershell
dotnet .\Sender.Wpf.dll 192.168.1.101
dotnet .\Sender.Wpf.dll  # 使用上次的 IP
```

界面可设置 IP、端口、手柄编号和聚合模式，也可切换键鼠、鼠标模式，发送唤醒或睡眠请求。右上角按钮切换亮色和深色主题，所选主题保存在同一个 `settings.json` 中。使用方向键或 Tab / Shift+Tab 在控件间移动，按回车或空格操作按钮、开关和单选项；输入框按回车开始编辑，再按回车确认或 Esc 取消，编辑期间方向键移动光标。也可以用鼠标直接点击输入框编辑。开启键鼠转发时先按 Ctrl+Esc 关闭转发，才能在本地用键盘操作界面。命令行参数支持 `--mac`、`--aggregate`、`--relative` 和 `--absolute`；加 `--no-auto-connect` 可先打开界面再手动连接。

按 F1 可在窗口内查看快捷键：Alt+C 连接或断开，Alt+W 唤醒，Alt+S 睡眠（需确认），Alt+T 切换主题，Alt+I 切换键鼠转发，Alt+A 切换断线自动睡眠，Alt+1 / Alt+2 选择绝对 / 增量鼠标模式；Alt+H / Alt+M 定位到 IP / MAC 输入框，Alt+V 保存 MAC。Alt+F4 关闭窗口。输入框或按钮不可用时相应快捷键不会执行。

方向键按固定顺序循环：右 / 下移动到下一个可用控件，左 / 上移动到上一个，日志和滚动条不会困住焦点；如果焦点已经落到这些区域，再按方向键即可回到操作控件。

将 WPF 与终端版发布到同一目录：

```powershell
dotnet publish src/Sender -c Release -r win-x64 --self-contained false -p:UseAppHost=false -o publish/dll/sender
dotnet publish src/Sender.Wpf -c Release -r win-x64 --self-contained false -p:UseAppHost=false -o publish/dll/sender
```

## 运行已发布的 DLL

两台电脑需要安装 .NET 6 x64 运行时（包括此版本的 `Microsoft.NETCore.App`），服务端还需安装 ViGEmBus。将 `publish/dll/server` 和 `publish/dll/sender` 各自的整个目录分别复制到对应电脑，保留目录内的依赖文件。可用 `dotnet --list-runtimes` 查看已安装的运行时；仅安装更高版本的运行时不一定能运行该版本程序。

在各自目录中运行：

```powershell
# 服务端
dotnet .\Server.dll 0.0.0.0

# 发送端，替换为服务端的地址
dotnet .\Sender.dll 192.168.1.10
```

生成上述 DLL 发布目录的命令如下：

```powershell
dotnet publish src/Server -c Release -r win-x64 --self-contained false -p:UseAppHost=false -o publish/dll/server
dotnet publish src/Sender -c Release -r win-x64 --self-contained false -p:UseAppHost=false -o publish/dll/sender
```

如果本机 `dotnet` 未加入 PATH，可将命令中的 `dotnet` 换成 `dotnet.exe` 的完整路径。

## 自包含发布

在开发机分别执行（可将输出目录复制到对应电脑）：

```powershell
dotnet publish src/Server -c Release -r win-x64 --self-contained true -o publish/server
dotnet publish src/Sender -c Release -r win-x64 --self-contained true -o publish/sender
```

发布后分别运行 `Server.exe` 和 `Sender.exe`，参数与上面相同。自包含发布不需要目标机器安装 .NET，但服务端仍需 ViGEmBus。

## 当前范围

支持一个 XInput 手柄的方向键、按键、扳机、双摇杆和左右马达震动，不转发灯光或 Guide 键，也不支持 DirectInput 手柄。震动需要物理手柄及其驱动支持 XInput 震动。XInput 槽位可能因设备插拔而变化。同一台电脑同时运行两端时，注意不要让发送端读取服务端创建的虚拟手柄，以免产生反馈。

音频使用服务端默认播放设备的原始 PCM/浮点格式，未压缩；例如 48 kHz、32 位立体声约需 3.1 Mbit/s，不含网络开销。网络拥塞时可能丢弃缓存的音频或出现卡顿；延迟和带宽表现与 Sunshine 的压缩音频不同。不支持独占模式音频、设备选择或多客户端广播。

控制端口根据 `VGP2`、`VGK3` 或 `VGS1` 握手区分手柄、键鼠和性能；音频使用 `VGA1`，聚合连接使用 `VGM2` 或 `VGM3`。输入发送频率约 62.5 Hz。

## WPF 服务端窗口

Windows 上可运行 `Server.Wpf.dll`。窗口可填写监听 IP 和控制端口、设置默认采集和编码方式、启动或停止服务，查看端口与日志；默认只监听 `127.0.0.1`。局域网连接时可改为本机 IP 或 `0.0.0.0` 并配置防火墙。关闭窗口会停止服务并释放虚拟手柄。需要 ViGEmBus 和 .NET 6 x64 Desktop Runtime。服务协议无认证加密，仅限可信网络或受保护隧道。

```powershell
dotnet publish src/Server.Wpf -c Release -r win-x64 -p:SelfContained=false -p:PublishSelfContained=false -p:UseAppHost=false -o publish/dll/server-wpf
dotnet publish src/ScreenWorker -c Release -r win-x64 --self-contained true -o publish/dll/server-wpf/screen-worker
python tools/prepare-screen-cuda.py --output publish/dll/server-wpf/screen-worker
dotnet .\publish\dll\server-wpf\Server.Wpf.dll
```

将整个 `publish/dll/server-wpf` 目录复制到 Windows 电脑；Windows 需要兼容 CUDA 12.3 的 NVIDIA 驱动。独立采集组件自包含 .NET 10，不要求服务端另行安装该运行时；它使用 LGPL-2.1 的 ScreenCapture.NET，许可文本在 `docs/licenses/ScreenCapture.NET-LICENSE.txt`，NVIDIA 分发包许可文本放在组件目录。可选的 PresentMon 程序与许可证按原服务端发布规则准备。命令行服务端也可将同一个 `screen-worker` 子目录放到其可执行目录。命令行与 WPF 不要同时监听同一端口。

## 集成测试

Windows 上安装 ViGEmBus 并确保至少有两个空闲 XInput 槽位，然后在子项目目录运行：

```powershell
dotnet build src/Server
dotnet build src/Sender
dotnet run --project tests/Integration -- (Get-Command dotnet).Source $PWD
```

测试创建两个虚拟手柄，验证输入和双马达震动传输，以及连接断开后的马达归零；它使用本机 TCP 端口 29670。实体手柄和游戏仍需实际测试。

音频测试需要可用的默认播放设备，会短暂播放低音量测试音，并使用本机 TCP 端口 29672–29674 和 29677：

```powershell
dotnet build tests/AudioIntegration
dotnet run --project tests/AudioIntegration -- (Get-Command dotnet).Source $PWD
```

它分别验证服务端采集并传输非静音数据，以及发送端播放接收到的数据；两台实体电脑之间仍需实际测试。

键鼠测试使用本机 TCP 端口 29690–29692，在交互式桌面注入并释放 F24 和鼠标中键、移动并恢复鼠标，验证共享开关、原始输入注册和数据解析、两种移动帧的注入、滚轮和超时释放。自动测试不包含真实鼠标硬件的原始事件：

```powershell
dotnet build tests/KeyboardIntegration
dotnet run --project tests/KeyboardIntegration -- (Get-Command dotnet).Source $PWD
```

聚合测试使用本机 TCP 端口 29720–29722 和一个临时本地转发端口，验证三路复用、断线释放及自动重连；它模拟 TCP 端口转发，不启动 SSH：

```powershell
dotnet build tests/AggregateIntegration
dotnet run --project tests/AggregateIntegration -- (Get-Command dotnet).Source $PWD
```

性能测试验证 FPS 数据解析、前台进程切换、Windows GPU 计数器，以及直连和聚合性能通道：

```powershell
dotnet build src/Server
dotnet build tests/FpsStub -r win-x64
dotnet build tests/TelemetryIntegration
dotnet run --project tests/TelemetryIntegration -- (Get-Command dotnet).Source $PWD
```
