# 双传输直接媒体源伪代码

状态：2026-12-02 已实现并完成双入口实机验证，结果见task/changelog；低码率和独立光标限制仍明确保留。

## 已有声明

```text
WebSocket = 已认证/session协议v2；video.start收到kind2 fMP4
WebRTC = rtc.offer → NativeVideoBridge → fMP4 → BrowserPeer
GPU提供者 = 已注册IPluginVideoEncoder；只接受共享纹理，固定QP
HostMediaSession = 独立PCM/输入/反馈/撤销生命周期
```

## 新增定义

```text
RemoteOptions.mediaSource = auto | compute | native；config.set(video.source)持久化并广播
DesktopVideoConfiguration = {frameRate:30, targetBitrate:1500000, qp:26}
前端直接源 = 使用已有BrowserBandwidth档位；WS默认standard，RTC使用权威档位
RateControl = 固定QP(target=0)或动态QP(10..51)，债务上限target*0.5
媒体ABI = AascDesktopCreate / Read / Configure / Destroy；长度为0表示暂无帧
DesktopVideoFrame = {annexB, width, height, timestamp100ns, duration100ns, keyframe, generation}
DesktopVideoState = {actualSource, backend, qp, actualBitrate, budgetExceeded, captureRebuilds}
MediaSource = 原厂来源或直接Compute来源，统一Start/Frame/Configure/Stop
DesktopProvider = 可选直接采集/编码能力；运行于提供者原生会话
MediaLease = 每会话唯一，撤销后不得新建/取帧；队列有界
```

## 操作流程

```text
连接认证 → 发送真实能力与当前权威配置
config.set(video.source) → 校验 → 原子保存 → 广播 → 新会话选源
video.start或rtc.offer → 取得媒体租约 → 解析source
  compute显式但能力缺失 → 明确unsupported
  auto有可用compute提供者 → 选直接源
  auto无提供者或native显式 → 选已有原厂源
直接源 → 原生查询物理主屏 → 创建持久DXGI与GPU编码会话
首帧未就绪 → 有界等待；超时报告first_frame_unavailable
每帧 → 最新桌面纹理或有效缓存 → 冻结动态QP → GPU编码 → 更新码率标量
显示失效 → 清旧纹理 → 有界连续故障重试 → 按新尺寸重建 → generation递增
  成功帧 → 重置连续失败窗口，禁止终身累计上限
编码帧 → 明确100ns时间基 → 更新有界最新帧队列
WebSocket消费者 → generation变化发新初始化段 → fMP4片段 → kind2消息
WebRTC消费者 → AnnexB元数据包 → BrowserPeer → 90kHz时间轴 → SendVideo
PCM消费者 → WS kind1 或 WebRTC Opus
反馈 → 校验属于当前会话 → 动态码率/关键帧 → 同一编码会话
预算不可达 → 报告QP饱和/滚动实际码率，不能假报达标
停止/断线/提供者撤销 → 取消泵 → 等待有界在途调用 → 释放GPU/音频/输入/租约
```

## 验证断言

```text
WS fMP4回读的H264帧与原输入一致；时间单调且无90kHz累计漂移
WebRTC直接AnnexB无需fMP4Reader；旧fMP4输入继续兼容
直接路径不得调用StartNativePeer或启动Client.Core/FFmpeg媒体工作进程
断线/停止后不再发送帧，不保留原生会话或输入按键
固定QP模式字节回归，动态QP帧声明与实际量化相符
只记录统计/报告，媒体文件0；性能只在101测试
```

## 实施细节（2026-12-02）

```text
主域可选IHostDesktopVideoServices → HostVideoEncoders登记的IPluginDesktopVideoEncoder
每插件代理登记DesktopLease → provider撤销与插件停用均关闭会话
Native DesktopSession.Read：线程级物理DPI；Acquire(100ms)；只读回压缩字节
pointer-only且已有缓存 → 重用；无缓存但取得纹理 → 验证并复制首帧，不能仅凭metadata丢弃
Read成功 → failures=0；可恢复错误 → 清除encoder；连续30次错误后返回失败
托管capture任务 → 单槽latest + semaphore；旧IDR可替换；等待首帧最长10s
fMP4：ftyp/moov(avcC) + 单帧moof(tfdt/trun)/mdat，时间基10000000
本机RTC kind4：40字节小端头(ACV1,width,height,generation,time,duration,flags,length)+AnnexB
BrowserPeer直接Frame → timestamp差值×90000，保留除法余数
每秒video.stats：source/backend/width/height/qp/actualBitrate/budgetExceeded/generation/cursorComposited
actualBitrate = 编码生成字节的移动平均速率，未扣除背压丢弃帧，不等同网卡发送速率
WS单次发送最长2秒；RTC管道单次写入最长2秒，超时终止所属组件以解除阻塞
```

```text
WebRTC部署防火墙：管理API回环地址不等于媒体绑定地址
host.listen-address=0.0.0.0 → UDP LocalAddress=Any，仍限制程序路径和RemoteAddress=LocalSubnet
指定监听地址 → UDP仅允许该地址；不新增控制端口
```
