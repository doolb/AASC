# 合并设备页与本地优先伪代码

```text
in isolated WPF window smoke, before Show:
    if VD_WINDOWS_TEST_FONT is provided:
        use test font for window, PublicJoinCodeText and LanControllerPin
    exercise login, device list, forwarding and return with real XAML
```

```text
打开设备页
    先读本地书签和独立地址关联表，校验版本、长度、IPv4 和端口
    有绑定时异步刷新目录，快照只用于当前身份，目录失败保留本地入口
    对每台公网电脑按目录、控制端和宿主 ID 查找已确认的本地记录
    合并展示，补齐未关联的本地设备，然后应用搜索、收藏和就绪过滤
    更多操作支持修改本地地址和连接模式、取消关联、仅本次公网和原有管理功能

收到已授权公网会话的 session.ready
    仅处理当前绑定和原始目标匹配的有效私网地址
    缺少手动绑定时原子记录候选地址，不用候选静默发送凭据
确认关联
    校验地址，保留原收藏、MAC 和时间，写入本地书签
    如果目录名称超过本地上限或包含受限控制符，新书签的显示名使用已确认 IP
    原子记录身份摘要、地址、端口和连接模式，禁止写令牌
连接(目标, 普通或办公)
    冻结目标、动作和身份，阻止并发
    如果是显式公网或仅转发，按原公网授权和转发流程执行
    若已确认本地目标
        原协议使用定向 UDP 发现，插件和办公只检查该插件端口
        若可达，按选择的模式连接，需要时请求该地址的账号或令牌
        切换端点时清空旧凭据，同端点切换到办公时保留原协议账号，令牌只驻留本次连接
        认证被拒、取消、会话已开始或目标变化时停止，不切换身份
        仅不可达且存在有效公网路径时回退一次
    执行原有公网连接或办公，保持证书、授权范围与中转策略
断开后回设备，清除瞬时凭据和连接状态，保留显式选择的地址
实机自测
    创建隔离窗口时先注入独立存储路径，再加载设备、账号和连接设置
    检查两端入口、原协议和转发按钮，验证设备卡的自动化标识
    已授权办公连接校验 apps 和窗口能力，从同一张卡测试插件直连及不可达回退
    显式允许实机原协议测试时，从卡片连接并观察四个端口和实际帧
    切换实际目标时检查同端点保留账号、不同端点清空凭据
```

```text
创建 Android 插件视频区域
    创建按比例测量的 SurfaceView
    在加入布局和注册 Surface 回调之前指定 RGBA_8888
    办公解码按原 BGRX 基线维护副本，仅显示时设不透明
    以已知测试窗口和变化的时间文字检查截图，切换三档、收起面板并重连
```

```text
securityReconnectTest():
    after disconnect, wait for a new assist.current on the owner connection
    require enabled and no pending or active participants
    confirm empty UI lists, then request a new approval
```

```text
afterAuthenticatedPublicOffice():
    returnCard = (scope, hostId)
whenClosingWorkspace():
    take and clear returnCard
    after layout if current page is devices and account still matches:
        scroll to matching visible card, keep filters
testProfileOnlyOnDirectFormat():
    if consume private one-use marker:
        copy own nonsecure Surface into small temporary bitmap
        count blue, green and opaque samples, then dispose bitmap
```

```text
after testPublicOfficeDisconnected if VD_TEST_EXPECT_LAN_HINT present:
    reload device-links.json from isolated identity directory
    assert find(currentScope, testedHost) is unconfirmed and endpoint matches expected
```

[设计](../design/unified-devices.md) · [实机验收](../self-test.md#devices-yuv)
