# 视频传输与呈现诊断伪代码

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
