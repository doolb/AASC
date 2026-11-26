# 服务端功能接入与客户端统一实现

```text
入口 = 既有版本限定补丁 EXE + 主域 Host + 隔离插件域；原件独立保留，EXE 元数据编号保持原值
接口 = 保持 IHostMediaSession 基础接口 → 可选 IHostInputFeedbackSession / IHostNativePeerSession 扩展 → 能力探测后调用
无视频音频 = 原 LoopbackCapture / IServiceManager → 有界 PCM 队列 → v1 原 PCM 或 v2 类型 1 → 客户端 WebAudio
无视频控制 = 校验命令 → 单输入拥有者 → 原输入服务和共享状态；相对移动/虚拟桌面调用原宿主 User32 包装，侧键按原状态布局写入
无视频反馈 = 输入拥有者消费原两字节反馈区 → /255 归一化 → input.feedback；非拥有者不能读取或释放

插件原生会话 = 校验宿主版本/MVID/媒体挂钩/原生空闲 → 主域单租约 → 暂停原发现 → 四个只绑定 127.0.0.1 的临时 TCP 监听
四通道接入 = Core 接收私有标准输入中的 AES 副本和端口映射 → 原 NetClient / 原 AesStream / 原 ConnectedToPeer 通知 → 原消息、视频、音频、输入处理
宿主启动 = 四通道已接受 + 原 SharedMobileSettings 带宽就绪 → 原 DynamicSettings.IsConnected → 原 StreamerManager / IMonitorDuplication / 编码器采集输出
终止 = 取消所属接受任务 → 停止临时监听 → 在媒体锁外等待原断开任务 → 恢复原发现；未接入即取消时主动重新注册；旧任务不能激活新租约
原厂兼容 = 不改变原固定端口实现、原协议或原厂完整客户端入口；本机原固定端口监听曾报 10013，插件私有端口绕过该环境限制

截图 = 新建短期原生会话，或复用正在播放的视频会话 → 原编码流 → 单帧解码为全尺寸内存 JPEG → v2 类型 3；无独立画面采集器
网页视频 = 租约保存 PreferredCodec → 原厂 H264 编码器输出 → Core 仅 copy 封装 fMP4，按请求的桌面 60 FPS 建立时间戳 → v2 类型 2 → MSE；退出恢复宿主原偏好
网页编码 = 从原 Annex B SPS 生成 avc1 MIME → 浏览器能力探测；不兼容立即失败，不重新编码
原生视频 = Windows/Android 保留原四通道与各端解码 → 原 FrameMetadata 读取左右振幅 → 物理设备按能力播放；过期/失焦/断线归零
画面约束 = 所有截图和连续视频的采集/编码均来自宿主；不移植 GDI/DXGI/WGC/ScreenWorker，不采用 JPEG 轮询视频，不经过 Linux

会话 = 五秒内完成令牌认证 → v1/v2 能力 → v2 当前权威配置 → 接收 type/id 消息；媒体启动异步执行，不占用 ping/stop 接收循环
媒体操作 = 每连接一个启动任务和取消源 → 首帧完成源异步延续 → 错误回传 operation.error 并归还租约，保留认证连接 → 停止/断线取消并等待所属工作进程
二进制 = v1 保留原 PCM；v2 首字节 1 PCM / 2 fMP4 / 3 JPEG，余下为负载；WebSocket 提供消息长度
配额 = 单原生租约、单控制拥有者、有界帧/截图/音频/视频队列、认证和空闲期限；慢客户端受背压与取消控制
配置 = config.set(type, autoSleep) → 规范化 bool → 原子持久化 → config.current 只广播 v2 → 重连补发；默认 autoSleep=false；不新增 HTTP 配置接口
监控 = 首订阅启动唯一无监听端口 Features 工作进程 → 每秒 CPU/内存/GPU/显存/FPS/功耗 → 只广播订阅者 → 缺失为 null 并给提供者原因 → 最后订阅或插件结束释放计数器/ETW/硬件监控
工作进程 = 固定本地配置路径 → 标准输入/输出，网络不能传执行路径 → Windows Job Object 约束子进程 → EOF 优雅退出，超时结束并回收后代
电源 = power.sleep 先接受回执再请求操作系统；自动睡眠默认关闭 → 最后受管连接断开六十秒 → 重连/关闭/卸载取消 → 原生完整连接活跃时跳过
WOL = Windows/Android 规范化 MAC → 广播魔术包 → 回报发送状态；普通网页明确提示需要原生端，发送成功不代表硬件已唤醒

统一入口 = virtual-desktop-client/web/index.html 唯一源码 → 插件嵌入 / WPF WebView2 / Android WebView → 受限本地原生桥提供手柄、振动、WOL、原生视频入口
页面播放 = video.start 立即发送，不等待本机音频初始化 → 视频中播放音频按钮只启用同一连接的 PCM，不重复申请 SDK 音频 → 停止/后台/断线释放
凭据 = 认证后清空令牌输入；令牌只在会话内存；只持久化地址/MAC/原厂账号；内部 AES 只走受管标准输入，禁止 HTTP/WS/日志公开
自测 = 假后端租约/归属/配置/电源 → 原帧反馈与 WOL 格式 → Framework 真域 → 真实 Windows 媒体/反馈/监控 → 协议视频/截图 → MSE 与三端构建/设备回归；实际睡眠/硬件唤醒和物理效果另列未验收
```

```text
Windows 运行时部署 = 校验微软固定版 CAB 摘要 → 仅解压到 D 盘新版本目录 → 验证 msedgewebview2.exe 的 Microsoft 签名 → 启动脚本仅对当前 Client.Wpf 子进程设置 WEBVIEW2_BROWSER_EXECUTABLE_FOLDER → 恢复脚本进程原环境，不修改系统 WebView 注册或其他程序
```

```text
独立截图完成 = JPEG 发送 → 释放所属原生会话并等待宿主空闲 → 清除会话引用 → desktop.ready；下一次启动只在仍有原生会话引用时判定 media_pending，避免已释放截图任务尾声误拒绝新操作
```

```text
WPF 启动 = 明确读取固定运行时目录并直接传入环境创建方法 → 失败写入本机数据目录；不记录令牌
```

```text
Windows 窗口自测 = 按明确 ClientPath 找到所属窗口 → UIAutomation 定位密码输入并填写私有令牌文件 → Invoke 连接 → 等待认证状态 → Invoke 断开 → 报告成功；不把令牌或完整输入值写入报告
```
