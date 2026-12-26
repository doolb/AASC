# Windows 一体安装

## 安装或重装

目标环境为 Windows 10/11 x64、.NET Framework 4.7.1 或更高版本、Windows PowerShell 5.1。安装时使用当前桌面账号批准管理员权限。目标机无需 Node.js、开发 SDK 或另行下载插件。

1. 用平时运行 Streamer 的账号双击 `VirtualDesktop.Streamer.AASC.Setup.exe`。安装时会重启正在运行的 Streamer，请先保存工作并结束串流。
2. 核对**宿主程序目录**。新电脑默认使用系统 Program Files 下的 `Virtual Desktop Streamer`，可以浏览或直接输入其他本地空文件夹。已安装时使用系统登记的实际目录。向导不会迁移已登记的服务、驱动和宿主。
3. 核对**插件 Data 目录**。此处就是保存 `host.json` 的最终文件夹。换 EXE 位置不会改变这个目录。希望沿用原账号、设备绑定和令牌时保留原位置。
4. 全新安装时可取消“允许同一局域网的设备连接”，仅在本机使用。已有配置会保留原监听设置和启用清单。点击“开始安装”并通过 Windows 权限提示。
5. 等待原版、插件及校验阶段完成。若提示需要重启，重启 Windows 后再次双击同一文件，核对原先选定的两个目录再继续。安装成功后可用“查看安装报告和备份”定位此次记录。

安装器内置指定的 `VirtualDesktop.Streamer.Setup.exe` 1.34.19.0，调用原程序处理驱动和服务。`/exenoupdates` 只跳过此次原版安装程序的更新检查，安装后的更新设置不变。原版如要求其他系统依赖，仍由原版处理。

本地生成的安装器未签名。插件接入需要使用修改过的宿主 EXE 副本，原厂签名不能用于验证该副本。此次修复了主桌面编码器配置转发。安装器遇到旧媒体引导 `d0004366…` 或旧一体包引导 `8504486e…` 时会先备份再替换为 `ec7b7283…`，安装报告中记为 `upgrade`。已经是新版时复用 EXE，未知版本停止安装。实际校验使用完整 SHA-256。插件部署阶段不会另行替换采集服务、驱动文件或改动原版授权逻辑。

## 数据和网络

| 电脑现状 | 插件 Data | 配套 Tools |
| --- | --- | --- |
| 已配置用户变量 | 使用 `VD_PLUGIN_HOME` 的实际位置 | 优先使用现有 BrowserMedia 对应的 Tools |
| 已有 SteamDeck 布局 | `D:\AASC\VirtualDesktopStreamer` | `D:\AASC\Tools` |
| 无旧配置的默认值 | `D:\AASC-Data\VirtualDesktopStreamer` | `D:\AASC-Data\Tools` |
| 手动选择全新位置，如 `E:\VR\插件` | `E:\VR\插件` | `E:\VR\Tools` |

没有用户变量时，会探测历史 AppData 和上述两个 D 盘目录。目录联接解析为实际位置并去重。只找到一个时直接预填，多个路径并存时请明确选择。无 D 盘时手动选择可用的本地目录。EXE、Data 和 Tools 目录应互相独立。

安装器不会把现有数据搬进新选目录。手动切换只会更改当前用户的 `VD_PLUGIN_HOME`。如切错目录，可重开安装器并重新选择原来的插件主目录。已有 `host.json`、`admin-token.txt` 和 `enabled.json` 保持原内容，`data\remote-gamepad\remote-gamepad.json` 仅对齐运行路径并补足缺失的默认端口。使用完整插件包的设备继续使用 `current.json` 指向的版本。

新装默认启用 `plugin-dashboard` 和 `remote-gamepad`，在目标机生成随机管理令牌。默认管理入口为 `http://127.0.0.1:38890/`，媒体入口为 `http://127.0.0.1:38960/`。已有自定义端口请以原配置为准。管理令牌文件在 Data 下，请勿上传或转发。

局域网访问默认开启。启用时为当前用户补充所需的 HTTP 监听权限，并为相应 TCP 端口和 BrowserMedia 的 UDP 连接添加仅限本地子网的防火墙规则。已停用插件保持停用。管理服务原先停用时，仅检查宿主进程能否保持运行，不进行管理接口校验。

## AppData 下的三个目录是否要一起安装

只装宿主和插件时，直接运行安装器即可。`%LOCALAPPDATA%\AASC` 下这些目录都不需要手动复制。

| 目录 | 用途 | 一体安装器的处理 |
| --- | --- | --- |
| `Tools` | 媒体、控制等辅助程序，也可能有其他工具 | 自动部署所需的 `BrowserMedia` 和 `StreamerPlugins`，不整包复制旧目录 |
| `VDClient` | Windows 控制端的设备记录、偏好、绑定身份及日志 | 不附带个人数据。客户端按需创建，宿主公网绑定也可能创建 `logs\relay.log` |
| `VDClientWebView` | 旧版 Windows 客户端的 WebView2 用户数据与缓存 | 当前原生 WPF 客户端和宿主均不依赖此目录 |

插件 Data 选择原来的 `VirtualDesktopStreamer` 目录或自定义插件主目录。可用 `Win+R` 输入 `%VD_PLUGIN_HOME%` 查看已配置的位置。需要在这台电脑上控制其他宿主时，再单独安装 Windows 客户端。保留已有的 `VDClient`，避免丢失绑定。

## 安装未完成时

- **检测到其他版本或登记目录冲突**。查看 Windows 中的安装信息，选择已登记的原目录。向导只接受核对过的 1.34.19.0 原版和兼容插件宿主，不会强制覆盖未知 EXE 或降级。
- **配置不完整或令牌不匹配**。先确认所选目录直接包含原来的 `host.json` 与 `admin-token.txt`。不要删除旧目录或随意替换管理令牌。
- **提示取消或重启**。原版未完成时，向导不会继续安装插件。另一个 Windows 安装任务占用时，等其结束后再重试。
- **插件验证失败**。向导会尝试恢复本次修改的二进制、媒体配置、用户变量、网络规则和启动状态。首次安装完成的原版及其驱动会保留。确认报告中的 `rollback` 后再重试。

每次备份位于 `%ProgramData%\AASC\StreamerSetup\<时间与任务编号>\`。`install.json` 汇总阶段与结果，`original.log` 只在执行原包时生成。`data.json` 和 `binaries.json` 分别记录数据与二进制部署。`binaries-*\restore.json` 将各个 `.bak` 关联到原始路径。已有媒体配置另存为 `remote-gamepad.before.json`，可能包含私人设置，备份目录仅供本机恢复。

自动恢复失败时，退出 Streamer，按**同一次**备份的 `restore.json` 逐项核对。仅将 `existed=true` 的文件从对应 `saved` 恢复至 `target`。`existed=false` 表示当时没有这个文件，清理前须确认它仍是本次新增内容。媒体配置可用同次备份恢复。不要删除整个 Data、Tools 或原厂目录。

## 从仓库构建

在 `subproject/virtual-desktop-streamer` 下执行。构建机需有仓库 Node.js 依赖、.NET 10 SDK、匹配的原厂安装材料、客户端协议程序集和项目内的配套工具。

```sh
npm run package:installer -- \
  --setup "/path/to/VirtualDesktop.Streamer.Setup.exe" \
  --factory-exe "/path/to/VirtualDesktop.Streamer-src.exe" \
  --assemblies "/path/to/verified/assemblies"
```

`--factory-exe` 是同一版原包解出的未修改 `VirtualDesktop.Streamer.exe`，本地也可命名为 `VirtualDesktop.Streamer-src.exe`。必须与[任务文档中的摘要](../task/2026-12-26_Windows宿主与插件一体安装.md)一致。可通过 `VD_STREAMER_SOURCE` 指定原材料根目录，`VD_LAN_ASSEMBLIES` 指定协议目录。已有标准本地布局时直接运行 `npm run package:installer`。

成品为 `artifacts/installer/VirtualDesktop.Streamer.AASC.Setup.exe`。同目录 `installer-build.json` 记录 SHA-256、大小和组件版本，仅用于构建核对，无需带到目标机。成品含原厂程序和运行库，只在授权范围内使用，禁止将这些二进制加入仓库。

在 Windows PowerShell 下可以只验证内嵌资源。命令正常结束且返回 `0` 表示通过，不执行安装。

```powershell
$setup = '.\VirtualDesktop.Streamer.AASC.Setup.exe'
(Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
(Start-Process -FilePath $setup -ArgumentList '--verify' -Wait -PassThru).ExitCode
```

参见[安装设计](../design/windows-installer.md)、[流程伪代码](../spec/windows-installer.md)和[自测记录](../self-test.md)。
