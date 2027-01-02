# Windows 宿主与插件一体安装

**已实现并完成本地验证。** `VirtualDesktop.Streamer.AASC.Setup.exe` 包含原版安装包、插件宿主、管理页、远程控制插件和配套组件。保留 `scripts/install-windows.ps1` 原有的三种部署模式。一体安装入口使用独立的 `setup` 模式，负责原版安装与首次部署。

## 用户操作

双击一个中文 Windows 安装程序，分别选择包含 `VirtualDesktop.Streamer.exe` 的程序目录和插件 Data 目录。插件 Data 直接对应 `VD_PLUGIN_HOME`，界面显示最终路径，不重复追加子目录。全新安装的 EXE 默认位于系统程序目录下的 `Virtual Desktop Streamer`。

### 保持原有数据位置

| 场景 | 插件 Data 目录 | 工具目录 |
| --- | --- | --- |
| 已有用户配置 | 沿用当前 `VD_PLUGIN_HOME`，不迁移原数据 | 沿用原有组件根目录 |
| SteamDeck 现有布局 | `D:\AASC\VirtualDesktopStreamer` | `D:\AASC\Tools` |
| 安装脚本默认布局 | `D:\AASC-Data\VirtualDesktopStreamer` | `D:\AASC-Data\Tools` |

更改 EXE 目录不会改变插件目录。无 D 盘且无现存配置时提示手动选择可用位置。现有目录不可用或不唯一时提示核对，避免在别处静默初始化一套空数据。保留原先的 `host.json`、`admin-token.txt`、`enabled.json`、`plugins` 和 `data` 层级以及设备身份。

点击安装后先校验路径，申请管理员权限，依次核对内嵌资源、安装原版、部署插件、验证启动。已有兼容版本可跳过重复安装原版。已有其他版本或路径与系统登记冲突时，保留原状并显示具体原因。重装保留用户配置、令牌、账号与启用状态。现有完整插件包继续按 `current.json` 启动，保留原有回退版本。

## 宿主与控制端目录

一体安装的范围是 Streamer 宿主和插件。`Tools` 中部署宿主需要的 `BrowserMedia`、`StreamerPlugins` 与 `WintabBridge`（x64 / x86 原生虚拟 `wintab32.dll`）三组组件。安装器拥有管理员权限时，同时将 `WintabBridge` 的 x64/x86 `wintab32.dll` 全局安装到 `C:\Windows\System32\wintab32.dll` 与 `C:\Windows\SysWOW64\wintab32.dll`，使全机所有 64 位/32 位 Wintab 绘图软件免复制 DLL 开箱即用；若目标系统目录已存在原厂数位板驱动（不含 `AASC_VIRTUAL_WINTAB_V1` 标记），安装器先自动备份为同目录 `wintab32_real.dll` 供透明代理透传，升级重装不覆盖已有原厂备份，安装失败时按原状完整回滚。Windows 控制端的 `VDClient` 和旧版 WebView2 的 `VDClientWebView` 均留在原机，不作为安装种子。宿主使用的共享 Relay 组件也可按需写入 `VDClient\logs`，目录存在不表示控制端程序已安装。

## 原版安装

使用本地 `VirtualDesktop.Streamer.Setup.exe` 1.34.19.0，让原安装程序处理依赖、驱动和服务。通过 [Advanced Installer 的 /exenoupdates 参数](https://docs.advancedinstaller.com/exe-setup-file.html) 仅跳过本次安装的更新检查，随后以此前已禁用自动更新的核定底包 `VirtualDesktop.Streamer.exe`（`8412fb16…`）打入 7 项编码器与插件引导补丁生成目标程序（`095f989c…`）覆盖落盘，避免目标机存在新版 `updates.aiu` 缓存时触发原厂自杀退出。通过 [APPDIR 属性](https://www.advancedinstaller.com/installdir-vs-targetdir.html) 传入程序目录。隔离 Wine 环境已验证原包能写入含空格的指定路径，安装阶段还会复核实际落盘文件、原版摘要和服务注册。

## 部署边界

- 向导使用当前交互用户的权限。通过限当前 SID 的命名管道与同账号提权的安装进程通信，核对进程号。安装进程只解出受校验的内嵌文件，由向导在原桌面启动固定的宿主 EXE。
- 安装包按文件摘要合并多套 .NET 运行时中的重复内容，按清单还原独立运行目录。工具按组件内容版本存放，重装核对摘要并复用，不以目录更新时间选择版本。
- 新配置默认允许局域网，可改为仅本机。只为已启用的入口补足 HTTP 权限和本地子网规则。管理服务启用时通过回环地址核对管理页和远程控制插件的安装、启用、运行与错误状态。停用管理服务时仅检查启动进程。
- 备份位于 `%ProgramData%\AASC\StreamerSetup` 下每次独立的目录。自动恢复只针对本次新增或覆盖的内容，保留原版安装和既有数据。媒体配置备份可能含私人设置，权限限制为当前用户可读、管理员和系统可管理。

## 可靠性与隐私

- 新的一体包只接受从核定原件生成、能转发七项配置通知的引导程序。既有版本的摘要只用于辨别安装来源，不能用作新包输出。单独更新宿主 DLL 也能修复旧引导下的主桌面尺寸同步问题。
- 一体安装时，已装新版复用 EXE，四个已知旧版（含此前禁用自动更新的底包 `8412fb16…` 及三个旧引导版本）经备份后升级。核定底包输入、现存 EXE 和待写入的新 EXE 分别校验，安装后验证失败时恢复原文件。升级不再调用原厂安装程序，沿用现有绑定和启用状态。
- 安装前分别校验原包、已装 EXE、插件包和依赖。文件版本相同仍需核对 SHA-256。本地同版本的原始副本、旧插件底包和带插件的 EXE 摘要不同。
- 只收录本次构建所需的插件和配套运行组件。排除源机器的凭据、账号配置、绑定信息、日志、备份及无关工具。全新安装为目标用户单独生成管理令牌。
- 原版安装失败、取消、要求重启或路径不符时，停止后续部署。插件阶段出错时恢复本次变更并保留可定位的安装报告，不自动卸载原版或驱动。
- 安装程序仅在本地构建。未授权时不操作现用 Windows 主机，不发布含原厂程序的安装包。

参见[操作与恢复](../usage/windows-installer.md)、[伪代码](../spec/windows-installer.md)和[任务与验收记录](../task/2026-12-26_Windows宿主与插件一体安装.md)。
