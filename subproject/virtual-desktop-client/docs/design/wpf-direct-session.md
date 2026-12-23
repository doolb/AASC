# WPF 原协议直连

连接页提供插件与原协议两种模式。原协议使用 IPv4 和 Streamer 账户，通过 UDP 发现及四个原厂通道连接，无需插件端口或令牌。复用现有 Media Foundation/D3D11 H.264 播放器及音频输出，原始 Annex-B 数据直接送解码器，不使用 FFmpeg。

WPF 内会话抽象隔离插件传输与原协议传输；原协议会话显式报告能力，隐藏插件截图、监控、电源功能。四通道一起启动和关闭，不宣称原协议支持仅音频/控制。停止视频即断开直连；音频开关只切本地声音。

厂商 DLL 放在发行目录 assemblies 中并校验来源哈希，按需加载，不需要原厂客户端安装。以现有已核对程序集版本为边界。H.264 之外编码明确报错，不隐式外部转码。IP、模式、账户可持久化；令牌与会话密钥不落盘。

验收：61 WPF → 101 Streamer，账户 dwgx；原生画面/音频、鼠标坐标、输入释放及重连，插件模式回归。

2026-11-30 联调状态：候选 7566a7c14d5a 已构建；按用户修正使用 192.168.1.61 客户端连接 192.168.1.101。Linux 原协议发现尚未成功，不视为 Windows 出画验证。先等待 61 的 MSYS2 复制完成，再配置与 101 同类型的 SSH 服务以便部署。

2026-11-30 实机修订：窗口仅在会话连接就绪后轮询或发送输入，避免 Steam Deck 手柄事件抢在插件认证前发送。D3D11 解码初始化失败时重建系统软件解码器；软件 NV12 使用无绑定标志纹理，按编码对齐尺寸上传并按可见尺寸裁剪。61 → 101 插件模式呈现 30 帧、1920×1080；软件解码，未证明硬件解码。原协议发现仍无响应，账户 dwgx 经用户确认，重启 Streamer 后仍失败。

## 2026-11-30 原协议发现故障定位

实机 61 → 101，账户 dwgx。读取 101 Streamer 主 AppDomain：当前进程 17396、Accounts.OculusQuest=dwgx、DynamicSettings.IsConnected=false，原厂发现服务对象存在，但三个 UdpClient 字段均为 null。因此未进入原协议四通道或解码阶段。

系统 MSFT_NetUDPEndpoint 报告 IPv6 [::]:38850 所属 PID 8496，创建于 2026-11-27 22:41:40；Get-Process、Win32_Process、服务枚举均未找到对应活动进程。临时 IPv4 独占绑定成功，按原厂实现创建 IPv6 双栈并绑定同端口则报 AddressAlreadyInUse。不能将 IPv4 成功当作整个端口空闲，也不能将旧 PID 直接视作可结束的活动进程。

原厂发现方法采用 IPv6 双栈绑定；端口冲突和内部空套接字构成当前直接失败原因。旧端点为何未释放尚不确定，疑似遗留端点/句柄状态，尚不能断言具体持有者。使用微软签名有效的 Sysinternals Handle 只读枚举 AFD 句柄，没有强行关闭任何句柄。当前 Streamer 存在较多 AFD 句柄，未证明其与旧端点一一对应。

用户明确选择先不重启，保留诊断结果。没有修改产品代码、账户、防火墙或网络栈；临时诊断插件已停用并删除，101 的插件管理与 remote-gamepad 保持可用。

后续：获得整机重启授权后复查旧端点消失 → 启动 Streamer → 确认其 PID 持有双栈 38850 → 运行 discovery 自测 → 61 WPF --direct-test → 独立核验帧数、音频字节、输入和重连。重启前不承诺纯原协议已可用。

证据：Streamer artifacts/discovery-default-state.txt、discovery-server-state.txt、discovery-afd-handles.txt；微软 Handle 留在 101 D:\AASC-Data\Tools\Diagnostics，仅诊断用途。文档不包含会话密钥或令牌。

## 2026-12-02 入站61原协议依赖与失败提示修复（已确认，实施中）

发行包6fa1d1c69313遗漏Xenko.VR.dll，SharedMobileSettings加载失败；61实机--direct-test在Settings反射处抛出空引用、接收0字节。临时依赖目录补入同源Xenko.VR后，三类设置类型及Default均可解析。WPF异常提示又被DisconnectAsync覆盖成“已断开连接”。

修复：协议准备脚本纳入并锁定Xenko.VR、打包前确认必需项；DirectRemoteSession显式报告缺少的类型/依赖及设置属性；连接/播放失败清理后保留错误。补依赖自测与真实原协议出画验证。主等级L6、次等级L5，拆为L4依赖清单→加载→失败保留→实机验收；证据充分度高，风险为后续原协议阶段可能暴露独立问题。用户已确认修复并分发。

实施结果（2026-12-02）：发行包417492bef51d、489个清单文件。prepare-direct-protocol锁定Xenko.VR哈希，package-native先执行ProtocolDependenciesSmoke；DirectRemoteSession在连接前验证必需清单项并保留类型加载异常，窗口清理后保留连接/播放失败信息。

101→61原协议首次与两次重连均呈现30帧、1280×800、DXGI纹理输出；音频字节分别433152/367488/351360。错误账户UIAutomation验证“连接失败”在清理2秒后仍保留且可重试。插件回环模式回归呈现30帧、1280×720、DXGI纹理输出与201600音频字节。此为基本功能验收，不代表声音主观听感、长时稳定性或61→101方向全部验收。

修复前Windows候选记录Settings空引用，Linux设置探针throwOnError定位Xenko.VR缺失；Linux旧客户端探针另在消息通道后超时，随后有发现无响应。清理旧测试会话并重新启动61的Streamer后，以上三轮Windows实测通过。未将Linux旧探针问题或原厂借用退出恢复标为已修复。

分发目录withplugin/AASC/Tools/NativeWpf/417492bef51d及101、61已逐文件校验；两机桌面Native/Unified快捷方式指向新版，旧版本保留，latest.txt指向新版；changlog.txt同步。服务端EXE未改，手机应用未操作。报告位于artifacts/direct-fix-20261202/；临时计划任务已清理。

WPF 与 Android 复用临时端口建连的取消语义，关闭时应让每路实际操作退出。握手只发一次。取消或错误不可让等待监听的后台任务影响下一次连接。
