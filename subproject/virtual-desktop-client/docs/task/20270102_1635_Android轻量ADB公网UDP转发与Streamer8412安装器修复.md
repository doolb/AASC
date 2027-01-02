# 2027-01-02 · Android 轻量 ADB 公网 UDP 转发（方案 B）与 Streamer 8412 安装器修复

## 1. 任务描述

1. **Windows Streamer 一体安装器修复（`subproject/virtual-desktop-streamer`）**：
   - 用户运行一体安装器时出现 `Streamer exited during binary verification`。排查确认此前打包输入切回未改动的原厂 `VirtualDesktop.Streamer-src.exe`（`5add9376…`），其 `UpdateHelper.ObfM_00509` 在检测到 `C:\ProgramData\Virtual Desktop\updates.aiu` 存在新版时会直接 `CurrentProcess.Kill()` 触发安装回滚。
   - 按用户确认方案：保留原版 `VirtualDesktop.Streamer.Setup.exe` 用于全新驱动/服务安装，打包与补丁校验改回以此前已禁自动更新的 `VirtualDesktop.Streamer.exe`（`8412fb16…`）作为底包输入，覆盖补丁产物 `095f989c…`，不在 `Plugin.Host` 额外增加更新弹窗；重新验证并发布至局域网、备份目录与外网。
2. **Android 架构精简与方案 B 落地（`subproject/virtual-desktop-client`）**：
   - 按用户决策彻底移除 Android 端的重型 VD 原协议宿主与插件协议宿主，仅保留「ADB 局域网直连」与「公网 UDP 转发」。
   - 实现方案 B：Android 侧仅运行零视频编码的轻量前台服务（`PhoneAdbRelayService` + `AdbRelayHost`），通过现有公网 Relay 与 WebRTC ICE/UDP/DTLS `ForwardTcp` 隧道将 `127.0.0.1:5555` 安全暴露给同账号控制端；控制端复用 `AdbScreenStream` / `scrcpy 4.1` 并保留跨端 `VideoRotation`。

## 2. Design 与 Spec 对齐

- Streamer：`subproject/virtual-desktop-streamer/docs/design/windows-installer.md`、`docs/spec/windows-installer.md`
- Client：`subproject/virtual-desktop-client/docs/design/adb-relay.md`、`docs/design/android-host.md`（归档）、`docs/spec/adb-relay.md`、`docs/spec/android-host.md`（归档）

## 3. 受影响模块与文件

### `subproject/virtual-desktop-streamer`
- `scripts/installer-plan.ps1`、`scripts/install-binaries-windows.ps1`、`scripts/package-installer.cjs`
- `tests/installer/install-tests.ps1`
- `docs/spec/windows-installer.md`、`docs/design/windows-installer.md`、`docs/changelog.md`

### `subproject/virtual-desktop-client`
- 删除：`android/Host/*`（6 文件）、`android/Resources/xml/vd_host_accessibility.xml`、`tests/NativeDesktopSmoke/AndroidHostChecks.cs`
- 新增：`src/Shared/Native/AdbRelayForwarder.cs`、`android/PhoneAdbRelayService.cs`、`android/PhoneAdbRelayActivity.cs`、`tests/NativeDesktopSmoke/AdbRelayChecks.cs`
- 修改：`android/Client.Android.csproj`（`0.13.6 / v20`）、`android/Properties/AndroidManifest.xml`、`android/MobileShareActivity.cs`、`android/MobileLanService.cs`、`android/UnifiedActivity.cs`、`android/NativeDesktopActivity.cs`、`android/NativeDesktopActivity.Profiles.cs`、`src/Shared/AndroidHostProtocol.cs`、`src/Shared/Native/{AdbScreenStream.cs,AdbScreenSession.cs,NativeProfile.cs,NativeGatewaySession.cs}`、`src/Client.Wpf/{NativeVideoWindow.xaml,NativeVideoWindow.xaml.cs,NativeVideoWindow.Ui.cs,NativeVideoWindow.Input.cs,NativeVideoWindow.Native.cs,Sessions/RemoteSession.cs}`、`tests/NativeDesktopSmoke/{DesktopSecurityChecks.cs,Program.cs}`

## 4. 自测、兼容性与发布验收

- **Streamer 安装器**：
  - Windows PowerShell `tests/installer/install-tests.ps1`：**140/140 通过**。
  - Linux 开发机 `npm run test:installer`：**40/40 核心 + 4/4 Node 测试通过**。
  - `npm run package:installer` 通过（61 项 `--verify-exe` 覆盖 639 文件 + `test:protocol`）。
  - 产物 `VirtualDesktop.Streamer.AASC.Setup.exe`（`eb16d4072ab3`，`134,345,728 B`，SHA-256 `b57969fc279ef8fc09b9e4a8a871c9c8fe30bf3bd49de9b3453dcc5d33f70c8f`）已同步并校验局域网、备份目录（含快照 `setup-8412-20270102-eb16d4072ab3`）与外网 HTTP/HTTPS。
- **Client 方案 B**：
  - `npm run test:native-desktop -- --unit`：**21/21 通过**（含 `AdbRelayChecks` 真实 `SIPSorcery` WebRTC ICE/UDP/DTLS 端到端转发与非回环/越权端口拦截）。
  - `npm run package:native`（69 DXBC 校验 + `test:protocol`）与 `sh scripts/build-android.sh --release` 均 0 Error。
  - Windows x64 `658915848156`（ZIP `95,946,515 B`，SHA-256 `8c0934e4bfd743ff56769b6b10e211f9d7c1661d7f98227428a21fad0eed0356`）与 Android arm64 `0.13.6 (20)`（APK `39,141,345 B`，SHA-256 `3833041253150af1a9a4ca2acef59134569db6165b6e68722f35702946052ce4`）已发布至 `/mnt/data/`、局域网、备份目录（快照 `native-20270102-658915848156-v20`）与外网 HTTP/HTTPS 双端验签通过。
  - Note 8（`192.168.1.6:5555`）原地覆盖升级至 `0.13.6 (20)`，`firstInstallTime` 保留，机内 `base.apk` SHA-256 一致。

## 5. 风险与待确认项

- 公网 UDP 转发依赖手机开启本机 TCP ADB（`127.0.0.1:5555`），重启手机后需按常规无线调试方式重新开启端口。
- 手机端首次自动签发 `phone-host-identity` 与真实异网公网打洞/TURN 回退待用户实机验收。
- 所有临时测试目录（`vd-adbhost-v20`、`vd-setup-8412`、`vd-adbrelay-v20`）已确认清理完毕。
