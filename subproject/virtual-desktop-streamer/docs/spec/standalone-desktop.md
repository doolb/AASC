# 独立桌面伪代码

```text
VerifyPluginScope -> 校验挑战、签名、签发及到期、双方身份、权限集合
VD_SERVER 的 RemoteAccess.Current -> 只在创建者提供的已认证网关生命期内允许分项操作
    文件分块与快捷操作逐次复查，独立宿主缺少回调就拒绝，不编入旧插件认证入口
    原 Windows 插件仍走策略文件及既有 Relay 再校验
Peer.offer:
    仅已授权的独立桌面且提供媒体初始化回调 -> 在同一 Peer 的应答前注册发送轨
    VD_SERVER 的 video.start.desktopRtp 选择在已协商的媒体轨发送，不额外开放信令入口
    有已授权桌面处理器 -> 创建 Desktop，不触发原厂 TCP 和发现 UDP
    有单独转发权限 -> 增加 ForwardTcp / ForwardUdp
    没有桌面处理器 -> 保持原协议和仅转发原行为
取消 -> 关通道，等待处理器和转发清理
VD_SERVER 的 UpgradePanel -> 仅本机回环端点的 GET /panel 与精确 Host，要求本机文件页的 null Origin
VD_SERVER 复用 RemoteRequest 传递 desktopAudio，沿用 WindowsTabletOutput 和 DisplayTopology
    只编译触屏设备接口和通用接点校验，旧 HostMediaHub 入口仍由原插件使用
    共享源码不改变原版签名、命令或设备驱动行为
VD_SERVER -> 只链接审批后安全状态机、Windows 平台适配和电源倒计时，不加载插件宿主
    从本地强制确认设置生成 RequireConsent，审批通过前无权进入业务处理
    复用 ShortcutCatalog 的目标过滤、摘要、版本、限速和 WOL，Linux 启动路径仅独立宿主可选
    VD_SERVER 构建 -> 目录采用 vd- + 40 位证书摘要，目录和偏好通过宿主私有目录读写
    普通插件构建 -> 保持原有目录与身份映射
    VD_SERVER -> 编入副屏状态机和 Windows 已启动服务的本机命名管道调用
        不启动原厂服务，临时改分辨率不写永久注册表，复用回读和归属判定
    VD_SERVER -> 编入 MobileSharing 作为单独的手机分享房间，原插件的 AssistedPeer 认证保持原状
        普通 /original 仅能以原先 TLS 规则升级。专用 /session 严格匹配本地端点并分开手机和接收者
```
