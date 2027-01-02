# Streamer 原程序扩展

## 用户自设令牌（2026-11-27，已实现并部署）

用户要求认证 token 自己设置，不做长度限制。改造前 HostConfig.Authenticate 把原文限制为 32–256 字符，Dashboard.html 也有 minlength/maxlength，本机查看接口还限制令牌文件 256 字节；这些都须统一调整，不能只改输入框。SHA-256 摘要固定 64 个十六进制字符属于保存格式，并非用户令牌长度限制，应保留。

已在现有管理页面增加用户设置令牌的入口，复用已认证的媒体 WebSocket config.set 流程，通过可选 SDK 宿主配置接口更新统一认证源；不新增独立 HTTP 配置保存接口。宿主校验消息、保存 admin-token.txt 与 host.json 中的摘要，成功后统一管理接口和插件认证立即使用权威值，失败恢复原配置。配置响应只回传已设置状态/修订号，不广播令牌原文；本机主动查看现有令牌仍按原本回环资格开放。

取消令牌专用的最短/最长字符数与 256 字节文件门槛，支持短于 32 和长于 256 的用户值。通用 HTTP/WS 传输容器容量不称为令牌长度规则，不承诺无限内存。127.0.0.1 免令牌、来源校验、LAN HTTP 和共用令牌语义保持；不自动替用户选择或部署新令牌，提供设置入口后由用户输入。

空字符串是否作为有效 LAN 令牌尚待用户回答；不能把缺少字段与显式空值混为一谈，也不擅自扩大为局域网免认证。客户端不记录令牌到 URL、日志或 localStorage，修改过程中不回传明文到远程广播。

拟涉及 HostConfig.cs、ManagementServer.cs、PluginBootstrap.cs、HostMediaHub.cs（含跨域服务代理），新增宿主认证设置存储模块与 SDK 可选配置接口；RemoteGamepadPlugin.cs 接入 config.set 的宿主认证配置分支，不改动既有 autoSleep；Dashboard.html 提供输入/保存与现有查看入口，初始化/Windows 设置脚本按需支持用户值；补充 HostTests、DashboardChecks、MediaChecks 与页面/Windows 实测。用户已确认范围，已实现并在 101 部署。

当前已另行实现[宿主音频控制插件](remote-gamepad-plugin.md)，通过独立认证 WebSocket 复用主域能力实现无视频音频/控制。下述四通道限制仍适用于原生客户端路径，原生完整客户端回归尚待完成。

支持用户原有的 `VirtualDesktop.Streamer.exe`（1.34.19.0，SHA-256 `8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51`）和同版本原安装包直接提取的 `5add9376b645184500b22336d526230156ef0d7385321b650d36798e5072c080`。两者是 .NET Framework 4.7.1/WPF 程序。[一体安装](windows-installer.md)采用后一份原件生成插件引导，保留输入文件和厂商的原有逻辑，输出副本不再具有厂商签名。

在 Streamer 启动入口注入可编译的插件宿主；插件实现约定接口，由独立 AppDomain 加载，管理服务支持认证后的上传、启用和停用，配置及插件状态位于本机用户目录。AppDomain 解决加载生命周期，不构成安全沙箱。远程管理默认关闭；启用时由管理员配置受保护的监听地址和凭据。

后续浏览器原生支持作为插件开发；当前不实现 Linux 中转。无视频音频和控制需要同时修改服务端通道状态机与媒体启动流程，并保持原客户端兼容。尚不能根据两次超时实验确定安全的修改点，不应将占用视频通道但不解码标为真正无视频模式。

全量反编译已完成，但规范化工程仍有 1850 个构建错误，保留为可选研究。本轮直接补丁原始 IL，不依赖恢复厂商源码。

## 已实现结构

| 组件 | 职责 |
|---|---|
| `src/Plugin.Sdk` | net471 契约：唯一公开 `IStreamerPlugin` 实现、可序列化 `PluginContext`、API 版本 1 |
| `src/Plugin.Host` | 异步引导、认证管理、串行状态修改、独立 AppDomain、影子复制、重启恢复 |
| `tools/StreamerPatch` | 哈希与版本限制、Framework 宿主检查、异常保护引导、输入输出校验、哈希清单 |
| `examples/DiagnosticPlugin` | 记录 Start/Stop，不修改协议 |
| `tests/HostTests` | .NET 10 共享逻辑、真实 HTTP 和真实 EXE 补丁测试，生命周期使用替身 |
| `tests/FrameworkSmoke` | Windows 真实域的启停、恢复、替换验证入口 |

只在 `App.OnStartup` 内原有 StreamerManager 初始化成功后插入一次调用，精确绑定 token `0x06000460`，不让重复实例、退出参数和安装失败等提前退出路径启动插件。引导使用原程序 mscorlib，从修改 EXE 同目录反射加载宿主，捕获缺失 DLL、类型及加载异常，再继续原入口。宿主后台初始化，单个插件恢复失败不影响其他插件。生产 DLL 为 net471，补丁器和 Linux 自测为 net10，拒绝将 Core 宿主用于生产 EXE。

产物保留 `VirtualDesktop.Streamer.exe` 文件名，避免原程序检查退出。不覆盖输入或已有目录，使用工具独占临时目录验证后改名。其他厂商文件不自动复制；部署需复制完整安装目录，再放入补丁产物。修改副本的厂商签名不再有效，必须单独进行 Windows 行为验证。

## 管理与状态

- 默认关闭监听，HTTP 默认只允许回环 IP；显式开启 `allowLanHttp` 后支持私有 IPv4 的局域网 HTTP，并保留本机入口。HTTPS 保留显式主机规则，拒绝通配或所有网卡绑定，见 [局域网管理](lan-management.md)。
- 随机令牌为 32 字节十六进制文本，配置只存 SHA-256；数据与管理请求先认证，固定长度循环比较摘要，不回显或记录凭据。可选网页插件的静态登录资源公开可读，具体契约见 [管理网页](plugin-dashboard.md)。
- 上传默认 16 MiB，最大可配置 64 MiB，要求长度、摘要及托管 DLL 元数据；请求体总读取时限 15 秒。接口验证在独立域内启用时进行，上传不执行插件。
- ID 严格限制字符，存储路径及祖先拒绝重解析点。同目录暂存、刷盘和原子替换 DLL/状态；私有目录须限制 Windows ACL。
- 启用成功后持久化清单，写入失败回滚；停用先保存禁用意图，再 Stop/卸载。Stop 抛异常仍卸载；卸载失败保留引用及错误状态，拒绝覆盖和重复启用，允许重试停用。
- 接口返回规范化后的权威状态。监听配置只在本地文件中启动时读取，本工程未接入 AASC 主服务。

插件拥有宿主用户权限，必须可信且 Start/Stop 及时返回。本版没有依赖 ZIP 上传、强制终止阻塞插件或访问主域采集器的桥接 API。

## 兼容性边界

2026-11-26 在 Windows 192.168.1.101 实测：旧 `plugin-host-v2` 产物初始化崩溃，原版恢复后正常打开；宿主独立域真实自测通过。审计发现旧补丁向 App 增加方法后移动了 142843 个原方法 token，因此仅校验入口文本与分支不够。当前写出采用 dnlib `PreserveAll`，把引导类型追加在末尾，逐列比较 11 张原身份元数据表（方法 RVA 除外），并检查其他原方法体和嵌入资源不变。旧产物不可继续部署。

调试采用官方发行资产的 dnSpyEx 6.6.0 Framework 便携版，经官方 SHA-256 校验后部署 Windows 用户工具目录，通过 remote-gamepad 操作。源码及文档不含下载包、dump、截图、凭据或远程操作脚本。

本轮不修改连接状态机、媒体采集和原协议。已定位四通道串行连接和 `IsConnected` 后同时启动音频/桌面采集的依赖；`StopVideo` 会返回桌面串流。证据与后续设计见 [无视频研究](no-video-protocol.md)。

旧客户端协议代码路径保持原样，实机兼容性待 Windows 回归。后续显式协商能力，缺失协商或旧客户端继续完整媒体路径；确认不采集、不编码、不发送视频且音频/控制有效后，才能声明真正无视频。

实施结果：HostAuthenticationSettings 通过可选跨域 SDK 接口统一管理认证源；WS config.set scope=host.auth 持久化 admin-token.txt、host.json，返回非明文 supported/configured/revision。原有 autoSleep 与媒体配置不变，兼容旧页面的响应同时附带当前 autoSleep。非空值无专用 min/max，文件查看不截断；HTTP 新页面对 UTF-8 使用 AascToken Base64，旧 Bearer 仍兼容。现有已认证连接保留，新认证只认新值；并未声明全量撤销旧会话。设置失败恢复旧文件和摘要。

Windows 实机验证 1 字符、5000 字符、中文首尾空格、错误值拒绝、本机逐字读取及重启后保持同值；最后恢复用户原 Token。Windows Chromium 页面保存短/中文/1024 长值、自动刷新和退出通过，令牌不入 storage。Linux 160 项通过；Linux Chromium 在导航/运行时退出，未记作通过，以 Windows 实际页面补验。Token 服务端重启不变；客户端每次打开重新输入。空字符串仍保留“未设置”，不改变 LAN 非空认证。

2026-11-27 运行配置操作：按用户明确指定的新值通过现有认证配置消息完成轮换；管理 HTTP 与媒体 WS 新认证成功，旧值返回 401。保存由宿主完成，项目文档不记录令牌原文。

### 新电脑迁移检查（2026-11-30）

192.168.1.61 的已补丁 EXE 哈希与已验收版本一致，Host/SDK 和配置均存在；默认 LOCALAPPDATA/AASC 是指向 D:/AASC 的目录联接，Storage.RejectLinks 会检查祖先并拒绝。应将用户 VD_PLUGIN_HOME 指向无联接的实际插件目录。该机已设置 D:/AASC/VirtualDesktopStreamer 并重启；随后当前用户 HttpListener 对 http://+:38890/ 的实际启动测试返回“拒绝访问”，尚需管理员配置 URL 监听授权并验证媒体端口、防火墙和组件路径。复制程序文件不会复制 Windows URL ACL。

### 主目录联接兼容

允许用户配置的插件主目录及其祖先为目录联接或符号链接，初始化时统一转换为实际目录；保留主目录内文件写入、上传包和删除的原有链接检查。兼容缺失根目录的首次初始化，不修改联接本身。Windows 使用最终目录句柄路径，Linux 使用 realpath；错误不静默回退。

实施结果（2026-11-30）：Storage.ResolveRoot 已接入 PluginBootstrap，工作区与兼容发行候选各通过 204 项检查。net471 候选使用目标包原 SDK 构建，Windows 192.168.1.61 独立加载候选后验证默认祖先联接、缺失子目录、实际目录校验及原始联接拒绝规则均通过；未将候选部署到运行中的 Streamer，也未解决 HTTP URL ACL。

## 2026-11-30 原协议发现故障定位

实机 61 → 101，账户 dwgx。读取 101 Streamer 主 AppDomain：当前进程 17396、Accounts.OculusQuest=dwgx、DynamicSettings.IsConnected=false，原厂发现服务对象存在，但三个 UdpClient 字段均为 null。因此未进入原协议四通道或解码阶段。

系统 MSFT_NetUDPEndpoint 报告 IPv6 [::]:38850 所属 PID 8496，创建于 2026-11-27 22:41:40；Get-Process、Win32_Process、服务枚举均未找到对应活动进程。临时 IPv4 独占绑定成功，按原厂实现创建 IPv6 双栈并绑定同端口则报 AddressAlreadyInUse。不能将 IPv4 成功当作整个端口空闲，也不能将旧 PID 直接视作可结束的活动进程。

原厂发现方法采用 IPv6 双栈绑定；端口冲突和内部空套接字构成当前直接失败原因。旧端点为何未释放尚不确定，疑似遗留端点/句柄状态，尚不能断言具体持有者。使用微软签名有效的 Sysinternals Handle 只读枚举 AFD 句柄，没有强行关闭任何句柄。当前 Streamer 存在较多 AFD 句柄，未证明其与旧端点一一对应。

用户明确选择先不重启，保留诊断结果。没有修改产品代码、账户、防火墙或网络栈；临时诊断插件已停用并删除，101 的插件管理与 remote-gamepad 保持可用。

后续：获得整机重启授权后复查旧端点消失 → 启动 Streamer → 确认其 PID 持有双栈 38850 → 运行 discovery 自测 → 61 WPF --direct-test → 独立核验帧数、音频字节、输入和重连。重启前不承诺纯原协议已可用。

证据：Streamer artifacts/discovery-default-state.txt、discovery-server-state.txt、discovery-afd-handles.txt；微软 Handle 留在 101 D:\AASC-Data\Tools\Diagnostics，仅诊断用途。文档不包含会话密钥或令牌。

## 2026-12-02 61入站发现恢复（待确认）

其他设备连接61时，当前UDP38850未监听；原厂native借用日志存在pause-discovery，复查无四通道TCP连接，端口可正常双栈独占绑定。退出恢复待修复/验证，不改账号或防火墙，不重启设备。

```text
插件借用 → 记录发现暂停所有权
失败/取消/停止 → 归还本插件通道 → 等待原厂清理 → 恢复发现 → 验证38850与远端发现
外部会话活跃 → 不抢占；恢复失败 → 明确上报并保留诊断
```

2026-12-02 21:30恢复操作：用户授权SSH重启服务及Streamer后，61的UDP38850恢复，局域网原协议发现及响应解密通过；插件均正常。仅恢复运行状态，不代表native借用退出生命周期已修复，也未完成四通道播放验收。

## 2026-12-02 虚拟屏检查不阻塞 Compute 读帧

HostPluginMediaServices 的虚拟屏查询/修改改用短锁登记、锁外执行及 finally 归还计数。500ms 拓扑稳定性采样不再持有 DesktopLease.ReadFrame 共用的 gate。Dispose 标记关闭并释放锁等待在途显示操作结束，重复 Dispose 等待同一次清理完成。显示控制器内部串行锁保留。用户已明确确认新增宿主文件范围。

101 / 2080Ti、Compute 1280×720、同一客户端及插件，各 120 秒只替换宿主前后对照：fMP4 接收间隔 >500ms 从 48 次降为 0，最大 541.08→51.47ms；RTC 从 46 次降为 0，最大 542.08→50.17ms。修复后两路实际呈现 >100ms 均为 0。线程与封装单独修改未消除停顿，不能作为根因归因。

S07 的 `IHostTabletSession` 为 SDK 可选会话接口，使用现有输入占用与归还流程，详见[插件平板多点设计](remote-gamepad-plugin.md)。不经系统服务转送，不改变原厂输入钩子。

## 2026-12-28 重编译 C# 宿主兼容（VendorMetadataResolver）

为支持 `subproject/virtual-desktop-streamer-rebuild` 恢复并重新编译的 C# 宿主（新生成 `ModuleVersionId` 与规范化符号名），在 `src/Plugin.Host/` 新增表驱动 `VendorMetadataResolver.cs`，并接入 `NativeMediaBackend`、`NativeEncoderBridge`、`NativeEncoderConfiguration`：
- 运行在原版 IL 补丁 EXE（`ModuleVersionId == 6dea84b4-ba87-49a9-9c29-1ffaa8932b17`）时，直通原有 `ResolveType/ResolveField/ResolveMethod/GetType`，保持 100% 零回归；
- 运行在重编译 C# 宿主（包含 `Aasc.Streamer.RebuildMetadataV1` 且名称版本为 `VirtualDesktop.Streamer 1.34.19.0`）时，通过编译期强校验元数据表完成类型、字段、方法与原版混淆名解析。

实施结果：`HostTests` 858 项全通过；Windows 192.168.1.61 隔离目录实测重编译宿主中 `gpu-encoder`、`plugin-dashboard`、`remote-gamepad` 三插件全部 `running: true, error: null`，`Client.Wpf.exe --native-test`（WS/fMP4）与 `--direct-test`（原协议四通道）双路径均通过，未修改生产目录。
