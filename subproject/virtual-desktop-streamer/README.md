# Virtual Desktop Streamer 插件扩展

## Windows 一体安装

在目标电脑上直接双击 `VirtualDesktop.Streamer.AASC.Setup.exe`，核对宿主程序目录与插件 Data 目录，点击“开始安装”。向导会使用内置的 1.34.19.0 原版安装程序，仅跳过安装时的更新检查。已有兼容宿主可直接部署插件。

默认保留当前 `VD_PLUGIN_HOME`，无现有配置时使用 `D:\AASC-Data\VirtualDesktopStreamer`。更改程序目录不会搬迁插件数据。安装器和插件引导副本均为本地构建，原版 EXE 会先备份。详见[使用、构建与恢复](docs/usage/windows-installer.md)。

## 插件工程

以用户现有 `VirtualDesktop.Streamer.exe` **1.34.19.0** 为输入，编译自有插件 SDK、宿主和版本受限的 IL 补丁器，生成独立修改副本，保留输入原件。当前实现认证插件管理、状态网页，以及复用宿主的无视频音频/键鼠/手柄网页插件。现已接入宿主原码流网页视频及三端统一入口，没有 Linux 中转。

厂商完整反编译工程仍无法普通编译；本工程直接补丁原始 IL。厂商二进制、反编译文件和产物只保存在被 Git 忽略的 `artifacts/`。

旧 `artifacts/plugin-host-v2` 产物在 Windows 初始化时崩溃，不能部署。当前补丁器已增加原元数据表、方法体及嵌入资源保护，使用新的输出目录重新生成。

2026-11-26 已在 `192.168.1.101` 部署并验证本机 `artifacts/plugin-host-v3`：窗口持续运行，实际进程的认证上传、插件真实域启停和生命周期记录通过。现已升级为下述媒体补丁；旧客户端完整媒体仍需单独回归。

## 构建与修改副本

需要 Node.js/npm 和 .NET SDK 10。宿主、SDK、示例使用 .NET Framework 4.7.1；引用程序集通过 NuGet 还原，补丁工具及 Linux 自测使用 .NET 10。在本子工程目录执行：

```sh
npm run build
npm test -- '/你的/原始/VirtualDesktop.Streamer.exe'
npm run inspect -- '/你的/原始/VirtualDesktop.Streamer.exe'
npm run patch -- '/你的/原始/VirtualDesktop.Streamer.exe' src/Plugin.Host/bin/Release/net471 artifacts/my-plugin-build
```

只接受 SHA-256 `8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51`，同时核对程序集名称、版本和启动入口。拒绝已有输出目录、重复修改副本、符号链接及不兼容的宿主。

写出使用 dnlib 4.5.0 的元数据保留模式，引导类型追加至末尾；逐列检查原元数据的 RID、身份字段和堆偏移（方法 RVA 可变），并检查原方法体和嵌入资源。保护检查失败时拒绝生成最终目录。

生成：

- `VirtualDesktop.Streamer.exe`：保持原程序要求的文件名。
- `Aasc.Streamer.Plugin.Host.dll`、`Aasc.Streamer.Plugin.Sdk.dll`。
- `patch-manifest.json`：输入、输出、宿主和 SDK 哈希及验证边界。

输出不含其他厂商依赖。Windows 部署时先把**完整安装目录复制到一个全新目录**，再将以上四个文件覆盖到这个新副本；保留原安装目录与原 EXE。不要仅启动孤立 EXE。程序仍依赖原 Windows 服务、驱动和资源。

修改副本不再具有有效的厂商 Authenticode 签名。引导调用位于原有 StreamerManager 初始化成功之后，重复实例、退出参数和安装失败等提前退出路径不启动插件。引导使用反射并捕获加载异常，宿主缺失时继续原启动路径。补丁写出后重新核对原入口指令、分支和异常区域；不能据此保证整个 Windows 程序已经运行验证。

## 配置及插件管理

```sh
npm run init -- '/私有路径/vd-plugin-data'
```

命令生成 `host.json` 和 `admin-token.txt`，拒绝覆盖已有目录，不输出令牌；配置只保存令牌 SHA-256，管理默认关闭。Windows 上应将目录 ACL 限定为运行 Streamer 的用户和管理员，插件以该用户的权限运行。

设置进程环境变量 `VD_PLUGIN_HOME` 指向该目录，将 `host.json` 的 `enabled` 改为 `true`，再启动修改副本。未设置环境变量时使用 `%LOCALAPPDATA%\AASC\VirtualDesktopStreamer`。配置在启动时读取，修改后重启。

默认地址 `http://127.0.0.1:38890/`，`allowLanHttp` 默认 false。局域网 HTTP 需显式开启该选项，并将 prefix 配置为私有 IPv4 地址，例如 `http://192.168.1.101:38890/`；同时保留同端口的 127.0.0.1 入口。HTTP 私网范围为 10/8、172.16/12、192.168/16，拒绝域名、公网、通配和所有网卡 HTTP 绑定。HTTPS 保留原有显式主机规则，证书绑定与 URL ACL 由管理员配置。本工程没有向 AASC 主服务增加 HTTP 配置接口。

Windows PowerShell 管理示例：

```powershell
$pluginHome = 'C:\你的私有目录\vd-plugin-data'
$env:VD_PLUGIN_HOME = $pluginHome
$headers = @{ Authorization = 'Bearer ' + (Get-Content "$pluginHome\admin-token.txt" -Raw).Trim() }
$base = 'http://127.0.0.1:38890'
$dll = (Resolve-Path 'examples\DiagnosticPlugin\bin\Release\net471\Aasc.Streamer.Example.Diagnostics.dll').Path
$headers['X-Content-SHA256'] = (Get-FileHash $dll -Algorithm SHA256).Hash.ToLowerInvariant()
Invoke-RestMethod "$base/plugins/diagnostics" -Method Put -Headers $headers -InFile $dll -ContentType 'application/octet-stream'
Invoke-RestMethod "$base/plugins/diagnostics/enable" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"type":"plugin.enable"}'
Invoke-RestMethod "$base/plugins" -Headers $headers
Invoke-RestMethod "$base/plugins/diagnostics/disable" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"type":"plugin.disable"}'
```

示例在 `data/diagnostics/lifecycle.log` 写 Start/Stop。接口返回权威插件状态。ID 仅允许小写字母、数字和短横线，以字母开头，最多 64 字符。上传默认最大 16 MiB，要求 Content-Length、`application/octet-stream` 和 `X-Content-SHA256`；只接收单个托管 DLL，唯一公开接口实现在独立域启用时检查。插件引用本工程 SDK 的 net471 版本；本版未提供依赖包上传。

启用清单中的插件必须先停用才能替换。启用状态写入失败会回滚实例；卸载失败保留实例及错误状态，允许重试停用。AppDomain 管理生命周期及影子复制，**不是安全沙箱**。只启用信任的插件，Start/Stop 应及时返回；当前不承诺强制终止任意阻塞代码。

## 管理网页插件

`plugins/PluginDashboard` 编译为 `Aasc.Streamer.Plugin.Dashboard.dll`，以 ID `plugin-dashboard` 通过相同的上传与启用 API 安装，或者在停止 Streamer 时复制到私有配置目录的 `plugins/plugin-dashboard.dll`，并在 `enabled.json` 的 `enabled` 数组中加入该 ID。不要覆盖已有的其他插件清单。Host 与 SDK DLL 也需使用本次构建版本，EXE 无需重新补丁。

启动后在 **Windows 本机浏览器**打开 `http://127.0.0.1:38890/`，自动跳转 `/web/plugin-dashboard/`。输入私有目录的 `admin-token.txt` 内容登录，每三分钟查看 `id / installed / enabled / running / error`。网页提供状态查看和令牌设置，启停和上传仍使用原 API。网页本身也显示为运行插件，停用后其入口返回 404；重新启用或重启恢复后重新可用。根入口不可用时仍可通过认证 API 恢复插件。

页面没有内置令牌，不在 URL、浏览器存储或日志保存令牌；刷新页面后重新登录，断线时清空过期状态。公开页面只包含静态登录资源，插件状态必须认证才能读取。可以显式启用局域网 HTTP，或使用 HTTPS。

对已验收的 `plugin-host-v3` 安装，可在 Windows 子工程目录执行：

```powershell
npm run install:dashboard:windows -- -ReportPath "D:\TEMP\dashboard-install.json" -OpenBrowser
# 开放局域网 HTTP，Windows 防火墙允许本地子网所有设备访问：
npm run install:dashboard:windows -- -ReportPath "D:\TEMP\dashboard-lan.json" -ListenerPrefix "http://192.168.1.101:38890/" -AllowLanHttp
```

脚本仅接受已验收补丁 EXE 哈希，备份 Host/SDK、网页插件与配置，保留原 EXE，不覆盖其他插件。创建或复用私有令牌，保留未显式指定的监听配置，重启验证页面及认证状态。局域网 HTTP 模式会检查网卡拥有目标 IP，并为目标 IP/端口建立 `LocalSubnet` 入站防火墙规则，覆盖所有网络配置文件；已有同名规则不匹配时停止。失败移除本次新建规则、恢复旧文件并重新打开程序。令牌不匹配时停止，报告不包含令牌。

其他设备访问 `http://192.168.1.101:38890/` 后，使用 Windows 私有目录中的令牌登录。从另一台装有本工程及 Chromium 测试依赖的机器验证直连：

```sh
npm run test:lan -- http://192.168.1.101:38890/ /私有路径/admin-token.txt
```

测试读取指定私有令牌文件到内存，验证页面、认证边界、实际插件状态与浏览器自动刷新，不打印令牌。实际跨机验收时使用预先建立的 0600 临时文件，并在结束后删除。

其他插件可额外实现 `IPluginWebProvider.GetPage(relativePath)`，返回可序列化的 `PluginWebPage` 或 null。路由固定在 `/web/{插件ID}/`，只接受公开静态 GET 资源，媒体类型限 HTML/CSS/JavaScript、UTF-8 最大 1 MiB。不得返回用户数据；敏感数据需认证 API。Host 统一设置安全响应头，域卸载后撤销路由。旧 `IStreamerPlugin` 生命周期接口保持不变。

## 无视频音频与控制插件

已在 192.168.1.101 部署 `plugins/RemoteGamepad`，直接打开 **http://192.168.1.101:38960/**，Windows 本机也可使用 `http://127.0.0.1:38960/`。输入现有管理令牌连接，点击“播放系统音频”。网页提供鼠标区域、可选键盘和虚拟手柄。也可访问管理路由 `http://192.168.1.101:38890/web/remote-gamepad/`。管理状态入口仍为 38890，当前 `plugin-dashboard` 与 `remote-gamepad` 都已启用。

插件通过主域 SDK 代理复用原厂采集和输入服务，不依赖独立 remote-gamepad 服务端。首次连接先认证，音频为 PCM16LE / 48000 Hz / 双声道；断线、失焦和停用释放输入。端口从私有目录 `data/remote-gamepad/remote-gamepad.json` 读取，默认 38960，修改后停用/重启插件；未新增 HTTP 配置接口。管理令牌仍位于 `%LOCALAPPDATA%\AASC\VirtualDesktopStreamer\admin-token.txt`，此页不内置或持久化令牌。

需要 `patch-media` 生成的版本限定 EXE，普通启动补丁不足以提供媒体接口。仅使用已审计的原厂输入 Server 版本；未知版本拒绝注入。生成与 Windows 部署示例：

```sh
npm run patch:media -- '/你的/原始/VirtualDesktop.Streamer.exe' src/Plugin.Host/bin/Release/net471 artifacts/my-media-build
```

```powershell
npm run install:media:windows -- -MediaDirectory artifacts/my-media-build -ReportPath D:/AASC-Tools/media-install.json
npm run test:media:windows -- -ReportPath D:/AASC-Tools/media-test.json
```

部署脚本校验补丁目录 EXE/Host/SDK 摘要，备份精确替换文件到 D 盘、保留原件和令牌、启动并验证两个网页；失败回滚。源码和产物配套使用，修改 Host/SDK 后重新生成全新补丁目录。测试脚本会短暂移动鼠标、注入 F13/F14 和虚拟手柄，并播放短促低幅度音频，请保持 Windows 桌面空闲。

在另一台已安装 Chromium 测试依赖的设备执行网页验收（主机需有音频播放，或配合 Windows 音频自测）：

```sh
npm run test:media:web -- http://192.168.1.101:38890/web/remote-gamepad/ /私有路径/admin-token.txt
```

实际键鼠、全部 XInput 字段、断线释放、系统音频、真实插件域及 39 到 101 的网页媒体验证均通过。首版与原生完整媒体互斥；原生会话开始时回收插件资源。原生完整 VR 客户端尚待回归。现已增加震动、浏览器物理手柄采集、宿主截图和插件内原码流网页适配；旧 remote-gamepad TCP 客户端与多显示器选择不作为本次新增能力。见[设计](docs/design/remote-gamepad-plugin.md)及[实施结果](docs/task/20261126_宿主音频控制插件.md)。

## 验证与研究

```sh
npm test -- '/你的/原始/VirtualDesktop.Streamer.exe'
npm run research:protocol -- '/你的/原始/VirtualDesktop.Streamer.exe'
# 先 npm test 构建测试入口，再运行真实 Chromium 登录与状态刷新检查：
npm run test:web
# 只在 Windows 上运行真实 Framework AppDomain 和示例插件：
npm run test:windows
# Windows 已部署程序的 Chromium 网页验收（需要本工程 npm 依赖）：
# 默认查找 Edge；其他 Chromium 浏览器可设置 $env:VD_BROWSER_PATH 为程序路径。
npm run test:web:streamer:windows -- "D:\TEMP\dashboard-browser.json" "D:\TEMP\dashboard-browser.png"
# Windows 上验证已经部署的 Streamer 实际进程：
npm run test:streamer:windows -- -StreamerPath "C:\Program Files\Virtual Desktop Streamer\VirtualDesktop.Streamer.exe" -PluginPath "examples\DiagnosticPlugin\bin\Release\net471\Aasc.Streamer.Example.Diagnostics.dll" -ReportPath "artifacts\streamer-windows-test.json"
```

Linux 自测使用真实 HTTP 接口覆盖认证、上传和持久化，生命周期使用替身；`test:web` 通过真实 Chromium 验证登录、自动刷新、XSS、断线、退出及手机布局。真实 EXE 自测校验元数据、方法体、资源、输入保护及重复构建。Windows `test:windows` 验证独立实际域及网页跨域序列化、401 认证、停用撤销与恢复；`test:web:streamer:windows` 使用已安装的 Chromium 浏览器和独立临时配置验证已部署程序的网页登录/状态/自动刷新/退出，结束关闭测试浏览器，不改变用户浏览器配置。`test:streamer:windows` 临时关闭指定实例，以随机令牌和随机回环端口启动测试实例，实际上传/启用/停用示例，finally 关闭监听、禁用测试配置、恢复原进程环境并正常打开程序。报告不保存令牌。PowerShell 脚本以 UTF-8 BOM 保存以兼容 Windows PowerShell 5.1。

当前已通过 Windows 启动、插件管理及媒体回归；原厂完整头显客户端兼容矩阵仍待验证。调试机已部署 [dnSpyEx 6.6.0 Framework 便携版](https://github.com/dnSpyEx/dnSpy/releases/tag/v6.6.0) 到 `D:\AASC-Tools\dnSpyEx-6.6.0\dnSpy.exe`，通过已有 remote-gamepad 操作。

见 [协议研究](docs/design/no-video-protocol.md)、[管理页设计](docs/design/plugin-dashboard.md)、[伪代码](docs/spec/plugin-host.md)、[待办](docs/todo.md)。SDK 提供生命周期、数据目录及可选静态网页能力，没有主域采集器桥接 API。

## 可选反编译实验

ILSpy 9.1.0.7988 用于本地研究；规范化名称可能改变反射或运行行为，不能作为发布程序：

```sh
dotnet build tools/MetadataNormalize/MetadataNormalize.csproj -c Release
dotnet tools/MetadataNormalize/bin/Release/net10.0/MetadataNormalize.dll '/原始/VirtualDesktop.Streamer.exe' artifacts/normalized-new/VirtualDesktop.Streamer.exe
ILSPYCMD=/工具路径/ilspycmd VD_STREAMER_DEPENDENCIES='/原始安装目录' npm run export -- artifacts/normalized-new/VirtualDesktop.Streamer.exe artifacts/export-new
npm run build:export -- artifacts/export-new/VirtualDesktop.Streamer.csproj
```

可通过 `VD_NET471_REFERENCES` 指定 Framework 引用目录。规范化全量工程当前有 1850 个构建错误，见 [任务记录](docs/task/2026-11-26_导出与编译Streamer.md)。

## 三端统一入口

已接入宿主截图、震动、输入增强、性能/功耗监控和电源状态机，客户端统一到 `../virtual-desktop-client`。网页 `http://192.168.1.101:38960/` 使用原管理令牌，管理页仍为 38890。画面采集来自宿主；连续视频走原协议，网页在 Windows 插件内把宿主 H.264 封装为 fMP4，没有 Linux 中转。构建、部署、协议和硬件限制见 [统一入口说明](docs/usage/unified-client.md)。


## 用户自设 Token

管理页已提供“设置连接令牌”，可自行输入非空短值、长值或中文，首尾空格会保留。保存后管理与媒体认证共用该值，服务端重启仍使用同一个；客户端重新打开仍需输入。设置经现有已认证 WS config.set，不另建 HTTP 保存接口；已有连接保留，新连接使用新值。本机 127.0.0.1 仍免令牌，可主动查看当前值。空值暂按未设置，通用 HTTP/WS 容量限制保留。也可初始化新目录时用 `npm run init -- <私有目录> --token-file <自己的私有令牌文件>`，不在命令行暴露原文。

Windows 原生 H.264 播放器已部署，详见 [客户端使用说明](../virtual-desktop-client/docs/usage.md)；客户端不再依赖 FFmpeg/厂商 DLL/Core，服务器适配组件保持现有流程。验证入口见 [自测](docs/self-test.md)。


## 普通网页 WebRTC

普通浏览器已使用 WebRTC H.264/Opus，入口仍为 `http://192.168.1.101:38960/`；WPF 保留现有播放器，Android 保留现有原生流程。宿主采集/编码与原协议桥接继续使用，认证/控制/配置仍走现有 WS；服务端现有 Core/DLL/FFmpeg 不在本次删除范围。WebRTC 组件由插件拥有生命周期，无独立 HTTP 服务或 Linux 中转。构建、独立部署、编码兼容与 Windows/跨机器验证见 [使用说明](docs/usage/unified-client.md#普通网页-webrtc)。

普通网页现支持300KB/s低带宽档位，重连保留、下次启动视频生效；视频目标最高1.5Mbps、Opus48kbps、请求30fps，接收反馈可降低宿主码率，画面继续来自宿主。保留宿主实际分辨率与WPF/Android既有入口。构建成套媒体组件前，先在virtual-desktop-client运行 `npm run publish:browser-core`，再执行本项目 `npm run publish:browser-media` 和 `npm run package:browser-media`；详见[使用说明](docs/usage/unified-client.md)。

监听配置改为 `listen-address` 与 `port`，支持 `0.0.0.0`；旧 `prefix` 保留读取兼容。配置示例及旧格式迁移见 [使用说明](docs/usage.md#listen-address-与-port2026-11-28)。
