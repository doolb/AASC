# Virtual Desktop 跨平台原协议核心库实现伪代码

## 1. 传递闭包自动抽取器（scripts/extract-protocol-core.cjs）

```text
函数 ExtractProtocolCore(rebuiltSrcDir, outputCoreDir, templateDir):
    校验 rebuiltSrcDir 存在
    第一阶段：扫描 rebuiltSrcDir 中所有纯托管候选 .cs 文件
        排除目录前缀:
            - Aasc/、CSCore/、Cysharp/、DirectShowLib/、FFmpeg/、FxResources/、JetBrains/、K4os/、MS/、
              MediaFoundation/、Microsoft/、NLog/、Newtonsoft/、Open/、Properties/、ProtoBuf/、
              SevenZip/、SharpDX/、SmartAssembly/、SteamKit2/、System/（白名单放行 System/Threading/Tasks/TaskExtensions.cs）、
              WK/、VirtualDesktop/UI/、VirtualDesktop/Win32/、VirtualDesktop/Streamer/
        Xenko 仅保留:
            - Xenko/Core/Mathematics/*（排除 Module.cs）
            - Xenko/Core/Annotations/*
            - Xenko/Core/{Data*Attribute,DataMemberMode,DataStyle,Interop,ScalarStyle,Utilities}.cs
            - Xenko/VR/HmdType.cs
        内容禁止模式:
            - System.ServiceModel / System.Windows / System.Drawing / SharpDX / Windows DllImport
        建立三类索引:
            1) 类型声明名 -> 候选文件列表（同时为 *Attribute 注册去掉 Attribute 后缀的短名）
            2) 命名空间::扩展方法名 -> 静态类文件列表（匹配 (this ...) 参数）

    第二阶段：从协议根种子执行 BFS 传递闭包搜索
        根种子:
            - VirtualDesktop/{Core,Interfaces,Mobile,Net}/*（排除 CurrentProcess.cs / PriorityScheduler.cs）
            - ObfN_C295/ObfT_3DC1.cs (UDP 38850 发现)
            - ObfN_C29D/ObfT_3DC3.cs (配对请求参数)
            - ObfN_C29402/ObfT_3DC0.cs (AES-CBC 7-bit 帧长前缀加密流)
            - ObfN_0302/ObfT_3DD4.cs (四通道基础 TCP 传输基类)
            - ObfN_C28202/ObfT_3DE4.cs (视频通道 38830)
            - ObfN_C28C/ObfT_3DD3.cs (音频通道 38840)
            - ObfN_1F/ObfT_3DE3.cs (输入通道 38820)
            - ObfN_1C02/ObfT_3DB4.cs (完整与截短的 FrameData)
            - ObfN_C28B/ObfT_3DA1.cs、ObfN_0F/ObfT_3D9D.cs (原版输入/震动结构)
        BFS 展开每个文件的 using 命名空间与当前命名空间的各级父前缀，按标识符匹配类型与扩展方法收敛出含完整 FrameData 的 176 个闭包文件

    第三阶段：跨平台 .NET 10 源码适配并写入 outputCoreDir
        清空并重建 outputCoreDir
        对每个闭包文件:
            - 移除 [HandleProcessCorruptedStateExceptions]
            - Xenko/Core/Utilities.cs: 将 using Xenko.Core.Native 与 NativeInvoke.Sleep 替换为 System.Threading.Thread.Sleep
            - System/Threading/Tasks/TaskExtensions.cs: 类名重命名为 VirtualDesktopTaskExtensions
            - 审计 [DllImport] 残留数（断言为 0）
        复制 templateDir 中的 VirtualDesktop.Protocol.Core.csproj、HostBackends.cs、UnifiedProtocolHost.cs、OriginalWire.cs、OriginalControlSessionHandler.cs
        写出 artifacts/reports/protocol-core-extract.json
```

## 2. 跨平台后端接口与统一宿主编排器（命名空间 `Aasc.VirtualDesktop.Host`）

```text
接口 IDesktopCaptureBackend : IAsyncDisposable:
    EnumerateDisplays() -> IReadOnlyList<DisplayDescriptor>
    StartCaptureAsync(displayId, onEncodedFrame(VideoFramePacket), ct)
    StopCaptureAsync(ct)

接口 IAudioCaptureBackend : IAsyncDisposable:
    Format: AudioCaptureFormat (48000 Hz, 2 ch, 16-bit)
    StartCaptureAsync(onPcmFrame(ReadOnlyMemory<byte>), ct)
    StopCaptureAsync(ct)

接口 IInputInjectionBackend : IAsyncDisposable:
    ApplyTrackingAndGamepadStateAsync(ObfT_3DA1 state, ct)
    InjectMouseMoveAsync(x, y, absolute, ct)
    InjectMouseButtonAsync(button, pressed, ct)
    InjectKeyAsync(keyCode, pressed, ct)

接口 IPairingPromptBackend:
    ConfirmPairingAsync(Platform, accountName, ct) -> Task<bool>

接口 IHostSettingsStore:
    LoadIdentityAsync(ct) -> Task<HostIdentity?>
    SaveIdentityAsync(HostIdentity, ct) -> Task

类 UnifiedProtocolHost : IAsyncDisposable:
    字段:
        _sessionAes: Aes                   // 256-bit AES-CBC, PaddingMode.None
        _connectionGuid: Guid
        _computer: Computer                // OS.Windows 兼容声明 + Real NetworkAdapter[] + Key/IV/ConnectionID
        _discovery: ObfT_3DC1?             // 原版 UDP 38850 RSA/AES 发现服务
        _controlChannel: NetMessagingClient (端口可配，默认 38810，0 自动分配)
        _videoChannel: ObfT_3DE4            (默认 38830)
        _audioChannel: ObfT_3DD3            (默认 38840)
        _inputChannel: ObfT_3DE3            (默认 38820)

    方法 StartAsync(ct):
        若 _options.EnableDiscovery:
            启动 ObfT_3DC1，绑定 ObfM_213CB 配对回调（批准后加入白名单并重启发现）与 ObfM_213CD 唤醒回调
            调用 ObfT_3DC1.ObfM_213D0(allowedAccountsSnapshot, _computer)
            等待 Listening 或 DiscoveryCompletion → 仅在端口实际绑定成功时报告就绪

    方法 AcceptSessionAsync(ct):
        调用 AcceptChannelsAsync(null, ct)，接入后 StartInput(ct)

    方法 AcceptChannelsAsync(peer, ct):
        将四个通道的 ExpectedPeer 设为 peer，统一宿主取授权发现通知的源地址
        并发调用 ObfM_21407，控制始终打开加密，其余三通道使用 EncryptLocalTraffic
        完成接入后：
            - ControlChannel 自动进入 NetMessagingClient 异步 NetMessage 接收循环并触发 ControlMessageReceived
            - 控制消息按 1 字节类型和大端 int32 长度完整读取，上限 8 MiB

    方法 StartInput(ct):
        启动 OriginalInputReader，读满 12 字节头及指定长度负载
        LZ4 解压，校验六种合法长度之一和 XxHash3，清零结构尾部
        取 ObfT_3DB4 帧号和 ObfT_3DA1，派发至 InputStateReceived 与 IInputInjectionBackend

    方法 SendControlMessage(NetMessage):
        调用 message.ObfM_21479(_controlChannel)

    方法 SendVideoFrame(in VideoFramePacket):
        构造 ObfT_3DD2 帧头，固定 frame.Payload 指针，调用 _videoChannel.ObfM_21445(ref header, ptr, frame.IsAnnexB)

    方法 SendAudioPcm(ReadOnlyMemory<byte> pcm):
        固定 pcm 指针，调用 _audioChannel.ObfM_213F4(ptr, pcm.Length)

    方法 RotateSessionCredentials():
        生成新 256-bit Aes + 新 ConnectionGuid 并重建 Computer 元数据

    方法 DisconnectSessionAsync() / DisposeAsync():
        取消输入循环、调用 4 通道 ObfM_21408 断开并 Dispose 全部通道、发现服务与会话密钥
```

## 3. Linux `.NET 10` 自动化闭环测试（tools/ProtocolCoreTests/Program.cs）

```text
函数 RunProtocolCoreTests():
    T1_CrossPlatformAssemblyAndMetadata:
        校验 VirtualDesktop.Protocol.Core 程序集引用列表不含 Presentation*/WindowsBase/WinForms/ServiceModel/SharpDX
        验证 InMemoryHostSettingsStore 读写闭环
    T2_Udp38850DiscoveryAndPairingAndKnock:
        启动 UnifiedProtocolHost (UDP 38850)
        1) 已授权账号发送原协议 RSA-1024 + AES-256-CBC 探查包，解密校验 Computer Name/ID/ConnectionID/Key/IV
        2) 未授权账号触发 IPairingPromptBackend 自动批准并加入白名单，重新探查成功
        3) 发送 17 字节 ConnectionID + Platform 唤醒包，验证 DiscoveryClientKnockReceived 事件触发
    T3_FourChannelAesLoopbackControlVideoAudioInput (encrypt = true):
        在随机双栈端口并行建立四通道 AES-CBC 加密连接:
        - Control: 大端长度头 NetMessage 双向收发（BeginStreaming / ClipboardText）
        - Video: 发送 3 字节起始码 Annex-B (SPS+PPS+IDR)，客户端校验包类型 0 + ObfT_3DD2 帧头 + 大端 AVCC 负载逐字节一致
        - Audio: 发送 1920 字节 48kHz/2ch/16-bit PCM，客户端校验长度头与负载逐字节一致
        - Input: 客户端 LZ4 + XxHash3 编码 ObfT_3DA1 (GamepadModel.Xbox360)，验证宿主与 IInputInjectionBackend 准确解包
    T4_FourChannelPlainLoopbackControlVideoAudioInput (encrypt = false):
        同上全套四通道明文闭环验证
    T5_CredentialRotationAndCleanDispose:
        验证 RotateSessionCredentials 刷新 Key 与 ConnectionID 且 DisposeAsync 干净退出
    T6_UnmodifiedClientDirectProtocolDiscovery:
        在独立可回收 AssemblyLoadContext 中加载未修改客户端 direct-protocol/VirtualDesktop.Net.dll 与 VirtualDesktop.Interfaces.dll
        调用原厂 ComputerDiscoveryClient.CreateBroadcastMessage -> UDP 38850 -> 原厂 AesStream + XmlReader + ComputerSerializer.ReadObject
        校验反序列化出的 Computer 与 Linux .NET 10 UnifiedProtocolHost 完全一致
```
