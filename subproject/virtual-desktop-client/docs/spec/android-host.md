# Android 作为 VD 宿主实现规范（已下线）

> **状态说明（2027-01-02）**：Android 端不再提供原协议宿主（UDP 38850 + 四通道）与插件协议宿主（TCP 38960），已全面切换为更轻量、免录屏弹窗与免无障碍服务的 **ADB 直连 + 公网 UDP 转发** 方案，详见 [adb-relay.md](adb-relay.md) 与 [adb-direct.md](adb-direct.md)。
>
> `src/Shared/AndroidHostProtocol.cs` 仅保留跨端共用的画面旋转工具 `VideoRotation`（0°/90°/180°/270° 规范化与点击坐标逆变换）。
