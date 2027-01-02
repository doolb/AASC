# 客户端 Wintab 远程数位板采集设计

> 状态：源码已实现并完成 `Client.Wpf` Release 构建（2027-01-01），待在具备真实 Wintab 驱动的 Windows 机器实机联验。协议与宿主端设计见 [wintab-pen.md](../../../virtual-desktop-streamer/docs/design/wintab-pen.md)。

## 1. 范围与边界

- 仅覆盖 **`Client.Wpf`（Windows）**，**只使用本地 `wintab32.dll`（Wintab 1.4 C API）**采集压感笔数据；不接入 Windows Ink / WPF `Stylus` 回退，不改动 Android 或 Web 端。
- 复用现有插件 WebSocket 会话（`PluginRemoteSession`），支持全屏视频、办公模式及单窗口融合裁剪画面。

## 2. 采集与交互规则

1. **按需动态加载**：通过 `LoadLibrary("wintab32.dll")` 动态加载，避免未装数位板驱动的普通电脑启动报错；未检测到本地 Wintab 驱动时点击开启给出明确提示。
2. **显式开关与互斥**：
   - 当宿主 `session.ready` 返回 `pen: true` 时，在控制面板输入工具区显示“开启 Wintab 数位板”按钮（并展示宿主后端类型）。
   - 与平板多点触控、沉浸鼠标、按键映射、仅观看互斥；开启前自动释放已有输入状态。
3. **画布坐标复用**：
   - 在 `D3D11VideoHost.WndProc` 中转发 `0x7FF0..0x7FFF`（`WT_PACKET` / `WT_PROXIMITY`）至 `WintabCapture`。
   - 将 Wintab 系统坐标换算为本地屏幕坐标后经 `ScreenToClient(video.VideoHandle)` 转为客户区像素，直接复用 `SingleWindowGeometry.MapClientToDesktop`（单窗口裁剪）与 `CurrentViewport().Map` + `VideoFrameLayout.MapZoom`（全屏/缩放）得到归一化 `[0..65535]`。
4. **鼠标去重与键盘保留**：
   - 笔处于 `InRange` 且位于有效画布内时，抑制 `NativeVideoWindow.Input.cs` 中重复的 `WM_MOUSEMOVE` / `WM_LBUTTON*` / `WM_RBUTTON*` 转发，避免 Wintab `CXO_SYSTEM` 产生双光标/双点击。
   - 键盘快捷键（`Ctrl+Z`、`Space`、`Alt` 等）与鼠标滚轮保持正常转发。
5. **安全收尾**：
   - 笔离开悬停（`WT_PROXIMITY(0)`）、移出画布且未落笔、窗口失焦、按 `Esc`、切窗、停止会话或断开连接时，立即发送带 `Cancel` 标志的 24 字节离屏帧并恢复常规鼠标转发。
