# Android 作为 VD 局域网发送端

机主选择共享方式和私网地址，设置[手机连接令牌](mobile-login.md)。每轮允许首个令牌认证通过的客户端观看，证书由协议自动核验。接收端进入「原生设备 → Android 手机 → 手机主动共享」，输入地址和令牌直接观看。直连不经过 ADB 转发、目录或 TURN。原来的浏览器邀请及 Linux 网关路径都保留。

- 标准方式在每次系统同意后启动 MediaProjection 前台服务，以 MediaCodec 的 AVC 输入 Surface 输出 H.264。单应用授权和旋转沿用一次投影、一个虚拟显示。锁屏、撤销、通知停止即结束。接收端断开后停止编码、解绑画面，保留本轮投影和虚拟显示，重连后再绑定新 Surface。屏幕图像不落盘。
- 增强方式由机主在已获授权的电脑显式启动一次本地 Shell 采集。启动器只在指定手机运行 scrcpy-server 4.1，原版视频在 Shell 内部经同 UID 的本机套接字交接，再使用手机 127.0.0.1 临时 TLS 连接交给 VD。只有本轮可见共享中的 ADB Shell 可经系统 Binder 取一次配对材料，应用与 Shell 互相验证。手机身份、连接确认、停止权和网络传输仍归手机。接收端没有 ADB、任意端口转发、命令或文件接口。须持续显示前台通知，机主确认后才接收本机 shell 身份的源。机主结束命令或断开启动器后终止本轮。
- 配套启动器遇到 0.13（v14）及之后的日常版时，使用已安装 APK 的受限入口和单次 VD4 票据。保持启动器窗口打开，每轮观看只启动一个内屏视频源，断开后可用令牌重连。旧的 VD3 助手仍然只能观看一轮。
- 两种主动共享都只发画面。需要注入输入、内外屏切换、预览或 DeX 的用户可选 [ADB 直连](adb-direct.md)、[手机自带网关](phone-gateway.md)或 [Linux 网关](scrcpy-forward.md)。只读线路没有鼠标、键盘、剪贴板、文件和麦克风权限。不可将只读授权静默升级为控制。
- 一次共享同时至多一个接收方，机主主动启动后等待和观看均不限时。断开后保留可见的停止入口并继续等待，接收端必须再认证。助手及机主授权随前台服务结束，不开机自启。双方沿用 VD 本地身份格式，服务端只公开本次允许的画面。双向 TLS 直接覆盖控制和媒体，隔离于原网关通道。
- 真机验收合成源使用测试包内本地连接，禁止代替机主确认系统录屏或读取其他应用。仅在机主同意的真机专用页面验证。参考 [Android 投影](https://developer.android.com/media/grow/media-projection)、[前台服务类型](https://developer.android.com/develop/background-work/services/fgs/service-types) 和 [scrcpy 4.1 协议](https://github.com/Genymobile/scrcpy/blob/v4.1/doc/develop.md)。

Shell 助手在启动器或手机断开后停止转发并请求 [scrcpy 4.1 的主循环](https://github.com/Genymobile/scrcpy/blob/v4.1/server/src/main/java/com/genymobile/scrcpy/Server.java)退出，让原版完成编码线程和连接的清理。等待有上限，兜底只作用于该单次助手自身，禁止按进程名终止其他会话。
