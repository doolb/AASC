# VD 原生 VNC 与 RDP 会话伪代码

## 按协议选择线路

```text
新建 VNC/RDP → TCP 直连映射 Direct，公网反向网关映射 Reverse
新建 scrcpy → TCP 直连映射 Adb，公网反向网关映射 Reverse，手机自带网关映射 MobileGateway
切换协议 → 保留共同可用的线路，否则桌面默认 Direct，手机默认 MobileGateway
切换线路 → 根据实际线路值更新界面，清除临时令牌、密码与选屏，分开保留 ADB 和网关端口
载入收藏 → 沿用原线路值和原凭据绑定。已隐藏线路只展示为原记录的当前值，不加入新线路菜单
保存和连接 → 用实际线路值，不把下拉列表下标写入设备记录
```

## 敏感文本确认与跨窗口复制同步

```text
RfbClipboard 敏感文本回调：
    event Action<SensitiveClipboardRequest>? SensitiveRequested
    SensitiveClipboardRequest(bool Outgoing, int Revision, string Reason, string Text)
    本地 Offer(text, userAction) 或远端 Deliver(value)：
        命中 IsPrivate(text) →
            若未注册 SensitiveRequested → 保持原有静默拦截并提示
            若已注册 → 暂停本次传输，不写入本地也不通知远端
                保存 pendingSensitive = (Outgoing, Revision, text, Fingerprint)
                若同方向同指纹上次已被用户取消（dismissedSensitive），且非 userAction → 不重复弹窗
                通知 UI 线程展示确认框（方向、目标设备名、原因，隐藏正文，默认按钮=取消）
    用户点击「取消」或关闭窗口：
        ApproveSensitive(revision, allow=false) → 记录 dismissedSensitive，清除 pendingSensitive，若 Outgoing 则 Retire()
    用户点击「仅本次复制」：
        ApproveSensitive(revision, allow=true) →
            核对当前会话活跃、revision 匹配且 pendingSensitive 一致，否则拒绝过期确认
            Outgoing → 按正常编码/限额校验后仅发布这一次快照（不改自动同步方向）
            Incoming → 仅交付这一次文本给 Received，不持久化放行

跨窗口复制自动同步：
    会话启动时记录初始剪贴板序号 baselineSeq（连接前已有内容绝不自动发送）
    本程序写入远端文本到系统剪贴板后 → 更新 baselineSeq = GetClipboardSequenceNumber() 并记录 Written(rev, text)
    窗口 Deactivated → 仅释放焦点和输入，不丢弃 baselineSeq
    窗口 Activated → 恢复 session.Focus(true)，不调用 Baseline() 抹除序号
        下一次轮询或立即触发 PollClipboard() 时，若 GetClipboardSequenceNumber() != baselineSeq：
            读取系统剪贴板并调用 Offer(text, false)；仅在读取/处理完成后更新 baselineSeq
            若期间未发生变化，则不重复发送
```

## WPF 入口与工作台整合伪代码

```text
右侧手动连接 ConnectionMode：
    0=插件连接 | 1=原协议直连 | 2=原协议 UDP 聚合 | 3=VNC | 4=RDP | 5=Android 手机 · scrcpy
    选中 3/4/5 时隐藏 PluginFields/DirectFields，显示内嵌 NativeConnectPanel（线路、地址/网关、密码/记住密码、VNC 显示号与安全类型、RDP 用户名/域/分辨率/NLA/证书指纹、scrcpy ADB/令牌/选屏/预览/音频）
    连接按钮与收藏按钮复用或切换为原生连接/收藏动作

设备列表 Render()：
    已有 VD 电脑卡片操作行：
        [连接] [办公连接] [仅转发(按需)] [VNC / RDP ▾] [更多]
        点击 VNC / RDP ▾ 菜单项 → 选中手动连接对应协议（VNC 或 RDP），预填该电脑本地 IP（或公网 HostId + 反向网关）与名称，清空密码并聚焦输入
    合入 NativeProfiles.Load() 卡片：
        按 DeviceSearch / FavoritesOnly 过滤
        卡片操作行：[连接/进入工作台] [编辑] [更多(收藏/取消收藏、移除)]
        点击「连接」→ 若为免额外输入项（或已记住密码）直接发起连接进入工作台；需要输密码/令牌/选屏时填入右侧手动连接并聚焦密码或令牌框

工作台 NativeVideoWindow 承接原生会话（单活动会话）：
    活动原生会话字段 nativeSession / nativeProfile / nativeChoice / nativeBitmap / nativePrimary / nativeSecondary
    发起 VD 会话或原生会话前互斥检查（已有活动会话时提示先断开）
    进入工作台（SelectPage(ClientPage.Workspace)）：
        scrcpy → 复用 VideoContainer 的 D3D11VideoHost 播放主屏，VideoFrame 内右下/右上叠层显示 Secondary 预览 D3D11VideoHost
        VNC/RDP → VideoFrame 内显示 NativeDesktopView（WPF Image/WriteableBitmap + DesktopIme 中文输入层，保留原始大小/自适应切换与指针映射）
        控制中心 Drawer：
            隐藏不适用的插件/原协议面板，显示 NativeSessionTools（断开、暂停输入、全屏、小窗、原始大小、Ctrl+Alt+Del、VNC 剪贴板菜单与方向、RDP 证书摘要、scrcpy 切屏/输入模式/校准/捕获鼠标/返回/主页/最近任务）
            顶部/底部状态条 Metrics 显示统一速率/延迟/安全状态
        返回设备页时保持 nativeSession 在后台运行，左侧 RemoteDeviceCard 显示目标名与「返回远控」
        断开或关闭窗口时统一释放 nativeSession、音视频播放器、预览与输入状态并退回设备页
```

## 设备密码伪代码

```text
密码框只接收本次新密码，不回显已保存值，手机线路隐藏开关
  设备标识及协议、主机端口、线路、账号、网关目标、安全策略 → 生成受限存储索引
  勾选记住 且未输入且已有该设备记录 → 只读取精确匹配的本机凭据
  建立会话前取设备的编辑版本，首帧后比较版本。已修改、取消或删除的记录丢弃迟到的回调
  已出画且版本一致 → 按本轮确认的证书和安全选项重新计算索引，保存凭据，存储失败时不写明文
  只收藏时只维护已有的完全匹配项，不写入输入框内容
  取消勾选、删除设备、替换目标或历史淘汰 → 删除旧绑定，递增编辑版本，禁止旧值自动参与以后的连接
  地址或身份变更不复用旧密码。保存、错误和测试输出不得携带密码
```

## RDP 首次信任伪代码

```text
检查证书及有效期 → 无效时拒绝
有指定指纹 → 一致才继续，冲突时不允许点击忽略
无指定指纹 → 校验名称与链，二者均通过则继续
  失败 → 通过该查看窗口展示失败原因和证书信息，默认取消
  取消、超时、连接结束或旧窗口回调 → 终止
  仅本次 → 本连接只接受弹窗展示的证书
  记住 → 仅本次连接先采用已核对的证书，出画后绑定该主机、端口、线路及目标，保存 SHA-256
  证书选择不自动勾选记住密码，不改变系统信任
```

## 新 VNC 会话默认值与中文输入

```text
保留既有 Security 数字，未指定时选 Auto，显式配置仍精确匹配
  若支持 VeNCrypt，读取全部子类型，优先 X509Vnc，验证失败立即停止
  无 X509Vnc 时只在直连私网或已确认回环选 TLSVnc
  无 VeNCrypt 且有 VncAuth 时必须是已确认的回环路径，否则拒绝
  拒绝无认证及不支持的选项，界面显示实际结果
VNC 连接时默认双向，仅在窗口有焦点且未暂停时同步本会话新文本
  工具栏只显示当前方向菜单，手动发送与取回收进菜单，执行一次后维持原方向
  切换至手动或单向立即生效，后台、敏感数据、旧快照和回显均不自动提交
  WPF 中文输入法候选交给本机，组合期间不发拼音，最终提交一次
  Android 输入框获得焦点 → 交给本地 IME，组合期间不截获物理键，提交后清缓冲
  两端按 Unicode 码点送入 RFB，保留快捷键与显式中文剪贴板发送
```

2027-01-01　[设计](../design/native-vnc-rdp.md)的当前实现。WPF 的 `NativeConnectWindow`、`NativeViewerWindow` 和 Android 的 `NativeDesktopActivity` 共享 `src/Shared/Native`。

## 1. 复用边界

```text
NativeProfiles 保存非秘密参数 → 收藏优先，最近 80 项，至多 64 个收藏
每次独立构造 NativeSession，捕获本次设备编辑版本。删除、取消或修改设备后忽略旧连接的首帧保存回调
Direct → TCP 双向流
Lan / Directory / Reverse → NativeGatewaySession → 已授权目标 NativeTcp
Adb → 本机成对的 NativeLink 与已授权传统调试标准流，只支持 scrcpy
Mobile → 手机只读 TLS，禁止 VNC/RDP
MobileGateway → 手机网关 TLS，核对独立握手与唯一目标，仅按机主本轮授权使用 scrcpy
桌面图形 → PixelSurface → 按变化区域提交 WPF WriteableBitmap 或 Android Bitmap
手机视频 → ScrcpyClient → H.264 解码器
```

## 2. 连接流程

```text
打开设备卡片
    校验协议、主机与端口、权限及此次设置
    创建独立会话和取消令牌，禁止复用旧连接的回调
    若直连，保持真实服务器名并用 TCP 连接目标
    若经 VD 网关，建立已认证的指定目标流，保留预期的原服务器身份
    按协议建立引擎，显示实际安全模式，提交对应目标的凭据
    当引擎确认登录和远程尺寸，创建对应代次的缓冲区
    显示首个有效画面，启用已获准的交互
    收到远端关闭、取消、撤权或不可恢复错误时执行统一清理

VNC 引擎
    协商 RFB 版本及允许的安全类型，由协议库完成认证
    请求共享方式，读取服务端初始化，限制桌面尺寸、像素格式与文本长度
    只声明已通过验证的编码，先请求完整画面，再处理增量与协商扩展
    逐条在持久缓冲中应用更新，核对 CopyRect 源和目标，处理重叠
    服务端调整尺寸时换代，重新获取有效基线
    键盘映射为 keysym，鼠标携带坐标和完整按钮状态，滚轮发送按下与释放

RDP 引擎
  Android 上只在首次使用前由 JNI 环境取得 JavaVM，调用 WinPR 的初始化入口，失败则拒绝创建会话
    核对目标名和证书策略，按服务端支持使用 TLS 与 NLA
    通过引擎的认证回调按需读取凭据，禁止密码进入命令行或日志
    首版协商单屏和固定登录尺寸，禁用未获准的虚拟通道
    将图形更新回调转成规范化区域，在回调结束前复制或取得明确的引用所有权
    物理键走扫描码，文字提交按能力走 Unicode，禁止同一输入重复发送
    窗口变化先本地缩放，只有用户开启且双方支持时才改变远程尺寸
```

## 3. 指定目标的网关转发

```text
NativeGatewayOptions → /native → mTLS 与线路授权 → 版本 1 且 authorized
每次 ICE 尝试创建新的 NativeChannels，等待全部可靠有序通道就绪
接收 targets，只显示会话身份有权打开、协议匹配的目标
检查目标 ID / 协议 / 机主设置的别名，传统 VncAuth 额外要求 Loopback
发送 open(target, protocol)，核对 opened，连接一轮只开启一个目标
NativeTcp → 16 KiB 分片，按顺序传输，收发队列超限时终止
VNC → 协议层直接读写该流
RDP → 自定义 transport 层和非阻塞回调，TLS 仍校验用户提供的服务器身份
拒绝透传任意目的地址。撤权、信令终止、断网都关闭双向流，不改用其他线路
```

网关只中转指定的目标字节。外层保护延伸到网关，末段由协议本身决定。RDP 当前只代理 TCP。

## 4. 绘制、输入、退出

```text
收到图形变化
    校验代次、坐标、行跨度、字节数和总内存，超限则拒绝
    协议线程按顺序维护持久画面，累计尚未呈现的变化矩形
    渲染线程取得有效快照或同步保护的表面，批量上传变化区域
    繁忙时合并显示通知，保留全部已解码的图形状态
    记录实际呈现次数、区域覆盖率和延迟，区分收到更新与屏幕呈现

用户交互
    先应用窗口 DPI、缩放和平移的逆变换，再转换为远端坐标
    指针越界不产生新点击，抬起事件仍释放原状态
    切换协议、失焦或主动断开前尽力释放触点、鼠标和按键
    断网后只清除本地状态，不能承诺远端已收到释放，禁止重放

释放
    标记会话失效，停止输入，取消网络及解码任务
    关闭引擎与通道，等待原生回调退出，再释放表面、凭据引用和会话租约
    不注销远端用户，不关闭远端桌面服务，不修改旧配置
```

两端按会话隔离图形缓存，尺寸或权限改变时取消旧状态。桌面只合并显示通知，不丢弃协议增量。失败提示区分目标身份、服务端安全能力、授权、网络和渲染，不带凭据、剪贴板内容或裸数据。

## 5. VNC 原生中文剪贴板

```text
Android 专用真机验收 → 固定合成字符串，接收事件重定向到进程内，不取机主系统剪贴板
专用空白 AVD → 要求显式模拟器验收指令、硬件和 ABI 检查，关闭主机剪贴板共享
  让 ClipboardManager 写入合成文本，手动发送或依靠前台通知自动发送
  接收端核对 UTF-8 原文，再反送另一条合成文本
  等待实际 Android 剪贴板获得新值，验证手动取回及自动双向均保留空格、换行、表情和生僻汉字
  卸载临时验证包，结束后清理整台临时模拟器
```

### 协商和编码

1. 连接独立持有协商状态。引擎通过 SetEncodings 声明 Extended Clipboard（0xC0A1E5CE），等待服务器 Caps，按实际能力回复支持的文本格式和动作。扩展握手与基础 RFB 版本分开判断。只看对端支持 RFB 3.8 不足以确认中文互通。
2. 使用 Notify、Request、Provide 的按需交换，按能力支持 Peek。声明 UTF-8 主动推送上限为 0，要求先通知。该值不禁止按需请求。对于延迟供数的 X11 剪贴板，先注册本轮文本快照并通知可取，允许远端第一次粘贴时才请求内容。RFB 没有系统剪贴板落地确认，区分「已通知」「已发送」和「已写入本机」，不能显示未经确认的粘贴成功。
3. ClientCutText / ServerCutText 的带符号长度小于零时按扩展解析，边界检查先于取反和内存分配。检查动作、格式、长度及字节序，按 Provide 的 zlib 负载逐格式处理。文本使用严格 UTF-8，行结束为 CRLF，长度按字节计并包含末尾一个 NUL。接收只去掉协议终止符，禁止 Trim 和损失性替换。拒绝内嵌 NUL、无效 UTF-8 和损坏的压缩流。
4. 传统非负长度报文按 Latin-1 和 LF 处理。发送前严格校验可表示性。对端仅支持传统格式时，允许可表示的文本，不尝试把任意二进制当作 UTF-8，也不宣称能修复已被上游替换的字符。
5. 兼容本机 MaxCutText 262144 字节，分别检查压缩消息和解压后的长度、格式总量、计数与读取时限，不能只限制字符数。超限不截断，提示分段。完整跳过可安全跳过的消息，否则结束异常连接。对端主动推送上限、本机安全预算和实际服务端接收上限含义不同。

### 会话与焦点

```text
本机复制或点击发送
    核对活动会话、方向、前台焦点与此次用户授权
    仅读纯文本，不解析路径、URI、图片或文件
    忽略本轮远端写入产生的回声，不吞掉用户手动重复发送
    固定本次文本快照，验证可编码性和大小，再公布可用格式
    对端请求时仅返回该会话已获准的快照，拒绝临时读取别的剪贴板内容

远端通知或用户点击取回
    后台只记状态，不覆盖本地剪贴板
    有 Peek 时可重查可用格式，否则按已知通知或等远端重新复制
    每个方向最多一个在途请求，用本地代次关联，不伪造 RFB 线上的请求 ID
    用户另有新复制、失焦、关闭同步或切换连接时，废弃迟到的数据
    严格验证 Provide 后按所在平台写入，写入成功才标记回声和更新状态
    若等待期间有新通知，串行处理并只提交最新结果

焦点恢复或退出
    恢复后若两端都发生变化，显示方向选择，禁止用旧缓存自动覆盖任意一方
    断开、撤权、禁用、切换设备时取消监听、请求和快照，清除内存去重状态
    不清空操作系统剪贴板，不把文本、指纹或凭据写入日志
```

WPF 通过 STA 调度读取和写入 UnicodeText，剪贴板占用时有限重试，写入前再次检查会话和系统剪贴板变化。Android 只在前台可读条件满足时使用 ClipboardManager，拒绝系统限制时解释原因。Windows 与 Android 共用文本状态机，RFB 协议适配器独立于既有插件的 WebSocket 消息。收到传统报文或不能明确关联的主动数据时，不绕过方向限制和本地写入授权。

## 隔离中转自测

```text
验证进程为新网络命名空间的 PID 1 且只有回环设备
本次签发证书、授权密钥，启动真实目录、STUN、TURN、指定目标网关及反向代理
仅在隔离目录登记测试控制端和宿主，约束为一条已授权回环目标
每种线路均执行 连接 → 校验网关身份与短期令牌 → 列表 → 打开 → 收发并比对随机二进制
比较实际 ICE 路径和期望路径，依次模拟两端隔离、UDP 出站受限
无论通过或异常均退出命名空间并移除临时文件
```

## 隔离 VNC 性能复测

```text
仅使用独立 Xauthority 的临时 1920×1080 Xvnc，限制回环，FrameRate=60
用相同合成场景轮换原版 TigerVNC 和 VD 的 RFB 引擎，另测无查看器的 glxgears
仅采集本轮进程 CPU 时间、本轮 TCP 连接已确认字节、画面更新次数和 glxgears 文本计数
分开报告应用提交 FPS 和帧缓冲更新次数，未实际渲染时不报告呈现 FPS
结束每轮后仅停止本轮创建的子进程，回收独立测试目录
```

## RFB 连续更新与回退

```text
SetEncodings 增加 Fence(-312) 与 ContinuousUpdates(-313)，仍先请求全屏
收到 Fence → 校验最多 64 字节，按顺序仅应答请求，原样回送标记及支持的 BlockBefore、BlockAfter
收到 EndOfContinuousUpdates → 登记支持。首个完整更新后才启用，若收到主动停止则退回请求模式
完成帧缓冲更新 → 普通模式发增量请求，连续模式由服务端调度
尺寸变化 → 更新连续区域并请求完整画面
网络层与 zlib 像素流使用独立读缓冲，像素字典按原协议跨矩形保留
```

参考 [RFB 规范](https://github.com/rfbproto/rfbproto/blob/master/rfbproto.rst) 和 [TigerVNC 连接实现](https://github.com/TigerVNC/tigervnc/blob/v1.16.0/common/rfb/VNCSConnectionST.cxx)。

### WPF 隔离窗口验收

```text
在 DesktopWindowSmoke 的独立空白配置、独立显示和本轮临时回环服务内运行
从统一设备页进入原生连接 → 切换 VNC、RDP、手机，检查密码清除与字段可见性
连接已知测试画面，检查像素、暂停输入、恢复、按键、鼠标及测试剪贴板双向中文
关闭查看器 → 确认收藏和最近文件不含登录密码或剪贴板 → 退出并清理
```

## 界面局部刷新

```text
协议层写入桌面像素时累积待显示区域
    首帧或尺寸变化 → 标记全图
    同尺寸的新矩形 → 合并到当前待显示区域
界面回调只取该会话尚未展示的更新，锁内复制后再清空范围
    WPF 按源矩形与目标偏移调用 WritePixels
    Android 向 JNI 提交较小的连续像素片段，面积较大时用原数组加偏移
在新会话或新尺寸重建像素缓存，旧会话的回调不参与新一轮绘制
```

### 原生库构建

```text
验证依赖源包的固定摘要，分别构建静态 OpenSSL、FreeRDP、WinPR 及 Windows 用 zlib
Windows x64 链接时关闭 PE 时间戳，检查最终包使用相同适配库
Android arm64 启用模拟 TLS、16 KiB 对齐并检查重定位，首次调用时初始化 WinPR 的 JavaVM
两端把许可文本与共享库一起打包
```

### 发布检查与路线回归

```text
Windows 原生包写清单前 → 检查 vd_rdp.dll、BouncyCastle、Concentus 和许可文件
Android 发布 → 检查 arm64 适配器及相应许可，发行 APK 验证签名和分发文件摘要
连接页切换到手机主动共享 → 复用局域网控制端身份，隐藏目录字段
切回桌面协议 → 回到支持的线路，密码为空
隔离窗口测试只对自身的无凭据表单使用 RenderTargetBitmap 验证布局
```

### RFB 像素解码与基准

```text
每次给同一个解压流装入下一段，最多 16 MiB，直接读取到可复用压缩缓冲
Raw、Tight 的逐行像素与 ZRLE 原色或打包索引 → 按行读取，校验索引和长度，逐项写入 BGRA 缓冲
ZRLE 普通和带色表的游程 → 验证累计长度不越过本瓦块，用行余量拆分，避免对每个像素求商和余数
测试覆盖多行、跨行、边角瓦块、色表、压缩字典连续、过长游程和无效索引
解码基准固定生成 960×620 的连续更新，不连接真实桌面
    同一组输入重复还原 → 比对图形校验值，记录进程 CPU 时间及当前线程分配
    分开展示网络实测与内存测试，区分进程调度、TCP、编码器和客户端解码
```

### 画面更新实测

```text
同一组场景生成器 → 空闲、拖动、文本滚动、300×300 的 glxgears
每轮为每条线路新建只监听回环的 Xvnc，自己的 Xauthority 和密码，不读取桌面环境或原令牌
  TigerVNC → 额外创建一个显示用 Xvnc，固定 ZRLE、全色、TLSVnc，禁用剪贴板
  VD VNC → 同样的协商，计完成的帧缓冲区更新
  VD 办公 → 只在新用户、网络、PID 名字空间中启用，确认只有 lo 并临时允许 Xvnc 的 VncAuth
    用独立随机令牌启动 LinuxUnifiedHost，禁止剪贴板
    本地会话协商 ClearRfx，复用 OfficeCanvas，解码提交后才 ack，单独统计同步请求
预热后记录同一时间段的各进程 CPU、TCP 上下行、应用报告 FPS 和客户端实际画面更新
停流，回收进程并销毁本轮目录。结果按场景和线路分别取三次中位数
```
