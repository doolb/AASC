# remote-gamepad 音频与控制插件（待确认）

## 当前结论

当前已部署 Streamer 只接入插件 Host 和管理网页，未修改原连接状态机。原生协议串行等待消息/视频/音频/控制，连接完成后共同启动桌面和音频采集；跳过视频连接不能得到可用的音频控制会话。静态依据见 [无视频研究](no-video-protocol.md)，尚无原生无视频实机验收。

本地代码已确认 remote-gamepad 的 AudioServer 使用 WASAPI 系统混音，ControlServer 提供键鼠注入、ViGEm 虚拟手柄与震动回传，音频/控制各有独立端口。它们不需要 Virtual Desktop 原生连接才能工作，适合迁为插件。

## 建议的第一阶段

新增 `plugins/RemoteGamepad`，在 Streamer 进程内通过普通插件生命周期运行音频、键鼠和手柄服务。不启动插件自己的画面采集和编码器；截图、性能监控、电源控制、网页媒体作为后续独立阶段。原生 Virtual Desktop 客户端继续按原四通道连接，原厂媒体路径保持。

复用 remote-gamepad 的握手与帧格式，兼容现有 Windows/Android 客户端；首先用独立端口验证，保留 101 上现有 remote-gamepad 服务供远程维护。默认建议从 38960 起分配控制/音频端口，聚合兼容在相应阶段支持；不抢占当前 26760 等端口。浏览器不能直接使用这些 TCP 协议，网页原生音频和控制需要另外提供经过认证的 WebSocket/WebRTC 等传输。

管理上传、启用和停用继续使用现有 Bearer API。旧客户端 TCP 协议本身没有令牌认证，若保留字节兼容，需要独立且显式开启的局域网兼容配置；它不能自动继承管理网页认证。新网页或版本化协议应单独实现认证。实施前确认首版客户端和兼容模式范围。

## 工程与依赖

remote-gamepad 当前目标为 net6.0，Host 生产目标为 net471，不能直接将现有服务端 DLL 当作插件加载。需要适配带 CancellationToken 的 TCP 接口、Memory/Span 读写、Channels 等调用，并使用插件专属依赖路径。已核对本地 NAudio.Core/Wasapi 2.2.1 和 ViGEm.Client 1.21.256 有 netstandard2.0 资产，仍需实际编译及 Windows 验证。框架共享 API 依据 [Microsoft .NET Standard](https://learn.microsoft.com/en-us/dotnet/standard/net-standard)。

拟涉及 `plugins/RemoteGamepad/*.cs` 和 csproj、`src/Plugin.Host/PluginRuntime.cs` 的隔离依赖解析、必要的插件资源安装支持、`tests/` 与 `scripts/` 构建/部署/自测，以及本子项目文档。现有 remote-gamepad 工作区有用户改动，首版不直接修改或覆盖那些文件；迁移需保留来源和许可。

启用只在服务初始化成功后上报成功；停用必须取消监听、关闭连接、释放所有按键/鼠标按钮、归零并断开虚拟手柄、停止音频采集。主线程或工作线程异常不得把服务误报为正常运行，需补充状态接口契约。端口冲突应失败并保持原服务可用。

## 验收与边界

必须验证旧客户端、音频格式与实际播放、键鼠及手柄/震动、断线输入释放、重复启停、依赖隔离和端口冲突；无视频判定应确认插件未创建任何屏幕采集/编码器并无视频数据。Virtual Desktop 原生完整媒体会话若另外存在，仍可运行自己的媒体流程。当前管理网页只提供静态页面能力，不能宣称已有流式音频或控制 API。

实施状态：仅完成可行性核查和方案草案，尚未编写或部署此插件。
