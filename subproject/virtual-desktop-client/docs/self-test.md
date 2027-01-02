# 自测

<a id="quic-tunnel-reverse-pf-20270102"></a>
## 2027-01-02 · 双栈 QUIC 通用隧道（方案 A）与双向 TCP/UDP 反向端口转发（`00cd6b67ed3f` / `0.13.7 (21)` / Streamer `4ccc08be2e80`）

- **Go 传输与三端编译**：
  - `cd subproject/virtual-desktop-streamer && npm run test:office`：全通过（含 `TestRealPeer` 与 `TestRealTunnelPeer` 真实系统 UDP/IPv6 QUIC 8 通道双向验证）。
  - `build:office` 成功产出 `win-x64`（`OfficeTransport.exe`）、`linux-x64`（`OfficeTransport`）与 `android-arm64`（`libaasc_office.so`）。
- **宿主与客户端自动化验证**：
  - `BrowserMediaSmoke`（`npm run test:browser-media`）：**64/64 通过**，新增 `ReverseForwardChecks` 使用真实 `OfficeTransport` 进程在真实 IPv6 QUIC 隧道上端到端验证 `PortForwardManager` ↔ `ForwardTunnelHost`：正向 TCP/UDP、反向 TCP/UDP（含收发字节统计）、反向端口冲突报错（`port_in_use`）、停用规则后远端监听立即释放、以及 `PortForwardRule` 方向与边界校验。
  - `HostTests`（`npm run test`）：**1256/1256 通过**。
  - `NativeDesktopSmoke`（`npm run test:native-desktop -- --unit`）：**21/21 零警告通过**（含 `AdbRelayChecks` 经双栈 QUIC 通道验证）。
  - `LinuxUnifiedHost`（`npm run build:linux`）0 Error，Linux `BrowserMedia` + `OfficeTransport` 已原子同步至 `/home/as/.local/share/aasc/linux-unified/browser/`。
  - Windows Streamer 一体安装器 `4ccc08be2e80`（`134,275,584 B`，SHA-256 `91c8972601d6e38c71a795a61633c1e088d87bc2f78f7a1da6ab9429ab8eec9f`）通过 `--verify-exe` 61 项（639 文件）与 `test:protocol`。
- **三通道发布核验与 Note 8 升级**：
  - Windows x64 `00cd6b67ed3f`（序号 `1798882372209`，593 文件，ZIP `95,847,932 B`，SHA-256 `83951f6d2f4277c81eebed56af101dc1693b2dac66e300d40955192040cc2923`），`/mnt/data/VDClient-Windows-x64-20270102-83951f6d2f.zip`；两套解压运行时通过 `verify-native-runtime.cjs`。
  - Android arm64 `0.13.7 (21)`（APK `39,161,825 B`，SHA-256 `245b9f167367ec820a9fb6c3f8cebe5c4b65375cd01f4de9b84b60a7a359a4ee`，v3 证书 `c83a55a6…`），`/mnt/data/VDClient-Android-arm64-0.13.7-v21-245b9f1673.apk`。
  - 已发布至局域网、备份目录（快照 `native-20270102-00cd6b67ed3f-v21` 与 `setup-quic-20270102-4ccc08be2e80`）与外网；`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端清单验签、HEAD 长度与服务端 SHA-256 全通过。
  - Note 8（`192.168.1.6:5555`）原地覆盖升级至 `0.13.7 (21)`，`firstInstallTime=2026-11-25 22:59:29` 不变，回读机内 `base.apk` SHA-256 为 `245b9f167367ec820a9fb6c3f8cebe5c4b65375cd01f4de9b84b60a7a359a4ee` 与发布包完全一致。

<a id="adb-relay-20270102"></a>
## 2027-01-02 · Android 轻量 ADB 公网 UDP 转发（方案 B）与移除 Android 宿主（`658915848156` / `0.13.6 (20)`）

- **单测与端到端隧道自测**：
  - `npm run test:native-desktop -- --unit`：**21/21 通过**，新增 `AdbRelayChecks` 覆盖：`AdbRelayTcpBridge` 拒绝非回环与越权端口、允许 `127.0.0.1:<allowedAdbPort>`；完整本地模拟 Relay `/rendezvous/host` + `/rendezvous/data` + 真实 `SIPSorcery` WebRTC ICE/UDP/DTLS `ForwardTcp` 端到端回环收发验证（含 `WaitRuleRunningAsync` 竞态消除与会话关闭清理）；`DesktopSecurityChecks` 覆盖 `NativeRoute.AdbRelay = 7` 及手机线路精简与旧收藏兼容。
- **编译与打包核验**：
  - `npm run package:native`（携带 `AASC_LSFG_RESOURCES` 69 个 DXBC 校验）：0 Error，内置 `test:protocol` 通过，输出 `artifacts/native-ui-ck2o91`。
  - `sh scripts/build-android.sh --release`：`0.13.6 (20)` 0 Error，合并 `AndroidManifest.xml` 确认仅注册 `com.aasc.vd.PhoneAdbRelayService`（`foregroundServiceType="0x40000000"` `specialUse`）且不含已移除的 `AndroidHostService` / `AndroidHostAccessibilityService`；APK 体积由 v19 `40,337,456 B` 瘦身至 `39,141,345 B`（减少约 1.2 MB）。
- **发布核验与 Note 8 升级**：
  - Windows x64 `658915848156`（序号 `1798880219140`，593 文件，592 增量对象，ZIP `95,946,515 B`，SHA-256 `8c0934e4bfd743ff56769b6b10e211f9d7c1661d7f98227428a21fad0eed0356`），`/mnt/data/VDClient-Windows-x64-20270102-8c0934e4bf.zip`。
  - Android arm64 `0.13.6 (20)`（APK `39,141,345 B`，SHA-256 `3833041253150af1a9a4ca2acef59134569db6165b6e68722f35702946052ce4`），`/mnt/data/VDClient-Android-arm64-0.13.6-v20-3833041253.apk`。
  - 已发布至局域网、备份目录（快照 `StreamerBackups/native-20270102-658915848156-v20`）与外网；`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端清单、HEAD 长度与载荷 SHA-256 校验全通过。
  - Note 8（`192.168.1.6:5555`）经 `adb push` + `pm install -r` 原地升级至 `0.13.6 (20)`，`firstInstallTime=2026-11-25 22:59:29` 不变，回读机内 `base.apk` SHA-256 为 `3833041253150af1a9a4ca2acef59134569db6165b6e68722f35702946052ce4` 与发布包完全一致。
  - 实机边界：手机端「共享本机 → 公网 UDP 转发」一键自动签发 `phone-host-identity` 与真实公网/跨网 WPF 连接该手机 ADB 画面待用户实机联调复核。

<a id="adb-wakeup-control-20270102"></a>
## 2027-01-02 · 传统 ADB 直连自动点亮、默认控制模式与拓扑容错（`b633b2b6f13b` / `0.13.5 (19)`）

- **构建与单测**：
  - `npm run build:phone-gateway` 编译新版 `Agent.java` + `MediaLane.java` 生成 `vd-adb-screen.jar` 与 `vd-phone-gateway.jar` 并核验通过。
  - `npm run test:native-desktop -- --unit`：**21/21 通过**，新增校验 `NativeChoices.DefaultMode`（ADB 手机屏默认 `sdk`、ADB DeX 屏默认 `dex-keys`、手机网关默认 `view`）。
- **打包发布与 Note 8 升级**：
  - Windows x64 `b633b2b6f13b`（序号 `1798875189496`，593 文件，6 个增量对象，ZIP `95,819,922 B`，SHA-256 `5db93bd853048414b5f1396fbedad7356a5f94e3ba7175c9c207b68ebd5a0301`），`/mnt/data/VDClient-Windows-x64-20270102-5db93bd853.zip`。
  - Android arm64 `0.13.5 (19)`（APK `40,337,456 B`，SHA-256 `4497cc5014e5b2078fad3261fb0ba8b4add096cd0620218956a138c1bac07416`，v3 证书 `c83a55a6…`），`/mnt/data/VDClient-Android-arm64-0.13.5-v19-4497cc5014.apk`。
  - 已发布至局域网、备份目录（快照 `StreamerBackups/native-20270102-b633b2b6f13b-v19`）与外网；两套 WPF 解压运行时通过 `verify-native-runtime.cjs`；`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端 RSA-3072 清单验签、HEAD 长度与 `Client.Wpf.dll` 摘要全通过。
  - Note 8（`192.168.1.6:5555`）推送并 `pm install -r` 覆盖安装至 `0.13.5 (19)`，`firstInstallTime=2026-11-25 22:59:29` 不变，回读机内 `base.apk` SHA-256 为 `4497cc5014e5b2078fad3261fb0ba8b4add096cd0620218956a138c1bac07416` 与发布包一致。

<a id="android-host-rotation-original-20270102"></a>
## 2027-01-02 · 跨端画面旋转、Android 无画面/点击修复与 Android 原协议宿主（`a95f575e6072` / `0.13.4 (18)`）

- **单测与编译**：
  - `npm run test:native-desktop -- --unit`：**21/21 通过**，新增校验 `VideoRotation.Normalize` / `InverseMap`（0°/90°/180°/270°/负角/超界角）与 `AndroidHostServer` 的 `0..1` 归一化及像素双模式 `MouseMove`。
  - `Client.Wpf` Release：0 Warning / 0 Error；`DesktopWindowSmoke` Release：0 Warning / 0 Error；`Client.Android` Release（接入 `VirtualDesktop.Protocol.Core`）：0 Error。
- **打包发布与 Note 8 升级**：
  - Windows x64 `a95f575e6072`（序号 `1798867891083`，593 文件，6 个增量对象，ZIP `95,819,318 B`，SHA-256 `cd177fb8857b2633b8d3fd0a47ff6da863078abb3968db0d3c4be3f44c98c262`），`/mnt/data/VDClient-Windows-x64-20270102-cd177fb885.zip`。
  - Android arm64 `0.13.4 (18)`（APK `40,333,360 B`，SHA-256 `1fce03427311817f4731ffecffabaa4c69671a2dcb037e2e83e2d1e11214e865`，v3 证书 `c83a55a6…`），`/mnt/data/VDClient-Android-arm64-0.13.4-v18-1fce034273.apk`。
  - 已发布至局域网、备份目录（快照 `StreamerBackups/native-20270102-a95f575e6072-v18`）与外网；两套 WPF 解压运行时通过 `verify-native-runtime.cjs`；`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端 RSA-3072 清单验签、HEAD 长度与 `Client.Wpf.dll` 摘要全通过。
  - Note 8（`192.168.1.6:5555`）推送并 `pm install -r` 覆盖安装至 `0.13.4 (18)`，`firstInstallTime=2026-11-25 22:59:29` 不变，回读机内 `base.apk` SHA-256 为 `1fce03427311817f4731ffecffabaa4c69671a2dcb037e2e83e2d1e11214e865` 与发布包完全一致。
  - 实机边界：WPF 硬件 `VideoProcessorSetStreamRotation` 画面旋转、Note 8 横竖屏切换、Android 插件宿主出画与点击、以及 Android 原协议宿主（UDP `38850` + 四通道）待用户真机联调复核。

<a id="android-host-vnclite-011-20270102"></a>
## 2027-01-02 · VncLite 0.1.1 防闪烁发布与 Android VD 插件宿主（Phase 1）自测

- **VncLite `0.1.1`（`serial=2027010202`）防闪烁修复与发布核验**：
  - `npm run build:vnc-lite`：0 Warning / 0 Error，单文件 `2,632,192 B`，SHA-256 `140053ab414a136bc59dc91982685d589f958ad22553437bafd5f7e2e5ead320`。
  - 原生 Windows `.NET Framework 4.7` 实机执行 `--self-check` 通过。
  - `npm run package:update -- vnc-lite` 签名并发布至 `/mnt/data/VDVncLite-win-net47-0.1.1-140053ab41.exe`、局域网、备份目录及外网，`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端 RSA-3072 清单验签与全量 SHA-256 校验通过。
- **Android VD 插件宿主（Phase 1）自动化验证**：
  - `npm run test:native-desktop -- --unit`：**21/21 通过**，新增 `AndroidHostChecks` 验证 `PluginSampleWire` 编解码与真实 `PluginSessionClient` ↔ `AndroidHostServer` 回环互通（错误令牌拒绝、固定 UTF-8 令牌握手、顶层能力字段、`hostPlatform == "android"`、第二连接并发独占拒绝、`kind = 7` Annex-B 视频关键帧收发、标准 `input.send` 鼠标归一化/按键/文本、`input.androidNav` 导航键、`clipboard.text` 回执、`desktop.monitor` 切屏与 `StopMediaAsync` 心跳屏障）。
  - `dotnet build src/Client.Wpf/Client.Wpf.csproj -c Release`：0 Warning / 0 Error。
  - `dotnet build tests/DesktopWindowSmoke/DesktopWindowSmoke.csproj -c Release`：0 Warning / 0 Error。
  - `Client.Android` Release（`net10.0-android36.0` `android-arm64`）：0 Error（6 条既有平台过时 API 警告），核验合并 `AndroidManifest.xml` 已正确注册 `com.aasc.vd.AndroidHostService`（`mediaProjection`）、`com.aasc.vd.AndroidHostAccessibilityService`（`BIND_ACCESSIBILITY_SERVICE` + `@xml/vd_host_accessibility`）与 `AndroidHostActivity`。
  - **打包发布与 Note 8 原地升级**：
    - Windows x64 `1532ea4926a1`（序号 `1798865681299`，593 文件，ZIP `95,818,820 B`，SHA-256 `fc392e1f39940f824f6f3ac739d01ccd9dfd657117a560c372e5ae7151f4ce57`），`/mnt/data/VDClient-Windows-x64-20270102-fc392e1f39.zip`
    - Android arm64 `0.13.3 (17)`（APK `39,141,424 B`，SHA-256 `0c208a07f2ba3deea421d42d4ee5c0e1a094370285043fbdd21799f6bdbafba3`，v3 证书 `c83a55a6...`），`/mnt/data/VDClient-Android-arm64-0.13.3-v17-0c208a07f2.apk`
    - 已发布至局域网 `/mnt/AASC/build/virtual-desktop/`、备份目录（快照 `StreamerBackups/native-20270102-1532ea4926a1-v17`）及外网 `as@120.79.245.103:~/a/virtual-desktop/`；两套 WPF 解压运行时通过 `verify-native-runtime.cjs`，`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端 RSA-3072 清单验签、HEAD 长度与 `Client.Wpf.dll` 摘要校验全通过。
    - Note 8（`192.168.1.6:5555`）推送并 `pm install -r` 原地升级至 `0.13.3 (17)`，`firstInstallTime=2026-11-25 22:59:29` 不变，回读机内 `base.apk` SHA-256 为 `0c208a07f2ba3deea421d42d4ee5c0e1a094370285043fbdd21799f6bdbafba3` 与发布包完全一致。
  - 实机边界：Android 端 `MediaProjection` 录屏编码推流至 WPF 工作台与无障碍服务点击/滑动控制已具备安装条件，待用户实机打开「共享本机 → 作为 VD 宿主（插件协议）」联调验证。

<a id="native-workbench-vnclite-20270102"></a>
## 2027-01-02 · WPF 工作台整合原生入口、VNC 剪贴板增强与 .NET 4.7 独立 VNC 轻量版

- **共用层单测**：`npm run test:native-desktop -- --unit` 20/20 通过，新增验证本地/远端敏感文本一次性确认、取消后不重复弹窗、切换内容重新触发、失焦后过期确认失效、Tight JPEG 块拷贝与 RDP 读缓冲池化。
- **编译校验**：`Client.Wpf`（`net10.0-windows` `win-x64`）、`DesktopWindowSmoke`、`VncLite`（`net471`）均 0 Warning / 0 Error；`WindowFusionSmoke` 0 Error。
- **WPF 整合工作台隔离 Wine 验收**（`DesktopWindowSmoke.exe` 经 `cmd.exe /d /c`）：
  - `vnc`：右侧「手动连接 → 连接方式」6 项切换、内嵌 VNC 表单、显示号换算、原生收藏合入「我的设备」列表、工作台 640×480 渲染、键鼠、IME 中文、双向 UTF-8 剪贴板、凭据管理器记住密码与取消清除全通过。
  - `rdp`：工作台 RDP 1280×720 渲染、证书确认弹窗、记住指纹、输入与历史全通过。
  - `phone`：隔离私网手机自带网关旧令牌拒绝、读双屏与预览、收藏不含令牌、ADB/反向网关切换端口保留全通过。
- **`.NET Framework 4.7.1` 独立 VNC 轻量版实机自检**：
  - 产物 `artifacts/vnc-lite/virtual-desktop-vnc-lite-win.exe`（`2,631,168 B`，SHA-256 `c47dc54b90174fb016681fb2e320a2d2aa4f2a91f08e8923be2c5fb9b78ed9f8`）。
  - 在原生 Windows `.NET Framework 4.7+` 环境（零外部 DLL）执行 `--self-check` 通过：验证内嵌 GZip `BouncyCastle.Cryptography` 内存加载、连续 zlib 往返、SPKI RSA-3072 公钥解析、敏感文本一次性确认状态机、单文件 `.old`/`.new` 原子替换。
  - 使用 `npm run package:update -- vnc-lite` 签发真实 `vnc-lite-update.json`（`serial=2027010201`，`version=0.1.0`），并在 Windows 实机调用 `LiteUpdater.VerifyEnvelope` 验签通过。
- **三通道发布与 Note 8 原地升级**：
  - Windows x64 `bce58d1db774`（序号 `1798863376042`，593 文件、6 个增量对象，ZIP `95,804,407 B`，SHA-256 `44a40ce3bf18ae2cb5605b82e46f78b45b2b1347d5beba155caee9cf13740cd7`）
  - Android arm64 `0.13.2 (16)`（APK `39,112,673 B`，SHA-256 `585c9c6276bc0f32d965b348c31e41f072d8a4b27e5f97b4889b0d663b5b8f45`，v3 证书 `c83a55a6...`）
  - `.NET 4.7` VNC 轻量版 `0.1.0`（序号 `2027010201`，`2,631,168 B`，SHA-256 `c47dc54b90174fb016681fb2e320a2d2aa4f2a91f08e8923be2c5fb9b78ed9f8`）
  - 已同步至 `/mnt/data/`、局域网 `/mnt/AASC/build/virtual-desktop/`、备份目录（快照 `StreamerBackups/native-20270102-bce58d1db774-v16` 与 `VncLite/updates/`）及外网 `as@120.79.245.103:~/a/virtual-desktop/`；两套 WPF 解压运行时校验、外网服务端 18 路径 SHA-256、`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 的三份签名清单验签与文件/Range 校验全通过。
  - Note 8 执行 `adb install -r` 由 `0.13.1 (15)` 升级至 `0.13.2 (16)`，`firstInstallTime=2026-11-25 22:59:29` 不变，回读机内 `base.apk` SHA-256 为 `585c9c6276bc0f32d965b348c31e41f072d8a4b27e5f97b4889b0d663b5b8f45`，与发布产物完全一致。

<a id="native-routes-20270102"></a>
## 2027-01-02 · 精简原生连接线路（Windows `c1f87a5427fd` / Android `0.13.1 (15)`）

本次变更涉及 `NativeProfile.cs`、`NativeConnectWindow.xaml(.cs)`、`NativeDesktopActivity.cs(.Validation.cs)`、`MobileLanActivity(.Gateway).cs` 与 `Client.Android.csproj`（`0.13.1 / v15`）。

### 单元测试与协议/窗口回归

- `npm run test:native-desktop -- --unit`：20 组全通过，覆盖按协议筛选线路、TCP/ADB 端口分开保留、ADB 地址/全角冒号解析、非法地址拒绝、旧线路枚举编号与收藏兼容。
- `npm run test:native-relay -- reverse`：隔离网络命名空间反向信令 UDP 直达往返 65,539 字节通过。
- WPF 隔离窗口验收（临时 Wine 前缀，使用 `cmd.exe /d /c` 运行正式程序集，解决直接运行 Wine 断言通过后以 `-9` 退出的已知问题）：
  - `vnc` / `rdp`：表单线路项、协议切换清密码、VNC 显示号换算、旧收藏回读、像素呈现、键鼠输入、历史记录与 VNC 双向 UnicodeText 剪贴板全部通过。
  - `phone`：隔离私网下手机自带网关旧令牌拒绝、正确令牌读双屏/预览、修改地址重置登录、收藏不含令牌及 ADB/反向网关切换端口保留全部通过。
- `npm run test:native-runtime`：7/7 通过；`npm run test:update`（`UpdateSmoke`）：取消、损坏文件、验签、路径、增量复用、跨源续传、ZIP 兜底、回滚与文件保留全通过。

### Note 8 真机验收边界

- 在 Note 8（`192.168.1.6:5555`，DeX 显示器 2）使用独立验收包 `com.aasc.virtualdesktopclient.validation` 执行 `scripts/test-native-android.py --dedicated-page 192.168.1.6:5555 2 mobile vnc rdp`：
  - `mobile` 两轮均通过，覆盖真机 `CheckRouteForm()`（VNC/RDP/scrcpy 线路项、ADB 地址与默认 5555、手机令牌清除、旧收藏回读）、Keystore 凭据与 `MobileChecks.Test`。
  - `vnc` 两轮均成功建立连接并绘制 `640×480` 画面，但在等待窗口焦点阶段因同机并发的 `games-daily` 正在操作主屏（`com.netease.android.cloudgame`）持续拉回系统焦点而报 `focus 640x480` 超时，导致后续 `rdp` 未继续执行。本轮未修改 `NativeDesktopActivity.Viewer.cs` / `RfbClient.cs` / `RdpClient.cs`，其真机 `vnc`/`rdp`/`nla` 回归沿用 v14 验收记录。
  - 测试结束后确认 `com.aasc.virtualdesktopclient.validation` 已卸载，`adb forward --list` 为空。

### 发布核验与 Note 8 升级

| 产物 | 版本 / 序号 | 字节 | SHA-256 |
| --- | --- | ---: | --- |
| Windows x64 ZIP | `c1f87a5427fd` / `1798859550950` | 95,802,258 | `c35b90ac8944bb8511800f482da3e35dbab9e72bf726c0f1e5cecc4bdc3c79ec` |
| Android arm64 APK | `0.13.1` / `15` | 39,108,577 | `75983665cd8b18e06d3cdbfc9a39745d2344233f035a9775ab25b2452f7456d2` |

- Android Release APK 通过 `apksigner` v3 签名校验（证书摘要 `c83a55a60cb3a85d763c558a41c453bcf1e3d7a997b56f1cfb970daddc198cf6`），`aapt` 确认包名 `com.aasc.virtualdesktopclient`、`arm64-v8a`、`0.13.1 (15)`。
- 已发布至局域网 `/mnt/AASC/build/virtual-desktop/`、备份目录 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/`（含快照 `StreamerBackups/native-20270102-c1f87a5427fd-v15`）及外网 `as@120.79.245.103:~/a/virtual-desktop/`（5 个 Windows 增量对象 + 完整 ZIP/APK + 签名更新清单 + `manifest.json`）。
- 两套解压客户端目录（`build/virtual-desktop/client/wpf-win-x64` 与 `NativeWpf/client`）通过 `verify-native-runtime.cjs` 校验；外网服务端 14 路径 SHA-256 及 `http://120.79.245.103/mnt/virtual-desktop/`、`https://c.aasc.us/mnt/virtual-desktop/` 的 RSA-SHA256 清单验签、5 个增量对象与 `Client.Wpf.dll` 全量 SHA-256、大包 Content-Length 与首/中/尾 Range 校验通过。
- Note 8 正式版执行 `adb install -r` 由 `0.13 (14)` 原地升级至 `0.13.1 (15)`，`firstInstallTime=2026-11-25 22:59:29` 保持不变，回读机内 `base.apk` 的 SHA-256 为 `75983665cd8b18e06d3cdbfc9a39745d2344233f035a9775ab25b2452f7456d2`，与发布文件完全一致。

<a id="native-release-20270102"></a>
## 2027-01-02 · 桌面密码、VNC、RDP、手机共享和直连

本次使用 Windows x64 `565709c9cc66` 与 Android arm64 `0.13 (14)`。测试只使用隔离桌面、临时凭据、回环协议服务和机主同意的 Note 8 真机专用页。未使用 Android 模拟器，没有替机主点系统授权弹窗。

### 连接与凭据

- `npm run test:native-desktop -- --unit` 共 19 组通过。覆盖 VNC 自动协商、RDP 有效期与指纹变化、VNC/RDP 默认不保存、首帧保存、切换地址或账号不复用、主动清除、删除、编辑后忽略旧连接回调。另测 ADB 地址与独立身份及媒体和授权边界。
- `python3 -B scripts/test-native-vnc.py` 和设置 `VD_TEST_TUNNEL=1` 后的网关回归，各 6 种模式通过。包括 X509Vnc、TLSVnc、回环 VncAuth 及对应的自动选择。直连的未知证书及名称不符均停止。隔离 Xvnc、Qt 输入框验证 `中文𠮷` 和双向 UTF-8 文本。现有 `:1` 的 `SendPrimary` 关闭，`SendCutText` 与 `AcceptCutText` 开启，不读取其画面或剪贴板。
- `python3 -B scripts/test-native-rdp.py` 通过直连、错误指纹、未知证书、禁止 NLA 降级、NLA 成功登录和指定目标网关 6 组。使用仅限测试 Unix 套接字的 FreeRDP 示例服务和合成账号。
- 最终 ZIP、外网单独文件与窗口验收加载的 `Client.Wpf.dll` 摘要一致。`scripts/test-native-window.py` 在临时 Wine 用户中通过 VNC、RDP、NLA 及独立的 `phone` 场景。验证密码开关、只收藏不写入、可见画面、系统凭据回读、取消勾选、证书对话框、中文提交、剪贴板菜单、旧令牌拒绝及双屏列表。使用本轮测试证书检查记住指纹，只在隔离环境操作。
- 第二轮用临时窗口测试程序加载同一份发布 DLL。第一次连接后关闭窗口，新建设备，检查开关关闭且不回显密码。再选回原收藏，检查开关和留空提示，密码框保持空白。VNC、RDP 和 NLA 均第二次建立真实回环连接并收到首帧，随后取消保存。初次直接运行 Wine 在 VNC 断言完成后异常退出，改由同一隔离环境的 `cmd.exe /d /c` 启动，三种场景均完整退出，返回码为零。
- Note 8 上 `scripts/test-native-android.py --dedicated-page <已授权设备> 2 cross video vnc rdp nla mobile encoder shell` 全部通过。验收包在自己的私有目录和 Keystore 中验证两种密码的保存、回读和清除。输入法使用组合和提交事件，剪贴板使用受控文本，未读取用户的系统剪贴板。测试包使用独立包名，日常版没有测试入口。

### 手机与 DeX

- `VD_PHONE_ENDURANCE=1 npm run test:phone-lan` 在独立私网进行真实计时。等待 212 秒再登录，连续连接 1810 秒，切屏、释放、重新认证均通过。普通断开、突然掉线、错误令牌及放弃查屏后的重连由共用层另测。未把这段计时当作真机续航或外网吞吐测试。
- `scripts/test-adb-dex.py --dedicated-page <已授权设备>` 用已授权的 ADB 工具启动随包助手，枚举到 2220×1080 内屏与 1920×1080 外接 DeX，两次读取一致。专用页采用 1024×576 的 H.264 测试流，色块、鼠标点击和键盘回执通过。未验证接收端独立调试密钥的首次系统授权。未复用电脑私钥。
- 用最终 WPF 组件在独立网络连接 Note 8 验收包。前一轮 Wine 原生解码线程关闭超时。隔离软件图形环境复测正常退出，拒绝旧令牌、读取测试屏、收到 384×216 AVC 关键帧，关闭后再次要求令牌。FFmpeg 验证色块通过。没有验证原生 Windows 的 GPU 硬解、真实域策略或公网手机直连。
- Note 8 原地覆盖 0.12.1（13）至 0.13（14），首次安装时间保持不变。回读的安装包与发行文件摘要相同。独立验收应用、专用测试页与本次 ADB 端口映射已清除。

### 升级与独立检查

- `npm run test:update` 通过验签、路径、取消、损坏文件、增量复用、跨源续传、完整包回退、回滚与文件保留。再对 `73be0023bd2a` 和 `6b4bd95274ea` 的临时副本运行 `UpdateSmoke`。客户端加载实际更新源，分别获取 5 项 15,336,327 字节及 11 项 24,805,810 字节，应用后全量核验 `565709c9cc66`，再查无后续更新。Android 同一更新器通过 v14 下载校验。`npm run test:native-runtime` 7 项通过。
- `scripts/test-unified-entry.cjs` 仍未通过。全量扫描 372 个文件，在既有的 `NativeVideoWindow.Display.cs`、`MainActivity.cs`、`UnifiedActivity.Display.cs` 中共命中 5 处办公显示切换消息，均早于本轮修改。保留原检查与既有功能。

### 发布回读

批次 `native-20270101-565709c9cc66-v14` 于 1 月 1 日构建，跨零点发布。Windows 序号 `1798818712639`。发布前逐项比对签名更新、正式目录、ZIP 与独立验收加载的程序集。Android Release 使用既有本地 Android Debug 证书，通过 v3 验签，核对嵌入程序集、屏幕助手和包名，排除验收入口与 Shizuku。APK 打包保留平台过时 API 的 6 条现有警告。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| Windows x64 ZIP | 95,802,241 | `45d7b01ca6ea2dfc36a1e3e11c80126de6fedf66a12a7af50072c7a71d4a5a3c` |
| Android arm64 0.13（14） | 39,108,577 | `5a52caa74fb8ad070f2687803ca95f5d4072ca603f89c62b52f4f10e32670b95` |
| USB 共享启动器 4.1 | 747,363 | `08b61d6a456f782d5500fc2982e1e4d14f27ddf92c5ac3d5ec93e36ec5bd673d` |

- 使用客户端内置公钥分别核对 HTTPS、备用 IP 和局域网的两份签名清单。外网 HTTPS 完整回读 24 项，包括固定下载、按摘要命名的升级包、11 项差异文件和 APK 别名。备用 IP 对清单及小文件完整比对，对其余文件核对长度及首、中、尾字节区间。下载站直接核验 13 项文件和 592 个独立更新对象。
- 局域网完整回读原有 31 个路径，另核验新增 PDF 和更新后的校验表。备份目录 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/StreamerBackups/native-20270101-565709c9cc66-v14` 的 `SHA256SUMS.txt` 包含 8 个文件。两套当前客户端目录均通过自包含运行时检查。新旧批次并存，下载目录之外保留上个版本供回滚。

<a id="native-desktop-20270101"></a>
## 2027-01-01 · 原生设备、手机共享和办公性能

[使用入口](usage.md#连接-vncrdp-和-android-手机) · [RFB 和 RDP](spec/native-vnc-rdp.md) · [手机网关](spec/scrcpy-forward.md) · [手机主动共享](spec/mobile-lan.md) · [手机自带网关](spec/phone-gateway.md)

### 隔离协议和网关回归

```sh
# 在 virtual-desktop-client 目录执行。要求先构建网关内置的 DeX 键盘和客户端原生库
npm run test:native-desktop -- --unit
npm run test:phone-lan
VD_TEST_FREERDP_SOURCE=/path/to/FreeRDP-3.35.1 npm run test:native-desktop -- --stress
AASC_TURNSERVER=/path/to/turnserver npm run test:native-relay
npm run test:native-pixels
```

- .NET 10、Linux x64、TigerVNC 1.16.2。脚本默认使用临时证书、临时 X11 显示与回环服务，不连接已有桌面或真实手机。RDP 的 NLA 成功用例还需要本机已准备好的 FreeRDP Sample 源码。转发测试需允许用户、网络和 PID 名字空间，TCP 中继用例用本地 coturn。
- RFB 对照 TigerVNC。直连和授权网关分别覆盖回环 VncAuth、TLSVnc、X509Vnc，核对真实首帧和连续更新、按键、鼠标与双向 UTF-8。确认未知证书或主机名不匹配在首帧前拒绝。单元测试补测 Raw、重叠 CopyRect、Tight、ZRLE、跨行、边缘瓦块、分辨率、Fence、畸形长度和索引。
- 剪贴板覆盖能力协商、手动和自动、传统 Latin-1、失焦和旧响应、回声、受保护信息、超限和非法字节。TigerVNC 的 Z_SYNC_FLUSH 与完整的 Z_FINISH 分别处理。旧服务不支持扩展时拒绝中文，不把中文替换成问号。
- RDP 用 FreeRDP Sample 真实握手、800×600 画面、指针和键盘回执，检查未知证书、指纹错误、NLA 防降级、NLA 登录和网关连接。Linux 测试使用本机库。Windows x64 和 Android arm64 各有原生库，打包保留许可证。
- 目标网关覆盖本地登记、授权、列出、停止、撤权和移除，错误身份不可见目标。独立的临时网络使用 65,539 字节往返，对照目录直连、反向信令、跨两侧 NAT 的 ICE 直达、TURN UDP 和 TURN TCP，不连接生产目录。
- scrcpy 4.1 覆盖字节一致性、分片、主画面和预览、格式切换、禁止向预览输入、焦点或镜像变化、预览退出、SDK、UHID 及 DeX 各组合。合成设备连续交替主屏 20 次，共 40 个独立编码会话。另注入 ADB 列表、解除映射、删除文件各一次瞬时错误，确认只回收本轮占用并保留无关记录。合成 Opus 包仅验证数据传输。
- 手机直连覆盖双向 TLS 指纹校验、错误身份、未打开不采集、拒绝桌面通道和控制升级、H.264 尺寸变更、呈现回执及端口回收。

- 手机自带网关用独立回环的测试助手、两张 TLS 证书和合成的三屏拓扑，通过协议互拒、错误线路后继续监听、屏幕角色过滤、控制和预览越权拒绝、档位与拓扑校验、双路原流、合成 Opus、SDK 事件、主动切屏时强制抬键以及普通断开后结束。代码在 `tests/NativeDesktopSmoke/GatewayChecks.cs`。附加 `VD_PHONE_LONG_SWITCH=1` 后，实际保持 185 秒的测试连接并成功切屏，超过首次连接 3 分钟期限。

### 窗口与实机

- Windows x64 在 Linux 的独立 Wine 环境中执行 `scripts/test-native-window.py`，WPF 连接表单、VNC、RDP、NLA 画面、输入、记录和 VNC UnicodeText 双向剪贴板通过。使用专属测试桌面、临时证书、WinPR 认证与仅用于 Wine 的运行库。未用原生 Windows 域策略、真实 GPU 或真实 Windows 剪贴板复验。
- SM-N9500，Android 9。只读网关双路真机解码，HDMI DeX 逻辑显示器 2 为 1920×1080，显示器 4 当时为镜像。收到 1280×720 主画面 127 帧和 1024×498 内屏预览 11 帧，合计 1,407,122 字节。按收到的帧数记录，未将其作为每秒帧数。未保存画面。`scripts/test-native-input-probe.py` 仅在已授权的专用测试页验证定点单击、UHID 相对移动及配套 DeX 键盘的 A 键回执。该设备上单独用 UHID 键盘未收到预期按键，已禁用该组合。
- Android 正式包与验收包相互独立。仅得到机主明确授权后才可构建 `-p:VdTestProfile=true` 并运行 `scripts/test-native-android.py --dedicated-page 序列号 显示号 shell encoder mobile vnc rdp nla video`。Note 8 只用合成页、专属回环服务和进程内文本。测试包括一次性码的错误和重复兑换、假视频源、编码 Surface 的横竖尺寸、双向 TLS、VNC 中文、RDP 和 NLA 登录、两个 H.264 解码器。手机实机没有代点系统投影确认、操作其他应用或访问用户剪贴板。
- `npm run test:phone-lan` 在隔离 Linux 网络中以 `192.168.226.11` 为查看端源地址、`192.168.226.10` 为网关，使用真实的 `NativeProfiles`、TLS 和手机协议配合测试数据，验证错误身份被拒绝、读目标、收藏重载、读屏幕、双路传输、释放输入和切屏。脚本只在无物理接口的命名空间内绑定测试地址。这是协议互操作测试，未测两台设备之间的无线吞吐。

### 令牌直连和真机回归

- 最终发布目录 `73be0023bd2a` 与 ZIP 的 `Client.Wpf.dll` 字节一致。将该程序集和发布文件放在临时空白环境中，用隔离窗口程序单独复测。前一次窗口退出时 Wine 被中止，单独复跑后进程正常结束。手机令牌错误拒绝与正确读双屏、预览、地址变化、收藏不含凭据通过。VNC 的中英文复制、输入、历史、画面及 RDP / NLA 通过。手机连接页截图与交付指南中的图像逐字节一致。
- `tests/NativeRenderSmoke` 已补齐当前渲染、窗口几何和诊断依赖，更新 `Present` 调用，新增 384×216 手机规格。Windows x64 Release 独立工程编译成功，未用的输入和计数回调保留 6 条 CS0649 提示。在独立 Wine / Xvnc 中分别用 Windows 发布包的 `Client.Wpf.dll` 和单独构建的呈现检查执行 NV12 灰阶，两者结果一致。`ID3D11VideoDevice.CreateVideoProcessorEnumerator` 返回 `0x80004001 E_NOTIMPL`，没有成功呈现图案。WPF 的手机验证止于收到视频并经外部解码器验证色块。原生 Windows 显卡、真实域和无线直连待硬件复核。
- 原生 Windows 复测可在有显示的桌面上运行 `npm run publish:test:render`，随后执行 `artifacts\native-render-smoke\NativeRenderSmoke.exe "$env:TEMP\vd-render-result.json"`，查看六项灰阶结果。使用独立测试桌面，保证测试窗口可见，避免其他窗口遮挡采样区域。
- 在机主授权的 Note 8 真实专用页，用 `VD_TEST_WPF_EXE` 指向交叉编译的 Windows x64 验收程序，运行 `scripts/test-native-android.py --dedicated-page <已授权设备> 2 wpf cross mobile encoder`。真机测试包为 0.12.1，Android 9。只提供由本进程 EGL 和 MediaCodec 生成的固定色块。手机监听回环地址，通过本轮临时 ADB 映射在隔离私网与 WPF 通信。
- WPF 实际窗口在 Wine 中先用保存前的旧令牌请求，被拒绝且没有列表。含中文、表情和首尾空格的正确令牌成功读屏。点击连接后接收到 384×216 AVC 关键帧，FFmpeg 解码核对尺寸、色度和亮度通过。收藏没有令牌，查看窗口关闭后再次连接要求重新输入。Wine 未确认 Windows 的 Media Foundation / D3D11 呈现。没有对真实 Wi-Fi 吞吐量、原生 Windows 硬件或其他应用内容作出推断。
- 同一轮 Linux 桌面客户端使用相同的新版接收代码完成读屏、视频解码、关闭确认，手机自身的令牌更换、错误认证、系统 TLS、编码器测试通过。测试后验收包数量、临时映射数量和共享服务数量均为零。
- 使用 `npm run publish:test:desktop-window` 生成 Windows x64 隔离窗口程序。`python3 -B scripts/test-native-window.py <DesktopWindowSmoke.exe> phone` 在私有网络中验证旧令牌拒绝、正确令牌读回内屏与 DeX、只读默认、预览与收藏，修改地址立即丢弃登录。WPF 窗口在 Wine 中实测通过。`vnc rdp nla` 用另一轮隔离环境回归输入、画面、历史和 VNC 双向中文，通过。
- 桌面手机线路使用已有的 Bouncy Castle TLS。限制每次写入的片段大小与 5 秒截止时间，停止输入时允许已经开始的片段写完。私有双地址环境连续五轮，每轮分别验证只读和控制、两路画面、音频分路、抬键及切屏。所有关闭回执均通过。

- 手机连接令牌与插件设置使用相同的 UTF-8 字节语义。短值、长值、中文、增补平面字符、仅空格、首尾空格、空值拒绝、消息上限和更换后拒绝旧值均通过。未登录时不能获取目标。令牌通过后绑定接收端，本轮即使知道令牌也不能中途改用另一台设备。证书验证自动完成。
- `npm run test:phone-lan` 在仅有回环设备、两枚独立私网地址的环境中，通过实际手机网关、设备档案和客户端登录。检查主屏和预览、音频分路、控制释放、切屏、只读与控制授权隔离、历史中无登录材料。此项使用协议测试数据。
- 在获准的 SM-N9500 真机独立验收包中，使用 `scripts/test-native-android.py --dedicated-page <已授权设备> 2 cross mobile encoder`。内屏关闭时专用页无法进入前台，未唤醒设备，改在已连接的 DeX 专用页执行。使用 Android Keystore 更换、重读和清除测试令牌，旧值被拒绝。新值含中文、表情和首尾空格。手机通过实际局域网共享代码提供本机编码器生成的 384×216 测试色块。Linux 桌面端使用和 WPF 共用的 `NativeProfiles`、`NativeSession` 完成自动读目标和屏幕、开启只读媒体、解码、检查历史和关闭确认。第一次外部解码器冷启动超过 15 秒，预热后在原时限内通过。
- 传输经临时专用通道从隔离私网送到真机回环监听，没有对用户家庭网络开放共享端口，没有采集其他应用画面、替用户授权或发送输入。专用包已卸载，回读临时映射与共享服务数均为零。此项没有实际 Windows 显卡或 Wi-Fi 直连测试结果。

### Note 8 本机 ADB 网关与 DeX 专用页

仅在机主已授权安装和测试时使用 `scripts/test-native-android.py --dedicated-page 序列号 0 gateway`。此项独立运行，要求内屏 0 发起、DeX 2 作为测试画面。任何授权确认都由机主本人操作。验收脚本会检查目标型号、两页独立包名、旧调试弹窗、前台焦点、测试页位置和输入次数。外屏专用页没有网络权限，测试用例只编译到 `VdTestProfile` 验收包。

在 SM-N9500、Android 9、HDMI DeX 的真机上，通过独立安装的验收包检查了本机网关。手机内屏上的 VD 使用自己生成的私有调试密钥，机主本人核对系统弹窗后允许一次。手机通过 `127.0.0.1:5555` 启动随包助手和原版 scrcpy-server 4.1。网关只授权 DeX，接收端与发送端在手机内部用互验的两张证书通信。读取逻辑屏 2，选择 `dex-keys`，在设备内解码出 1024×576 主画面，中心测试色块亮度 Y=148，色度也在预期范围。测试页分别收到一次点击和 A 键抬起。没有采集内屏、保存图像、读写系统剪贴板或向其他应用发送输入。

电脑仅负责安装和收集测试回执，未用它的密钥启动网关或中转测试视频。确认关闭握手后，两个临时包、转发映射、回环 ADB 连接、助手、临时资源均已退出或删除。机主预置的 DexMouse 保留。验收调用共享服务使用的网关代码，未在用户网络开放端口，未代替机主授予系统录屏权限。这次不覆盖两个独立物理终端间的 Wi-Fi 质量或正式包的通知交互。

首次从外屏请求调试，确认窗口出现在 DeX 中央。已过期的系统窗口一度被复用，系统拒绝旧指纹。关闭遗留窗口后，从内屏重新发起并由机主核对新指纹，授权成功。验收前先排除未处理的系统窗口，日常版提示检查内外屏。日常版会单独生成密钥。

### 本机负载和流量复测

```sh
dotnet build tests/NativeDesktopSmoke -c Release
dotnet build tests/OfficeLocalSmoke -c Release
dotnet build ../virtual-desktop-streamer-rebuild/tools/LinuxUnifiedHost -c Release
npm run test:native-vnc-perf
npm run test:native-vnc-perf -- --viewers office-economy --scenes idle drag scroll
npm run test:native-vnc-perf -- --viewers office-economy office-balanced office-lossless --scenes gears
```

在 Linux 运行，需 TigerVNC、X11 工具、Python 和 Tk、glxgears、ss、unshare、ip 与 libturbojpeg。本次用临时 Xvnc 回环桌面 1920×1080、60 Hz、合成场景，禁用剪贴板。办公宿主使用临时账号、随机本轮令牌、新网络名字空间、ClearRfx 和同一套 OfficeCanvas 解码逻辑。不同样本不同时运行同一桌面。无真实用户内容。与当前工作中的 `:1` 分开，没有把其他会话流量算进去。

CPU 来自各进程 /proc 时间增量，单核满载为 100%，未包含场景应用、其他后台程序、TigerVNC 查看器的第二块独立显示桌面。服务器侧 TCP 的 bytes_acked、bytes_received 分别是到客户端、回服务器的有效负荷，含实际协议开销，未计 IP、链路层和重传。TigerVNC 用真实查看器，VD 两种模式测到内存帧缓冲完成为止，不包括 Windows 或 Android 窗口、显示器和音频。VD 帧数为收到并合成的画面更新，应用 FPS 为 glxgears 自报，两者分别统计。各列取三轮中位数，预热 10 秒，每轮再取约 60 秒。在有并发工作负载的主机上测量，用于比较这组场景和档位，不能直接推算其他分辨率、广域网或硬件的结果。

#### 实际桌面 `:1` 的轻负载记录

同机 1920×1080，预热后错开采样。使用当时的自然桌面变化，没有运行齿轮或合成输入。现有 VD 宿主此次没有报告该显示，另起相同代码的临时 LinuxUnifiedHost 绑定 X11 `:1`，用提供的令牌验证，隔离网络并关闭剪贴板。未修改正在运行的宿主。临时客户端只在内存中合成，未保存画面。

| 方式 | 采样秒数 | Xvnc CPU % | 办公宿主 CPU % | 客户端 CPU % | 下行 kbps | 上行 kbps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TigerVNC | 61.33 | 0.10 | — | 0.03 | 1.927 | 1.143 |
| VD 办公省流 | 60.04 | 0.12 | 4.03 | 1.52 | 1.560 | 1.338 |

办公首帧约 1.07 秒，稳定期每秒 2.03 次更新。额外的 RFB 刷新保持连接在稳定期没有图像字节。此处为轻负载的一轮结果，不代表两种模式的峰值。下表的齿轮、滚动和拖窗来自独立的可重复场景。

<a id="vnc-local-performance"></a>
#### 独立桌面每组 3 轮中位数

| 场景 | 查看方式 | Xvnc CPU % | VD 宿主 CPU % | 查看器 CPU % | 下行 kbps | 上行 kbps | 画面更新 Hz | 应用 FPS |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 空闲 | TigerVNC | 0.00 | — | 0.00 | 0.00 | 0.00 | — | — |
| 空闲 | VD 内置 VNC | 0.00 | — | 0.02 | 0.00 | 0.00 | 0.00 | — |
| 空闲 | VD 办公 · 极致省流 | 0.02 | 1.75 | 0.52 | 0.48 | 0.05 | 0.00 | — |
| 拖窗 | TigerVNC | 4.63 | — | 2.78 | 32.40 | 17.41 | — | — |
| 拖窗 | VD 内置 VNC | 4.09 | — | 5.01 | 29.61 | 18.13 | 29.04 | — |
| 拖窗 | VD 办公 · 极致省流 | 3.82 | 11.93 | 4.61 | 3560.77 | 2.32 | 3.56 | — |
| 滚动 | TigerVNC | 24.67 | — | 9.46 | 7677.92 | 8.07 | — | — |
| 滚动 | VD 内置 VNC | 26.19 | — | 3.93 | 3930.94 | 5.78 | 9.13 | — |
| 滚动 | VD 办公 · 极致省流 | 9.13 | 7.54 | 2.88 | 1128.02 | 2.51 | 3.86 | — |
| 齿轮 | 无连接 | 0.05 | — | — | 0.00 | 0.00 | — | 1.00 |
| 齿轮 | TigerVNC | 12.96 | — | 5.98 | 2847.92 | 35.95 | — | 61.73 |
| 齿轮 | VD 内置 VNC | 19.08 | — | 6.43 | 2378.07 | 37.23 | 59.74 | 61.59 |
| 齿轮 | VD 办公 · 极致省流 | 3.79 | 7.82 | 2.15 | 927.17 | 11.75 | 18.22 | 61.82 |
| 齿轮 | VD 办公 · 均衡办公 | 3.98 | 10.29 | 3.06 | 1485.85 | 19.11 | 29.56 | 62.19 |
| 齿轮 | VD 办公 · 无损高清 | 4.37 | 19.06 | 5.00 | 2769.32 | 36.06 | 55.78 | 62.29 |

拖窗和滚动均为 960×620 合成文本窗口。VNC 的局部移动与办公的大面积变化编码开销差别很大，滚动时各方帧数也不同。不能只凭码率判定编码效率。齿轮窗口 300×300。TigerVNC 没有采集查看器呈现帧率，表中留空。无连接时应用降为约 1 FPS。LinuxUnifiedHost 现有 Xvnc 刷新保持在 18 轮办公测试中均已启动，稳定采样期该 RFB 连接双向字节增量均为 0。办公三档基础间隔 50、33、16 毫秒，在等待回执及大面积更新时可以更慢。无损档实收范围 52.97–60.61 Hz。

独立像素基准把每帧 960×620 的固定输入连续解码，每组 72 帧，三次取中位数。优化前后校验值一致。每帧进程 CPU 毫秒，ZRLE 游程从 7.033 降至 1.546，ZRLE 原色从 12.177 降至 3.805，Tight 从 5.313 降至 3.814，Raw 从 3.140 降至 2.594。这里不含网络和呈现。

<a id="vnc-unicode-20270101"></a>
## 2027-01-01 · TigerVNC 原生中文剪贴板隔离基线

[设计](design/native-vnc-rdp.md) · [剪贴板伪代码](spec/native-vnc-rdp.md) · [验收](task/20270101_1316_原生VNC和RDP客户端设计.md)

Linux TigerVNC 1.16.2。服务端与查看器分别使用临时 X11 桌面，独立认证、仅回环连接。通过 xclip 在两端写入人工文本并读取目标 CLIPBOARD 的 UTF8_STRING，逐字节比较。不读取或改写用户桌面剪贴板。记录仅覆盖本机 Linux TigerVNC 软件，未验证 VD、Windows 或 Android 实现。

- 查看器有焦点。ASCII、简体中文和标点、汉字与表情和换行及 Tab、26001 字节长文本，两个方向各四项，8/8 一致。两端日志均显示剪贴板能力协商。
- 保留默认 SendPrimary 时，服务端仅改变 PRIMARY 即可把接收端 CLIPBOARD 改成新选区。仅在临时 Xvnc 设置 SendPrimary=0，SetPrimary 仍开。验证接收端保留原复制内容，显式更换 CLIPBOARD 后正常同步，双向 8/8 复测通过。
- 独立焦点窗口复测。查看器失焦时远端更新未在重新聚焦后补到本地，远端重新复制后恢复。本地在失焦期间复制的内容则在查看器重新获得焦点后传往远端。焦点测试通过 X11 当前焦点 ID 与查看器日志交叉核实。
- 基线测试时 `:1` 的 SendCutText、AcceptCutText、SendPrimary、SetPrimary 均为 on，MaxCutText 为 262144。随后经确认关闭 SendPrimary，其他三项保持 on。以上现象不能自动确定用户实际客户端的故障原因。

<a id="remote-taskbar"></a>
## 2026-12-30 · 融合时自动隐藏远程 Windows 任务栏

[设计](design/window-fusion.md) · [协议与伪代码](spec/window-fusion.md) · [使用方法](usage.md#window-fusion) · [任务](task/20261230_1803_融合模式远程任务栏.md)

### 复测步骤

1. 在 arch0 设置 `EnableWindowsTargeting=true`。在客户端目录执行 `npm run build`、`npm test`、`npm run test:unified-entry`、`npm run test:security`、`npm run test:native`、`npm run test:input`、`npm run test:update`、`npm run test:public-join`、`npm run test:native-runtime` 和 `npm run test:ui`。通过 `npm run publish:test:desktop-window` 和 `npm run publish:test:window-fusion` 发布测试程序。
2. 在可操作的空闲 Windows 桌面启动独立测试宿主。记录自动隐藏原值和工作区。运行 WindowFusionSmoke 的 `--burst-check`、`--shell-check`、`--focus-interruption`，留意旧回执、快速切换、窗口关闭和系统拒绝操作。旧宿主无新增能力时不应显示开关。
3. 使用隔离目录和授权证书运行 `--public-office-ui`。同机验证需设置 `VD_ISOLATED_DESKTOP_TEST=1` 和 `VD_ISOLATED_TASKBAR_TEST=1`，等待融合的真实窗口列表后勾选开关。检查 Windows 工作区与系统标志、取消、再次开启、退出融合及复位。可用 `VD_ISOLATED_FUSION_EVIDENCE=1` 对比提示和主任务栏位置，只保存融合面板。测试结束必须复核原状态。
4. 去掉测试设备的设置权限，使用 `VD_ISOLATED_TASKBAR_TEST=denied` 再测。窗口仍可切换，应看不到自动隐藏开关。对同一签名客户端执行 `--office` 和 `--public-office`，在三个档位下实际点击、滚动和切换应用。

### 实机记录

- 签名包 `a55a6275e7a2`，从上一版及增量还原后在 61 校验全部 602 个文件。正式程序集通过本地办公 82 项、公网办公 86 项、完整授权界面 31 项、受限界面 25 项、连点 49 项、Shell 12 项和还原中断 9 项。测试客户端和隔离宿主均在 61，目录位于 arch0，办公媒体走 IPv6 同机 QUIC。本轮没有跨运营商 NAT 样本。
- 全权限连接工作区从 1280×752 扩至 1280×800，界面与系统确认耗时 1001 ms。取消后 724 ms、退出融合后 462 ms 恢复。实收 11 帧时累计音频 1,082,880 字节。此处记录开关生效时间和播放计数，不能据此计算输入延迟或稳定帧率。
- arch0 原生视频 106 项、输入 49 项、公网扫码 54 项、运行时 7 项、网页 4 种视口均通过。统一入口检查覆盖 302 个文件。另在 Wine 隔离桌面完成 140 项窗口检查和 81 条原生输入消息的检查。协助测试早期因首次编译超过 30 秒超时，预构建测试项目后用原命令 `npm run test:security` 复测通过，未更改等待时限。

- 在 61 生产插件上使用实测的 WPF 程序集与单独的配置目录，调用 `ExerciseWindowsTaskbarAsync`。WebSocket 视频（fMP4）和本地办公各通过 12 项。前者启用、取消和退出融合分别耗时 1207、1087、828 ms，后者分别为 1020、959、497 ms。两条路径切换前后各自沿用同一播放器，均收到音频，最终工作区均恢复原尺寸。

### 从旧版升级

1. 用 `npm run package:native` 和 `npm run package:update -- windows <客户端目录> <输出目录>` 生成发行包与签名清单。使用旧客户端内置公钥复核新旧签名、平台、递增序号、每个文件和压缩包。先上传按内容寻址的依赖，保留上一版，最后切换签名清单。
2. 在 61 的独立目录打开上一版 `a1a0be02e51f`，确认显示已是最新版本。只切公网清单，点击「检查并下载更新」。记录界面标明的来源，确认安装提示，核验以 `--updated` 重启，复查 602 个文件和再次检查更新的结果。
3. 切换局域网清单，单独解压另一份旧版，保证没有可复用的升级缓存。自动检查后选择安装并重启，复核同样的结果。
4. 实测版本 `a55a6275e7a2`，序号 `1798627753703`，完整包 92,074,394 字节。两次只下载 6 个变化文件，合计 14,422,796 字节。公网手动检查 62.76 秒就绪，局域网自动检查 27.40 秒就绪。两次安装和重启后的核验均通过。

两次升级均在独立目录运行，完成后比对 61 上现有客户端的设置，确认原值未变，临时升级缓存已清理。由 arch0 回读局域网 33 项，并从公网 HTTPS 域名和备用 HTTP 地址按大小核对完整文件或首尾字节范围，共 50 项通过。三处 `windows-update.json` 均返回 HTTP 200，内容与签名清单逐字节一致。

<a id="focus-and-notices"></a>
## 2026-12-30 · WPF 普通窗口切换和状态去重

### 构建与窗口回归

在 arch0 的本子工程设置 `EnableWindowsTargeting=true`，用 .NET 10 构建。旧目标的测试设置 `DOTNET_ROLL_FORWARD=Major`。测试目录、证书、账号与生产环境隔离。

```sh
npm run build
npm test
npm run test:unified-entry
npm run test:ui
npm run test:native
npm run test:public-join
npm run test:security
npm run test:update
npm run test:native-runtime
npm run test:input
npm run test:video-options
npm run test:protocol -- artifacts/direct-protocol
npm run test:discovery:local
npm run publish:test:desktop-window
npm run publish:test:window-fusion
```

- WPF 构建 0 错误。统一入口检查 299 个文件，设备关联与回退 31 项，原生视频 106 项，扫码 54 项，另有 4 个网页视口、权限、输入释放、签名、跨源续传与回滚检查通过。
- 追加运行时 7 项、输入坐标 49 项、画质选项 252 项、原协议程序集和发现回环检查。明文与加密音频的 11,520 字节 PCM 均逐包一致。
- 用隔离的 Wine 用户和仅开放回环的 Xvnc 运行 `npm run test:public-join -- --window`，启用 `VD_ISOLATED_DESKTOP_TEST=1`、`VD_ISOLATED_POINTER_TEST=1` 和中文测试字体。前四次直接运行 Wine 时虽然打印全部断言，外层进程却被终止，未计为通过。最终经 Wine 的 `cmd.exe` 启动同一测试程序并传回实际退出码，窗口和扫码通过，窗口断言 133 项，程序和命令行均退出 0。用该轮输入和布局记录运行 `npm run test:input:messages -- <input.json> <layout.json>` 通过。
- 设备页先写入空白、首尾带空格的相同状态、独立扫码错误，再切换到转发页并返回。验证重复行没有布局高度，其他错误仍显示。断开时主行显示一次「已断开连接 · SteamDeck」，再次连接不重现旧提示。收到未知前台原因时只显示通用提示。

### 61 实机与发布版本

仅在空闲交互桌面，使用独立宿主预检配置和专用测试目录。设置 `VD_ISOLATED_FUSION_TEST=1`、`VD_ISOLATED_WINDOWS_FUSION_TEST=1`、`VD_ISOLATED_POINTER_TEST=1` 和 `VD_TEST_EXPECT_YUV=1`，专用测试配置不使用生产令牌。将签名清单中的客户端组件放入单独的 WindowFusionSmoke 目录复跑。

```powershell
.\WindowFusionSmoke.exe --focus-interruption
.\WindowFusionSmoke.exe --burst-check
.\WindowFusionSmoke.exe --shell-check
.\WindowFusionSmoke.exe --office <临时预检令牌文件>
.\WindowFusionSmoke.exe --public-office <测试身份目录>
.\WindowFusionSmoke.exe --public-office-ui <测试身份目录>
```

- 中断 9 项、连点 34 项、Shell 12 项。覆盖迟到回执、已有对话框、权限变化、主动切走、慢窗口恢复、同一消息循环的多次选择与任务栏图标分组。
- 每档交替选择两个独立进程的普通窗口四次，核对实际前台、最大化和解码后的红蓝画面。时间从发请求开始计算，取本轮观测范围，不作为延迟上限。

| 同机测试路径 | 断言 | 对应窗口命中 | 确认耗时 | 画布呈现耗时 |
|---|---:|---:|---:|---:|
| 本地办公插件 | 82 | 12/12 | 30–43 ms | 79–593 ms |
| 公网办公入口，IPv6 QUIC 直达 | 86 | 12/12 | 17–49 ms | 89–403 ms |

- 公网卡片 21 项，收到 1280×800 画面和声音，依次确认 4:2:0、4:2:2、4:4:4。断开后只有一行带设备名的状态，恢复本地传输偏好。两种传输均验证了实际移动、点击和滚轮。公网办公使用独立目录，客户端与宿主同在 61，本轮没有跨运营商 NAT。
- 升级后的 WPF 连接 61 的生产宿主。三次 `--native-test` 分别记录 15 秒，极致省流 21 帧、均衡办公 17 帧、无损高清 31 帧，均有 PCM、1280×800 画面，客户端报告丢帧 0。办公传输按变化更新，这些帧数不作视频帧率。arch0 的 `npm run test:discovery -- artifacts/direct-protocol 192.168.1.61 --stdin` 通过。61 的 `--direct-test` 在 14 秒探针中收到 370 帧、2,587,392 字节音频，Media Foundation 与 D3D11 呈现，丢帧 0。客户端和宿主进程两次同时观测到四路 TCP 已建立。

### 双源升级与核验

- 执行 `npm run package:native` 和 `npm run package:update -- windows <构建目录> <更新目录>`，使用客户端内置公钥独立校验新旧清单签名。发布版本 `a1a0be02e51f`，序列号 `1798612261243`，ZIP 92,073,111 字节，SHA-256 为 `2f53357f279af1267ee78d60b418ce03e9277f7ff54b3bbf5462eeb9ba233eb3`。
- 61 旧版 `3ef645253844` 在切换前显示已是最新。仅更新公网清单后，在原进程点击「检查并下载更新」，进度显示公网，用时 91.806 秒到就绪。切换局域网后隔离本次下载缓存，再启动另一份旧版，自动检查只观察到局域网进度，首次状态采样到就绪约 22.7 秒。
- 两次均增量下载 6 个文件共 14,417,164 字节，确认安装后以 `--updated` 重启到新版。逐项核对 602 个文件，复查均提示已是最新。两份原有设置摘要与测试前一致，已清理本轮临时目录和缓存。
- 备份目录为 `withplugin/AASC/Tools/StreamerBackups/focus-20261230-a1a0be02e51f`，7 个文件通过 `SHA256SUMS.txt`。局域网 HTTP 完整检查 33 项，公网域名和 IP 的清单、完整小文件与大文件首尾分段检查合计 50 项。公网源站按域名及 IP 两种入口分别核验 23 个完整响应的大小和摘要。Android 0.9 与 Linux 包均沿用原文件。[宿主与回滚记录](../../virtual-desktop-streamer/docs/self-test.md#foreground-restore)
- 在 arch0 从公网域名通过 HTTPS 完整读回10 个大文件 11 次，共 525,169,714 字节。包括固定名称和按内容摘要命名的 WPF ZIP、Windows 宿主组件包、安装器、办公包和增量对象，均逐字节计数并核对 SHA-256。最后从三个入口重新取回更新清单，核对原始内容和客户端公钥签名。两份 WPF 目录各 603 个文件与构建一致，其中含本地清单。602 个组件对应 601 个不同的内容摘要。

<a id="devices-yuv"></a>
## 2026-12-30 · 统一设备页与三档办公画质

### 构建和回归

在本子工程运行下列命令。arch0 使用 .NET 10，设置 `EnableWindowsTargeting=true` 交叉构建 WPF，对旧版测试使用 `DOTNET_ROLL_FORWARD=Major`。测试前准备原版协议依赖、插件测试端和独立临时用户，发布基线排除工作区已有的编码器实验。

```sh
npm run build
npm test
npm run test:unified-entry
npm run test:native
npm run test:native-runtime
npm run test:video-options
npm run test:input
npm run test:protocol
npm run test:discovery:local
npm run test:public-join
npm run test:update
npm run test:ui
npm run test:security
npm run test:android:devices -- 192.168.1.6:5555
npm run test:android:office -- 192.168.1.6:5555
npm run publish:test:desktop-window
```

- 构建 0 错误。统一入口检查 298 个文件，设备关联与回退 31 项，原生视频 106 项，公网扫码 54 项，画质设置 252 项，输入几何 49 项，运行时 7 项和网页 4 个视口均通过。原协议依赖校验、发现取消 64 次、明文和加密音频各 11,520 字节回环逐包通过。重连安全测试等待本轮释放后的新会话快照，确认协助审批、撤权、锁屏和临时静音恢复。更新测试包含验签、增量、跨源续传、整包兜底和回滚。
- 空白 Wine 用户在私有 Xvnc 中只开放回环。设置 `VD_ISOLATED_DESKTOP_TEST=1`、`VD_ISOLATED_POINTER_TEST=1`、`VD_WINDOWS_TEST_FONT="WenQuanYi Micro Hei"` 后执行 `npm run test:public-join -- --window`。扫码、控件、三档偏好、跨入口重连、指针与融合检查 122 项通过。用 `npm run test:input:messages -- <本轮 input.json> <本轮 layout.json>` 核对 81 条输入记录，包含双击、侧键、双向滚轮、组合键、拖出和释放。首次测试曾错误地把手动选档后的重连按初始档判断，随后分别检查首次默认值和持久化值。修正隔离环境的字体后，曾有一次 Wine 在完成检查后返回非零状态。诊断复跑和原命令复跑均退出 0。 该测试验证界面、输入与控制消息，独立实机结果见下文。
- SM_N9500 通过两个页签、旧插件、凭据清理、列表刷新与过滤、横竖屏、取消、重连和端口占用回归。原生办公库循环 3 次通过，含 1 次取消。

### 联机验收

1. 在 61 的隔离交互桌面运行 WindowFusionSmoke。局域网办公 `--office` 43 项，公网办公 `--public-office` 47 项，已签名客户端的 `--public-office-ui` 34 项、`--public-office-fusion` 65 项通过。经本地关联验证原协议四通道和插件办公画面，随后使测试端口不可达，验证回退到获准的公网办公。取消关联后两端记录保留。
2. 61 的 WPF 经临时目录证书授权，通过真实 UDP 和 QUIC 连接 arch0 的隔离 X11 桌面，联合检查 83 项通过。核对三档、PCM、前台连续切换、未确认的地址提示、退出后重读关联和本地重连。两机在同一局域网。跨 NAT 见[宿主网络实验与滚动流量](../../virtual-desktop-streamer/docs/self-test.md#devices-yuv)。
3. 手机使用独立验证包和测试证书从公网办公入口连接 61，核对输入回显、音频和各档实际采样。4:2:0 采到 232 帧，4:2:2 为 133 帧，4:4:4 为 458 帧。观察时长各不相同，不据此比较码率。61 插件更新后，公网设备离线时同一卡片本地办公三档分别收到 42、44、49 帧。验证包已卸载。
4. 手机原协议 H.264 为 1280×800，采样约 34.7 帧/秒，RTT 4 毫秒。Android 9 的系统截图未包含该硬件层，改用验证包内一次性 PixelCopy 核对测试窗口，64,000 个不透明采样中蓝色 13,717 个、绿色 3,434 个。正式包无此探针入口。办公画面另用 ADB 截屏核对。
5. 正式签名 v9 经 `adb -s 192.168.1.6:5555 install -r` 从 v8 覆盖安装，校验设备中 base.apk 的 SHA-256、原设备列表和已保存的均衡档。用已保存的地址直连 arch0 独立 X11 测试会话的 38960，截屏比对实时走动的双窗口时钟，切换无损和省流，断开后重连实收 4:2:0。测试使用带播放的 48 kHz 双声道音频源，未测扬声器声压。测试宿主已退出。

### 发布复核

用 `npm run package:native`、`npm run build:android:gradle:release` 和 `npm run package:update` 对应平台生成发布物。校验签名和版本文件后切换公网，再切局域网。旧 WPF `d6967f9bf37c` 在 61 的隔离目录先显示最新，保持该进程，公网切换后从旧「公网」页点「检查并下载更新」。6 个增量对象共 14,416,140 字节，约 57.8 秒就绪。点「更新并重启」后确认新进程带 `--updated`，602 个文件与清单一致。WPF 和 Android 在「设备 → 公网账号与更新」复查均显示最新。

| 产物 | 大小（字节） | SHA-256 |
|---|---:|---|
| WPF 3ef645253844 | 92,072,334 | `020f5a163514b9f09d337eabe491cc5399eb5166d2f9318b6f47ec2b60f8bf2a` |
| Android 0.9 arm64 | 33,955,255 | `6e80e951697b793322311461b65af6dcad333e5ec6ca74f07e43eedf4c88e587` |

局域网备份位于 `withplugin/AASC/Tools/StreamerBackups/devices-20261230-3ef645253844`。局域网 8 个版本对象和 16 个固定路径、两个公网入口各 11 个预检路径均通过。公网切换后 HTTPS 完整下载和校验 17 项，IPv4 入口核验 17 项。IPv4 的大包检查长度、首尾分段和 206 响应，HTTPS 大包另校验全文件 SHA-256。

<a id="fusion-focus"></a>
## 2026-12-30 · 办公融合连续点击

[设计](design/window-fusion.md) · [伪代码](spec/window-fusion.md) · [任务](task/20261229_2026_办公融合连续切换.md) · [Windows 宿主结果](../../virtual-desktop-streamer/docs/self-test.md#fusion-focus)

### 复测步骤

1. 在客户端目录运行 `DOTNET_ROLL_FORWARD=Major npm test`、`npm run test:ui`、`npm run test:unified-entry`、`npm run test:security`、`npm run test:native` 和 `npm run test:update`。本轮均通过，含原生视频 106 项和下载、签名、回滚检查。使用 `npm run publish:test:window-fusion` 和 `npm run publish:test:desktop-window` 生成隔离测试程序。
2. 在空闲 Windows 交互桌面设置 `VD_ISOLATED_FUSION_TEST=1`，执行 `WindowFusionSmoke.exe --burst-check` 和 `--shell-check`。分机复现时，独立 Windows 窗口端设置 `VD_FUSION_SLOW_RESTORE=1`，运行 `--serve`。另一隔离桌面设置 `VD_FUSION_BURST_TEST=1`，通过专用回环连接执行 `--loopback <端口>`。只延迟夹具窗口和首次回执，不延迟生产应用。
3. 按[办公与 X11 检查](#office-x11-fusion)准备两个最大化后分别显示绿、蓝的测试窗口。启用 `VD_FUSION_BURST_TEST=1`，用 `--x11`、`--public-office-fusion` 验证三个办公档位，用 `--x11-direct` 验证原协议。再设置 `VD_FUSION_TASKBAR_TEST=1`，均衡档出现提示后在 Explorer 任务栏连续点蓝、绿、蓝、绿或绿、蓝、绿。仅点击当前测试进程的入口。核对最后一次回执、实际前台、解码像素、屏幕像素和原播放器实例。

### 连点结果

- 旧版在第一个回执返回前点第二个入口，只发出一次激活，宿主停在 Editor。修复后即使测试应用忙 540 毫秒且首个回执再等 120 毫秒，两次请求后仍停在 Fixed，仅交还一次焦点，合计 971 毫秒。窗口端在 61 通过 10 项，另一端在 arch0 的隔离 Wine 通过 91 项。
- 首次候选版还可复现先还原 A 和 B、再只激活 A 时停在 B。最终包在 Windows 11 通过 27 项连续选择及 12 项 Shell 专项。61 的原生 WPF 连接 arch0 的隔离 X11，局域网办公每轮 59 项，公网入口每轮 60 项，原协议 21 项。公网入口使用测试设备授权与 QUIC 直连，未走 TURN，两机位于同一局域网。
- 用实际 Explorer 按钮执行四连点 6 轮，首末点击相隔 129–189 毫秒。升级后再用相同程序集执行三连点 2 轮，分别相隔 99 和 116 毫秒。8 轮最后均呈现绿色。另统计这 8 轮中自动发送成对还原命令的 40 次切换，从发起到回执和显示像素均满足条件的中位数 313 毫秒，P95 为 610 毫秒，范围 149–984 毫秒。未把等待任务栏操作的时间算入。
- 另一次隔夜补测中，首次公网协商后未进入工作台，重试已进入工作台且 X11 前台已变更，客户端未在 5 秒内确认。随后同包重新连接通过三档和原协议，并在升级后再次通过真实任务栏操作。这两次失败未计入成功轮次。未验证跨运营商 NAT。

### 发布和升级

`npm run package:native` 和 `npm run package:update -- windows <原生包目录> <更新输出目录>` 生成 WPF `d6967f9bf37c`，序号 `1798550987400`。局域网、公网 HTTPS 和公网 HTTP 返回同一份已验签的清单。客户端 602 个文件对应 601 个不同的数据文件，两端全部下载并核对 SHA-256。公网 ZIP 为 92,055,653 字节，SHA-256 为 `3107282b5aadbd5d98e816de9bab022a990f822af2ee9cb1a91a3952909f52b1`。源站通过 HTTPS 逐项核对 21 个文件。局域网备份见 `AASC/Tools/StreamerBackups/fusion-focus-20261229-d6967f9bf37c/`，保留 Android 清单和现有 Linux 宿主。

在 61 隔离目录启动旧版 `e19020be2552`，发布前确认“已是最新版本”。发布后从「公网」点击「检查并下载更新」，37.944 秒后就绪。校验更新器及暂存程序集，点击确认安装，验证新进程带 `--updated` 启动、再次显示最新并逐一校验全部 602 个文件。用升级后的程序连接 61 生产宿主，每档观察 15 秒。已清理测试目录和本轮创建的更新缓存。

| 办公档位 | 实际尺寸 | 更新帧数 | PCM 字节 | 报告丢帧 |
|---|---|---:|---:|---:|
| 均衡办公 | 1280×800 | 22 | 2,307,840 | 0 |
| 极致省流 | 1280×800 | 20 | 1,543,680 | 0 |
| 无损高清 | 1280×800 | 27 | 2,624,640 | 0 |

办公按变化更新，表中帧数为观察期内的总数。先前的 5 秒短测曾在首帧前结束，延长观察后发布前和升级后分别完成三档验证。

<a id="office-x11-fusion"></a>
## 2026-12-29 · 在 Windows 任务栏切换办公画面和 X11 应用

[设计](design/window-fusion.md) · [伪代码](spec/window-fusion.md) · [使用方法](usage.md#window-fusion)

### 可重复检查

1. 配置既有的 .NET 10、原协议和 LSFG 构建资源，依次执行 `DOTNET_ROLL_FORWARD=Major npm test`、`npm run test:ui`、`npm run test:unified-entry`、`npm run test:security`、`npm run test:native`、`npm run test:update`、`npm run package:native`、`npm run publish:test:window-fusion` 和 `npm run publish:test:desktop-window`。使用隔离目录，不把凭据或厂商库放入源码。
2. 准备 [Linux 私有 X11 桌面](../../virtual-desktop-streamer-rebuild/docs/self-test.md#fusion-20261229)。设置音频监听和可最大化的两个纯色测试窗口。准备仅测试用户可读的目录，文件 `address`、`account`、`fusion`、`office` 分别提供地址、一次性测试账号、具备窗口权限的令牌和缺少应用权限的令牌。在独立 Windows 交互桌面将 `VD_ISOLATED_FUSION_TEST`、`VD_ISOLATED_DESKTOP_TEST` 设为 1。运行下列程序，目录名按本地位置替换。
3. 公网用单独绑定的临时身份和信任链，需允许媒体、键鼠、应用切换。不要记录其他应用标题或桌面。当 `VD_ISOLATED_FUSION_EVIDENCE=1` 时只记录隔离控制中心的可见区域。已有文件不会覆盖。可将 `VD_FUSION_TASKBAR_TEST` 设为 1 进行人工检查，按提示在 20 秒内点击 Explorer 任务栏的 `[远程] VD-Green`。这一次不会自动还原代理窗口。
4. Windows 宿主预检在 [办公连接检查](#window-fusion) 基础上额外设置 `VD_ISOLATED_WINDOWS_FUSION_TEST=1`。用当前连接请求并激活测试刚创建的随机标题窗口，检查真实前台、最大化状态和同一画布的新像素。仅在测试桌面启用实际指针测试。

```powershell
.\WindowFusionSmoke.exe --shell-check
.\WindowFusionSmoke.exe --x11-direct .\fixture
.\WindowFusionSmoke.exe --x11 .\fixture
.\WindowFusionSmoke.exe --x11-restricted .\fixture
.\WindowFusionSmoke.exe --public-office-fusion .\keys
```

### 实测范围

- 交叉构建 WPF、两种窗口探针和更新包均成功。arch0 只有 .NET 10，旧的 net6.0 测试需要设置上述运行时兼容选项。输入桥、统一会话、UI、授权、290 个入口文件检查、106 项原生视频和更新测试通过。隔离 Wine 运行 DesktopWindowSmoke 通过 102 项。61 原生 Windows 11 Explorer 通过 12 项，覆盖分组、图标和禁止固定临时入口。
- 61 的测试进程加载版本 `e19020be2552` 发行包内的 Client.Wpf.dll。对 arch0 的 X11 原协议加辅助插件检查通过 21 项，TCP 38810、38820、38830、38840 和 38960 同时建立。局域网办公三档检查通过 59 项，等统计刷新并记录界面的重复轮次通过 62 项。公网办公卡片通过 60 项。缺少 `apps` 时仍可办公，开关禁用并说明原因，通过 6 项。
- 三档办公实际点击补测通过 59 项。按代理 HWND 读取临时 AppUserModelID，找到同一 Explorer 任务栏中唯一匹配按钮，验证指针未移动、按钮命中后点击。均衡办公 1280×800 的绿色目标回复最大化，原播放器和屏幕采样均更新。三档都完成隐藏、恢复和回收。此次首屏分别为 1022、142、178 ms，后两档沿用同一连接。其他还原消息到目标实际呈现为 177–361 ms。真实点击轮次的时间包含寻找与确认按钮，不作为纯网络延迟。
- 分机复核使用 61 真实窗口端 `--serve` 和 arch0 隔离 Wine 客户端 `--loopback`，两端分别通过 9 和 60 项且退出码为 0。覆盖改名、最小化、固定大小、弹窗、回执路由和失效标识。同一台机器的两个窗口争用前台时不能代表分机焦点，真实 Shell 结果单列。未在两台原生 Windows 之间人工操作 Alt+Tab。
- 同机 Windows 预检宿主的局域网、公网入口分别通过 40 和 44 项。旧版 `671741c330e1` 与本版各用 `--native-test` 在 61 生产插件上确认三个办公档位的真实首帧，1280×800、Office+BGR32、退出码 0。首帧检查不作为音频验收。音频来自三档 QUIC 及 X11 持续播放测试。

### 旧版按钮升级

- 将两版发行包分别解压到 61 测试目录。使用内置公钥验签，核对产品、递增序号、版本和逐文件摘要。启动旧版 `671741c330e1`，在「公网」页先确认已是最新版本。保留这个进程，切换更新清单后用 UI Automation 点击「检查并下载更新」。
- 旧版从点击到显示「新版已就绪」约 14.5 秒，缓存中有 6 个新增内容对象。确认安装后进程从 14428 切换为 5824，带 `--updated` 完成握手。复查全部 602 个文件的相对路径、大小、摘要及新版本 `e19020be2552`，第二次点击显示已是最新版本。增量方式会重写本地清单的 JSON 排版，核验以版本、序号及逐项数据为准。
- 用这个实际升级的副本连接 61 生产插件，三档均成功呈现 1280×800 办公首屏并正常退出。测试结束移除这份副本、测试缓存与临时身份，不影响用户已有的客户端。

### 发布回读

- 局域网与公网都使用既有渠道和签名。局域网备份在 `AASC/Tools/StreamerBackups/fusion-x11-20261229-e19020be2552`，WPF 更新清单位于同级工具目录下的 `NativeWpf/updates/windows-update.json`。公网提供 [WPF 完整包](https://c.aasc.us/mnt/virtual-desktop/virtual-desktop-client-wpf-win-x64.zip) 和 [签名清单](https://c.aasc.us/mnt/virtual-desktop/windows-update.json)。
- 局域网 10 项 HTTP 完整回读通过。公网 HTTP 与 HTTPS 各核验 21 个地址，较大文件检查首尾各 2048 字节及总长度。通过源站本机的 HTTPS 虚拟主机完整读取这 21 项内容，共 526,834,945 B，逐份比对本地 SHA-256。Android 更新清单未改动。
- 从 arch0 回读三个入口的 `windows-update.json`，与发布文件逐字节相同，内置公钥验签通过。按签名清单中每个文件的摘要和长度去重，602 个文件对应 601 个对象，共 222,632,754 B。分别完整下载局域网 HTTP 和公网 HTTPS 对象，逐个核对大小和 SHA-256，一致。
- arch0 另从公网 HTTPS 下载 WPF 完整包（92,053,369 B）。整包摘要和 ZIP 完整性通过。解包核对 `native-manifest.json`，版本 `e19020be2552`、序号 `1798539167190` 和 602 个文件与签名清单一致，每个文件都通过大小和摘要检查。

<a id="mobile-office"></a>
## 2026-12-29 · Android 公网办公、WPF 画布与双端发布

[使用说明](usage.md#public-office) · [手机设计](design/mobile-office.md) · [宿主流量和网络实验](../../virtual-desktop-streamer/docs/self-test.md#office-compression)

### 可复测命令

在客户端子工程设置原协议程序集目录、Android SDK、NDK 28、JDK 17、.NET Android 工作负载和 WPF 交叉编译环境，参考下方公网办公的构建说明。

```sh
export EnableWindowsTargeting=true
npm run build
DOTNET_ROLL_FORWARD=Major npm test
npm run test:native
npm run test:ui
npm run test:unified-entry
npm run test:input
npm run test:video-options
npm run test:public-join
npm run test:security
npm run test:clipboard
npm run test:media:health
npm run test:native-runtime
npm run test:update
npm run build:android:gradle:release
npm run build:android -- -p:VdTestProfile=true -p:VendorAssembliesDir="$VD_ANDROID_VENDOR" -p:AndroidSdkDirectory="$ANDROID_HOME" -p:JavaSdkDirectory="$JAVA_HOME" -p:RunAnalyzers=false
```

Release 构建通过。WPF 0 警告、0 错误，兼容的 net6.0 项目有生命周期警告。统一入口扫描 289 个文件，原生视频 105 项、输入 49 项、画质 252 项、扫码 54 项和打包运行时 7 项通过。原生插件与浏览器四种窗口、输入桥、原协议手柄、授权与剪贴板通过。初次并行校验大文件时，临时副屏 120 ms 并发测试在第 36 行失败。未改超时或断言，两次单独运行 test:ui 均通过。

### 真机

- SM_N9500，Android 9，arm64。核对 v6、在用 v7 与 v8 的签名证书，正式 v8 通过 APK v3 签名检查。执行 `adb -s "$SERIAL" install -r "$APK"`，回读已安装 base.apk，SHA-256 等于签名更新清单。正式版通过公网入口完成以下操作。测试手机和 61 同网，没有使用手机蜂窝数据。
- 确认手机未绑定，在隔离目录签发一次性控制端绑定码，正式版自行生成设备证书。在就绪的测试电脑上点「办公连接」。登录 Windows 的隔离宿主前台只显示测试表格。确认首帧为 1280×800、默认均衡办公，工作台显示 UDP 直达 · IPv6 · QUIC。点击和按键各一次，Windows 窗口事件及画面计数均为 1。AudioFlinger 对应客户端进程有 48 kHz 双声道活动音轨且计数增长。没有人工听感评分。
- 三档分别滚动 24 行。切换后手动核对已选按钮和新画面，回到均衡，窗口连续 24 次大面积变化后恢复表格。静止时增量画面为 0 kbps。断开后回到公网列表并成功重连。管理员撤销测试授权，手机自动返回，Windows 对应的传输进程退出。点击未刷新的卡片被目录拒绝，刷新后卡片消失。核对临时身份后解绑并移除测试目录。
- 独立 validation 包只操作本次测试身份。安装后在授权、空闲、解锁且桌面位于前台的手机执行 `VD_IDLE_PHONE="$SERIAL" npm run test:android:office -- "$SERIAL"`，真实双端协商三轮、98,305 字节记录及一次取消通过。同样运行 test:android:form 和 test:android:devices，聚合表单、卡片、旋转、旧插件、重连与权限通过。结束后移除验收包，正式 v8 保留。
- 在 61 运行下方两组 WindowFusionSmoke，加载实际发行包的 WPF 组件。卡片入口 11 项和桌面交互 29 项通过。三档准确命中测试窗口的移动、点击和滚轮，接收 Opus 音频。生产与隔离结果分别见[宿主自测](../../virtual-desktop-streamer/docs/self-test.md#office-compression)。

### 更新与回退

- `npm run package:native` 及 `npm run package:update -- windows`、`npm run package:update -- android` 按[更新说明](usage.md)带入发行路径。先放按哈希命名的包和对象，再原子切换签名清单。两源执行 `npm run test:update -- -- "$OLD_WPF" "$WPF_URL"`、`npm run test:update -- -- "$ANDROID_URL"`。局域网和公网分别从 b39c2b4f559b 升到 671741c330e1，下载 7 个对象，共 23,919,884 字节。两源 Android v8 均完整下载校验通过。
- 61 上启动上一版 WPF 独立副本，切换前确认已是最新。切换后从原窗口点「检查并下载更新」，约 16.6 秒后就绪。核对缓存 7 个对象、客户端与更新器，确认安装。观察到新进程携带 `--updated`，再次检查已是最新。逐一匹配 602 个运行文件，正常关闭，清理本次测试缓存。手机正式版在发布后重新检查也显示已是最新。手机本次覆盖安装使用 adb，未通过系统更新确认框安装。
- WPF 完整包 92,052,512 字节，序号 1798529590104。Android v8（0.8）33,934,775 字节。局域网同版备份位于 withplugin 下的 `AASC/Tools/StreamerBackups/office-mobile-20261229-671741c330e1`，旧 APK 与更新对象保留。公网域名及 IP 共 64 项 HTTP 检查，局域网 14 项，源站完整回读 631 个文件。

<a id="public-office"></a>
## 2026-12-29 · WPF 公网办公直连和升级

[用法](usage.md#public-office) · [设计](design/public-office.md) · [宿主与网络实验](../../virtual-desktop-streamer/docs/self-test.md#public-office)

### 构建和兼容

在客户端子工程使用以下命令。交叉构建需本地已核对的协议依赖、LSFG 资源和 Go 1.26 工具链。旧的 net6.0 测试在仅装 .NET 10 的环境设置 `DOTNET_ROLL_FORWARD=Major`。

```sh
export EnableWindowsTargeting=true
npm run build
DOTNET_ROLL_FORWARD=Major npm test
npm run test:native
npm run test:ui
npm run test:unified-entry
npm run test:public-join
npm run test:input
npm run test:video-options
npm run test:clipboard
npm run test:security
npm run test:media:health
npm run test:media:loss
npm run test:media:route
npm run test:native-runtime
npm run test:update
```

WPF Release 0 警告、0 错误。原生视频 105 项、插件会话与浏览器四种窗口、统一入口 286 个文件、扫码 54 项、输入 49 项、画质 252 项、发布运行时 7 项通过。媒体测试需要 coturn，首次 WebRTC 切换遇到超时，单独复测直达、UDP 与 TCP 中转、恢复直达、旧流回收和丢包恢复均通过。隔离 Wine 与 Xvnc 的 DesktopWindowSmoke 含指针 101 项，`npm run test:input:messages -- <input.json> <layout.json>` 验证 82 条记录。

### Windows 公网入口

只在没有用户操作的交互桌面运行。使用独立目录、短期设备身份、允许办公的隔离网关和有效证书。目录包含测试专用的 office-client.json、gui.pfx 和关联的身份文件，严禁用真实用户证书做测试数据。构建 `npm run publish:test:window-fusion` 后，在 Windows 运行下列命令。测试加载最终发行包的 WPF 库和 OfficeTransport。

```powershell
$env:VD_ISOLATED_FUSION_TEST='1'
$env:VD_ISOLATED_POINTER_TEST='0'
.\WindowFusionSmoke.exe --public-office-ui $TestIdentityDirectory
$env:VD_ISOLATED_POINTER_TEST='1'
.\WindowFusionSmoke.exe --public-office $TestIdentityDirectory
```

61 上实际点击公网设备卡片「办公连接」，不填 Streamer 账号，自动启动 1280×800 工作台，验证声音、偏好及断开回到公网页，11 项通过。第二组 29 项通过。该组使用同机 IPv6 直达，实际发送鼠标移动、点击和滚轮，目标命中测试表格才发送输入。首屏计时从开始本档播放到首次解码，静止 1.4 秒仅统计增量图像，另计声音和控制。

|画质|首屏 ms|静止 B|滚动 B|补清 B|解码 PCM B|
|---|---:|---:|---:|---:|---:|
|均衡办公|291|0|2544400|5290|1459200|
|极致省流|201|0|1913698|127408|1470720|
|无损高清|202|0|2568842|0|1447680|

### 发布包与旧版按钮

1. 运行 `npm run package:native`，签名前独立检查 WPF 和 VDUpdater 两个应用的运行时声明。在 61 解压最终 ZIP，逐一验证 602 个文件，以实际 `Client.Wpf.exe --native-test` 回环连接生产插件。三档均收到 1280×800 首屏，进程正常退出。此项在首屏后即结束，音频另行测试。
2. 从旧版备份分别执行 `npm run test:update -- -- "<只读旧版目录>" "<局域网或公网更新根 URL>"`。两个源从 c98224773ee8 升级到 b39c2b4f559b 均下载 8 个文件、23,935,263 字节，再次检查无更新。另测取消、损坏文件、非法路径、篡改签名、跨源续传、ZIP 回退、应用回滚和保留用户文件。
3. arch0 私有 Xvnc 与 Wine 中禁用自动下载，将测试副本指向公网。最初一次增量请求遇到错误，客户端回退完整包，下载中测试桌面中断。重开旧版后经「公网 → 检查并下载更新 → 立即安装」从公网完成增量更新。验证 VDUpdater 拉起带 `--updated` 的新程序、602 个文件逐项匹配、按钮显示「已是最新版本」。真实 Windows 上单测发行 ZIP 启动，未覆盖用户的 WPF 安装。
4. 早期版本 d2f866e6e0ff 依赖清单不完整，实测无法启动并触发更新器回滚。撤回两个源的旧错误包、恢复正常清单后，以独立构建目录重打。再次签名该问题包应在生成更新对象之前被拒绝。新版签名清单序号 1798524133754，SHA-256 `ff99dad59df9610e3cd401ef8f25951145e9c54513745372d2e7d275ab7c65c6`。

<a id="office"></a>
## 2026-12-29 · WPF 办公传输与旧版升级

在客户端目录运行 `npm run build`、`npm test`、`npm run test:native`、`npm run test:ui`、`npm run test:video-options`、`npm run test:input`、`npm run test:unified-entry`、`npm run test:media:route`、`npm run test:video:startup`、`npm run test:media:health` 和 `npm run test:update`。arch0 上 WPF Release 0 警告、0 错误。Client.Core 兼容项目保留 net6.0 生命周期警告。原生视频 105 项，视频设置 252 项，输入几何 49 项，统一入口扫描 282 个文件，以上测试通过。视频路由测了 WebRTC 直达、UDP/TCP 中转、恢复直达和旧流回收。浏览器启动测试包含故意超时后恢复播放。

按下方独立桌面步骤运行 DesktopWindowSmoke。arch0 私有 Xvnc 与 Wine 中，基础控件 72 项通过，打开指针验证后总计 99 项通过。将本轮输出的 `input.json` 和 `layout.json` 传给 `npm run test:input:messages --`，82 条记录通过坐标、双击、左右中键、侧键、滚轮、组合和拖出释放检查。此处仅核对 WPF 系统窗口消息。

### Windows 交互桌面

用独立预检宿主的插件端口 39960 和仅本次运行可读的凭据文件执行。命令使用专用测试桌面，测试面板会切到前台并操作系统指针。不要在有人办公的桌面执行。

```powershell
$env:VD_PROBE_TRANSPORT = "office"
$env:VD_PROBE_SECONDS = "10"
Remove-Item Env:VD_PROBE_OFFICE -ErrorAction SilentlyContinue
.\Client.Wpf.exe --native-test 127.0.0.1 39960 $credentialPath $reportPath
```

在上一个进程结束后分别指定 `VD_PROBE_OFFICE=economy`、`lossless` 并更换报告路径。设 `VD_PROBE_TRANSPORT=fmp4` 验证原有媒体传输。1280×800 实机同屏回环得到下表，桌面会反复拍到播放器。呈现用时从客户端接收开始计，不包含采集和网络往返。

| 档位 | 完整呈现 | 图像字节 | 音频字节 | 呈现 p50 / p95 |
|---|---:|---:|---:|---:|
| 极致省流 | 75 | 6,324,160 | 1,900,800 | 39 / 50 ms |
| 均衡办公，未指定档位 | 140 | 19,763,545 | 1,787,520 | 32 / 46 ms |
| 无损高清 | 156 | 32,621,939 | 1,898,880 | 29 / 36 ms |

三次会话均完整重建一次，未触发补同步。无损档 JPEG 块为 0。fMP4 另在 1152×720 呈现 230 帧，接收音频 1,916,160 字节。

在客户端仓库执行 `npm run publish:test:window-fusion`，将产物放入独立测试目录。在预检宿主所在 Windows 交互桌面运行下列测试。它在同一连接轮换三档，校验延迟确认、错误确认、显式请求整图恢复及真实鼠标输入。

```powershell
$env:VD_ISOLATED_FUSION_TEST = "1"
$env:VD_ISOLATED_POINTER_TEST = "1"
.\WindowFusionSmoke.exe --office $credentialPath
```

实机通过 25 项。使用表格覆盖播放器避免画面递归，等待稳定后计量 1.4 秒，滚动 16 行，每行 145 毫秒，再等待 1.55 秒。以下只计办公图像负载，不含音频、控制和网络开销。

| 档位 | 静止 B | 滚动 B | 补清 B | 滚动与补清合计 B |
|---|---:|---:|---:|---:|
| 极致省流 | 0 | 1,913,722 | 127,408 | 2,041,130 |
| 均衡办公 | 0 | 2,643,343 | 5,290 | 2,648,633 |
| 无损高清 | 0 | 2,568,842 | 0 | 2,568,842 |

### 发布后复测

`npm run package:native` 核对 33 个协议程序集及 69 个 DXBC 资源，`npm run package:update -- windows` 使用私有签名材料生成更新。先上传对象、归档并校验，再切换下载索引和签名清单。安装目录仅包含清单的 600 个文件和本地版本索引。分发根目录保留原 Android 包与更新清单。

```sh
npm run test:update -- -- "$previous" http://192.168.1.39/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/NativeWpf/updates/
npm run test:update -- -- "$previous" http://120.79.245.103/mnt/virtual-desktop/
```

`previous` 指向上一版只读副本。两次测试从 `bd030b8f9f75` 升至 `c98224773ee8`，各下载 6 个变化对象共 14,314,764 字节，逐文件复核后再次检查均无新版。公网完整版本 ZIP 88,172,631 字节，SHA-256 为 `e4308f2ca48ddafcd60a6d2545ad31ad72c3ed0e700960361336b98469fb5a11`。另在隔离 Wine 桌面从已发布旧 ZIP 实际点击「检查并下载更新」，确认更新并重启，重新读取版本序号 `1798511922659`，600 个文件全部匹配。再次点击检查显示「已是最新版本」。

<a id="window-fusion"></a>
## 2026-12-28 · Windows 任务栏融合模式

### arch0 构建与回归

在本项目配置已有的原协议程序集、LSFG 资源和 .NET 10 SDK 后运行以下命令。测试用的 Windows 桌面独立于正在使用的会话。

```sh
npm run build
npm test
npm run test:unified-entry
npm run publish:test:desktop-window
npm run test:public-join -- --window
npm run publish:test:window-fusion
npm run package:native
```

- WPF win-x64 交叉编译 0 警告、0 错误。Client.Core 有既有的 NETSDK1138 提示。输入桥、原协议、设置、震动、渲染时钟及统一入口检查通过，入口检查覆盖 278 个文件。
- 在仅开回环接口的临时网络命名空间、私有 Xvnc 和独立 Wine 用户中运行 DesktopWindowSmoke。设置 `VD_ISOLATED_DESKTOP_TEST=1`、`VD_ISOLATED_POINTER_TEST=1`，测试字体为 WenQuanYi Micro Hei。临时 HTTPS Relay、扫码窗口、指针和融合控件通过 98 项，指针测试记录 82 条消息。融合界面测试复用录制 WebSocket 并设置首帧计数，只判定控件、路由、输入保护和提示行为。
- 从解压后的 WindowFusionSmoke 分别用两个 Wine 用户、两个独立桌面执行 `--serve` 和 `--loopback <临时回环端口>`。仅在兼容层诊断时设 `VD_FUSION_COMPAT_LAYER=1`。启用 `VD_FUSION_TASKBAR_TEST=1` 后，在私有 LXQt 面板用 XTest 点击 Editor，确认最小化的播放器还原，另一桌面的目标真实成为前台并最大化。覆盖固定窗口、标题更新、隐藏重显、真实模态框、窗口关闭、超时、撤销授权和断开清理。客户端 59 项、窗口测试端 9 项均通过。
- 两个测试窗口的清单首次 568 字节，内容不变时 375 字节，均未携带应用图标。三次后续程序化切换用时 251、87、121 毫秒。计时包含本地界面调度、回环 WebSocket 和窗口操作，不代表视频延迟。未测试物理 Windows 宿主到 WPF 的音画或输入性能。
- Wine 缺少本次跨进程 WM_GETICON 和 Shell 属性存储。验证了默认图标回退、同进程图标读取及经清单的像素比对。未开启隔离开关退出码 2，严格 `--shell-check` 在兼容层退出码 1，不能将这两项记作 Windows 通过。
- 客户端测试版 `e9fd7d526e03` 校验 600 个清单文件，连同 native-manifest.json 共 601 项，解压后逐项复核。包含 33 个协议程序集与 69 个着色器，未执行 GPU 性能测试。在隔离桌面直接启动解压出的 Client.Wpf.exe，确认设备首页可见，正常关闭退出码 0。客户端 DLL 与两个测试程序的 DLL 一致。此版本未发布到更新服务。

### Windows 现场复核

在独立的 Windows 交互桌面将自包含检查包完整解压，打开 PowerShell 运行

```powershell
$env:VD_ISOLATED_FUSION_TEST='1'; .\WindowFusionSmoke.exe --shell-check
```

确认输出“Windows Shell 专项检查通过”和退出码 0。去掉 `--shell-check` 运行完整的本机窗口测试。需要人工点击时设置 `VD_FUSION_TASKBAR_TEST=1`，出现提示后 12 秒内点击带 [远程] 前缀的 Editor。不要在真实 Windows 上设置兼容层开关。

再按[使用说明](usage.md)连接另一台 Windows 测试宿主，分别走插件和原协议辅助插件。检查 Explorer 分组、图标与 Alt+Tab，核对已打开的远程应用切换后在同一视频中最大化，固定窗口及确认框可操作，鼠标键盘作用于正确的窗口，音画持续，断开后入口消失，重连后默认关闭。本版在旧宿主、只读会话和缺少辅助插件时应显示禁用开关及原因。宿主端测试详见[插件验证](../../virtual-desktop-streamer/docs/self-test.md#window-fusion)。

<a id="wpf-join-20261228"></a>
## 2026-12-28 · WPF 公网扫码握手中断

在 arch0 上使用 .NET SDK 10.0.111。通过 .NET HTTPS 请求访问默认公网 Relay 的扫码页，限定 TLS 1.2 时复现 `HttpRequestException(SecureConnectionError)` 包裹 `IOException`，内容为 `Received an unexpected EOF or 0 bytes from the transport stream.`。TLS 1.3 返回 200。使用 IPv4 并核对预置 SHA-256 指纹后，TLS 1.2 访问健康检查和扫码页均返回 200。

| arch0 命令 | 本轮结果 |
|---|---|
| `npm run build` | Client.Wpf win-x64 0 警告、0 错误。Client.Core 保留 net6.0 的 NETSDK1138 警告 |
| `npm run test:public-join` | 54 项通过。44 项策略检查，另 10 项在私有目录和真实 Node Relay 上核验固定指纹、HTTPS 创建、待审批、mTLS 批准、只领取一次、设备证书绑定和查询同账号宿主 |
| `npm run test:public-join -- --live` | 默认域名 683 ms，41×41 模块，轮询剩余 178、176 秒 |
| `npm run test:public-join -- --tls12` | 仅子进程限定 TLS 1.2，自动切到固定指纹 IPv4，743 ms，41×41 模块，轮询剩余 178、176 秒 |
| `npm test`、`npm run test:unified-entry`、`npm run test:protocol`、`npm run test:update` | 均通过。扫描 269 份入口相关文件，包含原协议依赖、设置读写、负例和更新回滚 |
| `npm run publish:test:desktop-window`、`npm run test:public-join -- --window` | 在隔离 Wine、Xvnc、仅回环网络中运行，56 项通过。确认 WPF 控件显示二维码与四位确认码、轮询、立即取消重试、离页释放、错误证书提示，另记录 82 个窗口输入事件 |
| `npm run test:lsfg-resources -- "$AASC_LSFG_RESOURCES"`、`npm run package:native` | 69 个 DXBC 资源校验通过，使用 33 个本机原协议程序集生成 600 项清单，内含 Windows x64 .NET 10 和更新器 |

首次错误选择了不含全部程序集的 Android 目录。改用本机完整的协议依赖目录，逐项核对 33 个文件的摘要后重新构建。准备方法见[使用说明](usage.md)。本地测试需要 Node Relay 工程依赖和 OpenSSL。两项显式公网测试各创建一张三分钟内失效的短期二维码，只轮询，不审批或绑定实际账号。耗时为单次观察值。

图形验证使用独立空白的 Wine 前缀和局域网隔离的 Xvnc。首轮禁用 mscoree 时无法加载 System.Runtime.dll。保留 mscoree 并先完成前缀初始化后，确认码的 Windows 字体在 Wine 中缺失。将 `VD_WINDOWS_TEST_FONT=WenQuanYi Micro Hei` 的测试窗口字体也用于该控件，生产 XAML 保持不变。启动测试时设置 `VD_ISOLATED_DESKTOP_TEST=1` 和 `VD_ISOLATED_POINTER_TEST=1`，使用单独的 WINEPREFIX，窗口程序拒绝使用已有客户端资料的用户目录。未连接 Windows 测试机。

交付 `VDClient-WPF-win-x64-20261228-join-fix.zip`，版本 `bd030b8f9f75`，88143906 字节，SHA-256 为 `aa4bc3461e7334312722c58483b41da59a4ca315c21671550969e0f7d5a87264`。按清单拣选和回读所有文件，包内 Client.Wpf.dll 的 SHA-256 为 `dedc5758abb478c69aa55bf0e96e8edfd313fa81ba582363e80a8af79c83f2dd`。另在独立目录解压交付 ZIP，仅追加 DesktopWindowSmoke 的 exe、dll、deps.json 与 runtimeconfig.json，复用包内运行时和 WPF，再次完成全部 56 项窗口检查。未向下载目录或更新渠道发布。

<a id="unified-20261228"></a>
## 2026-12-28 · 统一原协议实机回归

### 范围与前置检查

- 先完成[未修改手机直连和 Windows 实机](../../virtual-desktop-streamer-rebuild/docs/self-test.md)后再清理。现有 Android 原包阶段没有安装新 APK。旧 WPF 在 Linux 加密连接上的首次读写异常，通过让 DirectRemoteSession 在会话结束后才释放 AES 实例修复。
- `npm run build` 交叉编译 Client.Core 和 Client.Wpf 成功。运行 `npm test`、`npm run test:unified-entry`、`test:protocol`、`test:discovery:local`、`test:input`、`test:key-mapping`、`test:video-options`、`test:native`、`test:enhancement`、`test:update`、`test:video:startup`、`test:media:health`、`test:ui` 均通过。其中输入几何 49 项、画质 252 项、原生视频 99 项、网页 4 种视口。
- `npm run publish:test:desktop-window` 后在独立 Xvnc 和 Wine 用户下运行自包含 WPF 检查，45 项通过，记录 83 个实际窗口输入事件。另有真实 Windows 客户端的跨机测试。插件、原协议和仅转发入口保留，旧协议协商夹具在 [ServerTests](../../virtual-desktop-server/docs/self-test.md#platform-reuse-20261228) 验证。Relay 工程检索没有找到目标通道，无需改动。
- 手机使用 `adb -s 192.168.1.6:5555`。覆盖安装前核对包名、签名和版本，安装后对比 `pm path` 所指 APK 与构建文件的 SHA-256。检查设备、转发和手动连接页面。手机从“开始原生视频”进入，按返回后重新连接。在 arch0 检查四条 TCP ESTAB 连接归属、真实键鼠事件和虚拟手柄按键 305 的按下与释放。截图使用 `adb exec-out screencap -p`。
- 探针 `npm run test:android:direct-live -- 192.168.1.6:5555 192.168.1.39 330 --require-sound` 对比前后端进程、前台 Activity、四条 TCP 源端口和 SurfaceFlinger 的呈现时间戳。会话开始后经 PipeWire monitor 播放低音量测试音。非静音计数和音轨播放头证明播放器消费了 PCM。端点是 auto_null.monitor，没有单独录制扬声器声压或测量光子到光子延迟。

### 客户端补充回归

- 再次运行 `npm run build`，Client.Wpf 交叉编译 0 警告、0 错误，Client.Core 的 net6.0 构建保留 NETSDK1138 提示。WPF DLL SHA-256 为 `9041A4589491C4BF98A8CDFDE426DC6686480439F42B5F8806367F5805E49540`，与 Windows 正式端口和备用端口两份复测报告相符。
- `npm run build:android:gradle` 和 `npm run build:android:gradle:release` 均通过，Debug 报 6 个 Android 平台或旧 API 警告，0 错误。两个 APK 均核验过 ARM64 Mono 与非并发 SGen。另用交付版本执行 `npm run build:android:gradle:coreclr`，独立目录下的对照构建通过，有运行时实验性提示 XA1040。手机保留正式的 Mono Release。
- 运行 `test:timestamps:browser`、`test:mobile`、`test:display`、`test:shortcuts`、`test:annotations`、`test:clipboard`、`test:security`、`test:assistance`、`test:files`、`test:devices:web`、`test:mapping:web`、`test:media:route` 和 `test:media:loss`，13 项均通过。浏览器时间戳覆盖 100 帧，设备卡片覆盖端口和认证的两种预期超时。
- 媒体路径覆盖直达、UDP 和 TCP 中转、直达恢复以及重连重置。隔离 WebRTC 丢包试验中观测到 5.4% 丢包，目标由 1500000 bps 调低，最低 843750 bps，移除干扰后 92185 ms 恢复初始预算。测试源是固定的合成关键帧，只验证自适应目标控制及恢复，真实桌面性能见下文。

### 原协议隧道与插件保留检查

在 Relay 子工程运行 `npm test`，34 项通过，另运行 `test:udp:original-worker`、`test:udp:original-plugin`、`test:udp:original-gateway` 和 `test:udp:original-switch`。使用 Linux 网络命名空间、临时 Node Relay、本机 BrowserMedia 和 coturn 4.19.2。原协议五通道、签发与续验、降级回收、双 NAT 下 TURN/UDP 和 UDP 直达切换均通过。插件传输文本、图片和 128 KiB 文件，关闭插件后主隧道仍连通。

转发检查第一次误用相对 BrowserMedia 路径，反向代理未上线。改用与项目用法一致的可执行文件绝对路径，在独立网络中运行 OriginalPluginInterop 的 `--port-forward-test`，四路 TCP 共 256 KiB 和五组 UDP 数据报逐字节一致。无权限的仅转发请求被拒绝，媒体占用时的授权转发、插件与转发共存、双向剪贴板文件和 32 MiB 限制全部通过。此处测试同一台机器内的隔离网络，未把结果推广到实际跨公网设备。

### 调试记录

1. 初版 0.7 在重新连接时遇到 Mono 主线程 `RUNNING with DONE_BLOCKING` 原生中止。将 MediaCodec 回调改到会话专用线程，降低马达状态的无效 UI 投递，拆分音视频锁。Debug 曾连续两轮约 5 分钟运行，但常规 Release 在约 185 秒复现。不能凭短连判断运行时稳定。
2. 单独开启 SDK 部分裁剪和 JNI 编组，先后发现运行时缺少 mscorlib 及 DataContractSerializer 构造方法。保留托管系统契约后首轮 300.21 秒正常，重连后约 284 秒仍有同一 Mono 中止。这组参数未合入默认构建。对照期间另一次误入画中画，已核对 pinned 活动和原 TCP 会话并恢复全屏，单独标记前台探针中止。
3. 客户端调整为 6 Mbps 时，FFmpeg 实际应用 6000k。恢复手机原设置 100 Mbps、60 fps 后，受宿主上限约束为 16000k。切换 30 和 60 fps 时实测 30 fps 档约 29–30 fps，四路连接无变化。
4. 早期探针用 `pidof` 判断进程，出现过一次判定失败。独立检查发现应用 PID、来源端口与画面均连续。改为仅从 ActivityManager 的一份快照读取本包的前台活动身份和进程，失败的旧采样不计通过。
5. CoreCLR 独立对照，100 ms 起播。手机 PID 5014，前后两次主动断开前，宿主分别发送 16095、26076 帧。首次 310.75 秒采样收到 15049 帧，重连后的有效 245.53 秒采样收到 13392 帧。两次均实测非静音 PCM 和播放头推进，跳写均为 0。两段采样分别记录 2 和 18 次欠载，第二段队列只有 60 ms。该包用于比较启动余量，不能用它证明新缓冲已通过。

6. 未启用并发 SGen 的常规 Mono 对照包，100 ms 起播，同一手机进程 10711。编译期间首轮采样 288.55 秒、9734 帧，欠载 0，跳写 1920 字节，重连后采样 325.50 秒、14365 帧，欠载 9，跳写 0 字节。第二轮切换时 `ss -tin` 最大未发送时长为 11 和 15 ms。两个长连窗口均含 30 与 60 fps 档，不能据此推断 60 fps 持续性能。未观察到原生中止，因果关系尚未确定。

### WPF 清理后跨机

Windows 使用本轮独立输出中的 `Client.Wpf.exe --direct-test 192.168.1.39 <本机账号> <结果路径>`。设置 VD_PROBE_SECONDS=30。核对客户端 DLL 与 arch0 交叉编译产物的 SHA-256，再核对两侧四路连接的 PID 和端口。Linux 目标为 HDMI1、1920×1080、硬件 H.264。前两次分别显示 1743 和 1360 帧，播放器自报丢弃 12 和 86，帧延迟 p50 为 8 和 9 ms，p95 均为 23 ms。音频分别接收 5859840 和 6092160 字节，均在播放。两次队列溢出为 0。第二次有单次 637 ms 长延迟，保留该异常样本。

追加连续两次复验。Windows 客户端和主机均未参与本地并发编译。最新 Linux 宿主 PID 649956，VAAPI 16 Mbps 上限。第二次复验 Windows 处理器一度达到 77% 占用。帧延迟指客户端报告的接收至呈现时间，未计物理显示时延。采集中另有四秒测试音，经宿主验证各 401 个非静音块。

| 复验 | 接收帧包 | 实际显示 | 报告丢帧 | 队列溢出 | 中位 / p95 / 峰值（ms） | 已播放音轨收到字节 |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 1704 | 1259 | 102 | 0 | 10 / 24 / 503 | 6048000 |
| 2 | 1666 | 1324 | 12 | 0 | 9 / 24 / 212 | 5846400 |

帧包、显示、丢弃为播放器不同统计项，不能直接相减换算。两次 `ss -tnp` 均确认到 192.168.1.61 的四条 ESTAB，客户端退出码均为 0。

另在 192.168.1.61 使用清理后的 WPF DLL，摘要前缀 9041A4589491。隔离脚本使用 `-PreflightOnly -CheckCompute -Seconds 16`，轮次 04b6c5daaad04a56b5ce60d940c3edd2。备用端口进程 4116 的三插件前后均在运行。插件常规和计算编码各显示 351 和 427 帧，均报告零丢帧与播放音频。原生产 PID 9876 仍持有 38850。本项补测仅使用备用端口，正式端口双路径见 M3 报告。

### SM_N9500 最终包与主动重连

在 arch0 上用 `npm run build:android:gradle:release` 构建签名 APK，使用 .NET 10 Android 自带 Mono，未裁剪，关闭生成的 JNI 编组与并发 SGen。检查包内 ARM64 运行库与 `major=marksweep`。与原包的签名证书摘要一致。执行 `adb -s 192.168.1.6:5555 install -r` 成功，未卸载、未清空设备设置。构建和两轮结束后的已安装 APK 的 SHA-256 均为 `e5d1df613a4f7aca49a9ec5c986ceadaa17046cc9956573a9c410073ae75c42d`。包名 com.aasc.virtualdesktopclient，0.7，versionCode 7。

实机查看设备、转发和手动输入页面，确认旧入口消失且保留仅转发、原生视频和 UDP 聚合。连续两次使用“开始原生视频”连接 192.168.1.39。两轮之间按返回键，宿主四条 TCP 均释放，输入复位，恢复 UDP 38850 发现。重新连接后四个客户端端口均变化。核对手机进程 15080 和 LinuxUnifiedHost 进程 649956，未复用先前测试的连接。没有该手机进程的崩溃记录。

每轮开始后执行 `npm run test:android:direct-live -- 192.168.1.6:5555 192.168.1.39 330 --require-sound`，经 auto_null.monitor 输入 531 Hz 低音量测试信号。首轮两次执行 60→30→60 fps，切换后 30 档的 SurfaceFlinger 采样为 29.0 fps。第二轮始终 60 档。宿主为 HDMI1、1920×1080、VAAPI、上限 16 Mbps。下列音视频计数由 Android 本地定期记录的首尾差得到，各项统计窗口可能偏差一个记录周期。

| 观测项目 | 首连 | 重连 |
|---|---:|---:|
| 前台采样时长 / 样本数 | 330.53 秒 / 88 | 330.43 秒 / 87 |
| TCP 客户端源端口（控制、输入、视频、音频） | 41801、46664、38056、44952 | 45827、42604、46597、44951 |
| 收到的帧包数 / 平均速率 | 16732 / 50.54 fps | 17860 / 54.00 fps |
| 60 档呈现窗口个数 / 中位速率 | 12 / 45.26 fps | 32 / 46.05 fps |
| 末段截屏显示速率 / 估算帧延迟 | 56.9 fps / 19.3 ms | 57.0 fps / 19.7 ms |
| AudioFlinger 轨道 | 2329 | 2337 |
| PCM 成功写入 / 播放头增量 | 63360000 B / 15840000 帧 | 63360000 B / 15840000 帧 |
| 非静音块 / 欠载 / 跳写字节 | 801 / 0 / 0 | 801 / 0 / 0 |
| 音频首尾队列 / 最大回调间隔 | 120 → 120 ms / 80 ms | 120 → 120 ms / 100 ms |
| 整轮宿主发帧 / 最后输入帧号 | 17982 / 22173 | 19235 / 22301 |

截图用 `adb exec-out screencap -p` 采集，X11 动态时钟由 19:57:12.544 变为 20:03:20.233。两轮都通过 ADB 的触控、拖动、Q 键、手柄 A/B。XTEST 窗口记录键盘按下与释放各由 16 增至 17，指针各由 33 增至 35，移动由 424 增至 451。两次均从 AASC Virtual Gamepad 的 event6 实读 EV_KEY 305 按下与释放。

SurfaceFlinger 每 10 秒取约 126 个实际呈现时间戳，首轮在恢复 60 档后采样。应用内瞬时速率、帧包平均速率和屏幕实际呈现是三个独立指标。截图帧延迟为客户端估算值，编码项未提供。软件队列依据 AudioTrack 的播放头计算，未测物理扬声器或光学端到端延迟。先前候选包崩溃的根因没有确定，最终包的结果限定于本机上述窗口。

## 统一连接入口

[设计](design/unified-protocol.md) · [伪代码](spec/unified-protocol.md) · [使用](usage.md) · [历史服务端兼容检查](../../virtual-desktop-server/docs/self-test.md)

在客户端目录运行 `npm run test:unified-entry`、`npm run test:ui`、`npm run test:input`、`npm run test:key-mapping`、`npm run test:video-options` 和 `npm run test:video:startup`。仅转发、插件和原协议仍须可用。旧服务端屏幕切换、媒体和通道适配器现由 ServerTests 自测。实机使用相同签名的常规包按使用说明启动。

Windows 的 `npm run test:desktop-window` 使用独立空白用户并明确设置 `VD_ISOLATED_DESKTOP_TEST=1`。可用 `npm run publish:test:desktop-window` 生成自包含测试程序。使用实际 XAML 检查设备、公网与转发入口、插件只读、重新授权、撤权及断开返回。

### WPF 窗口、工作台与小窗

只在空白测试用户的专用图形桌面运行指针检查。它会实际移动鼠标、按键并切换窗口。需要与 WPF 构建相同的协议程序集。用 PowerShell 在客户端目录执行下列命令，或将发布的整个目录传到隔离环境后执行测试程序。仅做控件检查时去掉第二行。

```powershell
$env:VD_ISOLATED_DESKTOP_TEST = "1"
$env:VD_ISOLATED_POINTER_TEST = "1"
npm run test:desktop-window
```

测试在启动前检查本地状态，发送输入前核对前台和命中窗口。用终端输出的本次 `pointer-*` 绝对路径替换下方目录，核对窗口实际发出的输入消息。不要选用旧录制数据。

```powershell
$recording = "C:\test\pointer-本次编号"
npm run test:input:messages -- "$recording\input.json" "$recording\layout.json"
```

隔离指针测试仅核对真实窗口与序列化消息。真实音视频、实际输入注入与重连由目标设备另行验收。旧版测试报告及当时的复现命令保留在 789d2b3b 历史版本。

## 2026-12-27 · WPF 小窗输入与等比缩放

见[小窗验收任务](task/2026-12-27_WPF小窗输入与等比缩放.md)。本次修改仅涉及 WPF。Android 继续使用系统画中画。

- `npm run test:ui` 运行 `tests/PluginSessionSmoke/SmallWindowChecks.cs`，链接 WPF 使用的 `SmallWindowGeometry.cs`。覆盖 100%、125%、150%、200%、250% 显示缩放，横向、竖向、方形和超宽共 6 种画幅。检查负坐标、窗口内外、上沿把手、四边四角、下限、像素误差、非客户区和连续拖动的锚点。共 77,280 个尺寸建议。原生会话和 4 种网页窗口尺寸回归通过。
- `npm run test:input` 的 49 项坐标检查、`npm run test:key-mapping` 的按键、手柄、组合与释放，以及 `npm test` 均通过。
- `npm run package:native` 生成 win-x64 自包含包。将发布程序集加载到独立 Wine 前缀和隔离 Xvnc 桌面，使用临时回环 WebSocket 插件和模拟帧宽高。进入小窗后，原视频子窗口获得焦点。496 × 279 窗口中，中心的父子窗口均返回 HTCLIENT。移动区、左边、底边的顶层命中值分别为 2、10、15，子窗口在这些区域返回 HTTRANSPARENT。画面内开始的拖动经过边缘仍能完成松开。
- 向视频句柄发送键盘、鼠标、Unicode 和输入法字符消息。将手柄 A 键的按下和回中交给现有手柄路由器。模拟宿主收到 39 条预期输入，覆盖单击、双击、右键、拖动越界、双向滚轮、普通 Esc、中文字符和手柄。按 Ctrl+Esc 关闭输入、切到其他窗口、移动小窗、只读授权时未收到测试操作。检查释放次序、重新激活与继续输入。F11 还原后的重复消息未发给远端。另验普通窗口及全屏还原、窗口和面板状态、5 次连接结束与页签返回。
- 单独在隔离桌面使用系统鼠标事件拖动画面、移动把手和八个边角。检查实际窗口矩形、对侧锚点、双击画面保持小窗、双击把手还原及同一视频句柄。横屏与竖屏还分别投递八个方向的 WM_SIZING。等比切换分辨率时尺寸不变，画面从 16∶9 转为 9∶16 时窗口跟随。
- 复核 win-x64 包 `458fcc322bf5` 的 596 项文件清单、大小和 SHA-256，解压复读一致。压缩包为 87,840,288 字节。核对发布程序保留公网重试逻辑。
- 此处未使用真实 Windows D3D11 解码、中文输入法候选窗口、实体 XInput 手柄或多台不同 DPI 的物理显示器。实机复核时，在播放中跨屏拖动，检查画面点击点位、手柄释放、中文上屏和 F11 返回后的焦点。

## 2026-12-26 · 移动网络直达重试

详见[任务](task/2026-12-26_移动网络直达重试.md)和[双 NAT 测试](../../virtual-desktop-relay/docs/self-test.md#直达重试与中转)。从开发机对默认 `stun:c.aasc.us:443` 发出一次标准 Binding 请求，收到 IPv4 映射响应。此结果只说明测试出口可访问该 STUN 服务。

- 对编译后的客户端信令读取循环做了 16 项隔离补充检查。临时回环 WebSocket 注入宿主失败帧，分别设置未应答、协商中、ICE 已通、对端已连接及已交付状态。核对两轮直达、授权 TURN、目录允许或禁止 TCP、认证或通道错误、过期会话以及诊断脱敏。该检查只验证错误分类和下一轮选择，真实认证与传输另用网关和 NAT 实验验证。
- 使用共享客户端运行双 NAT 实验。首轮受阻后恢复、持续受限和中途取消分别配对 2 次、2 次和 1 次。开启中转后，直达受限时选中 TURN/UDP，终端 UDP 全部受限时选中 TURN/TCP。核对实际路径、五通道回声和路由计数。
- 12 月 27 日在 Linux 宿主子项目执行 `npm run test:isolated`、`npm run test:turn-fallback`。两次均通过仅转发 TCP 四路各 64 KiB 及半关闭、UDP 0 到 16,000 字节往返。直连验证了删除指纹断流，中转验证了实际收到 UDP 请求后重新配对、选中 TURN/TCP。
- 客户端 `npm test` 通过。`npm run test:ui` 首次在网页切换工具后的快捷键释放断言失败，原命令复跑通过。原生导航、目录与绑定、操作释放及四种网页窗口尺寸均通过，未改网页代码、测试断言或等待时间。Relay `npm test` 32 项通过。两端已连接时的[短暂中断恢复和永久断线清理](../../virtual-desktop-relay/docs/self-test.md#直达重试与中转)分别验证了保留原会话和结束会话，均未重拨。
- 12 月 27 日从 Android arm64 Release 的签名 APK 读取内置的 `Client.Android.dll`，逐字节对照本轮输出，确认 `MainActivity.LoadTunnelOptionsAsync` 在绑定身份的反向拨号分支设置 `RetryDirect`，并检查中转开关和轮次上限。包名 `com.aasc.virtualdesktopclient`、版本 `0.4 (4)`、原签名证书、v3 验签、16 KiB 对齐、四个 Activity 与剪贴板提供程序的启动注册均通过。两个仅供验证的文件提供程序均未打入正式包。APK 为 30,920,843 字节，SHA-256 为 `845440c6fd47cce13efd6279a7ee557976f2734284b5b0a86ddc6a95c838cf3d`。
- `npm run package:native` 验证 33 个协议依赖、69 个着色器资源和 WPF win-x64 自包含构建。核对公网拨号入口与共享重试策略，按 `native-manifest.json` 逐一对照 596 个文件的大小及摘要，ZIP 完整性通过。本次公网修复构建标识为 `cc2cd17fa89a`。
- 用户报告故障的是另一台使用 4G 的 Android 手机。Note8 系统报告无 SIM，默认路由为以太网。没有切换手机网络，故障手机的实际 UDP 路径、映射类型及新版连接结果仍待实测。

## 2026-12-26 · 原生导航、断开返回与横屏工作台

对应[任务和风险](task/2026-12-26_原生客户端导航与小窗.md)。两端沿用各自的原生控件，分别检查客户端行为和物理设备表现。

| 验证对象 | 操作与判据 |
|---|---|
| 共享导航 | `DOTNET_ROLL_FORWARD=Major npm run test:ui` 执行 `NavigationChecks`。检查设备、公网、转发三种来源，连接时手动切页，重连，远控与独立转发分别结束，公网筛选、同名设备与空列表。`DOTNET_ROLL_FORWARD=Major npm test` 检查输入释放与桥接。 |
| WPF 列表 | 只用隔离用户目录和演示数据。在 1280 宽窗与 840 窄窗切换，检查搜索、仅看就绪、按设备 ID 保持选择和窄窗重排。切页返回后查找词仍在。添加一条规则，刷新统计后检查规则行对象和按钮不变。 |
| WPF 工作台 | 宽大于高时，收起和展开工具分别核对视频高度等于工作区高度。窄高窗口恢复下方入口。小窗检查视频占满、无标题栏和工具、置顶。12 月 27 日起按上文验证输入、把手和等比缩放。 |
| Android | 在获准的空闲真机安装 `VdTestProfile=true` 独立包后，运行 `npm run test:android:devices -- <已授权设备>`。`ProbeCardsAsync` 核对三个页签的内容可见、未提交端口保持、设备筛选和断开返回。`ProbeSessionPaneAsync` 改当前 Activity 方向，断言横屏开关工具只改变宽度，竖屏恢复下方布局，全程为同一会话。 |
| 原生播放器与系统画中画 | `npm run test:android:form -- <已授权设备>` 校验手工设置错误可改、点击断开清除口令并结束播放器。在有授权视频源时另验旋转、输入映射、画中画进入/拒绝/恢复、系统关闭和后台回收。 |

以下保留 12 月 26 日的旧版验收结果。小窗命中和 Esc 行为已在 12 月 27 日更新。当日 `npm test`、`npm run test:ui`、WPF 自包含构建与布局检查通过。WPF 在隔离 Wine 前缀中用软件渲染，测试用户以文泉驿微米黑替代缺少的中文界面字体。首轮 Wine 图形环境启动失败后，先启动隔离桌面再从 Windows 命令行读取内层结果。测试图来自 WPF 实际客户区，目录和设备为本地样例，未采集真实远程画面。

- 1272 × 736 客户区中，展开与收起侧栏的视频高度均为 736。496 × 279 小窗中，画面、左侧、底边的 `WM_NCHITTEST` 返回值依次为 2、10、15，视频子窗口返回 -1。双击还原、竖向重排与关闭通过。75%、100%、150% 的视频区分别为 1002 × 736、912 × 736、732 × 736。全屏进入竖向小窗后 Esc 还原，普通窗口进入小窗后 F11 还原。合成按键探针补齐 WPF 预览事件类型后验证通过，公网页的 Alt+C、Alt+W、Alt+V 也未访问隐藏的本机表单。布局验证未覆盖 Windows 硬件解码和实际桌面鼠标拖动。
- 本机回环 WebSocket 插件按五次真实认证流程检查 WPF。主动断开回到设备，从公网重新进入后在小窗内收到对端断开，退出置顶并回到原选中项，握手中切到转发后不抢焦点，已经在公网页时对端关闭不跳走，认证被拒保留原因。未发起音视频或远控输入。公网目录使用演示记录，未连生产 Relay。
- 共享测试另跑 `--public-target` 和 `--navigation` 通过。高负载时曾有网页快捷键时序断言失败和 `SessionDisplayChecks` 的 120 ms 窗口超时。未改动原断言，重新运行 `npm run test:ui` 全部通过，包括四个网页视口。
- Android 列表、文件和设备自测脚本已适配按名找字段、按侧栏实际状态开关工具。离线检查包含横屏、竖屏和首页滚动范围，只有视频表面时必须中止滑动。
- 首次交付时 Note8 不空闲，未安装。用户随后确认空闲。核对亮屏、解锁、桌面、无音视频播放、无投影和通话后，安装下表的独立验证包。该包包含界面改动，早于本次 ICE 修复。执行 `npm run test:android:devices` 和 `npm run test:android:form`，三个页签、转发表单保留、设备卡筛选、横屏侧栏展开与收起时视频区等高、竖屏恢复、同一会话保持、主动断开返回、反向与中转互锁、校验和口令清理通过。设备卡测试用时 11,077 ms。
- 独立验收包在隔离目录与模拟宿主下分别完成直接和反向信令、错误指纹拒绝、UDP 发现、hello、四路 TCP 回声与半关闭。UDP 受限时第一次在 TCP 中转的信令等待阶段超时，保持超时配置复跑通过，见[中转记录](../../virtual-desktop-relay/docs/self-test.md#直达重试与中转)。测试后核对设备上的安装包摘要，移除 `com.aasc.virtualdesktopclient.validation`，确认正式版更新时间、系统旋转选项和原设备库未变，测试反向端口已收回。没有唤醒手机。实机音画、触点映射和系统画中画另验。

### 本次本地产物

| 产物 | 核验 |
|---|---|
| WPF x64 `72735006c061` | `npm run package:native` 核验 33 项协议依赖和 69 项图形资源。压缩后 87,836,558 字节，596 个清单文件逐项检查大小与 SHA-256，附加 `native-manifest.json`。ZIP 摘要 `de4a33c0a295a2f9a5d279617015a08384f53655132e2b0a068bcbac12ffc639`。 |
| Android arm64 `com.aasc.virtualdesktopclient` | 0.4 / 4，minSdk 28，targetSdk 36。独立中间目录执行 `dotnet publish -c Release`，关闭 AOT。`apksigner` v3、`aapt`、`zipalign -c -P 16 4`、ZIP 完整性与三个启动组件的运行时注册检查通过。签名证书与既有发行版一致。30,920,843 字节，APK 摘要 `d738138004de49bfb66691f94cf1659204b5a4392fa1536cb248f6b2db6dbbf1`。 |
| Android 独立验证包 | `npm run build:android -- -p:VdTestProfile=true` 通过。主入口为 `UnifiedActivity`，独立包名与签名验证通过，摘要 `f4fdfa72931940585ced65fa10e0840d8faa5e4e9892c6c67b10602808267f1e`。 |
| WPF 离线预览 | 9 张客户区原图。390 / 1024 / 1440 像素视口逐项检查切换、图像解码和无横向溢出，全程零网络请求。 |

保留项目已有的 Android 过时 API 警告与 .NET 6 支持期警告。未替换生产下载或更新清单。

## 2026-12-26 · Linux 仅端口转发

- 在仓库根目录执行 `npm --prefix subproject/virtual-desktop-server run test:isolated`。在没有默认路由和显示服务的私网中，验证 `ForwardOnlyRequest`、`ForwardOnlyConnection`、`OriginalTunnelClient` 和实际本地监听规则的 TCP/UDP 往返，删除静态指纹后检查断连。
- 执行 `npm --prefix subproject/virtual-desktop-server test`，覆盖目录授权、反向路由、宿主撤权和真实 TURN/UDP。环境要求与详细结果见[宿主自测](../../virtual-desktop-server/docs/self-test.md)。
- WPF win-x64 Release 和 Android Debug 已构建。Android 签名 APK 已通过 `apksigner verify`。Windows、Android 实机仍需分别验证离线页无公网刷新，指纹可复制，目录模式可切换，错误指纹明确失败，取消后重连不受旧回调干扰，断开后可重新占用本地端口。
- 在隔离的 Wine 11.17 环境中加载 WPF Release 窗口，直接渲染因字体布局失败。无显示的控件事件测试通过了切换 LAN 页、拒绝公网地址、未绑定目录提示、读取已有证书指纹、添加两种规则和取消连接。新证书生成报 `0x80090027`。加载临时客户端证书后，重连在 mTLS 阶段失败。相同客户端证书由独立 TLS 客户端连接同一进程，两种 TLS 版本均收到 `gateway.ready`。此结果不覆盖 Windows 的证书生成、图形界面或真实链路。

## 2026-12-23 · WPF 公网黑屏实机取证与诊断补丁

- Windows 本机读取 `%LOCALAPPDATA%\\AASC\\VDClient\\logs\\video.log`：TURN RTT 108–1167 ms、UDP RTT 31–520 ms，但两条路径均为视频 0 B、格式 0×0、整帧/切片/IDR/解码/呈现 0；这排除了“仅 D3D11 渲染失败”的结论，首要阶段是视频发送/回环/StartReceiving。
- `npm run build` 未能开始 WPF 编译：缺少 `artifacts/android-vendor/VirtualDesktop.Net.dll`；直接 `dotnet build` 又因本机仅安装 .NET 8 SDK，而 `Client.Wpf.csproj` 目标为 `net10.0-windows`，返回 `NETSDK1045`。
- `npm run test:video:startup` 运行到 Chromium “未出画”用例时因 Puppeteer 等待超时退出，未作为 Windows WPF 通过证据。
- 本轮补充了 Relay/ICE、DataChannel、TCP 回环、StartReceiving、FormatChanged/首包、Media Foundation、D3D11 Present 和失败阶段日志，并缓存少量先于 `FormatChanged` 到达的视频样本；真实 Windows x64 重编和公网重测待补齐 SDK、协议程序集及实际发布包后执行。

## 2026-12-23 · 原协议程序集补齐后的构建

- 用户补齐 `artifacts/android-vendor/VirtualDesktop.Net.dll` 与 `Xenko.VR.dll`，`prepare:protocol` 通过并生成 2 个受审计程序集。
- 完整 `npm run build` 仍在可选 `build:lsfg-native` 阶段因本机没有 `g++` 失败；绕过该可选 native 插件后，`Client.Core`（3 个 NETSDK1138 旧框架警告、0 错误）和 `Client.Wpf`（0 警告、0 错误）均通过。
- `dotnet publish ... -r win-x64 --self-contained true -o artifacts/native-windows-with-protocol` 成功，发布目录包含协议程序集和 WPF 可执行文件。
- 使用该发布包运行 `Client.Wpf.exe --direct-test` 返回 0；该入口未产生新的视频会话日志，尚未替代工作台中点击「连接公网」的端到端实测。

## 2026-12-23 · Windows 构建脚本兼容

- `scripts/build-lsfg-native.cjs` 现在在 Windows 优先探测已加载开发者环境中的 `cl.exe`，使用 MSVC `/std:c++20 /LD /MT` 和系统 D3D11/DXGI 库编译 LSFG。
- 未安装 `cl.exe` 或 `g++` 时只跳过可选 `aasc-lsfg-native.dll`，不再阻断 WPF 原协议、Media Foundation 软件回退和公网客户端构建；`npm run build` 与 `npm run publish:native` 已在本机通过。
- `artifacts/native-windows` 已包含 `assemblies/VirtualDesktop.Net.dll`、`assemblies/Xenko.VR.dll` 和 `protocol-manifest.json`。

## 2026-12-23 · Relay 身份文件并发写入

- 截图中的 `device.pwd.<随机值>.tmp` 拒绝访问经过本机核对：目录和现有身份文件对当前用户可写，且直接临时文件写入测试通过；同时发现过两个 WPF 进程，故按并发初始化/替换窗口竞争处理。
- `RelayAccountStore.WritePrivateFile` 增加命名 Mutex、4 次短退避重试和固定错误提示，多个客户端实例同时打开绑定页时不再并发替换 `device.pfx/device.pwd/profile.json`。
- 复测时发现 PID `93060` 仍在运行并锁定 `artifacts/native-windows/Client.Wpf.dll`，其路径正是旧发布包 `artifacts/native-windows/Client.Wpf.exe`；已将最新“不自动重生成证书”修复发布到独立目录 `artifacts/native-windows-fixed`，避免覆盖运行中的旧进程文件。
- 由于 Linux 使用内存态密钥而 Windows 使用 UserKeySet，现有 PFX 加载增加 Windows `EphemeralKeySet` 回退；同一 `device.pfx/device.pwd` 继续复用，不生成新身份。新包发布到 `artifacts/native-windows-fixed2`。
- 新日志提示“没有识别提供给安全包的凭证”，说明 Windows Schannel 在 TLS 客户端认证阶段没有拿到可访问私钥；`TlsKeyStorageFlags` 已改为 Windows `UserKeySet | PersistKeySet`，新包发布到 `artifacts/native-windows-fixed3`。现有 PFX/PWD 未修改。
- 独立使用同一 `device.pfx/device.pwd`、Relay URL 和指纹的 Windows WebSocket 探针已成功 `connected` 并收到 `device.result`；根因确认为 Relay 使用 IP 地址而证书 SAN 为域名时，客户端指纹校验仍错误拒绝 `RemoteCertificateNameMismatch`。指纹模式现允许名称不匹配，发布 `artifacts/native-windows-fixed4`。
- 直接反射调用截图当前运行目录 `artifacts/native-windows-current/Client.Wpf.dll` 内的 `RelayDirectoryClient.ListAsync`，使用同一 profile、PFX、PWD 和指纹，已成功返回 2 台设备；当前程序集 SHA-256 为 `70888167ADB84E481803BA87332350F9A4126CD5FBE2BA2B002DD9FD074159A3`。因此若界面仍显示旧错误，应先点击“刷新”重新执行查询，或确认状态文本不是上一次失败残留。
- 为捕获 UI 与独立调用差异，`RelayDirectoryClient` 和 WPF 刷新捕获现在写入 `logs/relay.log`（仅阶段、证书是否有私钥和异常类型，不写密码/令牌/信令）；诊断包发布到 `artifacts/native-windows-diagnostic`。
- 进一步在 `RelayDirectoryClient` 加入加载标记、在刷新入口加入点击标记；诊断包发布到 `artifacts/native-windows-diagnostic2`，即使查询提前返回也应生成 `relay.log`。

## 2026-12-23 · .NET 10 编译与 Windows x64 发布

- 用户安装 .NET SDK `10.0.405` 后，`dotnet restore src/Client.Wpf/Client.Wpf.csproj` 和 `dotnet build src/Client.Wpf/Client.Wpf.csproj -c Release --no-restore` 均通过，0 警告、0 错误。
- `npm run test:native` 在工作区可写临时目录下通过 99 项原生视频检查；覆盖队列、H.264 样本、SPS/PPS/IDR、首帧超时、NV12 尺寸和诊断日志。
- `dotnet publish ... -r win-x64 --self-contained true` 成功生成 `artifacts/native-windows/Client.Wpf.exe` 和 `Client.Wpf.dll`；DLL SHA-256 为 `2AC4C6A16394B095088F5DBE98A3EB7223EC7508BD4C50CB416E140B37BBC919`。
- `npm run build` 仍会先执行 `prepare:protocol`，因本机没有 `artifacts/android-vendor/VirtualDesktop.Net.dll` 而不能完成带原协议程序集的完整包；本次发布包不包含该依赖，不能作为公网原协议端到端验收包。

## 2026-12-21 · WebRTC 控制聚合、Relay 目录凭证与全量本地回归

2026-12-21（上海）｜P2、P3、P7 客户端｜`npm run build:web`（240,883 B）与 `VD_LAN_ASSEMBLIES=... npm run build`（`Client.Core` + `Client.Wpf` 0 Error）通过。`DOTNET_ROLL_FORWARD=Major npm test`、`test:key-mapping`、`test:input`（49 项）、`test:video-options`（34 项）、`test:ui`（`PluginSessionSmoke` + Chromium 4 视口 14 项 `errors: []`）全部通过。功能回归 `test:mapping:web`、`test:devices:web`、`test:files`、`test:clipboard`、`test:assistance`、`test:security`、`test:display`、`test:annotations`、`test:shortcuts` **9/9 通过**。本机未安装 .NET `android` workload 与 `turnserver`，未重编 APK 或跑 coturn 路由脚本；在线 ADB 真机 `192.168.1.6:5555` 前台运行 `com.netease.android.cloudgame`，依安全策略跳过真机 UI 交互、未改设备状态。详见[任务记录](task/2026-12-21_WebRTC控制聚合与目录细粒度凭证.md)。

16:58（上海）｜SM-N9500 已回原桌面，系统超时仍为 600000 ms。最近活动后 601658 ms 复查，内屏自然熄灭，外接显示保持原状。正式应用 SHA-256 `953880fbb78b0cb6778951be84fd4dc8181996f848b6a2dbc1d61e5012491724` 不变，独立验收 APK 保留，SHA-256 `c765a3d1672007d73bc7480318932b12758375e8bb0628d4e9868ca3fec8d5b5`。本轮前后独立包 files 与 shared_prefs 的文件集合摘要一致，图片临时目录为空，没有活动页面、测试进程、启动标记或新增 ADB 端口，原有九条反向转发均在。系统投影为空，验收包无录音操作，未开启麦克风。

### 2026-12-15 工作区总复核

Android 按用户要求只使用获准 ADB 真机。独立版 `c765a3d1672007d73bc7480318932b12758375e8bb0628d4e9868ca3fec8d5b5`，SM-N9500，Android 9 arm64。此前模拟器结果保留为历史定位记录。真机私有文档和应用内 ClipData 分别记录，系统文档选择、跨应用和系统授权仍待验。

2026-12-15 16:46–16:47（上海）｜I05、I07、I09、I11｜SM-N9500 Android 9，ADB 独立验收版 `c765a3d1672007d73bc7480318932b12758375e8bb0628d4e9868ca3fec8d5b5`，安装后 211 个库与本地 APK 一致。设 VD_PHONE_MAPPING、VD_PHONE_DIRECT_AUDIO、VD_PHONE_LAYER、VD_IDLE_PHONE 为获准设备，运行 `npm run test:android:idle -- 192.168.1.6:5555`。本次原生菜单测试清除旧提示并等待弹窗实际关闭、活动获焦，逐例核对草稿引用和错误提示。此前合并断言失败的具体样本未记录，不能追溯初次失败的唯一原因。

- 选择 A、重复选择、清空后用原生列表选 C、侧键 1 及 F6，核对 C+X1+F6 的组合标签。超过四键、重复 F6、孤立按下及持续时间无效均未修改草稿且反馈匹配。取消编辑、原库、重开与导入保护通过。
- 真实映射控件接收应用内触点，回环端逐条核对 73 条键鼠和 8 帧平板多点消息。二键与四键同时按住 Ctrl 和鼠标左键，松开二键触点后四键仍持有相同输入，最后逆序释放且无重复。三键组合、左右中和两个侧键、拖动、双向滚轮半速和双倍、停留与抬起无尾随滚动通过。
- 两步宏设定按住 260 ms、等待 210 ms、按住 180 ms，手机进程计时为 260 / 220 / 190 ms。按住中止、等待中止在下个动作到期后仍无多发，已按下的键均归还。临时草稿未写入原库。结束后回桌面并核对独立包文件集合摘要。
- 插件合成画面首次提交上界 2380 ms，8510 ms 观察窗有 226 次提交、丢弃 2，末两秒系统图层呈现 49 帧。另测原协议音频明文 / AES 本机回环，各 140 个有效回调，实写各 268800 B、播放头 35520 / 31680 帧。取样和关闭前均为有线，原协议测试音轨静音。
- 上述输入证据止于本机接收端。依逐项表的宿主实际事件要求，I05、I07、I09、I11 仍待 Windows 交互桌面、原协议、外设与断开后核验。未登录或操作远端电脑。

16:48｜同一签名安装包未重装、不发唤醒，再次执行相同验收。四种错误提示与草稿保护、73 条按键鼠标、8 帧触点及两种宏中止再次通过，三段 260 / 230 / 190 ms。首提交上界 390 ms，8520 ms 内 224 次提交、丢弃 0，末两秒系统图层 47 帧。两组独立的原协议回环音频均为有线、实写各 268800 B，播放头均 33600 帧。两个时段同一 APK 复测，不用于推断版本性能变化。

最近客户端 11 组命令中的 10 组首轮通过，另 1 组在独立 Chromium 因 Unix 套接字路径太长而退出，改用仅当前用户可读的短临时目录后 21 秒通过。早先文件超时保留记录，两次复测分别 28 / 33 秒通过。同一短临时目录下再次串行执行 11 组，11/11 连续通过。16:58 另 10/10 通过，含音频事件契约、协助、批注、画面和各阶段超时，三次启动仍使用同一控制连接。普通包签名与独立版入口隔离核对通过。隔离双 NAT 的同版短测按 UDP、TCP 顺序单独执行，时长 120.3 / 120.4 秒，视频数据平均往返 175.0 / 180.1 ms。并行负载下两轮各 3900.4 秒，平均 250.4 / 248.5 ms，每轮 260 次网关续验、14 次 TURN 刷新。两种轮次时长及调度不同，仅作容量和存活证据，不能推导实际显示延迟或跨版本回退。详见[回归与性能对照](task/2026-12-15_VirtualDesktop连续回归与性能复核.md)。

截至本轮，客户端原协议回执只在本地以 `--check` 校验。面向 Windows 的尝试共八次。11:06 和 11:12 各一次未到首帧，11:16 及 14:47 各两次出画但 PCM 实写为 0 B，15:24 和 15:25 各一次在首帧前断开，通道字节数未知。带实测声源的 Windows、交互桌面输入与 WPF、真实多网卡和异网条件、同环境版本对照、厂商接口及权限仍分别待验。只把 ADB 真机结果计入 Android 实机，各端局部成功不覆盖原生系统权限、外设和跨网络缺口。

2026-12-15 16:29–16:30（上海）｜P1.2、P4、P6、S12 Android｜只用 ADB 真机 SM-N9500，独立包 SHA-256 `bedfbb766ff55327f87b573a610129894b7650bd215e30afee4a211322115e66`。`npm run test:android:idle -- 192.168.1.6:5555` 设置 VD_PHONE_DIRECT_AUDIO、VD_PHONE_MAPPING 和 VD_PHONE_LAYER，原协议在手机进程内回环。明文 / AES 各有效回调 140，TCP 269360 / 271040 B，PCM 接收、实写各 268800 B，播放头均 32640 帧，分别耗时 2450 / 2330 ms。两次取样和释放前共四次均为有线输出。原协议回环音轨单独静音，未采集环境声音。没有再次连接 Windows，之前两次早退的 TCP 字节仍然未知。

独立的插件回环首提交上界 1750 ms，8520 ms 内播放头前进 408000 帧，共提交 228 帧，丢弃 0。系统图层 5294 ms 呈现 127 帧，末两秒 48 帧。224 次解码回报的时间戳均为零，回报帧率未知。八帧多点、映射控件和方案库通过。独立包和普通 arm64 包的构建及签名均通过，各 5 条 CA1422 警告。普通包 `c44b461d05c1cbbc03f1ce10866110d3f9a0832e47f87e3d1932c84d277d6003` 核对应用标识、程序集和文档提供器，未包含独立测试入口，未安装。

2026-12-15 16:30–16:31（上海）｜P4–P7 Android｜同一 SM-N9500 独立包 `bedfbb766ff55327f87b573a610129894b7650bd215e30afee4a211322115e66`，运行 `npm run test:android:workflow -- 192.168.1.6:5555`，启用 VD_PHONE_INPUT、VD_PHONE_LAYER。首个视频提交上界 470 ms，8500 ms 观察窗共提交 227 帧、播放器丢弃 0，独立图层最新 126 帧跨度 5211 ms。映射、方向变化 1916×630 到 902×630 及恢复、宏中止、中文、按键重复与归还通过。设备页通过私有提供器选取四份文件，双向各 1139501 B，6330 ms 完成核对。首块后失败、重连重选重传共 9400 ms。设备文件摘要无变化，测试缓存及标记已清，返回桌面。F01 的真机系统选择器另验。

2026-12-15 16:27–16:28（上海）｜F07、N11｜ADB 真机 SM-N9500，Android 9 arm64。对独立包先校验版本、签名和包名，经空闲检查后覆盖更新。APK SHA-256 `bedfbb766ff55327f87b573a610129894b7650bd215e30afee4a211322115e66`，装后 APK 一致，211 个解出的库与 APK 均逐个相符。当前正式应用未更新。仅本机临时插件和 ADB 回环。运行 `VD_IDLE_PHONE=192.168.1.6:5555 VD_WAKE_AUTHORIZED=192.168.1.6:5555 VD_PHONE_CLIPBOARD=192.168.1.6:5555 VD_FILE_FIXTURE_BUILT=1 npm run test:clipboard -- 192.168.1.6:5555`，测试用时 16371 ms。

- 已核对四次认证、三个订阅启停、关闭同步时的手动中文往返、开启后自动发送、拒绝读写再重试与无剪贴板权限的按钮。临时桥只见第一轮两次预期文字和一次手动图片。切到另一临时宿主后，其文本仍为初始值、没有图片，邀请和仅含 Intent 的对象没有被发出。
- 通过真机 Android Parcel 往返私有 ClipData，以 ContentResolver 打开本次只读 URI，核对 8388608 B 的合成 PNG 与摘要。主动回送重编码为 86 B，1×1 像素一致。旧 URI 失效，截短和超限文件未覆盖已发布图片。图片、标记及临时端口均清除，独立版 files 和 shared_prefs 文件集合摘要前后一致，返回原桌面。
- 手机系统剪贴板及桌面剪贴板未读写。拒绝由独立版私有接口注入。系统权限拒绝、跨应用复制和原协议辅助连接仍待实测，F07 保留“测”。本轮未联系 Windows、未录屏、未开麦克风。

2026-12-15 15:59–16:00（上海）｜P1.2、S12 Android｜`npm run test:android:lan -- --check` 兼容旧记录、无路由、七种输出类别、断开及错误字段，未启动新直连。手机 SM-N9500 API 28，独立包 SHA-256 `30cdbda97a76ba56e95843d5067c97434359c110a2f9ea5912a9ff0e2bda37fc`。本机 `VD_PHONE_DIRECT_AUDIO`、`VD_PHONE_LAYER` 执行 `npm run test:android:idle -- 192.168.1.6:5555`。仅当前原协议回环音轨设为静音。

| 原协议本机回环 | TCP 接收 B | 有效回调 | PCM 接收 / 实写 B | 播放头采样帧 | 取样及关闭前路由 | 耗时 ms |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| 明文 | 269360 | 140 | 268800 / 268800 | 32640 | wired / wired | 2460 |
| AES | 271040 | 140 | 268800 / 268800 | 32640 | wired / wired | 2390 |

四个取样点均为有线输出（有线耳机、耳麦或线路），未报告手机内置扬声器。没有识别设备名称或调整系统路由。此时的输出类型只适用于这两次静音合成测试。不能回填早先真实会话的路由、传输或实际声响。未连接 Windows，未录音、未开麦克风。

另一个合成插件流程首帧提交上界 4310 ms，8520 ms 内音频播放头前进 398400 帧，提交 215 帧、丢弃 19 帧。独立图层 5264 ms 呈现 127 帧。并行构建影响未拆分。首次构建发现关闭快照的局部变量赋值错误，修复并按系统版本判断新输出类型后独立和普通包签名检查通过，各 5 条 CA1422 警告与 0 错误，普通包 SHA-256 `190824cc24f434d12b7d9df72f4c2d77ed087a988ae115710aa9e601d630bd7b`。

2026-12-15 15:54–15:56（上海）｜F01 Android｜执行 `npm run build:android`，以独立包配置、android-x64 和单独的 emulator 中间目录打包，签名验证通过，SHA-256 `3502b836f2c4db203c40f05419a557ea3bcc444ccb1fc683965d5b0359100342`。仅在 VDValidation Android 9 x86_64 只读实例执行 `VD_FILES_EMULATOR=1 VD_FILE_FIXTURE_BUILT=1 npm run test:files`。使用本机临时插件的文件委派，未开摄像头或主机声音。通过系统界面从当前设备入口进入文件页，取消未产生任务，重选后上传普通文件 131081 B、合成 PNG 7448 B、无声 MP4 83477 B。系统新建接收普通文件 1048577 B 以及同一图片和短片，逐个取回，长度、SHA-256 和实际内容均一致。全程 108385 ms。清记录、断开、清理本次文件、暂存与转发后复核均无残留。该项对照手机私有文档工作流，不包含真实手机的第三方文档服务与权限撤回。

2026-12-15 15:51–15:53（上海）｜P4–P7 Android｜同一手机独立包 `ef4523b6b365881a86225011a6fa8afb4d8906d1b8eb4c99eb6ba4d87939632b` 连续执行 `test:android:devices`、`test:android:idle`（启用 VD_PHONE_DIRECT_AUDIO、VD_PHONE_MAPPING）、`test:android:workflow`（启用 VD_PHONE_INPUT），分别通过。设备分组和旧插件、快捷列表操作与回收 8895 ms，未启动宿主程序。合成 H.264 提交 228 帧，独立图层 5131 ms 共 127 帧。明文 / AES 本机音频均 140 包、268800 B 实写、播放头 34560 / 31680 帧。方案文档回读、键鼠、多指、方向变化、中文和中断归还通过。再次验证四份文件双向和中断重连，6030 / 8900 ms，未遗留测试缓存。

2026-12-15 15:50–15:51（上海）｜D07、D08、D10、N11｜SM-N9500 独立包 `ef4523b6b365881a86225011a6fa8afb4d8906d1b8eb4c99eb6ba4d87939632b`。先一次在空闲检查被拦截，未进入测试。恢复空闲后执行 `npm run test:android:assistance -- 192.168.1.6:5555`，端口、认证和现场确认分别 10230、8370、30240 ms。7 次回环连接，5 次接入临时宿主，唯一显式批准的一次只获委派能力。撤回、拒绝、超时、关闭接待和重试通过，桥关闭后无迟到消息。原设备记录与首选项不变，临时端口已移除。

2026-12-15 15:39–15:48（上海）｜Android、共享客户端｜两次真机回环断开时测试桥报错。第二次明确在旧连接已关闭时收到 input.release。追加真实回环 WebSocket 用例，修改前 `npm run test:ui` 在“对端关闭后仍报告就绪”退出 134。修复后远端关闭时 Ready 立即失效，文本和二进制均被阻止，本端主动退出的输入释放、停止视频与音频仍通过。真机独立包重新走断开、认证、重选、上传，测试桥不再收到迟到命令。

2026-12-15 15:47–15:48（上海）｜Android F01、F02、F04、F05、N11｜SM-N9500 API 28，独立包 SHA-256 `ef4523b6b365881a86225011a6fa8afb4d8906d1b8eb4c99eb6ba4d87939632b`。手机空闲时执行 `npm run test:android:workflow -- 192.168.1.6:5555`，启用 VD_PHONE_INPUT 和 VD_PHONE_LAYER，使用本机回环插件与专用临时文件。上两次因旧连接迟到消息失败，本次保留全部断言通过。

- 核对两次认证、四次恢复用上传、四次暂停、三次继续、三次取消。超长显示名在建任务前被拒。重名和模拟撤权分别失败。测试桥只给 recovery.bin 注入空间不足、续传失效和连接中断。第一与第三次已收到 65536 B 确认。断网后旧客户端拒绝新任务，没有将输入释放或其他操作发到已关闭的桥上。
- 重新认证后无遗留进度。重选同一测试源，从头发满 1 MiB，核对内容、摘要和临时目录回收。另四份文件 1139501 B 双向比对通过，核对任务分类与提示，清记录保留源文件和暂停项。文档部分到四项验完 6920 ms，含故障和重传共 10000 ms。采用本包私有提供器返回选择结果，系统选档交互与第三方存储另验。
- 另一段本机合成音画提交 228 帧、丢弃 2 帧，播放头 8530 ms 内前进 372480 采样帧。图层 5230 ms 呈现 126 帧，渲染回调仍无有效时间。该数据只反映本机插件测试。手机已返回原桌面。

2026-12-15 15:38–15:42（上海）｜P1.2、P7｜客户端本机回环。首轮 `npm run test:discovery:local` 在取消期间收到 SocketException 111，旧代码把已取消排除在捕获条件之外。四种时序的回归用例在修改前再次以相同异常退出 134。调整共享 LocalPeer 的异常分支并在进入、重试和建立流之前检查取消。

修复后执行 `npm run test:discovery:local` 及同一 Release 目标 `--no-build -- artifacts/direct-protocol --local` 连续追加 12 轮。每轮 8 组、每组 8 路，预取消、立即取消、5 ms 与 35 ms 共计 832 次，均以取消完成且未进入已连接。每轮同时验证真实临时端口发现、身份恢复、延时开始监听、明文和加密音频。该修复处理建立通道前的中断，不能解释真实宿主四路建立后的断开。

2026-12-15 15:34（上海）｜F01、F02、F04、F05、N11 Android｜SM-N9500 API 28 独立包 SHA-256 `592cdeb64dd2c71074b583e08096e77b8439d0cfebaba8a0e411e743a231c0db`。执行 `VD_PHONE_INPUT`、`VD_PHONE_LAYER` 和 `npm run test:android:workflow -- 192.168.1.6:5555`，只通过 ADB 回环访问临时授权目录。选择结果由本包生成，未打开用户的系统文档列表。实际内容解析、查询、读取和截断写入、完整性检查、各项操作和目录使用原有路径。

1. 断开旧选择，重绑后旧请求号不影响下一次选择，重复及取消回执也不产生任务。取消接收后保留已存在的测试字节。新建目标预填超过原大小，确认正常保存只保留正确长度。
2. 测试图、短片、普通文件、空文件共 1139501 B，四项分别下载后多选传回。加上另一项 1 MiB 待取消任务，逐一核对收发分类和已确认字节。两项暂停，一项取消。清除已结束项保留活动项，另一项从原偏移继续。源文件和保存件保留，宿主按名称逐字节核对成功，取消件未保存。
3. 重复上传被实际宿主拒绝，模拟文件可查询但读取已撤权。二者只归失败或取消，未计入成功。文档环节 6390 ms，界面断开后清空，回到原桌面。早一段另测双向各 1 MiB、首次暂停 131072 B、临时副屏、中文输入、旋转和恢复。普通包 `ee43329411c8a4a7e4c7d2394f0401c972a417105eab218d387c4f17589e2269` 通过签名与清单核验。构建曾因 Android.OS 类型冲突和重复别名失败，已改用工程全局 Bundle 后通过。

15:29｜SM-N9500 独立包 SHA-256 `a01c346ff1fa0fa2f696a20dcb8d1d9d3378486215f91f2db0c4e5f1b83ec235`。修复独立包必须等视频首次提交后才能获取音频统计的问题，释放前先核对本连接回调次数、拒收、有效 PCM、实写和可用的播放头。无法读取的 TCP 或播放头字段记为未知。离线 `test:android:lan -- --check` 拒绝错轮、重复、矛盾和多余字段。独立包以无视频的本机音频通道验证两轮退出计数，在各拒收 5 个异常回调后，明文和加密各实写 268800 B，停止前播放头各 32640 帧。关闭前快照均与本次有效接收和回调次数相符。未再次连接 Windows，未用回环补记 15:24 两次连接的未知数据。

2026-12-15 15:24–15:25（上海，按开发机计时）｜P1.2、P6、N10、S12 Android｜用户批准新增两次仅收音画，真机 SM-N9500 独立包 SHA-256 `18953e27dc99a27171f077c252ffa593cb0c6957fa56d1664843773dbd0839f8`。执行 `npm run test:android:lan -- 192.168.1.6:5555`，仅 watch。首次因视频首帧前断开而中止。第二次在离线检查通过后限定 `VD_LAN_ROUNDS=1`，同样失败。两个进程各一次四通道建立，各在约 1051 ms 后第一次检查时发现视频状态已经不是 ConnectedToPeer。这个时间受 1 秒检测间隔影响，EndOfStreamException 是客户端标记，不能推断服务端失败原因。

两次视频回调累计均 0 帧、0 切片，没有音频首次实写标记或 AudioTrack 日志。同包本机回环两路均出现首次实写标记。这两次未达到取样条件，未取得音频 TCP、回调、有效 PCM、实写与播放头的完整统计，按未知处理。与 14:47 的两轮完整报告中有效 PCM 接收和实写均为 0 B 区分。未录音、未启用麦克风、未发送操作，测试连接已释放，两次均回到原桌面。两次额度已经用完。下一次需要获准的 Windows 端同步核对发送和采集状态、测试音源及手机报告。

2026-12-15 15:17–15:21（上海）｜P1.2、P6、N10、S12｜`npm run test:discovery:local` 在本机两个 NetAudioClient 间发 6 包，首包使用原协议 WriteSilenceSample。明文与 AES 分别累计 11544 / 11616 B TCP，均收到并逐包核对 11520 B PCM。离线 `npm run test:android:lan -- --check` 覆盖回执解析、历史缺项、未知值、异常计数和授权时段。`npm run test:protocol` 通过。

SM-N9500 API 28，独立包 SHA-256 `18953e27dc99a27171f077c252ffa593cb0c6957fa56d1664843773dbd0839f8`，`VD_PHONE_MAPPING`、`VD_PHONE_LAYER`、`VD_PHONE_DIRECT_AUDIO` 执行 `npm run test:android:idle -- 192.168.1.6:5555`。每组新建音频通道，先将 5 个异常回调全部拒绝，未产生有效载荷或播放器。随后逐包核对 140 包，首包为协议静音。仅对本次 AudioTrack 设音量 0。

| 回环 | 本连接 TCP 接收 B | 静音首包 TCP B | 有效回调 | 有效 PCM / 实写 B | 停止前播放头采样帧 | 总耗时 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 明文 | 269360 | 1924 | 140 | 268800 / 268800 | 33600 | 2590 |
| AES | 271040 | 1936 | 140 | 268800 / 268800 | 32640 | 2310 |

TCP 统计包含帧头及可能的加密填充。此次原协议显式静音包会还原为 1920 B 全零 PCM，不能推断 Windows 空闲时会发送这种包。收到的数据、播放器接收字节、播放头、扬声器出声分别判定。14:47 两轮没有可追溯的 TCP 计数，不能事后补录。手机同时复验方案弹窗和文件回读、41 条键鼠、8 帧触点及退出恢复，回到原桌面。无投影、录音或用户文件操作。

2026-12-15 15:15（上海）｜I02–I04 Android｜SM-N9500 API 28，独立调试包 SHA-256 `8efb0b4a9b86a8ec719dc59bbbae12ac964393a71b9e432d3293492ec155716c`。执行 `VD_PHONE_MAPPING`、`VD_PHONE_DIRECT_AUDIO`、`VD_PHONE_LAYER` 的 `npm run test:android:idle -- 192.168.1.6:5555`。首次在分享步骤失败，调整列表选中行核对及缓存根解析后，整轮通过。未单独复现是哪一项导致首次失败。

- 由旧单方案初始化，分类、关键词和空结果正确。实际点击本包管理、预览、分享、命名及操作弹窗。导出截断原有尾部并逐字节核对，重新导入未自动切换。缺失、取消、破损、超限和不兼容版本均保留当前库。显式应用、复制、本地改名、取消和确认删除、删除当前项停用后重读通过。
- 新建草稿添加 T 后取消。临时 Q 控件从 0.5 拖至 0.7，半径 0.07 改至 0.08，写入失败保留草稿。菜单编辑清空后取消，再调至 0.09 保存，另一个导入副本仍为 0.08。回环端确认编辑期间无映射按键，随后精确核对 41 条键鼠和 8 帧多点触摸。方向变化和恢复沿用同一映射，见同日 `test:android:workflow` 的 1916×630 → 902×630 实测。
- 合成源首次提交上界 1710 ms，8530 ms 内提交 228 帧，丢弃 0，播放头前进 408960 个采样帧。原协议回环明文与 AES 均接收并实写 268800 B，各前进 33600 个采样帧。仅验证本包，未连接 Windows。
- 使用测试包私有内容提供器和实际 Android ContentResolver，仅把选择器回执替换为临时文档，未打开系统文件列表，未接触个人文件或第三方存储。APK 清单禁止导出或转授。普通 APK 对照未包含该提供器。原应用摘要未变，测试结束关闭端口、删除临时文件并回桌面。

## 2026-12-15 · Android 协助申请与同意前隔离

2026-12-15 14:56–15:01（上海）｜D07、D08、D10 Android｜SM-N9500 Android 9 独立包 SHA-256 `4038889436990563e66ecd3b671fbbd24d63c844d99c3a3410fa41330d6769cd`。使用 `npm run test:android:assistance -- 192.168.1.6:5555`，只连本机 ADB 临时转发、HostTests 和独立 Chromium 接待页，不连接真实 Windows。第一轮按按钮文字点击后未确认本次拒绝。改为核对请求编号，第二轮手机已完成，测试桥未识别宿主侧先关闭的情形，未计通过。第三轮分连接验证等待标识和状态后完整通过。

| 轮次 | 行为与结果 |
| --- | --- |
| 1、2 | 端口与认证无响应，10190 / 8360 ms 后分别显示对应错误，保留重试入口并清空令牌 |
| 3、4 | 撤回申请，宿主回收，重试后接待者按当次编号拒绝 |
| 5 | 正常等待 30290 ms 到期，收到宿主超时，未获操作权 |
| 6 | 明确批准，显示已同意及当前控制者 1 人，输入和文件读取在已授范围内，上传、剪贴板、声音和视频不可用。关闭接待后手机断开并清空权限 |
| 7 | 重新申请收到接待已关闭，保留未连接状态 |

批准前应用仅发送认证和匹配编号的等待轮询。唯一一次迟到的 input.release 属于第 6 轮已批准连接，当时宿主 WebSocket 已 CLOSED，桥未向新连接转发。设备库和首选项摘要相同，本轮标记及端口回收，回到原桌面。手机申请插件协助与手机被控共享分别验收。本轮无投影、麦克风、远程输入事件和用户文件操作。

15:01–15:03｜同一独立包依次通过 `test:android:devices`、带中文输入的 `test:android:workflow` 和带映射及原协议合成音频的 `test:android:idle`。正常授权、旧插件、可见性、键位、横竖屏、输入结束、双向文件各 1 MiB 与异常回收通过。两次播放均 226 帧提交、丢弃 0，播放头各推进 406080 个采样帧。图层在同一 2 秒窗口中均有 47 帧，回调时间仍为 0。原协议明文和 AES 回环各收到并写入 268800 B，停止前播放头分别为 33600、32640。合成回环不能补证真实 Windows 声源。

## 2026-12-15 · UDP 恢复后切回直达

2026-12-15 14:58–15:00（上海）｜N05、N06、S14 Web｜`npm run test:media:route` 在临时 Linux 网络中使用真实 Chromium、回环插件、BrowserMedia 和本轮 coturn。合成 H.264 和 PCM，不接触用户桌面。首次直达、手动 TURN UDP、TURN TCP、切回直达的显示计数分别为 51、57、53、48 帧。随后重连并仅在命名空间中丢弃 UDP，主动停止后 9.1 秒未重试，重新开始自动选择直达 → TURN UDP → TURN TCP。实际提名两侧 relay 且本端 relayProtocol=tcp，22702 ms 首帧，显示 26 帧，接收视频 287356 B、音频 6000 B。

解除本轮 UDP 限制时 TCP 媒体仍连通，手动确认直达后保留同一次控制认证。候选两侧均为 host，5917 ms 首帧，显示 46 帧，视频 393224 B、音频 9480 B。旧对等连接及最终停止的对等连接均关闭。凭据拒绝、无应答、过期请求和退出用例另见分段超时测试。网页插件使用原 WebSocket 控制通道，未将原协议反向信令计为媒体。真实跨网切换、断连中的实际输入释放及异网打洞仍待验。

## 2026-12-15 · 网页连接超时分段与重试

2026-12-15 14:42–14:50（上海）｜N07、D07、S14 Web｜修改前 `npm run test:video:startup` 在延迟生成 offer 时稳定复现“开始可重复、停止不可点”。修复后 `npm run build:web`、`npm run test:devices:web`、`npm run test:video:startup` 通过。回环端口和认证各只停住对应步骤，准备阶段仅延后 Chromium 原生 createOffer 的返回。协商中使用无远端候选的有效应答、无效应答和过期消息，未篡改生产计时器。最新实测如下，含事件调度。

| 等待阶段 | 策略 ms | 实测 ms |
| --- | ---: | ---: |
| 设备卡片端口握手 | 10000 | 10072 |
| 已连接，等待插件认证 | 8000 | 8081 |
| WebRTC 本机准备 | 10000 | 10044 |
| 宿主协商应答 | 30000 | 30082 |
| 手动 ICE / DTLS | 24500 | 24534 |
| 申请 TURN 凭据 | 8000 | 8023 |
| fMP4 首数据 | 40000 | 40012 |
| fMP4 首帧 | 15000 | 15250 |

取消、换端、身份隔离、迟到回执和无效应答不会跨轮生效。五次 offer 和停止请求逐一对应，本地取消不发空编号，授权拒绝不降级，视频失败保留原认证。两次 fMP4 超时后第三次播放达到 24 帧并正常停止。页面隐藏的剩余时间由单调时钟测试覆盖。

隔离网络下 `test:media:route`、IPv6、`test:media:loss` 和平板四组均通过。真实 WebRTC 直达 → TURN UDP → TURN TCP → 直达四段显示 50、57、51、55 帧，均有音频和视频净荷。断开重连恢复默认直达。屏蔽 UDP，主动停止后 9.1 秒没有重试，随后自动按直达、UDP、TCP 顺序回退，22635 ms 出首帧，49 帧及 80160 个音频样本。IPv6 直达 45 帧。接收丢包 0 → 5.7% → 0，宿主目标 1.5 → 1.125 → 1.5 Mbps。受控合成源未跟随目标重编码。两端真实异网及原厂桌面仍需额外验证。

## 2026-12-15 · ADB 真机只收音画的两轮直连

2026-12-15 14:47–14:48（上海）｜P1.2、P6、N10、S12 Android｜用户再次确认两端空闲，`npm run test:android:lan -- 192.168.1.6:5555` 限本次两轮 `watch`，SM-N9500 Android 9 独立验收包 SHA-256 `b952a56c0ed0e3ae950326e997d29d8527a7e1e1e48f6708a264e7910b61e455` 直连 192.168.1.61。未连接 Relay 或 STUN。原协议发现、四路连接、停止和同设备重连成功，两轮均未发送输入。只取计数，不存画面或声音。

| 轮次 | H.264 尺寸 | 首次提交上界 ms | 提交帧 | 独立图层新呈现帧 / 跨度 ms | 有效 PCM 接收 / 实写 B | 播放头采样帧 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 1280×800 | 3110 | 79 | 66 / 9409 | 0 / 0 | 0 |
| 2 | 1280×800 | 2094 | 81 | 63 / 9376 | 0 / 0 | 0 |

图层按本轮时间截断、去重，和解码器提交分别计数。接收值来自 DirectSession.OnAudio 通过长度校验后的有效 PCM，不能据此推断网络底层是否有字节、宿主是否播放或采集成功。没有样本进入 AudioTrack，真实有声与同步仍待验。测试已回桌面，原 APK 摘要未变，原有 9 条反向端口保留，本轮标记、进程及新增端口均已清理，投影为空、无启用录音操作。沿用 600000 ms 自然熄屏。

## 2026-12-15 · 网页协助掉线、超时与重试

2026-12-15 14:41（上海）｜D08、D10 Web｜`npm run test:assistance` 在独立 Chromium 和回环 HostTests 通过。首轮把持续接待提示误当成应当消失，改为核对仍显示等待且无请求、无控制者。宿主无人确认两轮分别 30308、30283 ms 返回确认超时，早于客户端 35 秒保护，未发放文件、视频及输入操作。等待时接待端重载，旧申请转为离线拒绝，管理者重连需重新开启。取消、拒绝、批准、按人断开、全部终止、原生申请和接待端离开前台停止均通过。

接管取消后旧连接仍有 ping 响应。确认后旧连接关闭，新申请方显示 1 人并受已授范围约束。D08 网页插件路径通过。D10 实际按键弹起、手柄回中和旧输入停止仍需 Windows 交互桌面复核。未向真实宿主发键。

## 2026-12-15 · 授权文件与隔离剪贴板

2026-12-15 14:26（上海）｜F01、F02、F04 Web｜测试使用临时授权目录及 Chromium 独立用户数据，宿主测试插件使用本轮内嵌页。首轮点击了会话已隐藏的导航按钮，改为用户可见的控制中心 → 返回设备 → 当前设备的文件后，`npm run test:files` 和对应快捷入口复验通过。旧版未授权隐藏、只读协助仅接收、断开后列表与筛选清理、三视口布局和副屏互斥通过。

实际文件选择器一次选择五项。前两个普通文件分别确认 131072 B 后暂停，一个取消，另一个在清除结束记录后继续。其余三个直接完成。核对分类、真实进度、摘要、同名失败反馈和浏览器下载交接说明。四个完成任务经临时宿主收件箱、发件箱再下载到独立目录，全部逐字节一致，未改源文件，暂存区为空。

| 项目 | 源字节 | 结果 |
| --- | ---: | --- |
| 普通文件 | 786449 | 暂停续传和双向通过 |
| 取消项 | 524309 | 未进入收件箱 |
| PNG 测试图 | 7448 | 双向通过 |
| MP4 短片 | 83477 | 双向通过 |
| 空文本 | 0 | 双向通过 |

图片和视频使用 FFmpeg 内置测试源生成，实际字节数随版本可变化。网页只报告已交由浏览器写盘，测试独立在文件系统复核。

2026-12-15 14:25（上海）｜F01、F04、F06、D01、D05 Android｜SM-N9500 独立版 SHA-256 `b952a56c0ed0e3ae950326e997d29d8527a7e1e1e48f6708a264e7910b61e455`。空闲时先由 `npm run test:android:devices` 复验卡片、快捷操作、无文件权限和旧插件隐藏入口，8753 ms。再由 `npm run test:android:workflow` 使用临时回环，在授权连接的工作台返回设备页，点击“当前设备的文件”，保持零任务并显示原面板，读写可用。上传在 131072 B 暂停，切换内存驱动的临时副屏，恢复并双向各 1048576 B 比对通过。断开后入口隐藏、列表清空、临时数据清理，原设备配置及映射库不变。真机未使用公共文件、麦克风或系统共享。

合成播放首次提交上界 1590 ms，8500 ms 提交 224 帧、丢弃 2 帧，播放头前进 405120 个采样帧。220 条时间为 0 的回调不计入实际显示，系统图层最近两秒 49 帧。双触点、1916×630 → 902×630 旋转与恢复、宏取消、中文 0 1 2 2 3 4 及长按释放复验通过。真实文件提供程序和 Windows 显示驱动另验。

2026-12-15 14:29（上海）｜F05 Web｜`npm run test:files`。真实回环插件与 Chromium 对超过 128 字符的名称拒绝排队。列出文件后改变测试源，下载失败显示文件已变，刷新后成功获取新内容。重名上传已验证失败与原内容保留。分别在首块确认后为本页第二次写块模拟 file_space、access_denied、file_permission，在暂停后为恢复模拟 file_missing。各次明确提示、未进入成功分类，实际服务端暂存任务均已回收。未实际耗尽磁盘或修改目录权限。

在真实 WebSocket 上传第一块成功后关连接，确认断开提示、任务和入口清空、宿主暂存空、原文件未改。重新授权、选择同一 262147 B 原件并核对接收端完整内容通过。该网页项的失败条件按测试计划模拟，真实 Windows 存储与 Android 权限回收另验。

2026-12-15 14:33（上海）｜F07 Web｜Linux 使用 `VD_BROWSER_PRIVATE_CLIP=1 VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:clipboard`，仅访问临时回环插件、内存测试宿主和无显示服务器连接的 Chromium 隔离剪贴板。保留原有双页模拟权限延迟、切端、小窗、无权以及并发元数据和图像配对检查。首轮测试上下文仅授权了 clipboardReadWrite，浏览器拒绝标准写入。按本机 Puppeteer 权限映射补充 clipboardSanitizedWrite 后复测。

使用真实 navigator.clipboard，中文双向、焦点去重、一次性邀请不自动上行、明确拒绝和再次授权恢复通过。宿主发送 8388608 B 合法 PNG，浏览器预览、复制，关闭同步后手动读回并发给宿主，重编码后像素一致。超过 1 字节的粘贴未发包。断开清空预览和入口能力，模拟换端后没有迟到发送。无剪贴板权限的会话禁用相关控件，网页不直接使用原协议辅助插件。临时浏览器及目录已释放，未使用日常桌面剪贴板。实际 Windows、手机系统和原协议辅助通道仍待验。

## 2026-12-15 · 原生方案删除与回退

2026-12-15 14:19–14:22（上海）｜I03 Android、WPF｜`MappingLibrary.CanKeepEnabled` 区分旧选择被移除和手动更换。Android `KeyMappingController` 与 WPF `MappingPanel` 先写库，再释放旧输入，当前项消失才停用并提示。共享 `npm run test:key-mapping`、`npm run build`、`npm run test:input`、`npm test`、`npm run test:android:lan -- --check` 全部通过。WPF 为 win-x64 编译和共享逻辑验证，未运行 Windows 窗口。

SM-N9500 独立包 SHA-256 `f33f2012998420d009152f69d445593f28f4b974c4da3fe3da167f7efbe5e7d4`，VD_PHONE_MAPPING、VD_PHONE_DIRECT_AUDIO、VD_PHONE_LAYER 配合 `npm run test:android:idle`。临时方案库删除非当前项保留启用，向不可写路径提交失败后选择、启用与原字节不变。删除成功仅剩导入项时开关关闭，重读控件仍隐藏，显式重新启用恢复。拒绝删除最后一项。旧方案和编辑取消、41 条键鼠、8 帧平板、仅观看和停止通过。

插件合成回环 520 ms 内首次提交，8510 ms 内提交 226 帧，播放头前进 407040 个采样帧，图层最近 2 秒呈现 47 帧。原协议同机音频明文、AES 各实收及写入 268800 B，播放头均前进 33600 帧，分别耗时 2480 / 2390 ms。无实际 Windows 音源。

## 2026-12-15 · ADB 设备与快捷操作

2026-12-15 14:14–14:16（上海）｜D01、D05 Android｜SM-N9500 Android 9 独立版 SHA-256 `935a60c8e957c74944c167cbd826fc06610dcabd57ea018be6b65f88b0e50123`。在确认空闲后用 `VD_IDLE_PHONE` 及本轮授权序列号运行 `npm run test:android:devices -- 192.168.1.6:5555`。首轮检查误用网页端的“占用”字样，等待超时。改为同时核对原生端的“宿主正在被控制或播放视频，停止后刷新”、提示视图和编辑禁用，未改应用行为，复验通过。

- D01。通过 Android 设备页表单和卡片按钮实际保存两个临时目标、改名更新、按名与收藏筛选，模拟连续两次握手拒绝后恢复，核对分组、无重复、选择清除临时身份信息、已连接返回当前工作台和连接中禁止切换。两条测试链路均只走 ADB 临时回环，未向握手探测发送凭据。
- D05。旧插件未声明能力时入口不可见。真实 RemoteGamepad 测试插件以仅含快捷操作的委派会话接受一次顺序更新、两次目录刷新。搜索、添加、移动、移除、取消与确认放弃、重连读回原顺序及其他会话占用禁止编辑均通过。两次授权连接、一次旧版模拟连接共 8410 ms，未启动应用或发送唤醒包。正式包不包含测试入口，原设备库与配置摘要一致，临时库、标记和 ADB 端口均已清理。

2026-12-15 14:16（上海）｜S02、S03、S06 Android｜同一 SM-N9500 独立版运行 `VD_PHONE_TOOLS`、`VD_PHONE_LAYER` 配合 `npm run test:android:idle`。共用浮钮的真实 Android 控件在插件合成回环上通过拖动、越界、取消、失焦、旋转及三种偏好逐次重载。可用宽度 1774 → 760 → 1774。首次引导包含拖动、双指、右键和映射，跳过及完成分别重载后能进入控制中心，未产生额外远端输入。首个提交上界 2310 ms，8530 ms 内提交 228 帧、丢弃 0 帧，播放头前进 408960 个采样帧。最新 2 秒图层 48 帧，224 个回调时间均为 0。测试结束回到原桌面。覆盖本地交互，不替代原厂宿主实连、实体手指或系统层触控驱动。

## 2026-12-15 · 方案、设备和会话入口

2026-12-15 14:06（上海）｜I02–I04 Web｜在临时站点与独立目录运行 `npm run build:web`、`npm run test:mapping:web` 和 `npm run test:ui`。Chromium 文件选择器读入 v1，迁移成 v2，验证损坏与过高版本不覆盖旧库、分类搜索、无结果、外部预览、复制、本地改名、应用及真实下载读回。拖到 (0.72, 0.40)，半径 0.12、缩放 1.25，480×915 和 1280×800 两次按画面相对位置与直径核对。清空取消保留原稿，清空保存重开为零控件，编辑未发送按键。保存失败可重试。

故障复现时，模拟本地存储写入失败，删除当前方案会错误地关闭映射。将停用操作移至成功写库后，失败时重试前仍能从同一位置收到 A 的按下和抬起各一次。删除成功后重开选择首项且映射关闭。连续复验通过。宿主接收键鼠与原协议链路按 I01、I05 等另验。

2026-12-15 14:04–14:06（上海）｜D01、D05、S02、S03、S06 Web｜`npm run test:devices:web` 用两个回环目标验证连接、拒绝握手、重复刷新、恢复、选中地址及已连接分组，旧插件隐藏快捷入口。没有重复卡片或凭据串用。`npm run test:shortcuts` 使用真实测试插件与两个 Chromium 页面，搜索、添加、重排、移除、权威更新、并发编辑冲突、取消与确认放弃、占用和断开隔离通过。启动与辅助唤醒仅写入测试记录，实际动作按 D04、D12 另验。

`npm run test:mapping:web` 通过。拖动吸边与四视口边界、重开后侧别、固定入口、三种显隐设置及映射开关均按预期。首次引导包含拖动、双指、右键、映射，分别测试跳过、主动再看、完成及再次进入。仅让测试站点的浮钮偏好写入失败，当次隐藏生效，页面提示未保存，重开恢复原设置，再次写入和重开通过。回环未收到由浮钮或引导产生的远端按键或鼠标。

2026-12-15 13:57（上海）｜P4–P6、I07、I11、I15、F04、F06｜SM-N9500 独立版 SHA-256 `27a84b52f7f54710c4d42522bb9e329f398be524b97fbc455b7e9f274740014f`。启用 VD_PHONE_INPUT、VD_PHONE_LAYER 运行 `npm run test:android:workflow`。首个 MediaCodec 提交上界 650 ms，8500 ms 内提交 226 帧、丢弃 0 帧，播放头前进 400320 个采样帧。222 次回报时间均为 0，最近 2 秒由 SurfaceFlinger 核对呈现 48 帧。映射区 1916×630 → 902×630 → 恢复，双指共用 Ctrl、宏中断、中文提交序列 0 1 2 2 3 4、长按释放与仅观看通过。插件文件在 131072 B 暂停，内存显示驱动切换后继续，双向各 1048576 B 校验一致，私有缓存、临时端口和标记清除，原映射库保持原状。14:07 内屏按原 600 秒设置自然熄灭，启动器在前台，正式包未变，系统共享为空，独立包已退出且无录音操作。

## 2026-12-15 · 原协议音频本机收发与媒体专项

2026-12-15 13:54（上海）｜P1.2、N10、S12｜Linux 上 `npm run test:protocol` 校验公开音频事件，`npm run test:discovery:local` 明文和 AES 加密各 6 包、各 11520 B，逐包一致。SM-N9500 Android 9 独立包 SHA-256 `27a84b52f7f54710c4d42522bb9e329f398be524b97fbc455b7e9f274740014f`，空闲检查通过后使用 `VD_PHONE_DIRECT_AUDIO`、`VD_PHONE_MAPPING`、`VD_PHONE_LAYER` 配合 `npm run test:android:idle`。先关闭插件播放和连接，再用同机两个真实 NetAudioClient 连接临时回环，正式 Listen、OnAudio、AudioTrack 链路在两种模式均通过。拒绝负数、零、非 4 倍数和超过 1 MiB 的长度，未产生播放对象。每轮 140 包 × 1920 B，首包静音，其他按序改变采样最低位，逐包比较，轨道音量为零。

| 模式 | 已接收 / 已写入 B | 停止前播放头采样帧 | 总用时 ms |
| --- | ---: | ---: | ---: |
| 明文 | 268800 / 268800 | 31680 | 2430 |
| AES | 268800 / 268800 | 32640 | 2390 |

播放头为取样时进度，没有等尾部缓冲全部播完。插件回环另测首次 MediaCodec 提交上界 530 ms，8510 ms 内提交 228 帧，播放头增加 400320 个采样帧，最后 2 秒图层 49 帧。8 帧触点、41 条键鼠与方案库通过。两轮独立音频会话分别释放，端口和测试标记清除，手机回桌面，投影为空，未开麦克风。此次未连接 Windows。11:16 的两次真实直连仍为实写 0 B，旧探针无法判定实际接收量。真实宿主音源、接收与可闻播放及同步仍须在同一轮验证。

复现时先安装独立验收包，在确认空闲且具备本轮亮屏许可后，向已有 `test:android:idle` 增加与 ADB 序列号相同的 `VD_PHONE_DIRECT_AUDIO`。它可与 `VD_PHONE_MAPPING` 及 `VD_PHONE_LAYER` 一起使用。只测试独立应用内的音频数据，排除真实宿主、录音和耳听判断。

2026-12-15 13:47–13:54（上海）｜N02–N08、N12、S07–S09、S13｜`npm run test:media:route`、IPv6、`npm run test:media:loss`、原生 `--native` 及平板 `--tablet` 五组通过。WPF 接收器在 Linux 的 IPv4 直接与自动回退均接收 24 个样本，IPv6 直达 25 个样本，均有非静音 PCM。Chromium 直达 → UDP → TCP → 直达四段分别呈现 48、55、45、54 帧，重连与画中画回退通过。浏览器丢包 0 → 5.9% → 0，目标 1.5 → 1.125 → 1.5 Mbps，实收 1.81 → 1.51 → 1.82 Mbps。共享 WPF 接收器丢包 0 → 4.6875% → 0，实收 1.780 → 1.646 → 1.861 Mbps，374 个视频样本和 2645760 B 音频。平板模式和双指释放复验通过。合成源没有随目标重编码，不能等同于外网画质及真实显卡表现。

13:54–13:55｜P7｜无并发构建时连续三轮 `npm run test:timestamps:browser`，各 100 帧，原阈值全部通过。30 / 5 / 60 帧档中位间隔分别为 33.679–33.700、200.606–200.850、17.495–17.764 ms，静态间隔 2.001328–2.005297 秒。保留早期一次并发失败记录。

## 2026-12-15 · 摇杆与方向输入回归

2026-12-15 13:47（上海）｜I08、I13、I14｜共享运行时旧版 `npm run test:key-mapping` 可复现右侧图标误命中，修订后 `npm run test:mapping:web` 内含 .NET 与 Chromium 均通过。真机独立包 `6f4aad18…` 在桌面空闲、内屏已关时按授权短暂点亮并完成 `VD_PHONE_MAPPING` 与 `VD_PHONE_LAYER` 回环。固定和自由切换保留四键编辑，验证中心死区、方向斜向上加右及逆序释放、第二指竞争、首指跨屏右移、右侧图标透传、重叠 Q 和缩放开关。41 条键鼠、8 帧触点逐项核对，首个 MediaCodec 提交上界 440 ms，8520 ms 提交 226 帧，PCM 播放头增加 408960 采样帧，最后两秒图层 50 帧。独立包退出、回桌面、测试端口和标记清除。仍需外设、真实宿主输入与 WPF 实窗。

2026-12-15 13:36–13:46（上海）｜P7 Client｜23 组退出 0。构建 Client.Core、win-x64 WPF 及 Web 单页，执行 `npm test`、协议依赖、回环发现、输入、映射、视频选项、原生接收、UI、浏览器映射、快捷应用、设备库、启动超时、剪贴板、文件、协助、会话安全、显示、批注、媒体质量、合成共享及 Android LAN 离线检查。共享触点的十指上限、槽位复用和旧流错误隔离通过。第 10 组已覆盖新的横跨中线图标用例，稍早的 WPF 构建需在摇杆更新后再测。时间戳、真实手机、原协议音频收发、弱网和授权媒体中转分开列证。

## 2026-12-15 · 平板多点与原生方案库

2026-12-15 13:36（上海）｜I02–I04｜SM-N9500 API 28，独立调试包 SHA-256 `3aac84fb9293be66dbd2ef86b4ae369949b0680d8ac777953a060a820e085193`，`VD_PHONE_MAPPING`、`VD_PHONE_LAYER` 执行 `npm run test:android:idle`。使用 CacheDir 随机空目录，验证 v1 旧文件保留，新建后取消没有写库。实际编辑控件拖动 0.50 → 0.70，半径 0.07 → 0.08。用同名目录令本轮写入失败，编辑状态和原选择未变，解除后原草稿重试成功。重载、导入分类、编辑外部项清空再取消（逐字节核对、显隐和选择不变）、复制、改名、删除、损坏文件拒绝覆盖均通过。编辑无键鼠事件，平板 8 帧与键鼠 33 条回环顺序通过。缓存测试目录余 0，原独立包方案库前后均不存在，正式 APK 摘要未变，返回原桌面。WPF Release 构建通过，实窗及系统文件选择器另验。

Android 9 SM-N9500 独立验收包 `5d3bbf79…` 通过 `VD_PHONE_MAPPING`、`VD_PHONE_LAYER` 和 `npm run test:android:idle`。点开启后验证实际工具栏收起，再向本进程视频控件投递单指、双指、移动、保持、两次抬起与新手势取消，共 8 帧，重开工具即退出。对端回环逐帧比对触点、坐标和标识，未混入鼠标。合成音频 8520 ms 前进 405120 个采样帧，提交 226 帧，最后 2 秒独立图层 49 帧。系统回调的 222 个时刻为零，界面继续显示未知。没有录屏或启用麦克风。

2026-12-15｜S07、I14、N01｜`npm run test:media:route -- --tablet` 使用隔离的真实插件和触点记录替身。共享原生触控与 WPF 接收器收 41 个 H.264 样本及 207360 字节音频，Chromium 呈现 24 帧、接收 61440 个音频样本。双指相向移动、保持、抬起、取消，旧视频标识拒绝且不影响新手势。浏览器命令收 4 次确认，无重复鼠标。两端各走一轮正常收尾和取消。未使用 Windows 系统触摸设备。

2026-12-15 13:03–13:10（上海）｜P5、P6，S09、S13、N08、N12｜`npm run test:media:loss -- --native`。Linux 隔离命名空间中运行 WPF 正式接收器、插件和合成音画。原连接 456 帧 H.264 样本、3383040 B 非零 PCM，首段尚无 RTCP 报告时丢包显示未知。随后基线、局部损失、清理后 3 个采样中，视频净荷为 1.78 / 1.64 / 1.86 Mbps，到达抖动为 0.39 / 0.23 / 0.33 ms，RTCP 区间丢包为 0 / 5.47% / 0，触发后解除丢包提示。无桌面采集，未测真实硬件与用户端到端时延。

`npm run test:media:route` IPv4 直达、UDP/TCP 中转、切回及取消、阻断 UDP 自动回退通过。IPv6 首次在计量窗口未满时断言速率失败，补齐采样等待后 `-- --ipv6` 通过，WPF 收到 27 帧和 103680 B PCM，1.31 Mbps，Chromium 24 次回调。网页弱网复测区间损失 5.5%，最低目标 843750 bps，清除干扰后 91610 ms 恢复至 1500000 bps，始终 1 个 Peer。此前一次 50019 ms，两次降档深度及负载不同。WPF 编译通过，另需 Windows 实际窗口检查。

2026-12-15 13:05–13:16｜P7｜客户端第二轮共 24 组，22 组首轮通过。`npm run test:ui` 首次卡在会话安全自测的首个状态应答，移除 90 / 170 ms 的固定调度假设，改为等待实际状态通知，重测通过原生共享用例与浏览器四种视口；`npm run test:security` 另过。正式会话时限未改。`npm run test:timestamps:browser` 并发执行首轮 30 帧中位间隔断言失败，独立重跑通过，未更改阈值。100 帧，30 / 5 / 60 档中位间隔 33.503 / 200.554 / 17.457 ms，静态空档 2.002663 秒，稳态实际发送和媒体时长 7.219514 / 7.220850 秒。首轮具体原因未证实。移动共享仅用本机合成源。原厂入口仅 `test:android:lan -- --check` 离线检查。此轮早于平板模式，新增范围单列。

2026-12-15 12:59–13:02（上海）｜P1.1、P2.1、P3.2、P6｜SM-N9500 Android 9 独立版 SHA-256 `497c293144e96f393f77509dae9aa9412d0a9a1a19620eb54489d7d1693188fa`。使用带授权到期与暂失处理的客户端和网关，依次在 Relay 运行 `npm run test:android:original -- --check`、空闲真机直接与反向、`VD_PHONE_TURN=udp`、`VD_PHONE_TURN=tcp`。本轮使用普通有效测试配对，到期回收另测。每组错误指纹均拒绝，6 条新连接均核对真实 ICE 路径，发现与 hello、四路各 32769 B 随机回声、半关闭通过。

| 信令及路径 | 建链 / 完成 ms | 路由计数 |
| --- | ---: | --- |
| 直接、反向直达 | 5730 / 7060，6130 / 7680 | 手机 UDP 共发 300507 B、收 300432 B |
| 反向直达、手动 UDP 中转、切回直达 | 6480 / 7930，5810 / 6960，4560 / 5590 | TURN UDP 发 161636 B、收 163452 B |
| 反向自动 TCP 中转 | 29160 / 30340 | 丢弃直达 UDP 12 包和中转 UDP 25 包，UDP 转发 0 B，TURN TCP 发 161632 B、收 163452 B |

中转计数含开销。只连接本机隔离测试宿主，未访问真实 Windows，未改手机网络和设置，保留原有 9 条 ADB 转发。返回桌面，验收包已退出，正式 APK 摘要不变，系统共享为空且验收包无录音记录。真实异网和原厂聚合音画另验。

2026-12-15 12:55–12:59（上海）｜P4–P6｜同一独立包 `497c293144e96f393f77509dae9aa9412d0a9a1a19620eb54489d7d1693188fa` 运行 `test:android:workflow` 的 VD_PHONE_INPUT 与 VD_PHONE_LAYER。视频提交 226 帧，播放器报告丢弃 2 帧，最近 2 秒图层 49 帧，播放头前进 408960 帧。映射区 1916×630 → 902×630，组合与宏取消释放通过，中文提交序号 0 1 2 2 3 4，Tab 九次按下、一次弹起。插件传输在 131072 B 暂停，临时显示器替身结束后恢复，双向各 1048576 B 验证及清理通过。`test:android:ink` 首轮因二次检查显示近期交互在启动前取消，重新满足 120 秒空闲条件后复测，双向笔迹、清除及输入隔离通过，五秒过期检查偏差 30 ms。未对 0 ns 回调推算帧率。

2026-12-15 12:57（上海）｜P3.2、N05–N08｜第 5 轮，保留暂失会话后，Relay 目录 `npm run test:tcp:original-turn -- --duration 3900`。本机隔离双 NAT 丢弃直达和 TURN 的 UDP，实际选择 TCP 中转。发现和 hello 成功，持续 3900.4 秒，四路随机回声逐块相等，半关闭和两侧路由计数通过。网关续验 260 次，TURN REFRESH 成功 14 次，记录到 10 次 438。客户端累计 CPU 402.00 秒，RSS 104 → 138 MiB。此轮没有发生暂失，暂失后恢复另由受控隔断覆盖。并发运行了其他试验，各轮负载有差异。保留此前 2802.3 秒未知取消与 2077.9 秒暂失立即断开两条失败记录。

| 流 | 单向字节 | 往返次数 | 平均 / 最大往返 ms |
| --- | ---: | ---: | ---: |
| Video | 618940872 | 18888 | 204.8 / 505.3 |
| Audio | 63559680 | 33104 | 113.3 / 499.9 |
| Input | 1900992 | 29703 | 106.4 / 480.9 |
| Messaging | 1991680 | 7780 | 106.2 / 405.1 |

2026-12-15 12:55（上海）｜P4、P6，I05–I07、I09–I10、I12、I14｜SM-N9500 Android 9 独立版 `497c293144e96f393f77509dae9aa9412d0a9a1a19620eb54489d7d1693188fa`，`VD_PHONE_MAPPING`、`VD_PHONE_LAYER`、`VD_IDLE_PHONE`、`VD_WAKE_AUTHORIZED` 均指定本次获准设备，执行 `npm run test:android:idle -- <ADB序列号>`。向实际映射控件派发应用内触点，隔离插件回环收到包括 F11 / F12 分界的 33 条事件，顺序与内容逐条一致。

- Ctrl、左键、X1、X2 同按后逆序释放。中键拖动收到 (20, 4)，取消后释放。两个单向键和双向控件合计收到 +120、−120、+120、−120。
- 局部和全局灵敏度叠加后，两次视角位移为 (24, −12)、(−18, 4)。越界返回无跳动。双指右键、取消恢复倍率、隐藏释放锁定、列表与轮盘子项和定时单击通过。
- 图层最近两秒呈现 48 帧，播放头前进 405120 采样帧。测试包映射库前后均不存在，临时标记已移除，已退出并返回桌面。仅验证合成触点到插件消息，仍需实际多点触控、外设和原厂 Windows 输入反馈。

2026-12-15 12:45–12:51｜S08、S09、S13、N08、N12｜`npm run test:media:health`、`npm run build:web`、`npm run test:media:loss`。隔离 Linux 命名空间内 Chromium 与插件真实 WebRTC IPv4 直达，固定合成关键帧与 PCM。首轮核对降档后上调，第二轮收紧到恢复初始预算。只对临时地址间部分大 UDP 包施加损失。始终为同一条 Peer 连接，取消规则后 50019 ms 恢复预算，画面回调继续到 1511。合成关键帧不会随目标重新编码。

| 指标 | 初始 | 丢包阶段 | 恢复 |
| --- | ---: | ---: | ---: |
| 视频接收 Mbps | 1.84 | 1.64 | 1.80 |
| 区间丢包 | 0% | 5.2% | 0% |
| 宿主控制目标 Mbps | 1.50 | 1.125 | 1.50 |
| 页面丢包提示 | 无 | 出现 | 消失 |

Android 9 独立包 `daac8830622f`，`VD_PHONE_TOOLS` 与本轮已授权设备序列号一致，执行 `npm run test:android:idle`。真实默认网络回调注册成功，在应用内以合成计量状态验证按量提示、临时免计费、换路、旧网络丢失与旧回调通过。方向复原、直接和相对输入、停止与退出通过。未切换蜂窝数据，也未测试用户实际计费网络。

2026-12-15 12:35–12:41｜P2.1、N01、N09、D06。Relay `npm test` 14/14，`npm run test:directory:interop`、`npm run test:directory:ipv6` 通过。覆盖 v1 / v2 兼容、v3 存取和错误格式、只读、换证保留截止、配对缩短、签名和 TURN 时限、两端空闲反向连接到期关闭、过期隐藏地址、重授与原生本地时间显示。

第一次跨端验收错误启动了旧的独立宿主程序，未到截止就断开。用当前源码 `npm run build:browser-media` 后复跑 `npm run test:udp:original-gateway`，三种手动降级到五通道回收分别为反向 20 ms、直连监听 7 ms、只签名续验 14317 ms。到期自动关闭的监听和只签名续验分别比截止晚 3 / 2 ms，重连拒绝、UDP 与四个 TCP 端口均能重新绑定。脚本已补宿主增量构建。实际部署的主机时钟、已签发凭证撤销和独立安全评审另验。

## Android 9 真机画面、批注和浮动入口

2026-12-15 12:17–12:33｜N08、S13、P6｜Android 9 SM-N9500，独立 ARM64，OMX.qcom.video.decoder.avc，640×360 / 24 fps 合成回环。严格模式在实际出画时仍报缺少可用时间戳。显式使用单调时刻释放的对照试验 226 次提交、116 次回调，全部回调纳秒为 0，末 2 秒图层 26 帧。保留原有布尔释放，最终版本两轮各 228 次提交、224 次通知，时间均为 0，最近 2 秒系统图层分别 49 / 50 帧，音频播放头前进 405120 / 408000 个采样帧。没有可交叉比对的有效渲染时间，界面标记未知；以上来自独立图层和本地计数，不代表真实宿主的帧率、实声或端到端延迟。

`npm test` 验证无时间样本、重复、乱序、批量、过期、容量和重建，`npm run test:timestamps:browser` 通过。验收版 `VD_PHONE_LAYER` 对照最近图层，`VD_PHONE_RENDER` 严格要求有效时间戳（该机未通过），`VD_PHONE_STAMP` 仅供独立包回环对照。标记值都必须等于获准设备序列号。

2026-12-15 12:32–12:33｜S15、C07、N11、P6｜`npm run test:android:ink`，ADB 独立包 SHA-256 前缀 `facdd8adfc90`、Chromium 和隔离真实插件。原用例两次卡在计时附近，其中第二次已定位旧入组定时器。修复后连续两次入组，手机在缩放后空白区域无笔迹，两条有效批注消息形成一条线。浏览器核对中点后画回，手机绘制透明笔迹层验证两处颜色，清自己保留他人。两次都在五秒截止后 10 ms 内确认消失，未出现 input.send，退出和回原桌面通过。原生共享端与双 Chromium 的 `npm run test:annotations` 亦通过。视频为两端各自的合成源，触点为包内事件，未读取设备屏幕。

2026-12-15 12:32｜S02–S04、S06、P6｜同一 SM-N9500 独立包，`VD_PHONE_TOOLS` 与授权设备序列号一致，`npm run test:android:idle`。首次引导跳过、点击控制中心、映射开启隐藏、始终隐藏再用固定按钮恢复、越界拖动、取消和对话框夺焦期间放弃拖动通过。可用宽度 1774 → 760 → 1774，保持右下角及同一会话，方向复原后继续提交。验收前后原工具偏好均不存在，临时偏好为 0。使用本应用控件事件，未验证实际手指和 Windows 窗口。

需空闲且已获准的设备。使用 `VD_IDLE_PHONE` 指定序列号，只有已获准临时点亮时才提供同值的 `VD_WAKE_AUTHORIZED`。使用 `VD_TEST_CHROMIUM` 指向测试浏览器。无需系统投影和录音授权。独立包输入挑战用后删除，结束只移除本轮端口。已安装的正式包 SHA-256 前缀仍为 `953880fbb78b`，原 9 条端口映射保留。

2026-12-15 12:05–12:10（上海）｜I15、P4、P6｜SM-N9500 Android 9，在专用包使用 VD_PHONE_INPUT、VD_IDLE_PHONE、VD_WAKE_AUTHORIZED 各指定当前获准设备后执行 `npm run test:android:workflow -- <ADB序列号>`。修复前回环收到的序号 0 2 2 3 -1 4，缺单独结束组合产生的 1，-1 为非期望的旧连接消息，退格收到两次。修正后在独立包 SHA-256 `ea26fff15bfdc1947a2d7095c40a4b3c7197b046a4bf1951a1794beb7e957070` 收到 0 1 2 2 3 4，保留有意重复，退格和回车各按放一次，Tab 长按收到 9 次按下和唯一的释放，取消后无后续按键。首帧提交上界 560 ms，图层 126 条呈现跨度 5211 ms，8520 ms 内播放头前进 407040 帧，累计提交视频 226 帧，播放器丢弃 0 帧。映射、旋转、宏取消与文件复验通过。仅构造本应用的输入连接，不代表真人操作系统键盘或真实 Windows 中文上屏。

2026-12-15 12:10（上海）｜P1.1、P6、N01、D07｜同一独立包 `ea26fff15bfdc1947a2d7095c40a4b3c7197b046a4bf1951a1794beb7e957070`，运行 `npm run test:android:form -- <ADB序列号>`。从设备页验证空地址阻止普通直连且可进入 UDP 聚合，默认不反向，反向切换使地址不可编辑，切回时取消强制中转。空地址、无效指纹和未选证书均未创建连接。每次尝试及断开、应用转到后台均清除了口令框。测试使用合成占位，不打开系统选证器，不改设备库，已回桌面。

2026-12-15 11:58–11:59（上海）｜P3.2、P6、N02、N05–N07、S14｜SM-N9500 Android 9 独立包 `f45a1d6979b6d12dd8b1f9621f8b355740daa997dd0b827d340a9fdb555e7ea0`。在 Relay 目录运行 `npm run test:android:original -- --check` 和真机入口，分别使用 VD_PHONE_TURN=udp 与 tcp。手机同一内网经真实目录、插件、coturn、临时 TLS 身份及双向认证，不连接原厂宿主。每轮验证路径标签和 ICE 候选、97 / 211 B 两次发现与 hello，以及四路 TCP 各 32769 B 随机内容与半关闭。

- 手动使用一次性重连参数，反向直达、UDP 中转、切回直达的建链 / 完成依次为 6340 / 7500、4880 / 5870、4270 / 5740 ms。手机仅在中转端口实际发送 161408 B，接收 163324 B。三轮 UDP 总发送 461701 B，接收 463514 B。
- 自动回退时，入口仅丢弃手机 12 个直达和 25 个中转 UDP 包，转发 UDP 为 0，分别出现两段 ICE 超时，随后 TCP 中转 26640 ms 建链、27780 ms 完成，手机向中转端口发送 161412 B，接收 163324 B。计数含协议开销。
- 两次错误指纹均拒绝，手机已返回原桌面。ADB 仅控制专用测试包和一次性身份，不传输上述媒体数据。未改变设备网络配置，未启用共享、录音或全局输入。此为实际 Android 传输层联验，连接 UI 操作、真实音画和异网 NAT 另验。

2026-12-15 11:53（上海）｜P1.1、P2、P6，N01–N02、N05、N09｜Android 9 SM-N9500 独立包 SHA-256 `e11272784fc10f604bdb5f7950051b2be45f55766ad9750df5b6d888bb82e4b3`，Relay `npm run test:android:original -- --check` 先核对隔离空间，随后以 VD_IDLE_PHONE 和 VD_WAKE_AUTHORIZED 分别指定已授权设备，运行 `npm run test:android:original -- <ADB序列号>`。错误网关指纹拒绝，正确指纹下直接信令耗时 5840 ms 建链、6940 ms 完成，反向信令留空宿主 IP，4620 / 5630 ms。两次实际选择 UDP 直达，各通过 UDP 两个数据报、四路 TCP 各 32769 B 随机双向回声及半关闭。手机到本机隔离入口记录 2 条网关 TCP、3 条目录及反向 TCP，UDP 实收 301030 B、实发 300952 B，含协议开销。ADB 仅做状态和一次性测试身份交付，数据流经私网。退出回原桌面，原有 9 条转发保留。此轮只验证生产设置解析、认证和传输，未检验原厂宿主、证书选择器、真实远端音画与手势。

2026-12-15｜N06、N07、P3.2｜双 NAT 中 `npm run test:udp:original-recover` 仅隔断媒体 10500 ms，保留目录和信令。两端均从 connected 到 disconnected 再回到 connected，13802 ms 内恢复，沿用原端口，四路各双向 32769 B 及半关闭通过。`npm run test:udp:original-lost` 持续隔断，16642 ms 后最终失败，四路本机端口拒绝新连接。两次均使用同一版 ICE 判断，未更改授权和信令时限。

2026-12-15｜P5、F08、F09、S05、S12｜共享原生端、WPF 与 Android、Web、RemoteGamepad 工作区增量。Streamer `npm run build`（net471、net10.0）和 `npm test` 734 项通过，客户端 `npm run test:security`、`test:assistance`、`test:display`、`test:ui`、WPF 编译和 Android 独立包编译通过。两个 Chromium 页面与共享 .NET 客户端连接隔离的真实插件，系统接口用内存替身。验证无许可、取消、等待超时、旧回执和迟到的发送异常、本地同意及撤销、静音前状态、原设备恢复、设备变更、手动恢复不重复写入、重连无继承、锁屏请求和实际已锁的区分。未在真实 Windows 上锁屏、改静音或执行解锁，实际交互登录、端点热插拔和界面联验仍待授权。

2026-12-15 11:40（上海）｜P4、P6，I07–I08、I11、S01、S04、S09、S12–S13｜SM-N9500 Android 9 独立包 `004420c9f4e32cb6e1ea5dc7391b89c21bf4e20e8b1297efc273967ba373683e`｜为已授权空闲设备设置同值的 VD_IDLE_PHONE、VD_WAKE_AUTHORIZED、VD_PHONE_RECOVERY，再执行 `npm run test:android:workflow -- <ADB序列号>`。合成回环仅认证一次、启动三次、停止至少两次。仅音频等到 40130 ms 报「未收到视频数据」，不完整视频等到 15100 ms 报「未输出首帧」。同连接再次启动到首次提交 1070 ms，SurfaceFlinger 126 条呈现跨度 5227 ms，播放头在 8520 ms 内前进 387840 个采样帧，已提交 228 帧，播放器丢弃 0 帧。组合键、旋转恢复和仅观看通过。固定与自由摇杆各收到 D 按放、回中、A 按放，宏中断只收到 F 按放，等待超过第二步仍未收到 G。再次通过 131072 B 暂停、模拟副屏、双向各 1 MiB 及缓存回收。保留原应用、映射库和 9 条 ADB 转发，退出回桌面。未录屏、未开麦克风，不代表真实外设和 Windows 声音已验。

2026-12-15｜P1.2、P6｜`npm run test:discovery:local` 通过回环临时源端口、静态身份恢复、握手取消、加密与明文 TCP 延迟监听，WPF 和普通 Android 编译通过。`npm run test:android:lan -- --check` 离线验证授权时段、账号定位、分轮去重与历史格式兼容。新格式区分 PCM 接收与实写，旧数据不能推断接收字节。未再次连接 Windows。

2026-12-15 11:32（上海）｜P4、P5、P6，I04、I07、I14、F04、F06、S10、S11｜Android 9 SM-N9500，独立包 SHA-256 `efacb05ed21a9eeaf5c6dd42f57a41e21bf2757e1d3a6bafe9baf32d014446d6`。在手机空闲时运行 `npm run test:android:workflow`。仅用内屏，本机合成图、低音量测试信号和隔离插件。MediaCodec 首次提交上界 4700 ms，SurfaceFlinger 126 条记录跨度 5096 ms。8510 ms 观察段播放头前进 406080 采样帧，累计提交 228 帧，播放器报告丢弃 0。

向应用映射控件派发两指，回环接收按下 Ctrl、A、B，释放 A、B、Ctrl，共用 Ctrl 只按下一次。编辑取消和仅观看无额外按键。再次按住 Ctrl+A 并改变当前活动方向，映射区实际从 1916×630 变为 902×630，方向复原后视频继续，按键已释放。无全局触控注入，未验物理触控硬件。随后释放合成播放器，在同一手机新连隔离插件。上传在确认 131072 B 后暂停，在内存显示驱动上创建 1280×720、切到 720×1280 并回收，恢复上传。双向各 1048576 B 比对一致，私有下载临时文件清理，手机映射库摘要一致。原 9 条 ADB 转发保留，未访问手机公共文件或真实 Windows，返回启动器。

2026-12-15 11:16（上海）｜P1.2、P6、N10、S12、S13｜Android 9 SM-N9500 真机，内屏，192.168.1.6 经 eth0 直连 192.168.1.61 现有部署。独立 arm64 v4，SHA-256 `1b8b1a96b47ceca7bed44fd486f1b65d7edf0c589b9518413031d365f58b3d1d`。原应用摘要保持 `953880fbb78b0cb6778951be84fd4dc8181996f848b6a2dbc1d61e5012491724`。只用原协议，关闭辅助插件、投影、麦克风和用户输入。未修改 Windows 配置。

前两次预试停在首帧前。先在进程内见 OAEP 错误，改用单目标临时端口后不再见同样错误，仍无首帧。再把四路建立时序改为准备通道及回调后单次 hello 并等待全部连接，两轮均实际出画。不能据此认定先前错误只有一个根因。

| 轮次 | 四路及画面 | 首次提交上界 | 到达与提交 | 系统实际呈现采样 | 音频和输入 |
| --- | --- | --- | --- | --- | --- |
| 1 | 四路已连接，H.264 1280×800 | 3414 ms | 10.806 秒到达 79 帧，提交 79 | 66 条时间戳覆盖 9490 ms | PCM 写入 0 B，播放头 0，发出相对 X +1、−1 |
| 2 | 完全释放后重新连接同一目标，H.264 1280×800 | 2033 ms | 10.488 秒到达 75 帧，提交 75 | 同一 SurfaceFlinger 图层的 127 条记录覆盖 23005 ms，跨两轮 | PCM 写入 0 B，播放头 0，未发位移 |

视频到达速率约 7 帧/秒，未做高动态性能测试。第二次采样含前轮历史，127 不能作为第二轮的单独帧数。授权范围内仅计数，未保存画面或声音。两轮均关闭，回到原桌面，无测试进程、反向端口、临时探针、投影或录音记录。无真实音频样本或独立宿主端光标证据，不能判有声、同步或主机输入效果通过。

2026-12-15｜S10、S11、F06、C07｜宿主 `npm test` 通过 711 项，含初始化失败后同连接重建、外屏在初检与稳定枚举之间拔出、归属丢失、原厂屏冲突、取消、断线与退出。客户端 `npm run test:display`、`npm run test:ui` 通过。共享 .NET 端与两页 Chromium 连接一次性回环插件，实测 1920×1080 → 1080×1920，取消不会中止上传，确认先等暂停，恢复先等副屏回收，200000 字节与临时收件箱逐字节核对，其他授权的收件箱没有该文件。伪成功、超时和旧会话回执不产生新状态。WPF 与 Android 零编译错误。显示服务为内存替身，未操作真实驱动，尚无实际副屏采集和 DPI、旋转及输入热点的实机结论。

2026-12-15｜C07、S15、N11｜Linux master 增量。宿主 `npm test` 连续两轮各 691、690 项通过，新增覆盖房间容量、错误授权、不能由批注获得控制、重入、隔离、撤权和限频。客户端 `npm run test:annotations` 真实回环插件与 .NET 共享会话、两个独立 Chromium 进程互传通过。两页使用 640×360 合成视频，不连接真实桌面。验证黑边无落点、归一化位置实际像素、改变窗口大小、他人笔迹保留、五秒过期、画笔无 input.send、原生退出和末人离开后旧码失效。`test:ui` 原生共享状态、四视口浏览器及编译通过。Android、WPF 窗口与触控实机、不同系统的同屏视频联验仍待安排。

2026-12-15｜S15｜修复普通 Android 对测试专有 Submitted 的引用后，`npm run build:android` 普通与独立 arm64 均 0 错，独立包 0.4 (4) 签名与 provider 检查通过。独立 APK SHA-256 `877035963c1ad2ce5c5a527befa563d7f2e594294a2cd959a1914eec5fc42d23` 仅构建，未覆盖真机证据。

2026-12-15｜S15、F07、S04｜`npm run test:media:route` 隔离 Chromium，真实 WebRTC 直达进入与退出系统小窗，38 个帧回调、同一个连接及视频流继续播放。另测未提供与拒绝。直达、选 UDP/ TCP 中转、回直达和阻断 UDP 自动回退首帧分别 7780、2728、4303、2384、22472 ms，取消后无重试。合成帧与音频，同机并行负载非性能基线。`test:ui` 四视口和 `test:clipboard` 针对小窗的输入释放、长按终止、禁止主动发送、已收到文本不复制、异步读取逾期失效以及恢复后复制均通过。宿主 `npm test` 667 项通过，WPF 构建通过。

2026-12-15｜P2.1、N07、D07｜master 增量。`npm run test:directory:interop` 实测回环 TLS 无响应在 10002 ms 报建立连接超时，主动取消独立返回。`npm run test:udp:original-gateway` 网关停滞 20003 ms，无错误回退。反向降级 24 ms、宿主监听直接信令 4 ms、兼容签名续验 14267 ms 后五通道回收。`npm run test:ipv6:original` 双网卡、候选排除、指纹校验、进度和 IPv6 五通道通过。上一轮 TCP 取消发生在诊断改动之前，现有结果不能确认历史中断根因。

2026-12-15 10:29｜ADB 真机自然熄屏通过。原超时 600000 ms，内屏最后活动 602.226 秒后显示 OFF，之前只读核查为原桌面、投影 null、独立活动 0。未改显示设置、未再次确认共享。

2026-12-15｜S15、S07、I14、N11｜在同一台 SM-N9500 独立版 0.4 (4) 单独执行 `VD_IDLE_PHONE=192.168.1.6:5555 VD_PHONE_PIP=192.168.1.6:5555 npm run test:android:idle -- 192.168.1.6:5555` 通过。间隔 125 秒复查无锁屏、通话和播放。只在内屏原桌面恢复已验证的系统 pinned 任务，不改外屏或小窗权限。合成源首个 MediaCodec 提交上界 480 ms，SurfaceFlinger 5229 ms 内呈现 127 帧，8500 ms 播放头前进 401280 采样帧，视频提交 226 帧、丢弃 0。小窗继续提交 60 帧并屏蔽输入，复用原连接与窗口还原，直接、相对、虚拟鼠标、仅观看、停止释放和回桌面通过。此轮没有申请录屏。合成源和播放头数据不能证明真实宿主音频、输入效果或端到端延迟。

### 真机手机主动共享

2026-12-15｜D09、F11、N11｜SM-N9500 Android 9 arm64，ADB 独立版 0.4 (4)，SHA-256 `ca69be463bde6390a2fd8560251969d401c3f1d0453fe90b9499cd47bc6db2bf`。原正式包版本号仍为 1，前后 APK SHA-256 一致，未启动或读写正式应用数据。空闲时短暂唤醒内屏，外接屏不切换。前两次只定位窗口，未点允许。检测内屏 2220×1080 横向、带终端的系统 UIAutomator 获得完整节点，核对独立活动和系统按钮后只点了一次单次确认。未运行备用 Java 查询，已从脚本移除该路径。

客户端 `npm run test:mobile -- 192.168.1.6:5555` 的真机共享段通过。仅私有标记、端口反向转发与内存邀请。MediaProjection 实际采集测试页，校验色块内部后只发 240×122 样本，回环 Chromium 解密并逐块核对四色通过。自发出单次确认到观测首帧上界 1136 ms，收到 0 秒音频，未申请麦克风、无障碍或悬浮权限，没有保存画面。接收端主动停止后，实测系统投影为 null，前台服务和本轮端口已释放，回到原桌面。单次许可已使用，不重新申请。该结果不能替代整屏持续共享、其他系统版本、真机录音及其他可选权限验收。

### 主动共享隔离验收

2026-12-14｜D08、D09、F11、N11｜客户端 `npm run test:mobile` 通过。独立回环插件与 Chromium 拒绝非管理身份、重复加入和撤销后的旧邀请，篡改密文立即停止，.NET 端合成 160×90 红色测试帧、PCM、认证续约及接收页离开前台停止通过。独立 Android 9 x64 模拟器拒绝系统授权后无服务，允许后接收 540×960，点击至观测首帧上界 3661 ms，抽样 222 个色阶，手机与接收者分别停止，服务与投影清理通过。未在真实设备上采集麦克风或操作辅助功能。

### 协助接管

2026-12-14｜D10、D08、F11｜宿主 `npm test` 667 项检查，旧列表变化、非接待者、部分释放、释放异常、协助占用拒绝插入和结束后恢复普通接入通过。客户端 `npm run test:assistance` 使用回环插件、原生共享客户端、独立浏览器实例及另一条连接。取消时旧连接仍能回应，确认后旧连接断开，新协助只有受邀范围，人数为 1，全部断开、接待页隐藏、重新申请拒绝通过。未在真实 Windows 交互桌面注入输入。

### 剪贴板与摇杆复验

2026-12-14｜F07、N11｜工作区增量，宿主 `npm test` 659 项及客户端 `npm run test:ui`、`npm run test:clipboard` 通过。两个独立回环插件使用内存剪贴板，Chromium 拦截本机 API，验证双向中文及 PNG、权限拒绝与无权操作、手动与自动分开、订阅去重、关闭与换端后才完成的异步读取无发送。12 次拉取和 12 次并发更新逐对核对二进制，带有效辅助块的 8 MiB PNG 逐字节一致，超一字节断开，边长 8193 拒绝，两次都未覆盖旧图。原生共享请求配对及边界检查通过，Android 与 WPF 构建成功。未接触实际剪贴板，待真机权限、系统回调及辅助通道联验。

2026-12-14｜I08、I14、I16｜共享和 Chromium 的自由摇杆中心跟随、重复按下、第二指冲突、边界和取消通过。Android 9 模拟器 `VD_SESSION_TOOLS=1 npm run test:android:validation` 旋转、工具、仅观看、快捷键逆序归还、音频与断开通过，提交至少 3150 帧，不能折算为同等显示帧。另见[独立手机验收](task/2026-12-14_空闲手机独立音画验收.md)。

## Android 真机独立版与指针模式

2026-12-14｜P6、S04、S07、S12、S13、I14、I16｜客户端 master 增量。Android 9 arm64 空闲手机 192.168.1.6，独立验收 APK 0.4 (4)，SHA-256 `a4f20e5205d86e45f9e4f0c71f380906311041318ed5f170c3117ee4a20a1915`。签名和独立包名、提供器均核对通过。正式应用仍安装，未读写正式数据、剪贴板或原厂账户。先观察到播放，未打扰。空闲后安装，UIAutomator 无法读取控件树即停止。改为独立调试包内操作，外接屏活跃而内屏关闭时活动为 stopped，达到等待上限回桌面。获准后复查已空闲 1268 秒，使用一次普通唤醒，无解锁及更改系统设置。

`npm run test:android:idle` 通过。回环测试图 H.264 640×360 24 fps 与 48 kHz 双声道低电平 440 Hz PCM，经单一 ADB 反向端口。点击播放到观测首次 MediaCodec 提交 6690 ms 以内，SurfaceFlinger 的实际呈现时间戳 127 个，首尾间隔 5216 ms，约 24.16 fps。停止前已提交 222 帧，队列丢弃 10 帧，AudioTrack 播放头在 8510 ms 前进 394560 个采样帧。验收进程向自身视频控件投递触点，测试端核对直接点击、相对拖动、虚拟拖动的三组左键按下抬起和相对位移。仅观看不产生第四组按键，停止、断开、input.release 和回原桌面通过。仅释放本轮端口。手机退出验收页并回到原桌面后未再注入按键或触摸。北京时间 21:45 只读复核，内屏为 OFF，末次活动距当时约 602 秒，原有 600 秒熄屏设置生效。未实测硬件按键、声学输出或声画同步，不能替代 61 的原协议及真实音源验收。

同日隔离 Android 9 x64 模拟器同流程首提交不超过 2600 ms，60 个呈现时间戳跨 6700 ms，提交 106 帧，丢弃 122 帧，播放头 8530 ms 前进 392256 个采样帧。硬件、负载各异，不归因为代码提速。

2026-12-14｜I14、I16、S07｜`npm run test:key-mapping`、`npm run test:mapping:web`、`npm run test:ui`、`npm run build` 和 `npm run test:input` 通过。Chromium 原生 Pointer Lock、脚本模拟拒绝、按 Esc 或系统退出、显隐、速度重开、双指事件、失焦、四视口工具和按键方案通过。WPF 主工程 Release 构建和 49 项输入几何通过，前置 .NET 6 工程有 NETSDK1138。Android 两种架构独立包通过，6 个 CA1422 弃用提示。Windows 交互桌面实际光标、安卓外接鼠标和真实宿主输入待联验。

## 双栈选路与媒体实测

2026-12-14｜N04、N06、D07｜master 工作区增量，Linux 隔离网。Relay 的 `npm test` 14 项、`npm run test:directory:interop`、`npm run test:directory:ipv6` 和 `npm run test:ipv6:original` 通过。真实 IPv6 UDP 映射、双网卡无路由候选跳过、错误证书指纹拒绝、选中 ULA 媒体地址、发现与四路回声通过。原厂服务由测试端代替，原始发现仍是 IPv4。

客户端 `npm run test:media:route -- --ipv6` 通过。WPF 接收器在 Linux 收到首包约 5035 ms、24 帧、138240 B 解码音频。Chromium 选中 IPv6 host/host，首帧回调 3134 ms，32 次回调，解码 39 帧，接收 89280 个音频样本，视频丢包计数 0。一次性命名空间使用合成画面与 440 Hz 音频。Linux 托管 HttpListener 直接绑定 IPv6 字面前缀返回 Invalid port in prefix，测试网页从私有 IPv4 加载，只有 WebSocket 升级经测试转接，音视频真实 IPv6 直达。未验证 Windows HTTP.sys、真机、多网关生产环境或 IPv6 TURN。

## 2026-12-14 N07、D07 视频启动恢复

- `npm run test:ui` 共享时钟边界和 Chromium 四尺寸通过。`npm run test:video:startup` 对真实回环 WS 先只发音频，再发不完整视频头，两次分别在 40003 和 15262 ms 超时，第三次同连接播放合成 fMP4 至少 24 帧并退出。
- 另在 VDValidation Android 9 x86_64 隔离模拟器的独立测试包，`VD_VIDEO_STARTUP=1 npm run test:android:validation` 两阶段提示、原连接重试、MediaCodec 画面提交至少 2550 帧、合成 PCM 写入、仅观看、映射与电脑键盘逆序释放、断开通过。无真机安装或实机音频结论。Android 构建保留 6 条弃用警告。WPF 主项目构建通过，窗口操作待实机。

## 2026-12-14 S14 追加回归

WPF 接收器收到应答后取消，未继续重试。阻断终端 UDP 时按直达、UDP 中转、TCP 中转的次序连接，30350 ms 收到首帧，24 个 H.264 样本与 126720 字节非静音 PCM。原协议反向手动选路在 Relay 项目 `npm run test:udp:original-manual` 通过，WPF 构建成功。

## 2026-12-14 N05、S14 会话媒体选路

- Linux 隔离网络命名空间、临时 coturn、真实 RemoteGamepad 插件、BrowserMedia 子进程、合成 320×180 H.264 和 440 Hz PCM。客户端执行 `npm run test:media:route`，用 VD_TEST_CHROMIUM、AASC_TURNSERVER 指定本地可执行文件。无实际桌面或声音采集。
- Chromium 直达、指定 UDP 中转、指定 TCP 中转、切回直达四轮分别显示 39、40、43、45 次画面回调，首次回调约 3456、2497、2744、3012 ms。独立连接的 selectedCandidatePairId 显示 host/host 或 relay/relay，relayProtocol 分别 udp、tcp。每轮均收到非零音频包与样本，旧 Peer 已关。快速切换受限，新连接复位。丢弃终端 UDP 后，取消未触发重试，下一次自动从直达经 UDP 尝试到 TCP 中转，首个回调 27435 ms，33 帧解码、26 次显示回调。
- 无窗口测试直接引用 WPF 的 PluginRemoteSession 和 RtcVideoReceiver，四轮各接收 24 份有效关键帧和至少 130560 字节非静音 PCM，首个 H264 样本 3939、2844、3433、2499 ms。接收样本、浏览器显示回调与显示器物理输出分开记录。WPF Release 构建成功，Windows 窗口、声卡及真实异网待验。

2026-12-14｜D04、D05、D12、C06｜宿主 `npm test` 636 项通过，`VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:shortcuts` 使用回环插件、两个编辑页及一个占用连接，验证筛选、排序、保存回显、移除、并发草稿、放弃、拒绝、限频和断开清除。原生共享编辑器校验、WPF 及 Android x64 独立版构建通过。回环夹具把实际执行替换成记录目标 id，仅核对 102 字节唤醒包。实际 Windows 启动、辅助主机转发、网卡开机尚未获验。

2026-12-14｜D08、D10、F11 插件协助｜`npm test` 宿主 614 项检查，`VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:assistance` 真实回环插件、假媒体后端、两个独立 Chromium 浏览器及原生共享客户端通过。拒绝离线、超时、过期申请复用、未批准输入、只凭回环及非本地管理身份，检查人数、范围、取消、同意、拒绝、逐个及全部断开、接待页切到后台中止协助。`test:ui` 及 WPF 构建通过。Android 被控端、真实 Windows 用户交互与共享指示待验。

2026-12-14｜F01–F04｜Android 9 VDValidation x64 独立包｜`VD_FILES_EMULATOR=1 npm run test:files` 通过。回环委派、Android DocumentsUI 取消和重选、上传 131081 字节逐字节一致、校验后经系统新建文档接收 1048577 字节，使用 adb pull 核对 SHA-256、清记录和断开。测试已修复滚动方向、底部列表不可见和高负载等待问题。仅清理模拟器本轮生成的样本并恢复设备记录。真机文档提供方与 OS 权限撤回待验。

2026-12-14｜F01–F06、N11｜`VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:files` 通过。真实插件只监听回环，临时委派、假媒体后端和随机文件。原生共享调度器验证上传、空文件、暂停让位、重名、下载、拒绝保存与取消。Chromium 上传 2097153 字节，接收 1048577 字节并检查实际下载目录，摘要一致，暂停、恢复、取消、清除不损坏源，390/768/1280 宽度通过。流式哈希 12 组边界与 Node 一致。WPF 和 Android 模拟器独立版构建通过。Windows 对话框、真机存储权限、磁盘写满和真实音画冲突待验。

2026-12-14｜S02、S03、S04、S06、D01、I15 · Android｜x64 独立测试包与 Android 9 VDValidation 720×1280 模拟器｜`VD_SESSION_TOOLS=1 npm run test:android:validation` 通过。拖动吸边、引导跳过、横竖屏无断线且继续解码、仅观看阻断实体键、电脑键盘 Ctrl+C 逆序释放、映射保存与触控 A、合成 PCM、停止及本机设备记录隔离，提交至少 2940 帧。测试按控件类型选择入口并复查滚动后的开关。未测真实设备与物理手柄。

## 2026-12-14 · 本机设备与连接

`npm run test:devices:web` 两个回环目标及 Chromium 通过。测试重名更新、收藏、伙伴备注、不发送凭证的握手、截图隔离、延迟认证取消、过期拒绝、第二服务重试、媒体授权、断开清空与损坏库保护。原有 `test:ui` 四视口与 PluginSessionSmoke 中的设备边界、错误与取消检查通过。WPF 和 Android x64 验证版均构建通过。

## 2026-12-14 · P4/P5 交互与会话复验

Android 9 x64 的 VDValidation 模拟器，独立包 `npm run test:android:validation` 对接回环合成音画，视频提交至少 2520 帧，PCM 写入、仅观看、映射不穿透、Ctrl+C 逆序抬起、退出回收通过。非 61 的真实音源，未计为显示帧。后续浮钮版在 `test:mapping:web` 与 `test:ui` 验证四视口拖动、吸边、跳过、重开、隐藏策略和失焦恢复。WPF `npm run build` 与视频 93 项、输入几何 49 项通过。

## 2026-12-14 · P4 I15–I17 与 S04

基线 cf0e97cbe 上的工作区。客户端 `npm run build`、`npm run test:key-mapping` 和 `VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:mapping:web` 通过。覆盖同一 Ctrl 在通用及左侧 VK 重叠、独立右 Ctrl、快捷键拒绝与逆序释放、摇杆成对覆盖、单槽合并、回中及滚轮。Chromium 记录回环 WebSocket 真实事件，测试两只模拟物理手柄、虚拟叠加、拔出、重新选择、仅观看与快捷键配置保留。前一轮 `test:ui` 通过，最终媒体、权限和浏览器兼容性仍要回归。Android x64 测试版构建通过。实体键鼠手柄、振动、系统权限及 Windows 窗口仍待验。

## 2026-12-14 直接与反向撤权

- 工作区 P2 使用 `npm run build:browser-media`（Streamer）、`npm test` 和 `npm run test:udp:original-gateway`（Relay），.NET 10、独立网络命名空间、一次性证书、真实 Relay、插件和网关进程、回环假原协议端口。Relay 11 项通过，网关本地名单、无效挑战、跨连接重放、直接与反向、通道读写和半关闭通过。
- 先连接 Discovery 与四路 TCP，再把控制权降为仅目录。反向路径 20 ms、开通监听的直接信令 9 ms、旧签名模式一次合法续验后 14297 ms 断开。四路连接结束、五个本机端口可复用，未恢复控制权前重连失败。单次时长仅描述该环境。Windows 与手机仍待验证。

## 2026-12-14 P4 网页映射及复跑

- 新增 `npm run build:web`、`VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:mapping:web`。在本地 WebSocket 记录服务上，Chromium 保存和拖动、取消、导出 Blob、.NET MappingStore 解码再编码、JSON 导回、坏编码与未知版本拒绝、分类和搜索、明确应用、本地持久化及重开默认关闭均通过。1280×800、1024×768、390×844 和 844×390 复核了布局、双指同键、快捷键交叠、取消、失焦、宏中断、侧键和释放。固定视频几何不作为实机出画证据。
- `npm run test:ui` 四视口、令牌清除、中文文本与剪贴板、WebRTC 配置和既有输入检查通过。Streamer `npm test` 448 项通过。Android 一轮复跑在等待 PCM 时超时，视频仍提交。改为滚动稳定后读回开关，下一轮通过且累计提交至少 1500 帧。未确认前次超时根因。模拟器私有方案原文件的 SHA-256 前后一致，反向转发已移除。

## 2026-12-14 P4 映射和 P6 插件积压

- 在工作区增量执行 `npm run test:key-mapping`、`npm test`、`npm run test:input`、`npm run test:native` 和 WPF 构建。共享方案校验、旧版升级、编辑回滚、交叠、鼠标、摇杆、计时取消、媒体截取和队列限额通过。最后一次原生媒体测试 91 项，输入几何 49 项。Android 独立 x64 验收包构建并安装在 VDValidation 模拟器。WPF 仅编译及模型级验证。
- 在同一个 Android 9 x64 模拟器连接已授权的 61 插件，1280×800。原先收到约 30 帧后字节队列超过 8 MiB，控制也随之掉线。拆分队列后连续观察约 21.8 秒，SurfaceFlinger 记录 60 次实际呈现，约 2.7 fps，丢弃 1462 帧且控制仍连接。后续保留可解码前缀的改进通过单测，尚未复测真实宿主。虚拟 GPU 的吞吐不可外推至手机，仍需同条件对照。

- `npm run test:android:validation` 在一次性 Android 9 x64 VDValidation 模拟器（720×1280）、独立 validation 包与本地回环服务运行。640×360 24 fps 测试图至少提交 1080 帧，440 Hz 合成 PCM 首次写入成功，无重复的 audio.start，其他操作的错误未打断视频。通过真实 UI 添加和保存 A，服务端只收到一次按下、一次抬起且无鼠标穿透，停止和退出后收回端口转发。无声模拟器只记写入成功，不据此声称扬声器可听或音画同步。

## 2026-12-14 P1 原协议与反向入口

- 从本机到 192.168.1.61 的 ping 与插件 HTTP 200 正常。复用既有已授权测试账户，`npm run test:discovery -- artifacts/direct-protocol 192.168.1.61 <账户>` 本次通过，覆盖固定端口被占用时的临时源端口发现、解密与 Computer 反序列化。未重启、未改配置，上次失败原因未定。未据此判断能播放或连接聚合。
- `npm run build` 指定 VD_LAN_ASSEMBLIES 后 Core 与 WPF 通过，Android Debug `npm run build:android` 使用总计划中的程序集路径和 SDK 通过。编译存在旧框架、未等待调用和平台 API 警告。`npm run test:ui` 聚合参数、真实 WebSocket 冒烟及四视口 Chromium 回归通过。反向网关与假原厂服务的五通道联调通过，Windows 与 Android 实际音画、输入、后台和重连仍待验证。

## 2026-12-14 连续执行计划基线

- 核对 P0–P7、6 张验收表、40 处本地链接及 16 个 npm 命令。75 个编号与采集清单逐一匹配，无重复或遗漏，225 个平台状态单元格均使用约定值。模拟缺少手机和双 NAT 的恢复选择，P1.1 本地校验、P2 授权测试与 P4 映射可独立推进。
- 在 `cf0e97cbe` 工作区使用 .NET SDK 10.0.111 和 `DOTNET_ROLL_FORWARD=Major`。客户端 `npm test` 的 InputBridgeSmoke、UnifiedSmoke 通过，旧 net6.0 项目有 NETSDK1138 警告。`npm run test:key-mapping` 通过方案校验、保存恢复、组合键引用计数、摇杆斜向及取消释放。
- Relay `npm test` 通过 7 项。Streamer `npm test` 通过 446 项，编译出现 Windows 专属 API 的 CA1416 警告。此次未运行实机、双 NAT、TURN 或发布操作。
- 代码核对见 `android/UnifiedActivity.cs` 的 `OpenVideoAsync` 及 `android/MainActivity.cs` 的 `LoadTunnelOptionsAsync`。前者先校验 IP，后者仍使用地址构造网关。WPF 的 `NativeVideoWindow.Ui.cs` 已支持独立反向选项。

## 2026-12-07 三端图片双向复制（WPF / Web / Android）

- 在 `192.168.1.39` 执行：`Client.Core`、`Client.Wpf`、`Client.Android`（含无依赖 `ClipboardImageProvider`）均 0 错误；`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke`、`KeyMappingSmoke` 与 4 视口 Chromium `test-ui.cjs`（新增 `clipboardImage` 能力位、`#clipboardImagePull` 接收 Binary 帧 `4` 展示 `#clipboardImagePreview` 与启用 `#clipboardImageCopyLocal` 校验，`errors: []`）全部通过。

## 2026-12-06 WPF 连接快照、聚合 TCP 单向异常退出与网页快捷键多触点修复

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `DOTNET_ROLL_FORWARD=Major npm run test:ui`（`PluginSessionSmoke` 与 4 视口 Chromium 回归全部通过，`errors: []`，新增同键双触点 `pointerId: 11/12` 仅抬起一指不发 `KeyUp` 且不中断连发校验）。

## 2026-12-06 网页快捷键释放调查

临时浏览器探针在四个视口按住 W 后触发 `blur`，记录均为 `KeyDown → input.release → 多次 KeyDown`，证明释放命令后长按定时器仍工作。原测试在 `pointerup` 后立即检查异步 WebSocket 接收数组，存在竞态；单独重跑通过不代表已修复。探针使用本地假服务与合成失焦事件，未验证真实远端系统输入。

修复后 `npm run test:ui` 通过：四视口覆盖正常长按及松键、连发前和连发中失焦、切换工具及断线重连；验证释放后没有旧定时器重新发按下。松键断言先等待假宿主实际收到 KeyUp。回归仍使用假宿主和合成触点，真实远端输入待验收。

## 2026-12-06 WPF 反向 Relay 入口

以 `VD_LAN_ASSEMBLIES=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies npm run build` 编译 WPF Release 成功；Android Debug 使用本机 VendorAssembliesDir 和 AndroidSdkDirectory 构建成功。Relay 的 `npm run test:udp:original-gateway` 在隔离网络中以不可解析的网关证书 DNS 名称验证反向信令、发现及四路 TCP、释放和授权撤销，拒绝错误 TLS 证书名称、指纹及非法 Host/端口；宿主 BrowserMedia Release 构建成功。WPF 实际窗口及真实 Streamer、跨 NAT 和媒体回退未验证；该测试不代表公网部署可用。

`npm run test:ui` 与其他构建并行运行时曾出现一次网页快捷键释放断言失败，随后单独运行通过四视口和插件会话回归；原因尚未确认，不能据此宣称已修复该失败。

## 2026-12-06 Android 屏幕按键映射

`npm run test:key-mapping` 验证单键/组合引用计数、物理与映射同时持键、实体键盘重复、摇杆死区/斜向和方向切换、取消释放、非法方案和保存恢复。`npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies -p:AndroidSdkDirectory=/opt/android-sdk` Debug 构建成功（七项现有 Android API 弃用警告）。本机 Waydroid 会话启动失败：DNS 53 端口已有服务占用；未停止该服务，独立测试用 headless Weston 已退出。未安装 APK 到手机，映射画布、多指/旋转和真实远端按键效果尚未验证。

## 2026-12-06 原协议 UDP 聚合客户端

Relay 的 `npm run test:udp:original-gateway` 使用真实 Relay、TLS 网关、插件工作进程和假原协议服务，验证共享客户端的局域网证书模式与 Relay 短期授权模式、错误网关指纹、发现和 hello 报文边界、四路 TCP 往返与 FIN、主动及异常断线的资源回收。`npm run test:udp:original-worker` 额外在 hello 后才开启假 TCP 监听，并校验 READY 先于服务端首批数据。WPF Release 和 Android Debug 构建成功；`npm run test:ui` 四视口与插件会话回归通过。Android 包没有安装，未验证系统证书选择、实际原厂会话、音画输入、不同 NAT 或独立安全审计。

从 `192.168.1.39` 执行 `npm run test:discovery -- artifacts/direct-protocol 192.168.1.61 <账户>` 时未收到有效原协议发现响应；同机 ping 通，`38890/TCP` 和 `38960/TCP` 可连接、`38960` HTTP 返回 200，`38961/TCP` 未监听。未部署、重启或更改该主机；不能据此确定原厂发现、账户或防火墙的具体故障。

## 2026-12-06 浏览器 ICE 配置

`npm run test:ui` 四视口回归通过，模拟 PeerConnection 构造验证初始 STUN 权威配置、运行中广播对新会话生效及断线后旧宿主默认空列表；未使用上述模拟结果声称真实媒体和跨 NAT 已通过。

## 2026-12-06 设备目录和内网 STUN

WPF Release 构建通过（两个既有编译警告）；`npm run test:ui` 的插件会话与四视口网页 UI 回归通过。relay 的 `npm run test:directory:interop` 使用 WPF 同一目录客户端验证双向 TLS、授权设备查询及服务端指纹错误拒绝。尚未部署 Windows 端进行播放器联调，目录可见性不提供宿主操作授权。

## 2026-12-05 UU 远程 APK 功能与交互调研

对 `/mnt/uuyc_4.48.2.apk` 只读提取，SHA-256 与已有参考记录一致；清单显示 2,155 项、3 个 DEX 和 19 个 arm64 原生库。Android 工具解析 Manifest、资源表与 DEX，归集 1,993 个字符串；自动抽查功能文档涉及的 17 个资源和 14 个组件全部存在。虚拟键位方案与能力表由 JSON 直接读取，平台代码含义未推断。

Android 设备 `192.168.1.6` 上检查到同包名安装，前台为其他应用；本轮未打开、安装、替换或操控该应用。故文档中的流程为静态证据归纳，实际跳转、手势和服务可用性未验收。解包、资源清单与反汇编保留在 `tmp/uuyc-4.48.2-review/`。

后续获用户允许升级后：两版 APK 的签名证书 SHA-256 一致，`adb install -r` 成功，包版本由 4.16.1 升至 4.48.2；启动后设备列表仍显示。实际浏览了设备列表、远程协助、云设备、在线设备主页和更多工具页面，未创建远控会话或执行设备操作。截图保存在 `tmp/uuyc-adb-upgrade-20261205/`，不提交；会话内交互及手势仍未验收。

再次获用户允许后连接 SteamDeck：首次三步引导、会话工具栏、控制中心的显示/安全/外设/更多、网络状态、自动隐藏设置和键盘三标签均可打开；未修改设置或向远端发送输入。通过“退出远控”结束本次连接并返回设备主页。未执行手势、快捷键、传输或性能验证；账号 VIP 标识和显示数值只说明当前会话界面。

按键映射补充：再次连接后临时开启映射，查看方案库、预览、编辑器、单键三分类、2–4 键组合、鼠标/轮盘属性和其他设置；退出编辑时选择取消，未保存方案，并恢复映射开关关闭后退出连接。设备主页文件传输页面显示三类入口和三个空列表；点击下载时出现系统文件权限请求，选择拒绝并取消跳转，未授予权限或传输文件。该拒绝可能影响下次权限提示；实际输入、保存生效和文件传输仍待测。

UDP 补充：原生 `libstreamer.so` 静态字符串包含 ICE、STUN、TURN、P2P punch 和多种 NAT 组合；DEX 有候选交换及全候选/中转配置类型。先前手机会话状态标注“UDP 局域网直连”，没有在不同 NAT 间验证打洞或中转。网页代码在创建 RTC 时传入空 `iceServers`，WPF 构造位置没有显式 STUN/TURN 列表；不能据此排除库默认或其他路径。本次未访问提取出的公网地址。

网络分层补充：只读抽查 `libstreamer.so` 字符串，找到 WebRTC RTP/RTCP、H.264、Opus 源码路径，以及 binary/file data channel 和 DTLS-SRTP 相关文字；其存在不证明当前连接启用对应编解码、通道或加密协议。实机会话页面曾显示 H.264 和应用标注的加密通道；未抓包审计，也未新增跨网测试。

功能细项补充：只读检查资源表、能力版本配置、终端两页键盘 JSON、解码兼容配置和 DEX 控制/文件/音视频接口；81 个文档资源键/前缀抽查均存在，平台能力记录数 47/11/40 及终端两页键数 59/21 核对通过。文档按静态线索和先前实机观察分别标注。未发送输入、开机、执行终端命令、传输文件、改设置或操作模拟器；未做新增端到端验证。

界面复盘：重新查看此前授权采集的设备、会话、控制中心、键盘、映射及文件页面截图，核对脱敏线框与页面状态；31 个截图名称或通配引用均可在本地找到，文档链接和网络地址脱敏检查通过。截图仅存本地临时目录，未复制设备地址、桌面内容或用户文件。本轮没有再次控制设备、修改设置或测试功能。

## 2026-12-06 WPF 视频区相对鼠标复用控制区增量方式

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `npm run package:native`（`version: 098b77273bb0`，578 文件，`Client.Wpf.dll` SHA-256 `06ab92549d14...`）。
- 已同步分发目录 `withplugin/AASC/Tools/NativeWpf/client` 并部署至本机 `61`（`install-native-windows.ps1` `passed: true`，578 文件校验通过，`D:\AASC\Tools\NativeWpf\client\Client.Wpf.dll` SHA-256 `06ab92549d14d5d869b26bd6708b2328b8940e2e60cbce77d7a7d7448d883e67` 一致）。

## 2026-12-06 WPF 视频区相对鼠标 ClipCursor 锁定与隐藏本地光标

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `npm run package:native`（`version: 0dd738e8b096`，578 文件，`Client.Wpf.dll` SHA-256 `c767df9e4fb8...`）。
- 已同步分发目录 `withplugin/AASC/Tools/NativeWpf/client` 并部署至本机 `61`（`install-native-windows.ps1` `passed: true`，578 文件校验通过，`D:\AASC\Tools\NativeWpf\client\Client.Wpf.dll` SHA-256 `c767df9e4fb8d12fc714472ec06ff1fd850d70a008e6934ddc19977d6e01bbaa` 一致）。

## 2026-12-06 WPF 视频区相对鼠标顶层窗口 Raw Input 修复

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误，消除 `relativePoint` 未使用字段警告）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `npm run package:native`（`version: 4e3913cebeec`，578 文件，`Client.Wpf.dll` SHA-256 `117d1fb2fbde...`）。
- 已同步分发目录 `withplugin/AASC/Tools/NativeWpf/client` 并部署至本机 `61`（`install-native-windows.ps1` `passed: true`，578 文件校验通过，`D:\AASC\Tools\NativeWpf\client\Client.Wpf.dll` SHA-256 `117d1fb2fbde85dcd38521d372d8faa5328e172a6c7a1069a0dc9db496a956ee` 与分发目录一致）。

## 2026-12-06 三端滚轮速度提升与增量累加

- 在 `192.168.1.39` 执行 `npm run build`、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 新增 `ScrollY == 15` 校验）、`DOTNET_ROLL_FORWARD=Major npm run test:ui`（4 视口 Chromium `errors: []`）、`npm run package:native`（`version: 2ded42690085`，578 文件）及 Android Release APK 构建签名（`apksigner verify` 通过）。
- 已同步分发目录 `withplugin` 并部署本机 `61`（`install-native-windows.ps1` `passed: true`，`Client.Wpf.dll` SHA-256 `efa5f8921fd6...` 一致）。

## 2026-12-06 绝对指针触屏切换与视频区相对鼠标修复

- 在 `192.168.1.39` 执行：
  - `VD_LAN_ASSEMBLIES=/mnt/AASC/subproject/virtual-desktop-client/artifacts/direct-protocol npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）均 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke`（修正 `Mouse` 帧触发以验证按住态 `Down` 与长按重武装 `Pressed|Down`）及 `UnifiedSmoke` 全部通过。
  - `DOTNET_ROLL_FORWARD=Major npm run test:ui`：`PluginSessionSmoke` 与 `scripts/test-ui.cjs` 4 视口 Chromium 回归全部通过（`errors: []`，新增 `#absolutePointerMode` 切换 `"touch"`/`"mouse"` 与权威回填校验）。
  - `ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies`：`Client.Android` Debug 构建 `0` 错误。
- 范围说明：WPF `WM_INPUT(RAWMOUSE)` 相对鼠标手感与 Windows 触屏模式实机效果待打包部署后验收。

## 2026-12-05 画面帧延迟显示与方向键扩展扫描码修复

- 在 `192.168.1.39` 执行：
  - `VD_LAN_ASSEMBLIES=/mnt/AASC/subproject/virtual-desktop-client/artifacts/direct-protocol npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）均 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke` 与 `UnifiedSmoke` 全部通过。
  - `DOTNET_ROLL_FORWARD=Major npm run test:ui`：`PluginSessionSmoke` 与 `scripts/test-ui.cjs` 4 视口 Chromium 回归全部通过（`errors: []`）。
  - `ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies`：`Client.Android` Debug 构建 `0` 错误。
- 范围说明：WPF 真实视频帧延迟数值与方向键在 NumLock 开启下的宿主响应待打包部署实机验收。

## 2026-12-05 三端输入法转发修复与键盘长按支持

- 在 `192.168.1.39` 执行：
  - `VD_LAN_ASSEMBLIES=/mnt/AASC/subproject/virtual-desktop-client/artifacts/direct-protocol npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）均 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke`（新增首次按下 `Pressed|Down`、按住保持 `Down`、长按重复重新置位 `Pressed|Down` 与释放校验）及 `UnifiedSmoke` 通过。
  - `DOTNET_ROLL_FORWARD=Major npm run test:ui`：`PluginSessionSmoke` 与 `scripts/test-ui.cjs` 4 视口 Chromium 测试通过（`errors: []`，新增离屏 `#imeSink` `compositionend` 转发 `"画面中文上屏"` 及 `#shortcutKeys` 长按 `W` 触发多次 `KeyDown` 与松开 `KeyUp` 校验）。
  - `ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies`：`Client.Android` Debug 构建 `0` 警告、`0` 错误。
- 范围说明：Linux 构建机无法实操 Windows 微软拼音/搜狗/微信 TSF 候选框与实机按键长按，真实 Windows/Android 端到端输入法与长按体验待部署后实机验收。

## 2026-12-05 三端文本复制与中文输入转发

- 在 `192.168.1.39` 使用 `VD_LAN_ASSEMBLIES=/mnt/AASC/tmp/virtual-desktop-client-build-inputs/android-vendor` 执行：
  - `npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）构建 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke` 与 `UnifiedSmoke` 通过。
  - `npm run test:ui`：`PluginSessionSmoke`（扩展 `clipboard`/`textInput` 能力解析、`TextInput`、剪贴板收发）与 `scripts/test-ui.cjs` 4 视口（`1440×900`、`1024×768`、`390×844`、`844×390`）真实 Chromium 自动化测试通过（0 错误、无横/纵向页面溢出，覆盖 `keyCode=229`/`isComposing` 过滤、`compositionend` 中文 `TextInput`、默认开启 `#clipboardSync` 自动订阅、页面 `paste` 自动推向宿主及 `#clipboardPull`/`#clipboardPush`/`#clipboardPreview`）。
  - `npm run build:android -- -p:VendorAssembliesDir=/mnt/AASC/tmp/virtual-desktop-client-build-inputs/android-vendor -p:AndroidSdkDirectory=/opt/android-sdk`：`Client.Android` Debug 构建 `0` 错误。
  - Windows `61` 部署验收：执行更新后的 `scripts/install-native-windows.ps1`（`-Root D:\AASC\Tools\NativeWpf -UpdateShortcuts`），PowerShell 语法检查无误，逐项校验 578 个文件后轮转 `previous-client` 并部署至固定目录 `D:\AASC\Tools\NativeWpf\client`，更新 `latest.txt`（`client/Client.Wpf.exe`）与桌面快捷方式（`passed: true`）。
- 范围说明：Linux 环境下无法实操 Windows 真机微软拼音/第三方输入法候选框、`ImmGetCompositionStringW`、`AddClipboardFormatListener`（`WM_CLIPBOARDUPDATE`）、WPF/Android 真实剪贴板双向自动同步及真机直连 `38960` 辅助通道联调，以上真实硬件端到端交互仍待实机验收。

## 2026-12-05 WPF 多时刻目标补帧

`npm run test:native` 共 83 项通过，覆盖 1、2、5、10、15、20、24、30、45、60 FPS 源时序、非整数余量、固定 ×2、十秒长间隔和异常时间戳。61 的 D3D11 原生计算在 RGBA/BGRA、标准/性能四组回读中，运动图案在 1/4、1/2、3/4 时刻位置依次为 79、82、85 像素，验证计算出的时间位置不同。

61 原窗口回放分别使用 1、2、5、10、15、20、24、30 FPS 输入，目标均为 60 FPS；无压缩帧丢弃或解码帧替换。示例：20 秒 1 FPS 测试呈现源画面 19 次、生成提交 971 次；12 秒 10 FPS 测试呈现源画面 119 次、生成提交 579 次。1 FPS 的启动需等待源帧预热，生成后的典型间隔约 17 ms，不能把包含预热的平均值当作稳定输出。10 FPS 固定 ×2 的 12 秒测试呈现 120、生成 116；运行中目标 60 切到 30 的前后输出约为 56/30 次每秒。所有数值为客户端提交，非物理显示器 FPS。

最终构建复测 1 FPS 和从 1 FPS 转至 30 FPS 均通过；恢复过程中跳过 52 个过时插值，无压缩丢帧或解码替换，恢复后的四秒约 60 次输出提交/秒。测试对前三个 1 FPS 源帧的预热单独计入，不将其误判为稳定阶段的掉速。报告为 `multirate-release-result.json`。

最终构建通过 61 的 RemoteGamepad 插件 fMP4 连接：呈现源画面 821、生成提交 281，压缩队列高水位 19、溢出和压缩丢帧均为 0；替换待呈现解码画面 110、跳过过时插值 2。呈现输出间隔中位数 17 ms、95 分位 18 ms，设备偏好测试前后摘要一致。报告为 `plugin-multirate-release.json`。

原生和回放报告保存在 `/mnt/AASC/tmp/lsfg-dx12-probe-20261204/`。回放使用软件 NV12 解码，实际显示 FPS、硬件 DXGI 解码、真实游戏的视觉质量、延迟与长期表现仍待独立验收。


## 2026-12-05 WPF 目标帧率与固定 ×2

`npm run package:native`、`npm run test:native` 70 项和发行资源校验通过。61 的 30 FPS、720p 原窗口回放：普通到帧 12 秒接收 361、呈现 360、生成提交 352，压缩帧丢弃 0、解码帧替换 0；每 100 ms 三帧突发接收 360、呈现 357、生成 352，压缩帧丢弃和解码帧替换均为 0；LS1 与 ×2 组合也通过。

60 FPS 输入、60 Hz 屏幕：目标 60 的 12 秒测试呈现 367、生成 353、压缩丢帧 0、替换解码帧 350；目标 30 呈现 188、生成 175、压缩丢帧 0。运行中切换目标从 60 到 30，前后约 59.6/29.6 次提交每秒，切换后生成 89 帧。提交不等于显示器实际 FPS；输入超过目标时有界队列替换解码画面，不改变 ×2 算法。

RemoteGamepad 61 插件回环：1280×800、目标 60，呈现 549、生成 507，压缩队列高水位 28、溢出及压缩丢帧均为 0；替换解码画面 432，源画面最长间隔 55.9 ms。播放经软件 NV12，DXGI 硬件解码和实际远端游戏视觉/长期表现仍待测试。测试前后设备偏好摘要一致。报告位于 `tmp/lsfg-dx12-probe-20261204/player-target-source30-result.json`、`player-target-settings-result.json`、`player-targetswitch-result.json`、`plugin-target-queuefinal.json`。


## 2026-12-05 插帧卡顿修复

61 的 60 FPS 回放复现旧实现：12 秒收到 722 帧，呈现 58 帧，队列丢弃 665 帧，最长呈现间隔 1733 ms。自适应调度与异步初始化后，12 秒收到 722 帧、呈现 721 帧、队列丢弃 0，最长间隔 33.84 ms；此时 60 Hz 显示预算不足，插帧自动暂停。

30 FPS、720p 回放的单独帧生成及 LS1 组合分别收到 361 帧、呈现 359 帧、队列丢弃 0，分别提交 352、353 个生成帧，最长间隔均小于 58 ms。RemoteGamepad 插件回环最终 25 秒测试呈现 686 源帧、提交 638 生成帧、队列丢弃 4 帧，最长呈现间隔 101.35 ms；存在少量丢帧，不代表真实游戏或物理显示 FPS 已验收。43 项原生视频及调度测试通过。

初次插件诊断发现测试连接会覆盖 61 的 WPF 设备偏好；已禁止自动探针保存设备记录，最终测试前后文件摘要一致。61 上旧偏好被前次探针覆盖，未找到卷影副本或原记录，可能需要重新填写设备地址、MAC 等。报告保存在 `tmp/lsfg-dx12-probe-20261204`。


## 2026-12-05 原窗口自动加载着色器及分发

使用 `AASC_LSFG_RESOURCES` 构建发行包 `38ec07d5558d`；源与发行目录各自通过 69 个 DXBC 资源清单校验，578 个文件逐项核验大小和 SHA-256。无资源目录的打包负例按预期失败。61 交互桌面测试在未手选路径的情况下分别运行 LS1、LSFG 和组合，均通过原 HWND 与停止恢复检查；组合生成提交 355 帧。临时移除 255.dxbc 时显示缺失提示，生成帧为零且源帧从 224 增至 285。原生视频 35 项和脚本语法检查通过；屏幕实际 FPS 与远端游戏尚待验收。测试报告保存在工作区 tmp，客户端 artifacts 已清空。


## 2026-12-05 WPF 原窗口 LS1 / LSFG

`npm run package:native`、`npm run test:enhancement`、`npm run test:native`（35 项）、`npm run test:ui`、`npm run test:lsfg-native -- --build-only` 和 69 个提取资源的 `npm run test:lsfg-resources` 通过。Windows 61 由 RemoteGamepad 插件触发交互会话测试：LSFG 原生运动方块的标准/性能、RGBA/BGRA 输出中间位置；LS1 标准/性能、RGBA/BGRA 黑白棋盘 GPU 回读通过。

WPF 使用 30 FPS 本地片段分别测试 LS1、LSFG、组合，三项报告均 `passed=true` 且原视频 HWND 和父窗口不变；停止后源帧增长，生成计数停止。组合停止前源帧 431、生成提交 356，停止后分别 490、357（允许一个在途帧）；源输入约 30.03 FPS。原始报告位于忽略的 `tmp/lsfg-dx12-probe-20261204/player-result.json`。这些数据不证明显示器实际输出 FPS 或真实远程游戏表现；尚需视觉、延迟、长时间和跨 GPU 验证。

## 2026-12-04 WPF 实验增强

构建：`npm run package:native`完成Release、自包含运行时和协议依赖清单/三类设置加载/缺失Xenko负例检查。`npm run test:enhancement -- <本机Lossless.dll>`通过默认关闭、未知DLL与非法选项拒绝、33参数Cdecl/1字节bool ABI及回调代次/尺寸检查；`npm run test:input`49项通过。Node实机编排脚本语法检查通过；61没有Node，本轮由Linux Node经SSH交互计划任务执行相同探针，未直接运行Windows Node全矩阵命令。

61离线640×400/30FPS、DPI按物理像素修正，沿用MF+D3D11；不启动游戏、不消耗云游戏时长，不唤醒101，不创建备份。基准541帧/30.01FPS；LS1 621帧、FSR 560帧、FG 619帧、组合1220帧，各组0丢弃，源FPS约30。这里只验证解码持续性与原生状态：LS1/FSR报告640×400→1280×800，FG-only报告640×400→640×400。

实际NativeVideoWindow探针验证同一视频HWND临时进入独立顶层窗口、原生状态活动、停止恢复原父窗口并继续出帧。DXGI组合1056帧、0丢弃、约30.02FPS，停止前993→恢复后1055帧；WGC组合906帧且同样恢复。最终库默认光标限制/延迟3组合70秒2352帧、约30.01FPS、0丢弃；检测到失焦暂停及重新活动。显式子窗口焦点后收到F8的119按下/抬起；Ctrl+Alt+F9系统热键可在原生覆盖层期间恢复正常播放器，截图已确认。鼠标双击消息没有到达视频探针，仍未验收。另在原生活动后精确结束该探针创建的桥接子进程：收到failed回调、自动恢复原窗口，继续播放，0丢弃；验证原生异常只影响增强。补充CAPTUREBLT采集仍为黑，原因未定。

输出未验收：GDI/DXGI截图均黑；PresentMon按PID/全进程、关闭GPU/显示追踪及增加缓冲等变体无CSV，ETW分别丢失6675/34578/52136事件。不能确定本地实际画面，也不能解释成捕获排除；活动回调/尺寸/标称×2不能证明60FPS。回放报告始终保留outputFps=null和outputFpsVerified=false。尚待实际输出画面与运动中间帧、显示FPS、鼠标透传、不同DPI/多显示器、远端游戏和长时测试。

实验Release版本`fb1002fb665b`，506个清单文件，195328056字节；61目录`D:\AASC\Tools\NativeWpf\fb1002fb665b`及withplugin同路径的包均逐文件SHA-256验证。用户Lossless.dll只从本机指定目录读取，不加入包或Git；原始证据在忽略的tmp/frame-enhancement-20261204。

## 2026-12-04 APK 与网页时序

`npm run test:native`：35项通过，新增Android绝对微秒、30FPS间隔、同刻/倒退严格递增、两秒空档和格式重建复位。Streamer的 `npm run test:browser-media`：35项通过，包含Opus正弦编解码和RTP时序边界。`TMPDIR=/mnt/AASC/tmp/secure-capture-build npm run test:timestamps:browser`：真实H264100帧全部严格解码；约30/5/60FPS间隔33.377/200.627/17.250ms，静态空档2001.9ms，输出跨度7.576秒/输入7.653秒。起始探测可批处理起始帧，时钟仅为中转到达估计。

61静态桌面，Linux Chromium152经LAN连接实际部署网页，各组约15秒：

| 来源/传输/档位 | 尺寸 | 播放推进秒 | 实际呈现回调 | 呈现丢弃 |
|---|---|---:|---:|---:|
| 原协议/fMP4/标准 | 1280×800 | 14.995 | 44 | 13 |
| 原协议/RTC/标准 | 1280×800 | 15.101 | 78 | 0 |
| 原协议/RTC/low300 | 1280×800 | 14.898 | 69 | 0 |
| Compute/fMP4/标准 | 1152×720 | 14.561 | 575 | 30 |
| Compute/RTC/标准 | 1152×720 | 15.062 | 614 | 0 |

五组均无应用级operation/RTC错误；原协议静态桌面采集更新较少，不能用低帧数或长间隔断言网络卡顿。Compute独立来源不套用原协议采集序号挂钩；本表不是游戏帧率或端到端延迟验收。fMP4仍有呈现丢弃，性能待办保留。现场无活动音源，没有实际音频承载结论。首次RTC的Linux浏览器异常退出，使用独立TMPDIR后完成重测，没有据此修改产品逻辑。

APK0.4/versionCode4构建0错误、5项既有弃用警告；v3签名通过，证书SHA-256与旧v3同为 `c83a55a60cb3a85d763c558a41c453bcf1e3d7a997b56f1cfb970daddc198cf6`。未安装手机，MediaCodec实机等边界留在todo。网页包 `b4ee4f5961f5` 402文件/172264196字节及APK逐项校验，61其他配置保持一致、带宽恢复low300、测试媒体进程退出；WPF/Host/Server未变，101未唤醒。原始报告在 `artifacts/client-pacing-20261204/`。

提交前从暂存区导出独立源码验证：原生视频35项、BrowserMedia35项及BrowserCore构建通过，未依赖其他未提交代码。封装测试正常启动和人为延迟350ms启动均通过；初始跨度误差分别约57/433ms，输出就绪后的媒体/输入跨度分别7.296310/7.296307秒、6.877793/6.877781秒。测试将启动探测批处理误差单独记录，并验证稳态误差小于200ms，不修改产品逻辑。

2026-12-03可变帧验证：原生视频30项通过，新增首帧零基准、30FPS间隔、同刻/倒退严格递增、两秒静态间隔及观察跨度。61新版客户端 `66104fde99ef` 原厂30FPS会话26.82秒收808完整帧/0切片、呈现804/丢弃0；Compute22.24秒收667完整帧/0切片，呈现663/丢弃2。两路P50约34ms、音频正常。低变化桌面约22.59秒收133完整帧，未用其长间隔判定网络卡顿。接收整帧数与样本间隔直方图快照可能因并发采样略有差异。接收或呈现计数不直接证明游戏进程Present速率；窗口遮挡会使呈现统计失效，报告需同时保留窗口状态。

60FPS设置恢复后的可见窗口复测：17.41秒收到855完整帧，呈现842帧、丢弃0，P50 19ms、最长约49ms，音频正常。此前同设置的一轮窗口被游戏遮挡，虽收970帧却只呈现1帧，不将其判为播放通过。运行文件506项摘要与分发版本一致。

`npm run test:native` 覆盖跨块 box、SPS/PPS、关键帧、时间基、截断与非法大小；附加真实宿主 fMP4 路径验证不同网络块得到相同 Annex-B。2026-11-27 共 14 项通过。`npm test` 覆盖输入、释放、震动字段、WOL 与短读；仅 .NET 10 的 Linux 用 DOTNET_ROLL_FORWARD=Major，不作为 Core 6 真实厂商兼容结论。

Windows 自包含包可用 `Client.Wpf.exe --native-test <IP> <端口> <私有Token文件> <报告路径>` 回归，令牌不放命令行。验收需实际呈现至少 30 帧、显示尺寸匹配、正常退出码 0，并核查无 FFmpeg/Core/厂商 DLL 依赖及媒体子进程。101 已通过 1920×1080、30 帧、DXGI 输出和声音输出启动；不能把播放状态当作扬声器听感验证。同步/异步关闭均须正常释放，避免 Closing 重入。

统一界面还需认证、点击 Windows 原生播放器、等待实际 FPS、关闭播放器、确认父插件连接保留并可断开；101 UIAutomation 已通过。物理键鼠/手柄、硬件震动、不同 GPU、分辨率切换及长时延迟/负载另需实机测试。Android 原生解码流程未在本轮改动。


网页 WebRTC 迁移后，101 默认 Chromium 实际77帧1920×1080、非零Opus音频能量、截图、停止/重连通过；39→101跨机SRTP收到20帧，收到H264可实际解码。网页退出组件为0，原WPF64129e6ed362继续30帧/DXGI/退出0。本轮仅更新共享网页的普通浏览器分支，未重发Windows/Android原生包。测试命令和编码能力边界见 [Streamer自测](../../virtual-desktop-streamer/docs/self-test.md#webrtc-分流)。

网页低带宽回归（2026-11-27）：npm run build通过；本机仅装.NET10时用DOTNET_ROLL_FORWARD=Major npm test通过现有输入与统一协议测试。Streamer HostTests169、媒体30项；Windows真实300KB/s网络约束60秒出画/声音/零位移输入/截图/重连/时钟推进通过，WPF原包64129e6ed362仍30帧/DXGI/退出码0。Android原生未改，本轮不宣称新增APK实机覆盖。

## 原生控件与统一布局（2026-11-27）

`npm run test:ui` 首先用真实本地 WebSocket 验证共享 PluginSessionClient：认证不自动开启视频、短令牌、配置消息独立快照、截图分流、操作失败保留会话、监控 null、设备记录不含 Token、停止/心跳同步顺序及重复释放。随后真实 Chromium 检查 1440×900、1024×768、390×844、844×390：设备页、工具分类、横向/整页纵向溢出、令牌清空与不落 storage、快捷键/手柄、权威配置和输入释放；新增单帧先到、desktop.ready后到的时序检查。截图与报告仅在忽略的 artifacts/ui-review。

Linux /tmp 对当前用户有容量配额时，可将 TMPDIR 指向本地短路径；Chromium 的 Unix socket 要求路径长度受限，勿使用很深的临时目录。WPF/Android构建和实机回归结果见本次task与changelog；构建成功不能替代Android实机出画。

Windows `test:unified:client:windows` 现在主动启动指定包并通过 UIAutomation 操作原生密码框、认证、控制中心、性能、截图后启动视频、切换工具和停止；明确等待截图临时租约与停止回执，不以先收到图片当作媒体已空闲。`--native-test` 继续独立验证30帧/DXGI/声音启动与退出。原统一网页→独立窗口交接只属于旧发布包的历史验收路径。

## 2026-11-27 单入口与单文件回归

网页`npm run test:ui`：四视口无页面溢出、单入口会话、认证、截图租约、工具切换、中心坐标点击、黑边不按下、越界拖动释放通过。Windows test-unified-client-windows.ps1：单文件真实认证、监控、截图、视频/停止保留控制通过；--native-test：30帧1920×1080、DXGI、音频、退出0。test-webrtc-windows.cjs：真实H264/Opus非零能量、输入确认、截图和重连通过。Host169项通过。清理后再次原生播放通过。Android构建、v3签名校验通过，实体手机操作尚未验证。报告位于Streamer artifacts/singlefile-*.json与客户端artifacts/ui-review/，不纳入Git。

## Windows 功能完整性与视频鼠标回归（2026-11-27）

- `npm run test:input`：真实呈现器共用 VideoViewport 的 49 项几何检查，含宽高比、边界、钳制和未知尺寸。
- `npm run test:input:messages -- <JSON记录路径>`：校验 Windows NativeVideo HWND 发送的插件消息，覆盖双击、三键/侧键、双向滚轮、Ctrl+点击保持、拖出释放与相对移动；不将消息记录当作宿主实际点击。
- 运行 `VD_TEST_PROXY_LISTEN=192.168.1.39 npm run test:input:proxy -- <记录路径>` 启动临时代理（默认仅监听回环，不记录认证凭据）。
- Streamer 的 `scripts/test-unified-client-windows.ps1 -InputProbe -Address 192.168.1.39 -Port 38961` 仅允许隔离测试代理，先拦截 input.send/input.release、转发现有媒体与认证，再执行按钮/主题/鼠标模式及全屏布局探针；测试结束关闭代理。该开关不可直接用于生产插件端口，避免客户端与宿主同桌面产生输入自反馈。
- 实际宿主单独打开专用接收窗口后重放已核对的鼠标消息，核对按下/抬起与屏幕位置；禁止对业务窗口盲点。记录能力、布局和实际事件分别验收，短测不代表完整游戏兼容或长时性能。
- 同机直连媒体测试会先关闭键鼠转发，防止宿主将鼠标重新注入本机客户端形成自反馈；输入单独在隔离代理与接收窗口验证。
- 最终再直连 38960 运行完整 UI 和 `--native-test` 30 帧原生媒体验证，才更新桌面快捷方式。

### 2026-11-27 真实视频鼠标路由回归

先运行 `test:input:proxy`（101 实机可设置 VD_TEST_PROXY_LISTEN=192.168.1.39），再用 Streamer 的 `test:unified:client:windows` 指定 -Address 192.168.1.39 -Port 38961 -InputProbe。测试必须在空闲桌面执行，且只在代理截获输入的会话使用系统鼠标。旧版实际 WM_NCHITTEST=-1，新版为1，WindowFromPoint命中视频；SetCursorPos、SendInput 真实路由验证移动、双击、左右中键。其余直接消息只用于键盘、拖出边界和侧键等补充覆盖。

`npm run test:input:messages -- <消息.json> <UI报告.json>` 要求报告 systemPointerRouting=true，按消息顺序检查真实按钮段、四种布局各自的目标坐标；不跨机器比较时间戳，不把布局变化产生的额外移动当成探针目标。49项几何测试和原有 InputBridge/UnifiedSmoke 通过（net6测试在本机.NET10 roll-forward）。真实输入部分通过；一轮完整UI已通过，后续一轮停止视频触发已有原厂媒体释放超时，需单独报告，不能把输入通过等同整个UI通过。
Wine11.17启动因字体回退FailFast退出，补中文字体后仍未通过，不属于Windows运行验证。

### 2026-11-27 Tools 无联接迁移

- 实机复制校验 2962 文件、1280933258 字节，核对源/目标 SHA-256 后精确删除旧文件。
- 两个桌面快捷方式、插件 JSON 的四个路径、四条防火墙程序过滤器已切换；部署脚本无 AASC-Tools 默认引用，四个 PowerShell 脚本语法通过，package.json 解析通过。
- 原生视频 1920×1080、30 帧、DXGI 与音频通过；WebRTC 1920×1080、36 解码帧、音视频包丢失 0、控制与截图通过。
- WebRTC npm 调用完成后，PowerShell 将 npm notice 误判为错误；保留原失败包装报告和通过的媒体报告，另行只读复核最终状态，不重复媒体测试。报告位于 Streamer artifacts/tools-*.json，不提交运行数据。

## 61 客户端跨机回归（2026-11-30）

候选 bd5fb00924df，61 → 101:38960 直接插件连接成功，原生呈现 30 帧、1920×1080，dxgiOutput=false（Windows 软件解码、D3D11 显示）。audioPlaying=true、audioBytes=0，不能标记声音通过。对照 WebSocket 诊断确认认证前手柄抢发已修复；临时代理仅用于定位，最终出画不经过代理。test:native、test:input（49）、test:ui（会话与 4 视口）通过。

原协议 --direct-test 61 → 101 dwgx 仍在发现阶段失败，Streamer 重启后复测相同；不可将插件模式结果用作纯原协议验收。测试报告在 artifacts/test61，含失败原因及各候选验证边界。当前发行包包含 assemblies；旧版“不含厂商 DLL”的断言仅适用于旧插件专用发行包。

## 2026-11-30 原协议发现故障定位

实机 61 → 101，账户 dwgx。读取 101 Streamer 主 AppDomain：当前进程 17396、Accounts.OculusQuest=dwgx、DynamicSettings.IsConnected=false，原厂发现服务对象存在，但三个 UdpClient 字段均为 null。因此未进入原协议四通道或解码阶段。

系统 MSFT_NetUDPEndpoint 报告 IPv6 [::]:38850 所属 PID 8496，创建于 2026-11-27 22:41:40；Get-Process、Win32_Process、服务枚举均未找到对应活动进程。临时 IPv4 独占绑定成功，按原厂实现创建 IPv6 双栈并绑定同端口则报 AddressAlreadyInUse。不能将 IPv4 成功当作整个端口空闲，也不能将旧 PID 直接视作可结束的活动进程。

原厂发现方法采用 IPv6 双栈绑定；端口冲突和内部空套接字构成当前直接失败原因。旧端点为何未释放尚不确定，疑似遗留端点/句柄状态，尚不能断言具体持有者。使用微软签名有效的 Sysinternals Handle 只读枚举 AFD 句柄，没有强行关闭任何句柄。当前 Streamer 存在较多 AFD 句柄，未证明其与旧端点一一对应。

用户明确选择先不重启，保留诊断结果。没有修改产品代码、账户、防火墙或网络栈；临时诊断插件已停用并删除，101 的插件管理与 remote-gamepad 保持可用。

后续：获得整机重启授权后复查旧端点消失 → 启动 Streamer → 确认其 PID 持有双栈 38850 → 运行 discovery 自测 → 61 WPF --direct-test → 独立核验帧数、音频字节、输入和重连。重启前不承诺纯原协议已可用。

证据：Streamer artifacts/discovery-default-state.txt、discovery-server-state.txt、discovery-afd-handles.txt；微软 Handle 留在 101 D:\AASC-Data\Tools\Diagnostics，仅诊断用途。文档不包含会话密钥或令牌。

## 三端 Compute 设置与播放（2026-12-02）

- 客户端 `npm run test:video-options`：27 项；`test:native`：10 项；`test:ui`：会话与4视口、七档配置和非法宽高通过。服务端 `npm test`：315 项，包含 Compute WS 带宽传递及 MIME 在初始化段之前。
- 101/RTX 2080 Ti：WPF UIAutomation 验证非法自定义拒绝、权威保存、720p 播放、保存不停止当前画面、重开540p、停止与断开；测试结束恢复宿主配置和本地设备记录。
- 网页 `test:encoding:browser` 使用101实际部署页面，逐档保存/重开并核验实际解码宽高；`VD_HOLD_SECONDS=60` 验证720p持续播放，记录总帧与丢帧，不能只用媒体时间当呈现结果。报告位于客户端 artifacts/client-controls-20261202。
- WPF 包6fa1d1c69313、Android APK0.3/versionCode3、GPU包1.0.0-1e86158c65f3及网页插件已分发到withplugin与101/61。61仅部署/摘要及运行状态检查，不测GPU性能。宿主EXE未修改。
- Android构建0错误、5项已有API弃用警告，v3签名验证通过，APK SHA-256：b90613c20e858e7fb2d5c45ed637f1592027eff994d726acff580664b218a333。用户明确只构建，不安装、不切换手机ASR应用，因此MediaCodec、旋转、后台返回及实际音频/输入仍待实机验收。

101/RTX 2080 Ti 实际部署页面七档播放/重开通过：WebRTC 720p 连续 60.028 秒、1458 帧、0 丢帧；fMP4 连续 60.725 秒、1463 总帧、79 丢帧、1384 实际呈现帧。fMP4 使用 D3D11VideoDecoder，起播/低缓存保护保留约250ms余量；该缓冲目标不是测得的端到端延迟。

最终网页低缓存保护更新后，再次在已部署页面完成 WebRTC 七档短回归，全部通过并恢复原配置；60秒统计来自上述独立持续播放轮次。

## WPF原协议依赖与错误提示（2026-12-02）

- npm run prepare:protocol、npm run test:protocol：完整15程序集的清单SHA256、三类设置/属性类型解析、独立缺失Xenko.VR负例通过；package:native内置同一门槛。
- npm run test:direct-error:windows -- -ClientPath <新版exe> -ReportPath <json>：在交互Windows桌面执行。101错误账户实际验证具体失败保留2秒并可重试，通过。
- 101运行417492bef51d --direct-test 192.168.1.61 dwgx <报告>，首次及两次重连均30帧1280×800，音频字节非零；同机插件--native-test回归30帧1280×720。报告artifacts/direct-fix-20261202，媒体写盘0。
- 最终回归：npm run test:native 10项、npm run test:video-options 27项通过；两机插件健康、UDP38850及changlog.txt哈希一致，服务端EXE哈希保持不变。

## 2026-12-02 真实传输及帧间隔

- `npm run test:native` 17 项通过：有界接收队列、关键帧恢复、传输选择/能力拒绝、SPS 非法输入及既有解析检查。
- `npm run test:ui` 插件控制会话及四种网页视口通过。Linux Chromium 在30秒启动限时下两次超时；临时启动器扩大到90秒后原测试全部通过，未降低断言。
- `npm run package:native` 版本57572b991b35、505文件；协议依赖真实加载与缺失负例通过，仅既有 CS4014 构建警告。
- 101 WPF 720p 每路120秒：fMP4 3592帧、RTC 3561帧，接收/实际呈现 >100ms 均0；音频字节均非零。与锁修复前同配置对照，>500ms 接收间隔48/46次降为0。
- `npm run test:transports:browser -- <CDP> <URL> <报告>` 验证真实fMP4→RTC→fMP4及requestVideoFrameCallback间隔；`test:video-options:windows` 验证本地选择不打断当前视频、显式重开换路和720p→540p。实机结果见本轮任务验收。

界面回环测试边界：初轮偶发断开经连接日志与宿主 last-host-error.log 定位为原厂 IInputInjection 的 EndpointNotFoundException（VirtualDesktop.Service.exe 虽在运行）；不是RTC协商结论。媒体自测明确关闭当前测试窗口的键鼠转发，防止镜像反馈。脚本同时等待下拉条目展开及换路后的真实尺寸，等待期限覆盖55秒RTC建联上限。输入服务端点仍需独立诊断，不计入本轮媒体验收。

最终界面回归：pacing-ui-repeat-6/7/8 三轮均通过全部七项；含真实RTC/fMP4换路、换路后尺寸、保存不打断、显式540p重开、停止/断开，宿主配置恢复auto/720p/low300。


## 2026-12-03 原协议开关与画面布局

`npm run test:native`24项、`npm run test:video-options`33项、`npm run test:ui`控制会话与4种网页视口通过；Streamer `npm test`335项通过。`npm run publish:test:render`生成Windows实机工具，运行`NativeRenderSmoke.exe <报告路径>`：内存/GPU两路，540/544与1080/1088、行尾32字节填充，六灰阶采样验证有效画面和UV平面正确；工具须在已登录桌面运行。测试图不保存视频。

Windows `test:video-options:windows`新增原协议开关往返并恢复，支持Expected720/Expected540参数适应61的16:10画面，八项通过。报告中的瞬时FPS包含建联过渡，不能代替长测。原协议对照每路30秒，分别记录接收/呈现/解码与宿主编码调用耗时，101未唤醒。

## 2026-12-03 原协议默认原厂回归

完成验证：Host 335 项、客户端设置 34 项、Host/SDK/RemoteGamepad 与 WPF 构建通过。61 新版 WPF 0cb22e9adb01 原协议15秒播放767帧，1280×800，接收/呈现 P50=17ms、P95=19ms，>100ms=0；状态 nativeComputeEnabled=false、lastEncoder=native。Host/SDK/RemoteGamepad 及 WPF 已更新61和分发目录并逐文件校验，原厂EXE不变，101保持睡眠。报告 artifacts/vendor-default-20261203。

覆盖新配置、缺字段旧配置、显式true/false跨实例保留、初始化广播、客户端权威值及断线重置。原协议实机报告采用15秒短测，不替代长时性能基准。

## Lossless Scaling Wine 启动探测

2026-12-03：Wine 11.17、独立 Xvnc 1280×720 和 Intel HD 610/Mesa 硬件加速；隔离副本初始化后，25 FPS 测试窗口可绘制，Lossless Scaling 3.2 在 Core.Init 异常退出。DXGI DuplicateOutput1 记录 stub，设置 WGC 后仍有同样异常及 DXGI 探测，未得到可用主界面，故插帧、超采样、性能及客户端窗口集成均未通过实测。首次禁用 mscoree 导致自包含 .NET 依赖错误，正式观察重试已恢复 mscoree。原始文件未修改，测试图形进程退出；日志和截图位于 /mnt/AASC/tmp/lossless-wine-test-20261203/。

WGC 补充：Wine 初始版本配置为 Windows 10 build 19045；仅在隔离前缀中将 winecfg 设为 Windows 11、注册表 build 设为 26100 后再次启动，仍记录 DXGI DuplicateOutput1 stub 和 Core.Init SEHException。此兼容版本设置不等同真实 Windows 11 24H2。日志为 application-wgc-win11.log。

## Lossless Scaling 61 原生启动及目标探测

2026-12-03：Windows 10 build 19044、AMD Custom GPU 0405；Lossless Scaling 3.2 独立副本启动成功，EXE 和 DLL 摘要与用户目录一致。Endfield 临时设为窗口800×600、30 FPS，选择 DXGI、LSFG 3.1 ×2、LS1 后应用界面报告目标800×600 → 1067×800。插件 GDI/DXGI 快照显示黑色背景与未放大的源窗口；PresentMon 观察到大量 ETW 丢失，无有效呈现数据。故实际显示是否放大、生成帧是否可见、原协议是否捕获结果、性能及延迟均未验证。游戏恢复全屏1280×800、60 FPS，测试进程停止。测试目录为 D:\AASC-Data\Tools\LosslessScaling-test-20261203，截图保存在 /mnt/AASC/tmp/secure-capture-build/。

## 2026-12-14 · P3.2 受控回退

基线 cf0e97cbe 加本工作区改动。Linux 用户、PID 与网络命名空间隔离，SIPSorcery 10.0.17，临时 coturn 4.19.0。Streamer 执行 `npm run build:browser-media`，Relay 的 `npm test` 11 项通过。设置 AASC_TURNSERVER 为本机 coturn 可执行文件后，在 Relay 运行下列脚本。

| 命令 | 实测证据 |
| --- | --- |
| npm run test:udp:original-nat | 允许回退但未申请中转，选中宿主外侧 10.254.0.2:38960 |
| npm run test:udp:original-turn | 阻断直连后重建认证路由，选中 TURN/UDP，双方到 3479 端口计数 285 和 281 |
| npm run test:tcp:original-turn | 阻断所有终端 UDP 外发，直达和 UDP 中转均超时后选中 TURN/TCP，计数 253 和 241 |
| npm run test:udp:original-quota | 真实 coturn 总分配为一，第二次分配拒绝，校验服务端 486 或配额错误，客户端未建立数据通道 |
| npm run test:udp:original-switch | 已通过中转建立通道后断开隔离客户端的信令，开放直接 UDP 路径。收到故障事件，释放旧连接，同身份重连直达，双向计数 284 和 289 |

成功路径均通过回环发现、hello、四路各 32769 字节随机数据及半关闭。补测的解析器拒绝过期凭证。初次混合 ICE 候选未完成协商，TCP 固定端口与插件监听有冲突风险，调整为分次协商及中转使用独立端口后通过。媒体端使用假原厂服务，实际视频、声音、实体输入、真实异网、长时续期及第三方安全评审仍待验。

## 2026-12-14 · P1/P6 空闲窗口

本机 192.168.1.39 至 192.168.1.61，使用项目内部既有授权账号，宿主保持当前部署。执行 `npm run test:discovery` 验证临时源端口、解密及反序列化。插件协议 2 在 LAN 的预定 12.5 秒窗口收到 18,512,004 字节视频，首个视频块约 4456 毫秒，FFmpeg 从管道解码 433 帧，输出到空设备。此为接收与解码数量，不能替代显示器呈现或音画同步。两次连接结束时均断开，输入测试主动释放，未修改配置或留存画面。

独立音频会话协商 PCM 48,000 Hz、双声道、16 位。视频与单音频会话均未收到 PCM，宿主当时是否有声音未知。通过同一已授权会话发送正反各 1 单位相对鼠标位移、释放及 ping，收到 pong、无操作错误，未独立观察指针，不判定完整输入通过。Chromium 与 Android 初轮并行时浏览器探针等待超时，后续串行复测。

Android 9 AOSP x86_64 独立模拟器，KVM 2 核 1536 MiB、720×1280，验收 APK 0.4，单独包名与 provider。直连使用 mediaOnly，未接入剪贴板插件。通过账号发现、hello、四通道，实际协商 H.264 1280×800，首轮 43.135 秒收到 586 帧，MediaCodec 至少提交 540 帧，进程 PSS 175442 KiB。手动退出再连，14.564 秒收到 215 帧，SurfaceFlinger 的视频 SurfaceView 127 个有效呈现时间戳覆盖 11.30 秒，约 11.15 FPS。断开后 PSS 145317 KiB。模拟器实时性较差，采样时本地解码队列耗时约 991–1137 ms，非真机结论。播放器前台发送一对 Shift 键，未核对宿主事件。两轮未见有效 PCM 写入。未修改手机现有应用。

Chromium 串行复测使用宿主当前部署页，禁用剪贴板和设置命令，WebSocket 握手 101，16 秒内 WebRTC 首帧约 13.07 秒，1280×800，解码 189 帧，视频回调 158 次，收包 6637、统计丢包 0，RTT 约 7 ms，无音频入流统计。早期测试的拦截式页面曾在等待就绪时超时，不能确定是 Chromium 启动失败。此处为部署版基线，工作区新版另行测试。

## 2026-12-23 WPF 原协议黑屏
运行 `npm run test:native` 验证首帧重试、诊断快照、文件轮换与不可写路径。运行 `npm run test:protocol -- artifacts/direct-protocol` 核对依赖。Windows 实机需分别检查公网直达和 TURN，首帧后停止重试，停止或断开后清除旧指标，失败时展示原因和日志位置。

## 2026-12-23 Wine 11.17 原生回放
隔离前缀、Xvnc、Intel HD 610、文泉驿字体别名。实测诊断 ZIP 默认界面可打开，--direct-test 指向无宿主的 127.0.0.1 时按预期报告未发现 Streamer，video.log 记录 Failed。--inwindow-enhancement-probe 关闭增强，960×540、30 FPS、H.264 fMP4 两次分别投喂 174 和 19 帧，均未呈现。跟踪确认 d3d11_video_device_CreateVideoProcessorEnumerator 为 stub，HRESULT 0x80004001。未接入公网宿主。

## 2026-12-26 公网目标、视频与剪贴板

公网第二行刷新后仍选中，待连接、路由、TLS 和发现名称一致。实测先超时再直达，同账号另一路旧客户端的帧数不能归到本次会话。2K 和 4K 合成 PNG 经真实宿主写入再取回，最大 3,032,892 字节，RGB 零差异。40 秒视频为零时仍可取回 1920×1080 单帧。WPF 发布 9dd9fac52d29，583 文件、20 程序集、69 DXBC 校验通过。

见[执行记录](task/20261226_公网远控与运维.md)和[实现规格](spec/public-desktop-operations.md)。

在子项目执行 `dotnet run --project tests/PluginSessionSmoke -c Release -- --public-target`，覆盖列表重排、消失、空表、日志脱敏、PNG 位深、隔行、版本与静态模式边界。分别执行 `npm test`、`npm run test:ui`、`npm run test:clipboard`、`npm run test:video:startup`。Windows 缺 .NET 6 时仅给测试进程指定 DOTNET_ROLL_FORWARD=Major。浏览器视频夹具依赖带 libx264 的 ffmpeg。Windows 锁定旧 HostTests 输出时为测试进程单独设置 ArtifactsPath，勿终止其他进程。

实机回归在已绑定且指纹匹配的记录上选择第二行，点击刷新，确认列表查询中禁用且查询后按 ID 恢复。连接后按 session 关联两份日志，核对 PendingPublicTunnel、OriginalTunnelOptions.HostId、网关验证、名称匹配和 ICE。未获授权不得打开中转或覆盖剪贴板。双向图像测试只用合成图，确认上传后替换本地测试图再拉回，校验尺寸和全部 RGB 通道。

最终 ZIP 解压后复测会话 ec935120，列表刷新和拨号均锁定，断开后恢复。两次 route.open 均为 71cbcae8，网关验证和原协议名称匹配，重试后 udp-direct，标题和可见底部徽章正确。辅助插件上报 lastEncoder=native、fallback=False。旧宿主 Input 含通道开销为 6,000,373 字节，测速成功后仍无视频。 Android arm64 Debug 和 Release 编译均通过，未进行 Android 真机回归。

## Relay 管理员中转权限（2026-12-28）

NativeVideoWindow、DirectRemoteSession、RelayDirectoryClient 和 OriginalTunnelClient 按控制端权限显示中转选项，忽略普通用户的旧偏好。更新 PluginSessionSmoke 和 Android 隔离测试身份。npm run test:ui 通过，WPF win-x64 单独编译零警告零错误。npm run build 预检因协议目录已有清单外 VirtualDesktop.Android.dll 停止。 未进行 Windows 实机或手机异网联验。

## 2026-12-28 Windows 公网六轮直达

- 双 NAT 保留目录和 STUN，前五轮阻断点对点 UDP，第六轮放通。实际为 6 次配对和 5 次重试，第六轮选中 UDP 直达，发现、hello、四路 TCP 随机数据及半关闭通过。
- 持续阻断时第六轮结束，未申请 TURN，普通用户没有开启中转的提示。首轮回收后取消仅配对一次。高负载下部分实验等待信令应答超时，复用已编译探针单独重跑持续阻断场景通过。未改变客户端的单轮信令和 ICE 超时。
- Windows 发布包运行选路检查，直达上限 6，每轮 ICE 最多 7 秒，其他客户端默认 2 轮。启用授权中转后仍按原策略回退。未在用户的 SteamDeck 网络进行实机验证。

## 2026-12-28 远程唤醒

WPF win-x64 Release 编译通过。npm run test:ui 覆盖离线权限、浮动与固定入口互斥和浏览器四种视口。npm run test 通过，旧 net6.0 自测使用 DOTNET_ROLL_FORWARD=Major 在 .NET 10 执行。未进行 Windows 实机窗口测试。未对真实关机设备进行唤醒。

## 应用内更新

`npm run test:update` 使用临时密钥和隔离文件夹验证签名、平台、路径、同名冲突、取消、坏包、增量复用、跨源 Range、整包回退、启动失败恢复、废弃文件和用户文件保留。
`npm run test:update -- <旧client目录> <Windows局域网URL>` 对真实目录副本执行更新并再次检查版本。
`npm run test:update -- <Android局域网URL>` 模拟从 v4 检查、下载与校验 APK。网络测试不会安装到设备。真机补测自动下载关闭、断开局域网、安装授权、延后重启和连接中禁止安装。

2026-12-28 通过 test:update 和 test:ui。用 arch0 备份 da0dc0702b01 的隔离副本对接局域网 HTTP 清单，下载 8 个文件共 14,326,461 字节，复用 592 个文件。应用后校验 600 个文件，复查不重复提示。完整 ZIP 88,162,751 字节，通过 unzip 测试。Android 由 v4 检查出 v5 并下载 30,325,866 字节，apksigner 证书与旧包相同，zipalign 16 KB 检查通过。两端安装包局域网 HTTP 回读 SHA-256 与签名清单一致。未验证真实 Windows 进程切换、Android 系统覆盖安装及公网镜像。

## 原协议实时画质

- `npm run test:video-options` 在同一组协议设置对象上验证全部 200 个码率与帧率组合、重复设置、非法值、三种线路隔离、损坏偏好回退、低速换单位和空闲窗口。
- `npm run test:protocol` 核对真实协议程序集中的 DesktopBitrateLimit、MeasuredBandwidth 和 DesktopFramerate 可读写且类型正确。两个客户端的 VirtualDesktop.Mobile.Shared.dll 哈希一致。
- 实机步骤为先在直达中依次应用 1 Mbps / 30 FPS 和 12 Mbps / 60 FPS，核对当前连接不中断。保持播放声音并静置画面，再移动窗口观察实际视频与目标分开变化。局域网和授权中转选不同值，重连确认各自回填。断开时控件应隐藏，插件会话保持原设置。
2026-12-28 完成双端原协议画质实现，test:video-options 通过 253 项，额外覆盖部分属性写入失败后的恢复和无法保存偏好时的提示。test:protocol 和 test:ui 通过。真实会话切换仍待设备验证。
