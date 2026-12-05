# 视频传输与呈现诊断伪代码

2026-12-04帧生成/上采样的新切片见 [增强伪代码](frame-enhancement.md)，WPF桥接、独立视频窗口及回放探针已实现，输出验收边界另行记录。

## 2026-12-04 APK 与网页补齐（已实现）

```text
已有声明 = Android DirectSession / Client.Core网页中转 / BrowserPeer / VideoClock / 已部署WPF66104fde99ef
新增定义 = MonotonicVideoTimestamp {时钟频率, 上次提交微秒}；Android诊断 {完整帧数, 切片数, 首末到达时刻}
Android视频输入 → 读取本机单调到达微秒 → 与上次提交值加1取较大值并记录 → MediaCodec提交；异常按现有接收失败流程取消会话
Android格式重建 → 清理时序；FrameReceived / SliceReceived分别累计 → 日志标注到达时钟而非源时间
Android插件fMP4 → 保留容器时间 → 原有MediaCodec路径；APK版本 → 0.4 / versionCode4
网页原协议H264 → FFmpeg输入use_wallclock_as_timestamps、copyts、start_at_zero，移除输入-r → 每帧fragment且不重新编码 → 检查可变DTS与时间跨度
网页RTC → 读取有效容器时间差或直接视频时间差 → 换算90000Hz并保留余数 → 推进RTP；首帧使用有效时长
RTC新会话 → 首帧按有效时长；重复容器时间 → 最小一个100ns输入单位；时间倒退 → 明确拒绝；保留90kHz换算余数
Android格式变化 → Reset提交时钟；新会话 → 新时序实例，不跨会话复用历史
验收 → 30与60FPS / 低更新率 / 两秒间隔 / 重连 / 音频 / 实际呈现 / 旧路径兼容
封装自测 → 记录首次输出就绪时刻 → 使用其后300ms之后发送的采样作为稳态跨度起点 → 稳态媒体与输入跨度误差小于200ms；初始探测批处理误差单独记录，不冒充持续漂移
封装时钟验收失败 → 保留证据并调整方案，不将FFmpeg解析时间声明为采集时间
分发 → 签名与版本校验APK → withplugin与61核对摘要；WPF不重发，101保持睡眠，手机不安装
验证 = 原生视频35 / BrowserMedia35 / 真实H264100帧变速和两秒空档通过；61五组网页短测通过，fMP4仍有呈现丢弃，现场音频及手机未验收
产物 = APK0.4版本4 / BrowserMedia b4ee4f5961f5含402文件 / WPF66104fde99ef；61无新增备份
```

```text
原协议诊断 → 独立累计FrameReceived完整帧包、SliceReceived切片包及接收跨度，不以样本总数当完整FPS
原协议可变帧 → 每个有效样本记录本机单调到达时刻 → 相对首样本生成100ns PTS → 相同/倒退时刻最少递增1tick
样本时长 → 首样本使用默认时长，其后使用本次与上次PTS差 → 不再固定按60FPS累加
探针报告 → 输出整帧/切片计数、观察跨度和时钟来源；到达时钟不表示服务器生成时刻或端到端时延
```

状态：已实现；本轮仅 WPF 与网页传输及 Compute 卡顿。

## 已有声明

- PluginSessionClient：认证控制、video.start/video.stop、rtc信令、停止屏障。
- NativePlayback：WPF H264解码与呈现；网页 video：RTC/MSE 播放。
- DirectVideoBridge / Fmp4Muxer：直接Compute视频输出。

## 新增定义

- VideoTransport { requested, supported, actual, pendingRestart }
- RtcReceiver { peer, sessionGeneration, h264Assembly, opusDecoder, stopping }
- FrameTiming { sequence, captureEnd, encodeEnd, received, decoded, presented, queueDepth }
- TimingSummary { stageP50, stageP95, maxGap, stalls100, stalls250, stalls500, gcDelta }

## 操作流程

```text
连接能力返回 → 合并平台实际接收能力 → 展示可选传输与当前实际传输
用户选择 → 保存客户端本地偏好 → 标记待重开 → 不改变其他客户端或宿主编码配置
显式重开 → 停止旧传输并等待完成 → 清理解码队列 → 协商所选路径 → 记录实际路径
webrtc → 复用认证控制信令 → 接收并重组H264 → 验证关键帧/参数集 → 交给平台原生解码
RTC 音频 → Opus 解码为 PCM → 既有音频输出 → 统计本机接收与播放
RTC 取消/重开 → 关闭旧 peer → 释放音视频资源 → 忽略旧会话回调
fmp4 → 复用WebSocket视频块 → 解析H264 → 交给平台原生解码
未知或不支持路径 → 明确失败 → 不伪装回退为所选路径
遇到队列积压 → 记录等待时间和帧依赖 → 仅在可恢复关键帧边界丢弃过时视频
每一帧各阶段 → 同机单调时钟与帧序号 → 有界统计 → 周期输出耗时/间隔/队列/GC增量
不同设备时钟 → 分开统计本地阶段 → 不直接相减推断端到端延迟
```

## 基线诊断与接收契约

```text
仅测试入口读取诊断秒数、视频来源和传输方式 → 每轮独立进程 → 运行至指定时长 → 输出一次 JSON 统计
接收、队列等待、解码和呈现 → 固定直方图累加 → 报告总数、P50/P95、最大值、超阈值次数
生产播放不启用定时退出；诊断不保存视频、不改变宿主持久化设置
RTC offer → 声明 baseline/main/high H264 接收及 Opus 接收 → 缓存 ICE 直到应答
RTC 视频帧 → 从 SPS 解析可见尺寸 → 等待 IDR → RTP 时钟展开 → 原生解码
RTC 丢失/过载 → 等待下一完整 IDR → 有界队列，不阻塞 UDP 接收线程
```

## 宿主显示检查并发

```text
显示操作进入 → 锁内检查未关闭、在途计数加一 → 锁外执行显示查询或修改
显示操作退出 → finally 锁内计数减一、唤醒等待者
桌面读帧 → 原服务锁保护租约 → 不等待显示操作的稳定性采样
服务停用 → 标记关闭、拒绝新操作 → 释放锁等待在途计数归零 → 清理桌面与媒体租约
重复停用 → 等待首次清理完成 → 返回
```

```text
实机界面等待失败 → 同时记录 Status、EncodingNotice、TransportStatus → finally 恢复偏好和主机配置 → 保留失败结果
```

```text
本机回环媒体界面测试 → 关闭该测试窗口的键鼠转发 → 防止操作镜像反馈与输入服务故障混入媒体结果 → 每次换路等实际路径和非零可见尺寸
```


```text
2026-12-02 新报告诊断（尚未实现修复）：
原协议30FPS = 核对客户端请求60 → 核对系统显示60Hz → 核对实际编码器日志
实际编码器 = 提供者可用且主桌面 → NativeEncoderBridge替换为Compute；否则沿用原厂
结论边界 = 已确认近期Compute接管；未测有效协商/编码耗时/接收与呈现，30FPS原因未定
诊断帧数阈值 = 未指定长测时间时累计呈现30帧退出，不是30FPS限速
拉伸定位 = 确认客户端及来源/分辨率 → 同源同尺寸对比RTC与fMP4 → 比较SPS可见区域/MF输出/纹理及NV12跨度 → 判断码流或呈现问题
验收 = 边缘图案底部完整且比例正确 + 实际接收/解码/呈现分阶段计数；未运行则保持待验证
代码变更 = 证据与文件方案告知用户并获确认 → 先更新伪代码 → 修改与回归
设备约束 = 本轮61只读；101不唤醒
```


```text
确认后的实现：
开关初值 = true；宿主策略与mediaSource独立
已认证配置请求(type=config.set, scope=video.nativeEncoder, enabled) → 校验布尔值/能力 → 成功持久化 → 应用下次会话策略 → 广播权威config.current
连接初始化 → 补发当前开关及能力；旧宿主不支持 → WPF禁用控件并说明
原协议创建主桌面编码器 → 读取策略快照 → 未开启则原厂；开启且提供者可用则Compute
实际编码状态 = 原厂 / Compute / 初始化失败回退原因；不把偏好当作实际结果
已建立会话 → 保存开关只影响下次重连，不在编码途中更换对象
WPF解码布局 = SPS可见区域 + MF输出尺寸/有效区域 + 实际纹理或内存布局
GPU呈现 → 验证纹理范围/子资源 → 按有效区域取样 → 等比例目标矩形
软件呈现 → 获取实际行跨度/布局 → 验证Y及UV平面边界 → 正确上传 → 同一有效区域规则
分辨率变化 → 重新协商布局及呈现资源；异常布局明确报错
61帧率对照 → 相同来源尺寸/动态内容 → 记录选用编码器/协商FPS/接收/解码/呈现 → 比较开关两侧，不凭默认值推断
授权边界 → 用户于2026-12-03指定默认开启后实施；101保持睡眠
```

```text
2026-12-03 用户修订并确认：默认开启，保留旧版自研接管行为
反序列化旧配置 = OnDeserializing先赋true → 有字段则覆盖，显式false必须保留
新开关 = 独立config作用域；当前与最近选用编码器分开表述，不将偏好当作正在运行
实测顺序 = 旧版WPF复现/读帧阶段统计 → 布局诊断 → 修正 → 同源同尺寸复测
```

```text
最终数据流：
旧配置缺字段 → OnDeserializing赋true；有false → 保留false
config.set(scope=video.nativeEncoder, nativeComputeEnabled=布尔) → OptionStore原子保存 → HostPluginMediaServices → NativeEncoderBridge.Configure → 广播状态
初始连接 / native.encoder.status → 返回supported、nativeComputeEnabled、computeAvailable、lastEncoder、fallbackReason及编码调用统计
编码器创建 → 读取策略快照 → 关闭=原厂 / 开启且可用=Compute / 不可用=原厂并记录原因
已有编码器 → 保持；下次重连创建时再选择
WPF等待权威能力 → 允许保存开关 → 匹配id+scope回执才完成 → 保存失败回填权威值
MF输出变更 → FrameSize + MinimumDisplayAperture/GeometricAperture + DefaultStride → 验证VideoFrameLayout
GPU缓冲 → 实际纹理描述/子资源 → 处理器使用表面宽高 → SourceRect使用有效偏移与宽高
软件缓冲 → Lock2DSize取真实pitch及范围，或连续缓冲+默认stride → 校验Y/UV长度 → 上传 → 相同裁剪规则
诊断 → 布局变化时更新文本；软件/GPU切换也刷新 → 报告纹理/存储/可见尺寸与呈现路径
验收 → 本地335宿主/24视频/33配置 + 61四种灰阶呈现 + WPF八项UI + 原协议双编码器对照
边界 → 61回环，不是2080Ti编码性能测试；101保持睡眠；原用户故障客户端待确认
```


```text
30FPS解释核查 = 读取既有61原协议同尺寸对照 + 审阅NativeEncoderBridge.Submit
单帧60FPS预算 = 1000 / 60；Compute调用平均 = 21.7345ms（包含Encode与重新Acquire）
接收P50 = Compute35ms / 原厂17ms；呈现P50 = Compute34ms / 原厂17ms
结论边界 = 同步编码链路超过预算；纯GPU计算、共享纹理同步、采集调度的占比待分段测量
跨路径比较 = 先对齐尺寸、画质、动态内容与客户端，再比较原协议桥接及插件直采
本轮操作 = 读取既有证据并补充说明；不改代码，不唤醒101
```


```text
原厂实现核查 = 原厂选择日志 + 服务端编码器模块 + 活动会话实际实现
本轮证据 = native选择成立；进程含mfh264enc.dll；历史AMF初始化失败；缺会话实现记录
结论 = 倾向CPU软件编码，保留会话级确认；不得用客户端软件解码反推服务端编码
```


```text
同步优化后客户端回归 = 原协议同设置各60秒 → 接收/呈现P50保持34ms、>100ms为0
兼容 = 原厂关闭开关15秒通过 → 恢复默认开启 → Compute RTC/fMP4各20秒通过
结论 = 宿主调用20.66→20.33ms；并非60FPS已达成；WPF代码不变
```

### 原协议原厂默认值实施（2026-12-03）

```text
NativeEnabled初始 / Reset / 缺字段配置 = false
权威配置含nativeComputeEnabled = 使用宿主布尔值，包括显式true
WPF原协议Compute复选框初始 = false；提示默认原厂
保存操作 = 现有video.nativeEncoder作用域 → 等待权威回执
既有原协议会话 = 保存后重新连接才切换编码器
```

```text
验收结果 = Host335 + VideoOptions34通过；61重连选择native、开关false、1280×800播放767帧
帧间隔 = 接收与呈现P50 17ms / P95 19ms；>100ms为0
分发 = Host/SDK/RemoteGamepad + WPF0cb22e9adb01逐文件摘要匹配；EXE不变
运行状态 = 61持久化false；独立mediaSource仍compute；101保持睡眠
```

## 帧率与客户端画质处理（待确认伪代码）

```text
已接收原协议数据 → 保留可验证的源帧时间戳；若原协议不提供可靠时间戳 → 使用单调到达时间并标注估计 → 有界排队 → 解码为显存纹理
输入视频纹理 + 画质设置 → 可选空间超采样 → 可选帧生成引擎(前后有效帧、实际时序) → 有界显示调度 → 显示纹理
源帧缺失 / 重复 / 间隔过大 / 场景切换 / 尺寸改变 / 断线 → 清理插帧历史；能力缺失或失败 → 原始显示
性能统计 = 原始接收、源有效帧、生成帧、实际呈现、排队、处理耗时、输入到显示延迟分别统计
范围与后端 = 帧率上限 = 实际新画面帧率；客户端平台、Lossless Scaling 独立程序或独立实现 → 用户确认后确定；不可凭固定60帧时间戳推断真实帧率
```

```text
Wine 验证 = 隔离前缀 + 独立 Xvnc + Intel HD 610 加速 → 正常显示动态测试窗口 → Lossless Scaling 3.2 原生初始化 SEHException
接口探测 = DXGI DuplicateOutput1 显示未实现 → 隔离用户设置改为 WGC → 初始化仍异常并记录 DXGI 探测；不可推断唯一根因或伪报插帧成功
后续 = 确认 Win 客户端范围与实现方式 → 再验证 Windows 原生独立程序，或另行评估 lsfg-vk 的 Vulkan 路线与所用 DLL 版本
```

```text
隔离前缀兼容版本 = Wine Windows 11 + 注册表 build 26100 → WGC 配置重试 → Core.Init 同样异常、仍探测 DXGI 未实现；不把版本配置当作接口实现
```

```text
61原生试验 = Windows 10 + AMD GPU → 独立目录运行Lossless Scaling 3.2 → 选择DXGI、LSFG 3.1 ×2、LS1 → 应用报告Endfield 800×600缩放至1067×800
验证边界 = 插件GDI/DXGI快照显示源窗口和黑背景；PresentMon丢失ETW事件，桌面采样时焦点受扰 → 未独立验证缩放后的图像、插帧速率和原协议可见性
原协议探针 = 30 FPS游戏 + 同机客户端25秒接收1361个视频样本，P50/P95 17/23ms → 统计混合FrameReceived与SliceReceived，不把样本等同完整帧；播放器被遮挡不能据呈现计数推断输出FPS
恢复 = 退出本次独立测试进程 → 游戏全屏1280×800、设置60 FPS；未接入客户端、未部署限帧
```
