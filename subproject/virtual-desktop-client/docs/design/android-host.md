# Android 作为 VD 插件宿主（AndroidHostService）— 已由方案 B 替代

> **状态说明（2027-01-02）**：根据架构精简决策，Android 被控端不再承载重型 VD 插件协议宿主与原协议宿主，相关 `android/Host/*`、`vd_host_accessibility.xml` 及 `VirtualDesktop.Protocol.Core` Android 引用已在 `0.13.6 (v20)` 完整移除，替换为零编码轻量方案 **[Android 轻量本机 ADB 公网 UDP 转发（方案 B）](adb-relay.md)**。
>
> **保留能力**：本阶段实现的跨端 **`0° / 90° / 180° / 270°` 画面旋转与点击坐标逆变换**（`src/Shared/AndroidHostProtocol.cs` 中的 `VideoRotation` 及 WPF D3D11 / Android `MediaCodec` 旋转适配）完整保留并继续服务于全部工作台会话。

---

## 历史设计归档（已下线）

### 1. 原目标

将 Android 手机抽象为标准 **VD 插件协议 v2 宿主机**（TCP `38960`）与 **VD 原协议宿主机**（UDP `38850` 发现 + TCP `38810–38840` 四通道），共用同一套系统录屏与无障碍控制后端，使 WPF、Android、Web 以及原版 Quest VD 客户端都能直接通过统一工作台连接并控制手机；同时在 WPF 与 Android 控制端工作台补齐 `0° / 90° / 180° / 270°` 画面旋转与点击坐标逆变换。

## 2. 协议与接入

- **局域网插件协议 v2（TCP 38960，WebSocket `/session`）**：
  - 复用标准插件握手：`session.authenticate (protocol: 2, token)` → Keystore 固定令牌常时比对（复用 `MobileTokenStore`）→ 回复 `session.ready`。
  - `session.ready` 顶层携带 `hostName`、`hostPlatform: "android"`、`video`、`input`、`clipboard`、`textInput`、`audio`、`desktopDisplays` 以及可用屏幕列表 `screens`。
  - 视频：收到 `video.start` 后回复 `video.ready (codec: "h264", width, height)`，通过 `PluginSampleWire`（二进制 `kind = 7` + 13B 帧头 + Annex-B H.264）低延迟推流，并设置 `KeyRepeatPreviousFrameAfter = 100ms` 保证静止屏幕立即出首帧；WPF 端识别 `hostPlatform == "android"` 时自动兼容 WebSocket 视频流并自动起流。
  - 输入：处理标准 `input.send`（`0..1` 归一化坐标直接采用，大于 `1` 按像素归一化）、`input.release` 与扩展 `input.androidNav (key: "back" | "home" | "recents")`。
  - 剪贴板：支持 `clipboard.text` 双向纯文本同步。
- **局域网原协议宿主（可选，UDP 38850 + TCP 38810–38840）**：
  - 复用 `VirtualDesktop.Protocol.Core`（`UnifiedProtocolHost` + `OriginalControlSessionHandler`），共享 `ProjectionHostBackend` 录屏 H.264 帧与无障碍输入，空音频后端不占 Android 9 麦克风；支持原协议授权账号白名单配置与断线自动回到 `38850` 待命。
- **画面旋转与横竖屏跟随**：
  - WPF 工作台：支持 `0° / 90° / 180° / 270°` 旋转（插件/原协议通过 D3D11 `VideoProcessorSetStreamRotation` 硬件旋转 + `VideoViewport.RotateInverse` 指针逆变换；原生 VNC/RDP 通过 `LayoutTransform` 旋转）。
  - Android 控制端工作台：支持 `0° / 90° / 180° / 270°` 旋转（`MediaCodec` `KeyRotation` + `AspectSurfaceView` 交换比例 + `VideoPointerController` 触控逆变换）。
  - Android 宿主端：通过 `Display.GetRealSize` 实时读取真实屏幕尺寸与旋转，手机切横竖屏时自动重编切换方向。

## 3. 双采集与控制后端

上层协议与底层采集解耦，通过 `IAndroidHostBackend` 支持两种后端：

1. **免 ADB 通用后端（`ProjectionHostBackend`）**：
   - 画面：复用 `MediaProjection` + `MediaCodec (video/avc)` 硬件编码输出 Annex-B H.264。
   - 输入：用户可选启用无障碍服务 `AndroidHostAccessibilityService` 注入触控点击/滑动与返回/主页/最近任务；未启用无障碍时以只读观看模式运行。
2. **本机 ADB / scrcpy 增强后端（`LocalScrcpyHostBackend`）**：
   - 复用现有 `PhoneAgentWire` + `scrcpy-server 4.1`，自动枚举内屏与 DeX 外屏并映射为标准 `desktop.displays` / `config.set (scope: "desktop.monitor")` 切屏，支持高权限触控/DeX 键鼠与免录屏弹窗采集。

## 4. 过渡与退场策略

- Phase 1 先与现有「手机自带网关（`MobileLanActivity`）」并存，待真机实测稳定后再统一移除旧的 `VD-MOBILE/2`、`VD-GATEWY/2`、`MobilePeerCheck` 私有层，最终只保留「Android VD 宿主」与「无客户端传统 ADB 直连」。
