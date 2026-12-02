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

动态控制为全I帧的最小平均码率闭环，复杂1080p在QP51仍超low300目标，状态明确报告超预算；双传输首次验收时尚未支持缩放；下节已补充手动分辨率档位，硬限速、自适应切档及P帧仍未实现。硬件光标独立形状尚未合成。原厂来源的硬软解码哈希差异保留待查，原厂视频传输和解码短测本身通过。

## GPU编码缩放（2026-12-02，已实现）

用户确认降低编码分辨率方向，并要求支持其他分辨率。默认720p，同时提供多档与自定义边界。DXGI保留桌面物理尺寸，GPU颜色转换阶段完成等比例双线性缩放与YUV420转换，随后复用现有Compute编码及两种传输。使用实测编码字节评估效果，不将像素数量比例当成实际码率降幅。

提供source、1080p、900p、720p、540p、360p、custom。预设横屏边界依次为原尺寸、1920×1080、1600×900、1280×720、960×540、640×360；竖屏交换预设边界宽高。custom使用明确的maxWidth、maxHeight边界，不随方向自动交换；两项必须都是16至4096的偶数，边界面积不超过当前4194304像素上限。所有档位不放大、不裁切，输出向下对齐偶数；原尺寸仍受既有编码尺寸限制，不暗示新增4K编码支持。1280×800在720p档输出1152×720；1920×1080在720p档输出1280×720。原始纹理维度与输出维度分别校验、分配；方向逆映射在源坐标中处理，不能使用缩小后的宽高旋转原纹理。源分辨率、方向或主屏变化仍重建会话并更新generation/SPS，输出尺寸由新源重新计算。

控制配置复用已认证WebSocket：config.set scope=video.resolution，encodingResolution为上述枚举；custom附带maxWidth、maxHeight。规范化、原子保存后广播config.current，初始化和重连补发；非custom档位清除自定义宽高，防止残留字段产生歧义。未知枚举、缺失自定义边界、非法数字均拒绝，保存失败不覆盖旧权威值。直接媒体源缺省720p，选source恢复现有行为；修改在下一次会话启动生效。SDK旧调用保持原尺寸（新增边界默认0），原厂native来源和旧共享纹理编码接口不改行为。帧率与QP策略沿用现有配置，首轮不加入自动分辨率切换。

具体代码范围：
- src/Plugin.Sdk/IHostDesktopVideoServices.cs：增加可选输出尺寸边界；plugins/GpuEncoder/DesktopEncoder.cs：校验、桥接新增原生创建入口，保留旧ABI；Host现有透传路径只做回归。
- tools/Dx12ComputeProbe/native-session.cpp、gpu-core.h：拆分采集与编码尺寸，共享纹理仍按源尺寸创建，编码缓冲与SPS按输出尺寸创建；新增独立尺寸计算头文件desktop-scale.h。
- tools/Dx12ComputeProbe/shaders/color-convert.hlsl：共享纹理输入按目标像素中心映射到源坐标，双线性采样后沿用BT.709 limited YUV420；同尺寸保留旧精确Load路径。shared-texture.h既有同尺寸CopyResource和双fence机制复用。
- plugins/RemoteGamepad/RemoteFeatures.cs、RemoteGamepadPlugin.cs、DirectVideoBridge.cs：配置校验、持久化和广播，两入口传递同一档位及自定义边界；预设使用映射表统一处理，避免长if-else。video.stats补充所选档位，width/height继续表示实际输出尺寸。
- reference-tests.cpp与必要的参考采样辅助文件、tests/HostTests/DirectVideoChecks.cs及MediaChecks.cs、tests/GpuEncoderTests/DesktopChecks.cs、scripts/test-direct-websocket.cjs、test-direct-webrtc.cjs：更新边界、配置、接口、缩放像素与实机对照测试；需要专门GPU缩放测试时新增脚本并接入package.json。构建/缓存/打包脚本只按新增头文件及着色器依赖实际更新。

验收仅101/RTX2080Ti做性能对照：同桌面、同帧率、同QP对比source和720p的实际尺寸、编码字节/秒及编码P50/P95；另测实际码率反馈模式，不能把动态QP变化混入固定QP压缩收益。分别验证WS/fMP4和WebRTC连续解码、NVDEC与软件解码一致、源显示模式不变、旋转与模式恢复、未缩放旧路径字节一致。像素只在专用验证中允许回读，生产路径仍只回读压缩字节。更新分发changlog.txt和包清单；双机部署沿用既有范围，61只做功能冒烟。

多档补充验收：所有预设及custom均完成尺寸与实际解码检查；1080p源上的1080p档验证无缩放等价；900p/720p/540p/360p做固定场景、帧率、QP码率对照；自定义1024×768边界对16:9源得到1024×576，验证按边界适配而非拉伸。覆盖自定义奇数、缺一边、越界、面积超限、方向切换和配置持久化重连。强缩小时评估细线与文字混叠，必要的滤波改进须记录成本和实际收益。

实机发现连续重连时DuplicateOutput偶发E_ACCESSDENIED；按微软DesktopDuplication示例将其纳入有界重建，最少100ms间隔、连续最多30次，保留首帧10秒期限。权限不变；永久拒绝仍返回失败，不能冒充有效画面。参考：https://github.com/microsoft/Windows-classic-samples/blob/main/Samples/DXGIDesktopDuplication/cpp/DesktopDuplication.cpp 。

## 缩放验收结果（2026-12-02）

- 本地313项Host检查、30项BrowserMedia检查、4372项CPU参考及GPU提供者生命周期套件通过；生产net471与Windows原生DLL构建通过。
- 101/2080Ti：48组GPU/CPU颜色像素及H264完整packet对照一致，覆盖gradient/checker/noise/mixed、四方向、原尺寸/2倍/1.5倍缩小；同一原生进程8次不同尺寸创建/读取/销毁通过。
- WS和WebRTC全部7档实际输出尺寸通过；WS每档5秒，NVDEC和软件解码逐像素一致。720p WS 60.000秒2474帧硬软解码一致；RTC 60.036秒1466帧，10次启停通过。显示模式720p→1080p时输出均限制为720p，generation从3变4且持续解码。
- 固定1920×1080桌面图、QP26、每档100帧：source与1080p编码字节完全相同；900p/720p/540p/360p分别减少29.1%/49.3%/64.6%/79.0%；custom 1024×768边界输出1024×576，减少60.5%。这不是网络吞吐或任意游戏画面的保证值；原始P50/P95保存在native-matrix.json，单轮数据不推断稳定加速倍数。
- 初次连续重连遇到DuplicateOutput E_ACCESSDENIED，增加100ms间隔、最多30次重试后完成上述逐档和重连测试；没有提升权限或回退采集来源。初次测试脚本UTF-8无BOM导致Windows PowerShell解析错误，已修复并重跑。最终48组对照还包含非整数缩放比例。
- 101和61均部署GPU包1.0.0-ef976a6604c1，Host/SDK与RemoteGamepad文件摘要验证；61仅功能检查，WS与RTC均1152×720，RTC18个解码帧，未测性能。
- 分发withplugin同步Host/SDK、RemoteGamepad、GPU包、原生工具/着色器与changlog.txt；生产视频不写盘。报告目录artifacts/scale-verification-20261202。

限制：低带宽720p复杂桌面在QP51仍约5.75Mbps编码产码率，高于1.5Mbps视频目标；未实现P帧、硬限速、自适应切档或光标形状合成。无人工AV同步/画质主观评分，RTC本次静音桌面的音频能量为0，不能据此宣称已测听感。原厂native视频来源不应用缩放配置。

## 2026-12-02 三端设置接入

WPF、网页、Android 统一通过既有认证 WebSocket 配置来源、分辨率与带宽。Compute 的 WebSocket/fMP4 启动也读取 browserBandwidth，避免原生客户端显示保存成功但编码仍使用标准档位；原厂 WebSocket 参数保持既有行为。UI 保存不切换现有会话，显式重开使用最新宿主权威配置。客户端实现与 APK 测试边界见[客户端设计](../../../virtual-desktop-client/docs/design/compute-client-controls.md)。

客户端实机回归补齐首个 fMP4 初始化段之前的 video.format：MIME 从真实 SPS 的 profile/兼容位/level 推导，浏览器才能创建对应 SourceBuffer。原生 DXGI 的 MODE_CHANGE_IN_PROGRESS 进入已有 100ms/最多30次有界恢复，避免短暂显示切换导致重开立即失败；超限仍报告错误，不回退采集来源。
