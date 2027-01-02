# 统一原协议宿主实现伪代码

## 连接与控制

```text
抽取核心
    保留原协议闭包，增加原宿主使用的 FrameData 及所需纯托管依赖
    审计平台引用，复制 ProtocolCoreTemplates，输出文件数量和 DllImport 报告

运行宿主(账号集合, 显示器, 编码配置, 停止令牌)
    校验账号、绑定地址、屏幕和采集参数
    每轮生成独立会话凭据，注册控制事件并启动 UDP 发现
    用户设置、移动设置以接收端初始化，宿主设置以发送端初始化
    监听成功后才报告就绪，UDP 绑定失败或任务提前结束时向调用方报告错误
    等待合法唤醒，按真实端口绑定四路连接，检查来源、超时及断开
    控制强制加密，其余按 Computer.EncryptLocalTraffic 决定
    默认发送零长度测速头，兼容不读取测速流的旧客户端。显式测速时发送 6000000 字节并限制握手时长
    阻塞读取放在独立工作线程，避免桌面双核 CPU 工作线程被输入长读占用
    按完整 FrameData 接收输入
    按消息类型查表分发，回调内读完属于 NetMessage 的数据
        设置全量与增量 → 复用 NetworkSettingsBase，规范化帧率、码率和格式
        开始推流或请求关键帧 → 保证首帧携带参数集和 IDR
        新请求 → 标记当前单调时钟，优先等约 200 ms 短 GOP 的下一 IDR
        期间有新请求则合并，超过 350 ms 仍无 IDR 则只重建视频编码进程
        切换显示器 → 重查屏幕，在真实边界内切换采集与输入，先发新格式
        释放手柄、剪贴板、断开 → 调用相应后端，异常时释放会话
    等待任意通道失效、采集失败或停止
    最终取消工作，关闭通道，等待采集和输入结束，释放按键与设备
    非退出时重新发布发现，旧凭据不可复用
```

## 画面、声音和输入

```text
启动视频
    从 DesktopScreen.List 枚举监视器并记录真实坐标
    通过 DesktopCapture 对应平台采集，按实际编码器能力选择并回退
    读取参数集、逐帧负载和关键帧标志
    发格式包，写入 H264、帧率、编码尺寸和真实桌面矩形
    按 UseAnnexB 选择起始码或长度前缀，构造帧头并发送
    只记录实际交付的帧数、字节数、时间和编码器

启动音频
    仅探测播放设备的 monitor 或 WASAPI 回环
    采集并重整为 48000 Hz、双声道、16 位 PCM
    有界缓冲，采集缺失时按时钟补静音，恢复后继续发送真实 PCM
    按单调时钟计算应发送的样本数，初始预缓冲 30 ms，最多追赶 80 ms，避免调度合并造成长期欠速
    输入长度异常只记录报文长度与最后成功帧序号，不输出任何按键内容

处理输入
    校验输入帧长度、LZ4 和校验值，再取 ObfF_14B43
    将指针映射回原屏边界，处理相对移动、按钮变化、滚轮和键盘扫描码差分
    左右 Pointer 的按钮位从字节 2 起，Mouse 的字节 1、3、2、4、5 分别对应左、右、中和两个侧键
    只提交增量，长按重复以键盘标志 Pressed 为准，最多八个扫描码
    释放手柄命令不影响键鼠，禁用剪贴板时不访问系统剪贴板
    转换手柄按键、扳机和双摇杆，交给 DesktopInput，读取震动反馈
    断开时只释放本会话持有的输入和剪贴板资源
```

## Windows 隔离验收

```text
验证路径、运行时、FFmpeg、账号输入与测试客户端
生成独立运行目录，拒绝生产路径、重用旧验证结果和占用冲突
在交互桌面启动 WPF 壳，挂接统一协议、PluginManager 和真实媒体后端
核查三插件运行状态、原协议端口、插件 HTTP 注册和网关归属
运行 direct-test 和 native-test，逐次验证退出码、模式、音频和视频统计
最终退出本次宿主，按测试前状态恢复允许临时退出的生产进程
记录不含凭据的结果，任一校验缺失时不得报告通过
```

## 实机观测

~~~text
X11 前台观测窗
    使用 Tk 在当前桌面显示本机名、时钟和移动条，按真实窗口事件累计键鼠计数
    仅输出单调时间和累计数，不记录输入内容
    终止窗口时恢复原桌面
Android 实机验证
    在已唤醒的内屏启动用户安装的应用，按 UI 选择原协议直连
    对比屏幕时钟、X11 计数、四路对端和设备渲染统计
    断开并重新连接，确认新一轮发现及不同的 TCP 会话
~~~

## 测试伪代码

~~~text
通用测试
    模拟短读与截断，核验长度拒绝、帧校验和有效输入结构
    输入状态差分，验证扩展键、抬起、滚轮、指针边界与扳机
    验证多片 NAL 的 Annex-B 和 AVCC、编码参数范围和过期设备
    加载未修改厂商程序集，对比 FrameData 的真实尺寸和字段偏移
交互联验
    在当前 X11 桌面启动真实统一服务，等到可发现
    原厂程序集发起发现和四路连接，用原生设置与 InputBridge 创建媒体和输入
    校验格式、IDR、PCM、回传帧序号和请求关键帧响应，断开后重新连接
    测试结束时清理通道、临时身份和采集任务，检查新连接没有沿用上轮凭据
~~~

## Windows 进程与插件

~~~text
打开独立配置目录
    读取或新建用户本地的授权账号和采集选项，原子写入并拒绝跳转路径
    启动用户界面、通知区图标，根据配置选择显示器、帧率和硬件编码器
    按 SDK 的权限模型构造 HostMediaHub、PluginManager、ManagementServer
    按清单摘要安装内置插件，GPU 仅引入用户已有的 native 目录内库与着色器
    原协议共用 UnifiedDesktopService，插件平台流实例共用采集实现与音频时钟
    平台流以两帧以内队列传输，时戳来自单调时钟，超时检查取消并回收设备
    生成独立 TLS 身份和客户端指纹或沿用本配置的身份，不依赖生产证书
    等待真实管理服务、插件、网关和发现启动，失败回收全部已启动资源
退出时先取消桌面会话，关闭管理监听与网关，释放插件、媒体资源和托盘
~~~

### 隔离脚本与互斥

~~~text
每次从已交叉编译的输出、用户指定的 FFmpeg 和已校验的 GPU 包复制到新建的本地用户目录
用随机临时授权账号或显式测试账号写入仅本次的配置，不读生产身份和令牌
预检模式使用 39890、39960、39961，仅运行插件
    用进程路径和 PID 核验 HTTP.sys 请求队列，检查三插件列表、TLS 握手和平台流解码
仅在预检成功后切换
    再次确认原始进程的路径、交互会话、UDP 及子进程没有远程连接
    原版仅用 -exit 正常退出，等待端口释放，全程不停止服务、不操作生产目录文件
    本次宿主必须拥有 UDP、插件监听和四路直连会话，核对两种测试报告的模式、帧和音频
无论何处失败
    写入本次停止请求，等待插件和宿主退出，原版若原来运行则立即恢复
    验证原版程序与监听归属和文件摘要，清除仅本次的临时认证材料
~~~

~~~text
兼容 Windows 既有 HTTP.sys 预留
    未改变系统 URL ACL 时以保留的前缀注册管理和插件，强制回环验证
    预检和实际均核对 HTTP.sys 请求队列进程，mTLS 后检查真实 gateway.ready 及插件协商结果
    有活动桌面、媒体套接字或未识别的子进程时停止切换，仅排除操作系统 conhost 与常驻信令进程
~~~

~~~text
插件请求 Compute
    使用注册的 IPluginDesktopVideoEncoder，等待首帧
    首帧等待超过 1500 ms 或需要非主屏 → 释放直接桌面租约并保留同一编码器提供者
    按屏幕边界和配置计算偶数宽高，用 GDI 抓取真实桌面并等比例缩放
    从 D3D11 选择硬件设备，创建带 keyed mutex 的 BGRA8 共享纹理
    每帧持有互斥键 0 上传像素并释放，按同一适配器 LUID 用 HostVideoEncoders.Open 编码
    返回实际 Annex-B、尺寸、关键帧、单调时间、测得码率、编码毫秒
    关闭会话时按编码器、纹理、设备和图形资源顺序释放
~~~

~~~text
双栈发现
    逐个枚举上线网卡，跳过不支持 IPv6 或读取时已消失的接口
    仅加入有效 IPv6 组播，单一接口拒绝组播时继续提供 UDP 单播
    保留真实绑定失败的异常
    隔离预检将发现和四通道端口整体偏移 1000，脚本要求新 PID 持有 39850
    正式监听继续使用原协议标准端口，不改协议载荷
~~~

~~~text
DXGI 首帧超时 → 释放直采 → 申请当前显示器大小的 32 位顶向下 DIB 和兼容 DC
    针对每个目标像素预计算输入位置，归一化到当前显示器
    BitBlt 按原尺寸采集，GdiFlush 后按比例缩放，复用存储，防止逐帧申请位图
    取得 D3D11 互斥纹理 → 上传 → 释放 → 使用原生 GPU 插件的帧内编码
    分段记录实际采集与编码时间，不记录图像和本机用户信息
    释放时恢复 DC 原对象，归还位图和 DC，释放纹理及编码器
窗口首次呈现 → 解绑一次性初始化回调，避免重复启动
    首装启用内置插件，重新打开配置沿用管理员保存的启用清单
    若 RemoteGamepad 被停用则不发布插件网关，保留管理端与原协议，状态如实标记
~~~

~~~text
构建统一宿主采集参数 → 启用按源时间戳输出，禁用 FFmpeg 自动补帧
Windows 验收 → 在当前用户会话显示时钟，唤醒显示器并请求在验收期间保持显示
    使用隔离配置中的实际采集与编码器，观察窗口更新，按实际帧数和呈现间隔出报告
    旧版普通配置默认不唤醒，只有显式选择才在运行期请求保持显示
    停止或启动失败 → 释放 UI 线程显示请求，关闭时钟
~~~

~~~text
建立显示请求 → 在 UI 线程启动独立的 DispatcherTimer，周期 700 ms
    Tick → SetThreadExecutionState(ES_DISPLAY_REQUIRED) 重置显示计时
    Dispose → 先停止两只计时器，再关时钟窗口，最后解除 ES_CONTINUOUS 请求
验收读取本轮 WPF 报告
    保持分辨率、音轨、连接模式、帧数与 PID 检查
    取 frames / Seconds 计入报告，若每秒不足 10 帧则中止并执行清理与恢复
~~~

~~~text
求原版路径
    命令行输入和 VD_ORIGINAL_EXE 沿用各自优先级
    原先优先 patched-latest 的脚本在文件存在时继续使用它
    其他情况 → 先取 VD_STREAMER_DEPENDENCIES
    未指定 → 在 Z 盘根目录或 /mnt 中列举 VirtualDesktop_1.34.19.0_* 下含 Virtual Desktop Streamer 的目录
    非唯一且需要默认值 → 提示显式指定输入，避免误选
inspect 可选比较对象 → 默认在已选依赖目录查找，找不到则不比较
验收提交内容 → 排除厂商二进制、个人账号、密钥、构建缓存及测试结果
~~~

~~~text
test:unified:isolated
    创建仅当前用户可读的目录、随机显示号和 Xauthority，启动仅本机可用的 Xvnc
    等待 X11 可用 → 在 800×600 中建立左右 400×600 监视器，指定不可用的私有音频地址
    启动与原协议真机相同的宿主和厂商测试客户端，校验独立显示环境和双屏后才启用剪贴板
    收取 1920 字节 PCM，断言无设备期间全部为零
    请求 SwitchMonitor，检查 FormatChanged 的真实 Bounds 和切屏后的 IDR、连续音频
    发送带终止符的 Unicode 文本，检查 ClipboardCopied，再请求 ClipboardText 并比较字节
    关闭后再次连接，退出时只终止此次 Xvnc 并清理独占文件
~~~

隔离验证也使用 server 现有 PNG 测试样本。依次执行 ClipboardImage → ClipboardCopied → ClipboardRequestImage，比较原始 PNG 字节，不能沿用上一条文本确认。

~~~text
原厂测试 DLL 的剪贴板消息 → 在 Message 回调内读取 MessageType 与 Length
    读取长度 = Length - 5，空确认不读正文
    按客户端 NetworkBinaryReader.ReadBytes 的实际签名读取剩余字节并复制，核对每次进度
    只将副本交给测试断言，不持有池化消息
~~~

~~~text
Linux 运行入口（列屏除外）
    查询进程内线程池最小工作线程和 I/O 完成线程
    若工作线程下限小于 8，保留 I/O 设置并尝试提升工作线程下限至 8
    记录实际下限，不更改最大值，不影响 Windows 及独立宿主
复测 → 同一真机切换 60 和 30 帧，读取 TCP_INFO 的 bytes_sent/acked 和 lastsnd
    连接与 PID 相同、AudioTrack 实际写入推进，比较欠载增量，并保留无法归因的其他停顿
~~~

~~~text
统一宿主实机收尾
    记录宿主二进制或 PID、原客户端版本与签名摘要，测试发现后等待下一轮就绪
    Android 第一次和重连各自采集画面、SurfaceFlinger、音轨、输入及四个 TCP 连接
    以本次 Windows 隔离报告的轮次与 PID 核对进程归属、生产恢复和文件摘要
    用清理后的 WPF 与 Android 重测相同 Linux 宿主
    比较播放进程与每条客户端端口，断开要释放输入和 TCP 并重新发布 UDP 发现
~~~

## Linux X11 统一宿主接入融合和办公

```text
on linux.start(options):
  校验显示器、插件监听与私有目录
  若启用插件:
    在指定 X11 会话创建办公采集、输入与窗口适配
    用现有 RemoteGamepad 协议认证并声明实际能力
  与 UnifiedDesktopService 共用生命周期，启动失败或退出时释放监听和输入

on list:
  读取窗口管理器当前桌面和客户窗口，限制属性长度及数量
  仅暴露当前工作区、当前采集范围的可见或最小化普通窗口，过滤工具、隐藏和附属窗口
  跟踪销毁事件，按 XID、代次、进程与窗口类核对身份，图标转换为 24×24 预乘像素
on activate:
  再次检查授权、窗口身份及所属桌面
  请求窗口管理器还原、最大化并激活，优先模态窗口
  从窗口管理器回读前台和状态，在有限时间内报告结果
on office.read:
  采集当前显示区域的 BGRA 字节，校验尺寸和拓扑
  交给现有 OfficeStream 编码，新尺寸从整屏开始
```

```text
on window.activate:
  仅发送一次窗口激活请求，最多等待 1.5 秒，重复读取前台、模态窗口和最大化结果
  新的办公帧读取当前显示器边界，输入沿用这次确认的坐标，避免每次鼠标移动都打开新连接
```

```text
on session.ready:
  在窗口锁内重读 EWMH 自校验和窗口列表、激活能力，窗口管理器迟到时允许新连接发现能力
  切换动画中暂时不可见则等候下一轮，窗口销毁事件或身份不符立即作废
test:linux:fusion:
  启动私有 Xvnc，在窗口管理器启动前后分别认证
  读取真实帧、列出两个测试窗口、切换、最小化恢复、关闭、重试旧标识并检查拒绝
```

```text
package:linux:
  在独占目录分别发布 linux-x64 宿主和公网办公组件，目标使用已安装的 .NET 10
  收集程序、依赖及许可，拒绝链接和身份配置，校验执行位和 --help
  对文件生成 SHA256SUMS，创建带单层目录的压缩包并逐项复核
```

```text
on plugin.input:
  在窗口查询锁内验证当前登录和 XScreenSaver 状态，不要求窗口管理器在线
  桌面不可用时释放已有输入并返回 input_busy，不注入唤醒事件
test:linux:fusion.screenSaver:
  校验私有 Xvnc 身份后启动屏保，确认窗口清单、输入和办公首帧均被拒绝
  仅在测试桌面重置屏保，重新认证，核验窗口切换与输入恢复
```

```text
test:linux:fusion.ready:
  等待两个测试窗口均已映射、具备真实图标属性，窗口管理器已把二者放入当前客户列表
  再确认插件清单与 X11 一致
```

```text
test:linux:fusion.icons:
  允许在时限内从后续回复补齐延迟的图标，要求每个标识均固定，最终逐项核验
```

## Linux 统一宿主全量对齐规格（单窗口、虚拟分辨率、动态 X11 Display 与公网入网）

```text
PROJECT UnifiedHost.Platform:
  OWN migrated platform sources under tools/UnifiedHost.Platform/Platform/
  NO references to subproject/virtual-desktop-server

MODULE RemoteGamepadPlugin:
  CONSTRUCTOR accepts optional:
    resolutionBackend: IDisplayResolutionBackend? (default WindowsDisplayResolutionBackend)
    readX11Displays: Func<(string? Current, RemoteX11DisplayItem[] All)>?
    switchX11Display: Func<string, bool>?
  ON RemoteAccess.Allows(config.set):
    scope "desktop.x11Display" | "desktop.monitor" -> Has("display")
  ON session.ready:
    Include DisplayResolution, X11Display, X11Displays (when provided)
  ON config.set (scope == "desktop.x11Display"):
    Require switchX11Display != null AND access.Has("display")
    Stop active office/video stream + restore active displayResolution + reset windows
    Call switchX11Display(request.Target)
    Broadcast config.current + desktop.displays (with updated x11Display / x11Displays)

MODULE LinuxUnifiedHost:
  ON X11Connection.DiscoverDisplays():
    Parse MIT Xauthority binary records (family/addr/displayNumber/name/data) for each candidate file
    FOR each candidate :<num>:
      Select ONLY candidate Xauthority files containing displayNumber == <num> or wildcard ""
      Probe xcb_connect with matching Xauthority files first (avoids libxcb stderr "Authorization required" from mismatched cookies)
      IF no matching Xauthority succeeded AND no matching files existed:
        Probe xcb_connect once with null XAUTHORITY for unauthenticated local X11
  ON DesktopCapture & vd-vaapi-capture (Linux 原协议零拷贝与高性能管线):
    RuntimeHostConfigurationOption: System.Threading.ThreadPool.UnfairSemaphoreSpinLimit = 0 (消除 .NET 线程池空闲前 70 次 sched_yield 自旋)
    PRIMARY (Linux auto/h264_vaapi, when vd-vaapi-capture binary present & DRI3 available):
      Spawn vd-vaapi-capture <srcX> <srcY> <srcW> <srcH> <outW> <outH> <fps> <kbps> <gop> /dev/dri/renderD128
      Create single GPU xcb_pixmap_t + export DMA-BUF via xcb_dri3_buffer_from_pixmap + import VAAPI DRM_PRIME v1 surface
      Configure h264_vaapi with compression_level=7, bf=0, slices=1, aud=0, sei=0, rc_mode=VBR (maxrate=kbps, bit_rate=min(kbps, max(1000, kbps*7/10))), long GOP=max(fps*2, 60)
      Monitor non-blocking stdin pipe for 1-byte 'K' command -> set force_idr=1 for next frame (<16ms on-demand IDR)
      Per frame (paced at fps):
        Drain XFixesCursorNotify & XDamageNotify; query cursor position
        IF first frame OR desktop dirty OR cursor moved/changed OR force_idr:
          Reset static_frames = 0
          IF first frame OR desktop dirty OR cursor moved/changed:
            xcb_damage_subtract BEFORE xcb_copy_area (GPU-to-GPU blit)
            XRender GPU composite cursor onto pixmap
            VAAPI VPP GPU BGRX->NV12 (+ GPU scale if outW/outH != srcW/srcH)
        ELSE (idle static screen):
          static_frames++
          IF static_frames > 12 (~200ms unchanged) AND (static_frames % max(1, fps/3)) != 0:
            Skip avcodec_send_frame (adaptive ~3 fps keepalive when static, <0.5 Mbps; instant 60 fps resume on any XDamage/cursor event or 'K' IDR)
            Sleep until next frame tick; continue
          Reuse last NV12 VAAPI hardware surface directly (0 copy / 0 VPP)
        IF force_idr -> send_frame->pict_type = AV_PICTURE_TYPE_I; force_idr = 0
        Encode via libavcodec h264_vaapi
        Set flags bit0=keyFrame; when !keyFrame AND 4-byte Annex-B prefix AND first NAL type==1 (single slice), set flags bit1=single4ByteNal
        Emit [4B len LE][1B flags][H.264 Annex-B] in a single writev() syscall to stdout (0 fMP4 mux/demux)
      C# TryCaptureVaapiNativeAsync runs on a dedicated LongRunning blocking thread:
        Expose RequestKeyFrame() on IOriginalDesktopCaptureBackend -> writes 'K' to active vd-vaapi-capture stdin immediately (avoids restarting encoder on ForceKeyFrame)
        Synchronously ReadExactly(5B header + payload) on reused growable frame buffer (0 async ThreadPool hops, 0 per-frame CancelAfter)
        Lightweight 1-second timer watchdog compares lastActivityTick against 3.5s (pre-first-frame) / 12s (streaming) timeout and kills stalled child
        WHEN (flags & 0x02) != 0 -> O(1) zero-scan FormatSingle4ByteNal (in-place 3B Annex-B offset or 4B AVCC length); keyframes still run full FormatNalsSlice
      IF fails before first frame (e.g. Xvnc without DRI3) -> seamlessly fallback to FFmpeg
    FALLBACK (FFmpeg):
      IF encoder == "h264_vaapi" AND vaapiGpuScale:
        Use -filter_threads 1, -vaapi_device /dev/dri/renderD128
        1:1 no-scale: format=bgr0,setsar=1,hwupload,scale_vaapi=format=nv12 (省去冗余缩放)
        Scaled:       format=bgr0,setsar=1,hwupload,scale_vaapi=w=<W>:h=<H>:format=nv12 (保持默认缩放画质)
        Encoder: -c:v h264_vaapi -threads 1 -compression_level 7
        IF fails before first frame -> fallback to CPU swscale VAAPI -> h264_qsv -> libx264
    Linux PlatformAudioCaptureBackend:
      Run on a single dedicated LongRunning blocking thread (0 PeriodicTimer(10ms), 0 Channel, 0 ThreadPool hops)
      Start parec (48kHz/2ch/s16le, --latency-msec=20); use libc poll(SafeHandle fd, POLLIN, 60ms active / 20ms idle) + synchronous read into 3840B buffer
      Every 1920B (10ms) deliver immediately to SendAudioPcm (preserves 1920B protocol contract); on poll timeout/suspend or missing endpoint, emit paced 1920B Silence blocks
      Windows path retains WASAPI + PeriodicTimer(10ms) + 16-slot ring buffer
    ObfT_3DC0.Write() (AES-256-CBC stream framing):
      Use per-instance 4096-byte CSPRNG padding pool refilled via RandomNumberGenerator.Fill once per 256 writes (eliminates 99.6% per-packet RAND_bytes syscalls while keeping identical wire format & CSPRNG padding)
    GOP = max(1, fps * 3 / 10) (~300ms, within 350ms ForceKeyFrame window, 33% fewer IDRs)
    Reuse single CancellationTokenSource + kill registration across MP4 boxes in CaptureAsync
    Reuse 3840-byte parec read buffer in DesktopAudio.RunAsync
  ON Linux Clipboard & Chinese TextInput (原协议 + 辅助插件 + 办公模式全支持):
    Default enable Clipboard when /usr/bin/xclip exists (unless --no-clipboard)
    X11Desktop.RequireLogin(fresh=false) caches loginctl result for 2000 ms (fresh=true still real-time)
    XcbDesktop.ReadClipboardOwner() reuses already-open XCB connection + cached CLIPBOARD atom (0 per-poll xcb_connect)
    LinuxPluginBackend implements IHostClipboardBackend & IHostClipboardImageBackend:
      Advertise Clipboard, ClipboardImage, TextInput in GetCapabilities()
      Require desktop unlocked before read/write; PollClipboard returns immediately whenever owner == lastClipboardOwner (even when empty, 0 idle xclip forks) + SHA-256 deduplication
    X11Input.Text(text):
      When /usr/bin/xclip available: write UTF-8 to X11 CLIPBOARD (suppressing clipboard echo) and inject Ctrl+Shift+V (if focused WM_CLASS is a terminal) or Ctrl+V (otherwise); fallback to Ctrl+Shift+U Unicode hex when xclip absent
  ON OriginalControlSessionHandler + UnifiedDesktopService (Linux 原协议动态切换 DISPLAY):
    Expose RequestDisplayReload() / UnifiedDesktopService.NotifyDisplaySwitched()
    VideoLoopAsync waits on event-driven SemaphoreSlim wakeup (signaled on SwitchMonitor / Reload / ForceKeyFrame / Profile change; idle timeout 500 ms; active keyframe wait 40 ms) instead of unconditional 40 ms polling
    ON display reload OR SwitchMonitor cycling across X11 displays (:0 <-> :1):
      Break current capture segment immediately via wakeup signal without closing 4-channel TCP session
      Call input.ReloadDisplay() -> release held keys/buttons & reopen XTEST on new DISPLAY
      Re-enumerate displays, reset monitor=0 & sentFormat=null, emit FormatChanged & restart capture on new DISPLAY
    Wire bidirectional sync with LinuxPlugins (config.set desktop.x11Display -> NotifyDisplaySwitched; SwitchMonitor -> SwitchDisplayTarget + broadcast desktop.displays)
  ON startup (Program.cs):
    X11Connection.EnsureActiveDisplay(null) // 自动识别当前用户的 :0 (/tmp/xauth_*) 与 :1 (~/.Xauthority)
    IF --join passed:
      Ensure plugin directory (0700), plugin-token.txt (0600, 32+ chars), remote-gamepad.json (browserMediaPath)
      Locate BrowserMedia binary (same dir or build output) and run relay join enrollment
  ON X11Desktop:
    Support SwitchDisplay(targetDisplay) -> atomic X11Connection.SelectDisplay + refresh login/screen
    Expose HasLogin (whether current DISPLAY is tracked by systemd-logind)
  ON XcbDesktop.RequireDesktop(fresh):
    RequireLogin(fresh) // 若有 logind 会话，强制校验 LockedHint=no 且 Active=yes
    IF !fresh AND now < screensaverCheckedUntil -> allow (200 ms 短期缓存，避免发包循环内每秒数百次同步 X11 往返)
    Query xcb_screensaver_query_info -> read state (offset 1) and kind (offset 24)
    IF state in {0 (OFF), 3 (DISABLED)} -> update screensaverCheckedUntil (+200 ms), allow
    IF HasLogin AND state == 1 (ON) AND kind == 0 (BLANKED):
      Re-verify RequireLogin(fresh=true) // 复位空闲黑屏前强制实时核验未锁屏
      Call xcb_force_screen_saver(RESET) + xcb_flush -> update screensaverCheckedUntil (+200 ms), allow
    ELSE -> screensaverCheckedUntil = 0; throw UnauthorizedAccessException (外部屏保/真正锁屏/无 logind 私有会话仍严格拦截)
  ON XcbDesktop.ReadActiveScreen(activeIndex):
    Reuse already-open XCB connection for xcb_randr_get_monitors (no per-frame xcb_connect/xauth/disconnect)
  ON X11OfficeCapture (implements IOfficeCapture + IOfficeDirtyHint + IOfficeWaitable):
    Init optional XDamage (XCB_DAMAGE_REPORT_LEVEL_BOUNDING_BOX) + RandR ScreenChangeNotify + MIT-SHM segment (shmctl IPC_RMID immediately)
    Expose WaitForNextFrameAsync(maxDelayMs, stop): when XDamage active, poll(xcb_get_file_descriptor(connection), POLLIN, min(maxDelayMs, 250ms)) -> wakes in <0.5ms on DamageNotify, 4Hz idle instead of 40Hz polling
    Maintain double-buffered reusable byte[] (buffers[0], buffers[1]) to avoid 8.3 MB/frame LOH GC
  ON LinuxPluginBackend.StartAudio (办公模式音频批处理与静音抑制):
    Zero-copy read via MemoryMarshal.TryGetArray; detect digital silence via Vector/Span ContainsAnyExcept((byte)0)
    After 200ms continuous all-zero silence, suppress empty WebSocket PCM sends until first non-zero block arrives (0ms resume)
    Coalesce active PCM blocks into 40ms (7680B) batches before publishing to HostMediaHub (cuts WebSocket frames from 100/s to 25/s when active and 0/s when silent)
    ON ReadOffice(out reset):
      RequireDesktop(fresh=false)
      Drain non-blocking xcb_poll_for_event -> accumulate DamageNotify dirty rect + detect RandR screen change
      Refresh active screen via ReadActiveScreen only on init / RandR event / monitor switch / 1000 ms safety interval
      IF area changed OR no previous frame:
        reset = true; grab full area via MIT-SHM (fallback xcb_get_image) + SIMD Vector128<uint> single-pass opaque BGRX copy into buffers[0]
        Copy buffers[0] -> buffers[1]; clear prevDirty; LastDirtyBounds = null; return lastFrame
      IF XDamage active AND no dirty rect intersects area:
        reset = false; LastDirtyBounds = null; return cached lastFrame (ReferenceEquals fast path -> 0 capture / 0 diff / 0 alloc)
      ELSE:
        Select nextSlot = 1 - activeSlot; sync ONLY prevDirty rows from buffers[activeSlot] -> buffers[nextSlot]
        Call xcb_damage_subtract(0, 0) + xcb_flush BEFORE grabbing pixels (zero missed concurrent pixels)
        Grab ONLY clipped dirty rect (or full area if >60% dirty / no XDamage) via MIT-SHM (fallback xcb_get_image) + SIMD Vector128<uint> copy
        Update activeSlot, prevDirty, LastDirtyBounds -> OfficeEncoder skips clean regions outside LastDirtyBounds (unless crop changed or repair due)
  ON LinuxPlugins:
    Provide XcbDesktop (implementing IMoveAwareAppWindows: Bounds/ActivateWindowAsync/ResizeAsync/WatchFocusedWindow + CreatedOrder + Active)
    Provide X11DisplayResolutionBackend to RemoteGamepadPlugin
    Provide readX11Displays & switchX11Display & readScreens callbacks to RemoteGamepadPlugin
  ON XvncRefreshKeepalive (TigerVNC 1.16+ 无客户端 1 FPS VBlank 兼容):
    Detect current DISPLAY (":N") against /proc/<pid>/cmdline owned by current UID matching Xvnc :N
      Parse -rfbport (default 5900+N) & -rfbauth (default ~/.config/tigervnc/passwd or ~/.vnc/passwd)
      Normal Xorg (e.g. :0) -> no-op, zero connections opened
    Manage reference-counted active lease Acquire() -> IDisposable:
      Acquired when X11OfficeCapture opens (office stream) OR UnifiedDesktopService serves an Original Protocol session
      Connect loopback 127.0.0.1:<rfbport>, negotiate RFB 003.008:
        Prefer None (1) or VncAuth (2) using pure managed FIPS-46 DES (no libvncclient / OpenSSL legacy provider dependency)
        Send ClientInit(shared=1), read ServerInit, NEVER send FramebufferUpdateRequest or input
        Run quiet async drain loop for sporadic server control messages (0 B/s steady-state traffic)
      On last lease Dispose() -> immediately close loopback socket so Xvnc returns to 1 FPS power saving
      On SwitchDisplayTarget / CycleX11Display -> call OnDisplayChanged() to drop old connection and re-evaluate new DISPLAY
```

## 远程 Wintab 数位板适配伪代码

```text
MODULE LinuxPluginBackend (implements IHostPenBackend):
  PenOutput = new LinuxPenOutput(desktop, windows) // 基于 /dev/uinput 懒创建 AASC Virtual Wintab Pen
  ON SwitchDisplayTarget / RecreateInput / Dispose:
    先调用 PenOutput.Cancel() 安全抬笔离屏，避免切 DISPLAY 或切显示器残留按压状态

MODULE WindowsPluginBackend (implements IHostPenBackend):
  PenOutput = new WindowsPenOutput() // 写入 Local\AascWintabBridgeV1_Shm 供原生 x64/x86 虚拟 wintab32.dll 消费
```
// 完整线缆协议（PenWire Kind=6）、共享内存 ABI、wintab32.dll 打包与 uinput 状态机见 virtual-desktop-streamer/docs/spec/wintab-pen.md
