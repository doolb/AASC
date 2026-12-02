# WebSocket与WebRTC直接DXGI/Compute媒体源

状态：2026-12-02 用户 go 确认后实现；已在101验证并分发到101/61，限制与实测见文末。

## 目标与默认行为

将插件video.start（WebSocket/H264/fMP4）和rtc.offer（WebRTC）接到同一套可替换媒体源接口。直接模式由插件GPU编码提供者维护持久DXGI采集和Compute编码，不启动原厂视频会话、Client.Core视频工作进程或FFmpeg媒体转换。采集BGRA8、编码8-bit H264 4:2:0，全I帧；图像保持GPU资源，仅压缩码流进入托管/传输。保留原厂来源供兼容和显式选择。

配置mediaSource=auto|compute|native；默认auto在已注册直接Compute能力可用时选择compute，否则选择native，并回报实际source/backend。显式compute失败返回明确错误，自动模式选中compute后运行失败不静默切换来源。配置复用config.set（scope=video.source）→校验/持久化→权威广播→连接初始化补发；断线使用本地明确默认auto。可通过现有控制接口选择来源，首版不要求增加新的网页设置面板。

## 数据流

统一媒体源提供带AnnexB、尺寸、关键帧标记、单调时间戳/时长的帧；SDK约定100ns时间基，传输映射90kHz时使用整数累计余数避免漂移。每次会话独占现有媒体租约，二次启动明确busy；两个传输入口共享实现与停止流程，不额外承诺多客户端同时广播。

WebSocket：帧→托管fMP4封装器（ftyp/moov与moof/mdat，包含avcC与时序）→现有kind=2消息；PCM继续kind=1，截图kind=3保持兼容。封装全在内存，无FFmpeg进程。用现有WPF FragmentedMp4Reader回读检查，旧客户端无需更改协议。

WebRTC：帧→新增带元数据的AnnexB进程消息→BrowserPeer直接Frame/SendVideo；保留旧fMP4输入供原厂来源使用。按真实SPS协商profile/level和packetization-mode，补齐PLI/关键帧与既有rtc.encoding带宽反馈。改变来源需结束当前媒体会话后重新协商。

音频使用现有IHostMediaSession的独立PCM采集，WS发送PCM，WebRTC交OpusAudio。此音频服务目前仍复用原厂LoopbackCapture，但不启动原厂视频传输。输入与手柄反馈改经既有HostMediaSession服务，保持认证、输入租约与断线松键。

## 生命周期与性能边界

原生直接会话新增创建/取帧/更新/销毁API，使用物理显示尺寸与局部DPI处理；首次尚无帧明确等待/失败，后续静态复用GPU纹理，鼠标事件不清除有效画面。显示尺寸/方向/适配器变化清旧资源并受限重建，不沿用旧尺寸。重建采用连续故障窗口/退避，成功采集后恢复预算，不以整个会话历史累计次数限制长时运行。

网络有界缓冲，最多保留当前发送与最新待发送全I帧；音频也有明确时长上限。网络拥塞不能无限堆积旧画面，控制消息不应长期被视频占住。断线、停止、插件停用、编码提供者撤销均取消泵并释放纹理、原生会话、音频和租约。能力报告按实际来源判断，不把compute路径误判为必须安装Core/FFmpeg。独立硬件光标的GPU合成仍是已知未实现能力，不把仅鼠标事件处理等同于光标像素合成。

## 码率反馈

一起接入前述目标平均码率/VBV预算的最小闭环：帧前动态QP，量化和slice头共享同一帧QP；帧后按完整AnnexB字节反馈，固定QP兼容。GPU处理画面、CPU仅计算标量。现有low300档位的拥塞反馈映射到真实编码配置，不能只改变UI数字或SDP。

全I帧与QP上限可能导致目标不可达，必须报告实际滚动码率、QP饱和/预算越界；low300不能因配置成功就宣称严格300KB/s。首版不承诺硬性CBR，降分辨率/丢帧与发送节流需依据实测预算给出明确策略，不能用无限队列掩盖超标。

## 具体文件与改法

- SDK：新增src/Plugin.Sdk/IHostDesktopVideoServices.cs（可选直接采集服务/会话DTO），新增独立可选IPluginDesktopVideoEncoder，保留IPluginVideoEncoder既有必须接口。
- Host：HostVideoEncoders.cs包装/转发新能力，HostMediaHub.cs向已认证插件会话提供来源、租约和可撤销句柄；按需要调整PluginRuntime.cs注册接线，复用原有来源回退，不绕过权限。
- GpuEncoder：GpuEncoderPlugin.cs桥接原生直接采集与动态配置；native-session.cpp、dxgi-input.h、gpu-core.h接入生产DXGI生命周期及每帧QP；gpu-packet.h原有QP参数直接复用；新增rate-control.h。核对shaders/intra.hlsl、packet.hlsl的QP快照，必要时调整。
- RemoteGamepad：新增MediaSource/DirectVideoBridge/Fmp4Muxer等小模块；修改RemoteGamepadPlugin.cs、NativeVideoBridge.cs、RemoteFeatures.cs、WebRtcBridge.cs统一来源、停止、能力、配置和消息类型。避免继续在主分支堆积长if-else链。
- BrowserMedia：修改Program.cs、BrowserPeer.cs；既有VideoClock保持旧来源兼容，直接帧使用时间戳差值与余数累积接收AnnexB元数据及真实时间轴，反馈接入同一直接编码会话。
- 自测：tests/GpuEncoderTests/Program.cs、HostTests新增DirectVideoChecks、BrowserMediaSmoke新增封装/直帧/反馈检查；增加Windows双路径集成脚本并接入package.json。
- 分发：scripts/package-gpu-encoder.cjs、package-browser-media.cjs及必要的资源清单；更新分发目录Host/SDK/插件/BrowserMedia/原生DLL/shaders与changlog.txt，按已授权双机部署范围更新101与61。GPU性能测试仅101；61仅安装/能力/基本连接检查。

## 验收

本地：旧固定QP字节一致；fMP4经过既有Reader还原帧字节/尺寸/时间；非法包、尺寸、时间和长度拒绝；动态QP保持CPU/GPU与NVDEC解码一致；权限撤销/并发启动/停止重连/提供者卸载；配置权威广播和旧配置默认值；旧native路径兼容。

101实机：两个入口各独立播放至少60秒，记录实际来源DXGI/Compute、帧数、分辨率、时间戳、码率、丢帧/队列深度、首帧和编码P50/P95；浏览器WebRTC真实解码、WPF WS真实解码和音频；确认未启动Client.Core/FFmpeg视频工作进程或新的原厂视频会话；静态/动态/鼠标事件、主屏模式变化与重复10次启停；媒体文件写盘0。原厂来源旧路径做短回归。61本轮不跑性能压力测试。

实际实施顺序：用户go确认→更新伪代码→原生/SDK/生命周期→统一来源与WS封装→WebRTC直帧/音频/反馈→测试→分发与报告。预计8–16小时，主要不确定性是浏览器profile协商、原生失效恢复和低码率全I帧目标可达性。

## 已实现与实测边界

双入口已分别验证：WS 60秒2046帧硬软解码一致、WebRTC 60秒1450帧及10次启停、720p/1080p切换恢复，WPF 30帧呈现；61仅基本连接。上述帧数是包含采集、编码、网络和解码的实测结果，未当作独立编码耗时；本轮未额外测端到端延迟及编码P50/P95，也未做WPF连续60秒或人工唇同步测量。

动态控制为全I帧的最小平均码率闭环，复杂1080p在QP51仍超low300目标，状态明确报告超预算；还没有分辨率降级、硬限速或P帧。硬件光标独立形状尚未合成。原厂来源的硬软解码哈希差异保留待查，原厂视频传输和解码短测本身通过。
