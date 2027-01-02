# 在 VD 客户端查看和控制 Android 手机

新增[ADB 直连](adb-direct.md)。被控手机可只开传统 ADB TCP 并授权，接收端无需部署独立网关。

2027-01-01　[协议实现](../spec/scrcpy-forward.md)和[实施记录](../task/20270101_1309_scrcpy原流转发设计.md)。Windows 和 Android 的「VNC · RDP · 手机」都可以直接播放手机画面。选择「Android 手机」并指定线路。已有办公和原协议桌面维持独立。

## 采集和连接方式

| 方式 | 采集端 | 接收和输入 |
|---|---|---|
| [标准主动共享](mobile-lan.md) | 手机应用，每轮系统授权，MediaProjection 与 MediaCodec | 选手机主动共享，指定查看者，H.264 只读 |
| [增强主动共享](mobile-lan.md) | 机主手动运行 Shell 启动器，原版 scrcpy-server 4.1 在手机采集，手机应用接收视频 | 选手机主动共享，内屏 H.264 只读 |
| [ADB 直连](adb-direct.md) | 接收端连接机主指定的私网调试端口，按显示器启动 4.1 server | 接收端内置 ADB 客户端，被控手机无需运行 VD。屏幕、预览和控制按本次权限选择 |
| 网关原流转发 | [手机自带网关](phone-gateway.md)或已获得手机 ADB 信任的独立网关，按显示器启动 4.1 server | 选择授权网关，H.264 主画面、预览、可选 Opus、键鼠或触摸 |

原有[主动共享给浏览器](mobile-sharing.md)继续使用独立的邀请、JPEG 和可选麦克风。远程输入可通过 ADB 直连或原流网关使用，两种主动共享都只提供观看。手机自带网关由发送手机上的 VD 启动，直接连接局域网。使用独立 Linux 网关时，发送手机无需安装 VD。两种方式都无需观看端安装 ADB。手机调试信任和网关的目标授权都由机主在本地完成。

## 独立 Linux 网关连接

1. 机主用本地管理命令登记固定 ADB 设备、允许的屏幕角色和输入能力。服务器保存设备身份摘要，检查上游文件摘要和客户端证书名单。仅显示别名和允许的目标。列表、屏幕查询和打开会话均独立核验，拒绝地址、ADB 命令、server 选项、脚本或临时端口。
2. VD 客户端选网关线路，核对指纹，读目标再读屏幕。选择主屏、可选预览、画质、音频和控制模式。默认仅观看。局域网使用双向 TLS 和 WebRTC，公网按目录授权、反向连接及 TURN 策略选路。带手机的网关关闭同一入口的通用转发，避免远端绕开目标限制。
3. 网关每条显示流只启动一个上游实例。独立有序通道传原始视频、可选音频和输入。网关读协议头，媒体字节保持原样，不截取电脑桌面、不依赖 DISPLAY 或办公帧确认。手机、网关和接收端都是处理原始画面的可信节点。音频只在 API 30 及以上且机主明确允许时提供，失败时不改用麦克风。
4. 控制端分别显示接收频率、绘制频率、预览频率、首帧、解码队列等待及丢弃数。流畅、均衡、清晰三档分别是长边上限 1024 / 1600 / 2560、30 / 60 / 60 FPS、3 / 8 / 16 Mbps。屏幕不变化时上游可以不发帧，实际帧率由设备和网络决定。

## 多屏及 DeX HDMI

列举已有内容源，合并镜像，不创建新虚拟桌面。Note 8 本次为 Android 9，显示 0 是内屏，逻辑屏 2 是 1920×1080 的 DeX，HDMI 输出 4 展示同一内容。屏号仅是本轮观察值，连接时重新解析显示、图层、输出和输入视口。关闭、无内容或路由不明时限制使用。显示断开不会自动转到手机内屏。

双屏预览使用另一独立 scid，只读、无声。主屏失效结束本轮，预览断开可以继续主画面。界面切屏先释放按键、终止旧会话并等待清理，再重新建立受限连接、核对目标和屏幕版本。若拓扑改变须重读列表。只有主画面实际呈现当前方向首帧且输入授权有效后才允许控制。预览上的点击不能操作手机。

| 输入选项 | 允许条件与边界 |
|---|---|
| SDK | 内屏或适配的 Android 10 及以上副屏。允许绝对触摸、滚动，按键另查焦点。Android 9 的 DeX 不使用此路。 |
| 系统鼠标 | 机主允许 UHID 且视口可用。通过相对移动校准，确认后才允许按钮、拖动与滚轮。WPF 可捕获并按 Esc 释放，Android 用触控板。系统鼠标可能跨屏，不能承诺屏幕隔离。 |
| DeX 定位 | 需另行允许并校验机主的本机 DexMouse 组件。支持移动、定点单击。没有拖动、右键或滚轮。 |
| DeX 键盘 | Android 9 三星设备可在机主授权、选中屏且焦点匹配时配合定位或系统鼠标使用。网关的专用组件只处理受限按键，逐次检查目标，失焦释放。 |
| 系统键鼠 | 独立授权且焦点可确认的设备可用。Note 8 的 Android 9 DeX 曾出现创建成功但测试页收不到键，已在该组合禁用此选项。 |

手机键盘按物理键语义，由设备当前布局和输入法决定。无自动粘贴、手机剪贴板同步或默认屏幕注入兜底。要求严格单屏隔离的场景不启用系统级鼠标。DeX 兼容能力按机型、系统版本和实际焦点判定，不向所有三星设备泛化。

## 6. 依据与待验证项

- 本机 `scrcpy --version` 为 4.1。首个适配器固定 4.1。上游将其定义为内部协议，升级须按版本验证。[协议说明](https://github.com/Genymobile/scrcpy/blob/v4.1/doc/develop.md#protocol)中仍有 4.0 字样，细节以 4.1 源码和互通测试为准。
- [连接顺序](https://github.com/Genymobile/scrcpy/blob/v4.1/server/src/main/java/com/genymobile/scrcpy/device/DesktopConnection.java)、[媒体封装](https://github.com/Genymobile/scrcpy/blob/v4.1/server/src/main/java/com/genymobile/scrcpy/device/Streamer.java)、[控制消息](https://github.com/Genymobile/scrcpy/blob/v4.1/server/src/main/java/com/genymobile/scrcpy/control/ControlMessageReader.java)、[音频限制](https://github.com/Genymobile/scrcpy/blob/v4.1/doc/audio.md)。
- 参考仓库的[原协议聚合](original-tunnel-client.md)、[统一协议](unified-protocol.md)和[会话安全](session-security.md)。验收数据及限制见[自测](../self-test.md)。
