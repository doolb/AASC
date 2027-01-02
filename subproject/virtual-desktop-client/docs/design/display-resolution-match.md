# 远程虚拟分辨率匹配本机当前屏幕（WPF 客户端）

## 使用场景

用户在本地任意显示器（支持多屏与 125%/150%/200% 高 DPI 缩放）通过办公模式、插件视频或原协议（经辅助插件）连接 Windows 宿主时，可一键将远程分辨率匹配为与本机当前窗口所在屏幕一致的真实物理分辨率，亦可开启「连接后自动匹配本机当前屏幕」或一键恢复远程原始分辨率。

## 兼容与约束

- **本机物理分辨率精确探测**：使用 Win32 `MonitorFromWindow` + `GetMonitorInfoW` + `EnumDisplaySettingsExW(ENUM_CURRENT_SETTINGS)` 直接读取客户端窗口所在显示器的真实物理像素宽高与刷新率，不受主屏差异和 WPF DPI 缩放干扰。
- **全模式复用**：通过现有控制通道发送 `display.resolution.status / match / restore`（办公/插件视频走主 `PluginRemoteSession`，原协议走已认证的 `auxPlugin`），不新增 HTTP 接口，仅在宿主声明 `displayResolution: true` 时展示面板。
- **可选自动匹配**：提供「连接后自动匹配本机当前屏幕」本机偏好开关（默认关闭，持久化到客户端本地配置），开启后每次连接就绪自动发送一次 `display.resolution.match`；断开时由宿主自动恢复原分辨率，避免遗留修改。
- **诚实反馈**：面板展示本机当前屏物理分辨率、远程实际生效分辨率、生效方式（主屏切换 / 原厂虚拟屏）以及是否精确匹配（非标屏幕近邻匹配或驱动不支持时清晰说明）。

[实现](../spec/display-resolution-match.md) · [任务](../task/20261231_0940_远程虚拟分辨率匹配本机屏幕.md)
