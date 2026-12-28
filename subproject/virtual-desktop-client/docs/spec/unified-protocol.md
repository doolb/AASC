# 客户端统一入口伪代码

```text
运行 DiscoverySmoke
    本地回环自测 → 保持原有取消、音频与传输检查
    异机验证 → 原样占用本地 UDP 38850，验证临时源端口
    显式同机验证 → 目标须为本机地址，使用已运行宿主的 38850
    从标准输入读取测试账号，使用现有厂商程序集与 LocalDiscovery.FindAsync
    校验发现的 Computer 及会话字段，屏蔽敏感值

进入里程碑 4
    校验前置实机证据
    WPF 和 Android 移除旧桌面入口、视图、启动参数及单独的媒体策略
    原协议隧道只保留发现、控制、视频、音频、输入、Plugin、转发等既有通道
    仅转发保持独立授权及回收，不随桌面删除
    构建 WPF 和 Android，核对 APK 签名后覆盖安装
    从统一入口重复发现、视频、音频、输入与重连
```

~~~text
WPF 直连会话
    发现成功 → 创建会话级 AES，应用 Computer 的参数
    四路连接共享当次会话的算法实例，按原通道规则初始化
    连接方法返回后继续持有资源，允许音视频、输入在稍后第一次读写
    关闭时先结束连接、测速、输入及原厂通道，最后释放 AES
    不改动厂商 DLL、不降级协商参数、不把会话字段写入日志或配置
~~~

## M4 实施伪代码

~~~text
每个 ICE 尝试
    由 OriginalTunnelOptions 创建独立的 TunnelChannelPlan
    若代理原协议则开启发现、四路 TCP 和可选 Plugin，否则仅等待转发
    校验网关版本和授权，生成原协议 offer，不传旧桌面字段
    收到 ForwardTcp 或 ForwardUdp 时按首次注册接管，其余只交给预先声明的原协议通道
    等待 Discovery，按仅转发配置等待受控转发就绪，失败释放本次管理器
插件二进制分发
    按首字节分派 PCM、视频分片、截图和剪贴板图像，其余忽略
    停止和释放沿用现有心跳屏障、输入释放、后台任务等待及 WebSocket 关闭
构建前检查
    删除两端旧入口、界面状态、专用连接器、测试启动标记和项目编译引用
    逐目录检查没有遗留旧入口，回归原协议与插件、仅转发、媒体切换和 Relay
    Gradle assembleDebug → npm run build:android → .NET Android → 核查签名 APK
    仅在已安装应用与构建产物证书一致时安装，保留原应用数据
~~~

## 统一工作台回归

~~~text
选择设备 → 检查插件、直连、UDP 聚合
连接列表 → 检查公网卡片操作、局域网转发
分别从公网与转发页进入工作台 → 同一插件会话依次授权媒体、增加输入、撤销输入
    检查远端能力、可用控件、断开后回到原页
显式隔离指针检查 → 只在测试 HWND 命中且前台时操作，消息进内存记录器
    每次失焦和画中画进出分别等候新的 input.release，防止旧事件计入下一用例
    复核四组几何、侧键组合、双向滚轮与键盘修饰键
~~~

~~~text
核对设备已安装版本、同包名已发布版本与源码值
    已发布版本大于源码默认值 → 设置 ApplicationVersion = 7 与 ApplicationDisplayVersion = 0.7
    编译后检查包名和证书与原包相同，版本高于已发布 6
    adb install -r → 比较安装后的 base.apk 与构建包摘要 → 复查启动、连接与重连
~~~

~~~text
视频帧到达
    将左右马达元数据归一化并钳制，零值不重复排队
    强度变化 → 立即投递给当前页面，持续非零时相隔 75ms 续振，设备 120ms 自停
    不因抑制重复反馈跳过视频解码
MediaCodec 注册渲染反馈
    每代启动独立 HandlerThread 与 Handler，沿用 RenderFeedback 的单调纳秒时刻和代次
    启动失败或解码器关闭 → 先使旧代失效，注销监听并停止对应线程
原协议音频
    校验 4 字节对齐长度和指针 → 向音轨非阻塞写入 → 累加实际成功写入字节
    满 140ms（26880 字节）开始播放，仅计算已写入部分的非静音计数和周期性播放头
    关闭前记录播放、欠载和丢弃计数，随后释放音轨
验收
    单测静止、续振、变化、停止及未写满时的启动边界
    新 APK 覆盖安装，重复进入与退出，比较 PID、四通道、SurfaceFlinger、播出计数、X11 和内核事件
~~~

~~~text
创建音轨 → 查询最小缓冲，取与 30720 字节较大者并向上对齐 4 字节
逐个 PCM 包 → 在音频锁下非阻塞提交尚未写入部分，离开锁后短暂等待音轨或者取消
    一个包最多等 100 ms，超时仅舍弃未写入部分并计数
    未过起播门槛只在首次写满预缓冲时 Play
    以 PlaybackHeadPosition 和已写字节的差除以采样率换算软件排队毫秒
~~~

~~~text
Gradle 调度 Android
    assembleDebug → npm run build:android → dotnet build -c Debug
    assembleRelease → npm run build:android -- --release → dotnet publish -c Release
        使用项目既有 RunAOTCompilation=false、AndroidEnableMarshalMethods=false 和 apk 格式
    各自检查对应输出中的签名包，两个构建路径不相互冒用
~~~

~~~text
收到 PCM → 取得 audioGate，检查会话取消标记，再提交或更新统计
    首次起播前后均按单调时钟记录相邻有效回调的最大间隔
    回调间隔超过队列时长也只报告真实值，不补记已播放的样本
关闭会话或验收采样 → 依次取得 gate、audioGate，保证关闭期间不再有新的音轨写入
    只使用 audioGate 的写入者不请求 gate
    停止标记先于释放，等待队列可写时仍在锁外响应取消
~~~

~~~text
Gradle assembleCoreClrRelease → 沿用 build:android -- --release 与本地依赖
    设置 UseMonoRuntime=false、PublishReadyToRun=false、PublishTrimmed=false
    中间输出与发布目录在 CoreClrRelease 下隔离
    读取 APK 的 arm64 运行库清单，断言实际为 CoreCLR，再比对设备签名及安装后的摘要
    直连执行切帧率、菜单、触控和重连，比较同一目标上的原生崩溃、实收视频与声音播放
    标准 Debug / Release 任务继续使用项目默认运行时
~~~

~~~text
test:android:direct-live -- SERIAL 宿主IPv4 秒数 [--require-sound]
    仅处理已建立的局域网直连，serial 使用网络 adb 的 IPv4:端口
    读取手机包名对应 PID，查验主活动和 LinuxUnifiedHost 同一 PID 的四条 ESTAB
    周期核对同一会话和播放计数。截取日志只解析 VDClient 白名单字段，不保存原文
    在首尾读取 SurfaceFlinger SurfaceView 真正呈现时间列，忽略无效时刻
    校验视频计数、累计写入字节与播放头均推进，报告本窗口的欠载和丢弃量
    启用声音断言 → 非静音计数必须在本窗口增加
    报告本次采样时间、样本数和独立测得的速率。失败用非零退出码
~~~

~~~text
构建 Android 包
    所有配置保留 AndroidLinkMode=None 和 AndroidEnableMarshalMethods=false
    未指定 UseMonoRuntime=false → 使用 Mono 和 AndroidEnableSGenConcurrent=false
    仅显式选择 CoreCLR 时切换运行时，保持各自输出目录
    Gradle 读取实际签名包的中央目录
    对比 lib/arm64-v8a 运行库，检查 vdassemblies 的 Net、Core、Interfaces、Mobile.Shared 均存在且非空
长连观测
    若 Activity 不再是前台 MainActivity → 报告前台条件失败，拒绝把画中画样本混入全屏结果
    日志应提供累计字节、播放头、累计回调间隔峰值、跳过字节与欠载数
    首末排队毫秒 = (累计写入字节 / 4 − 播放头帧) / 48
    输出真实收到的端口、样本、帧率和音频数据，不从目标帧率推断实测值
~~~

~~~text
Android 播放缓冲复测
    队列目标 = max(硬件要求的最小字节, 160 ms × 192 字节/ms)，对齐四字节
    仅累计系统实际接受的 PCM，达到 140 ms × 192 字节/ms 后 Play 一次
    每个已校验的音视频包 → 租用托管数组，仅读取并提交 length 字节
    try
        视频 → 使用解码器已取得且容量足够的输入缓冲，直接拷贝，无法直接寻址时 Put 有效区间
        音频 → 在 audioGate 内清空会话直接缓冲的游标，按剩余长度和容量分段写入
        若直接地址无效 → 沿用有明确范围的数组写入
        按真实已写字节检测非静音和重试，退出时停止播放器并释放缓冲
    finally
        清除数组中的音视频数据，归还数组池
~~~

~~~text
核验 Android 前台身份
    在同一份 ActivityManager 快照中过滤出本包的前台 MainActivity 和 app=ProcessRecord
    解析包名精确匹配的进程号并去重，要求恰好一个 PID
    保留当前会话的 ActivityRecord 标识、PID 和四个连接端口
    任一变化、前台丢失或缺少原始统计 → 结束本轮，不能在探针内自动重连
~~~

~~~text
实机复核
    原包与新包证书一致 → 覆盖安装，比较本机文件和设备包的 SHA-256
    首轮连续两次 60 → 30 → 60，验证宿主格式日志、前台进程、四条 TCP 未换端口
    主动返回 → 核验四路断开与 UDP 恢复 → 重新进入并核对手机和宿主 PID 与新端口
    新会话保持 60 档，在播放窗口内输入测试音，检查 PCM 非静音块与实际播放头
    两轮额外采样 → 每 10 秒读取一次 SurfaceFlinger 最近呈现时间戳，计算各窗口速率与中位数
    外部截图同时检查桌面时钟、按键和触控累计值，手柄按下和释放与内核事件比对
~~~
