# Virtual Desktop Streamer 插件扩展

以用户现有 `VirtualDesktop.Streamer.exe` **1.34.19.0** 为输入，编译自有插件 SDK、宿主和版本受限的 IL 补丁器，生成独立修改副本，保留输入原件。当前实现认证上传、启用、停用及重启恢复。**浏览器原生音视频、无视频连接尚未实现；本轮没有 Linux 中转。**

厂商完整反编译工程仍无法普通编译；本工程直接补丁原始 IL。厂商二进制、反编译文件和产物只保存在被 Git 忽略的 `artifacts/`。

旧 `artifacts/plugin-host-v2` 产物在 Windows 初始化时崩溃，不能部署。当前补丁器已增加原元数据表、方法体及嵌入资源保护，使用新的输出目录重新生成。

2026-11-26 已在 `192.168.1.101` 部署并验证本机 `artifacts/plugin-host-v3`：窗口持续运行，实际进程的认证上传、插件真实域启停和生命周期记录通过。旧客户端音视频与输入仍需单独回归。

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

默认地址 `http://127.0.0.1:38890/`。远程必须显式 HTTPS 主机，管理员另行配置 Windows 证书绑定、URL ACL 和防火墙。拒绝远程明文 HTTP、通配主机和所有网卡监听。本工程没有向 AASC 主服务增加 HTTP 配置接口。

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

## 验证与研究

```sh
npm test -- '/你的/原始/VirtualDesktop.Streamer.exe'
npm run research:protocol -- '/你的/原始/VirtualDesktop.Streamer.exe'
# 只在 Windows 上运行真实 Framework AppDomain 和示例插件：
npm run test:windows
# Windows 上验证已经部署的 Streamer 实际进程：
npm run test:streamer:windows -- -StreamerPath "C:\Program Files\Virtual Desktop Streamer\VirtualDesktop.Streamer.exe" -PluginPath "examples\DiagnosticPlugin\bin\Release\net471\Aasc.Streamer.Example.Diagnostics.dll" -ReportPath "artifacts\streamer-windows-test.json"
```

Linux 自测使用真实 HTTP 接口覆盖认证、上传和持久化，生命周期使用替身；真实 EXE 自测校验元数据、方法体、资源、输入保护及重复构建。Windows `test:windows` 验证独立实际域；`test:streamer:windows` 临时关闭指定实例，以随机令牌和随机回环端口启动测试实例，实际上传/启用/停用示例，finally 关闭监听、禁用测试配置、恢复原进程环境并正常打开程序。报告不保存令牌。脚本以 UTF-8 BOM 保存以兼容 Windows PowerShell 5.1。

本次已通过 Windows 启动及管理进程内测试；尚未验证旧客户端连接、视频、音频和控制。调试机已部署 [dnSpyEx 6.6.0 Framework 便携版](https://github.com/dnSpyEx/dnSpy/releases/tag/v6.6.0) 到 `D:\AASC-Tools\dnSpyEx-6.6.0\dnSpy.exe`，通过已有 remote-gamepad 操作。

见 [协议研究](docs/design/no-video-protocol.md)、[伪代码](docs/spec/plugin-host.md)、[待办](docs/todo.md)。SDK 当前只提供生命周期和数据目录，没有主域采集器桥接 API。

## 可选反编译实验

ILSpy 9.1.0.7988 用于本地研究；规范化名称可能改变反射或运行行为，不能作为发布程序：

```sh
dotnet build tools/MetadataNormalize/MetadataNormalize.csproj -c Release
dotnet tools/MetadataNormalize/bin/Release/net10.0/MetadataNormalize.dll '/原始/VirtualDesktop.Streamer.exe' artifacts/normalized-new/VirtualDesktop.Streamer.exe
ILSPYCMD=/工具路径/ilspycmd VD_STREAMER_DEPENDENCIES='/原始安装目录' npm run export -- artifacts/normalized-new/VirtualDesktop.Streamer.exe artifacts/export-new
npm run build:export -- artifacts/export-new/VirtualDesktop.Streamer.csproj
```

可通过 `VD_NET471_REFERENCES` 指定 Framework 引用目录。规范化全量工程当前有 1850 个构建错误，见 [任务记录](docs/task/2026-11-26_导出与编译Streamer.md)。
