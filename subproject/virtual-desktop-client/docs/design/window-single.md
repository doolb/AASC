# 单窗口显示（RemoteApp 模式）· WPF 客户端

## 使用场景

WPF 客户端在融合模式下提供「单窗口显示（当前窗口）」开关。开启后，不弹出新的顶层窗口，直接复用现有客户端主窗口（含小窗模式、声音、键盘、中文输入法与控制中心）。点击本机任务栏任意 `[远程]` 应用入口，客户端主窗口前置并仅裁切显示该目标窗口及其所属可见弹窗/右键菜单，隐藏远程桌面壁纸与远程任务栏；点击另一个 `[远程]` 图标则在同一个客户端窗口内无缝切换应用。

## 兼容与约束

- 只要已开启任务栏融合、当前存在有效画面（支持**办公模式、局域网/公网原协议视频、以及插件 H.264 视频**）且宿主声明 `windowSingle: true` 即可启用；旧版宿主或仅实现 `IAppWindows` 的平台继续保留原有整屏最大化切换。
- **零额外窗口与按进程任务栏分组**：依然只复用当前 1 个客户端主窗口 `NativeVideoWindow` 与既有 `video`（`D3D11VideoHost`）子窗口来显示单个远程窗口；任务栏 `AppUserModelID` 改按宿主下发的匿名进程分组 `group` 分配（`Aasc.VirtualDesktop.Remote.G<group>`，旧宿主回退 `W<id>`），实现**同进程多窗合并在同一个任务栏图标下（不分离）、新进程分离到另一个独立任务栏图标**。单窗口激活某进程时，主窗口同步绑定该进程的 `AppUserModelID` 与远程应用标题/图标，并通过 Windows Shell `ITaskbarList.DeleteTab / AddTab / ActivateTab` 刷新任务栏，使当前显示的远程窗口直接以独立远程图标呈现在任务栏上；仅在刷新确认成功后隐藏对应重复的 `[远程]` 占位入口（刷新失败则保留占位入口，绝不丢失任务栏图标），退出单窗口或恢复控制中心时清除 `AppUserModelID` 并刷新还原为客户端图标。
- **办公与原协议统一硬件裁切**：`NativePlayback` 统一持有窗口裁剪矩形与宿主虚拟桌面物理宽高（`desktopWidth / desktopHeight`）。办公流继续由 `OfficeDisplay` 裁切绘制；原协议与插件 H.264/HEVC 视频流经 `SingleWindowGeometry.ScaleCropToFrame` 换算到编码帧坐标系后直接交由 `D3D11VideoPresenter` 通过 GPU `VideoProcessorSetStreamSourceRect` 零拷贝硬件裁切渲染（单窗口裁剪期间绕过整屏 LS1 纹理尺寸路径）。
- **键鼠精确映射与光标形状同步**：单窗口裁剪激活期间，主窗口的鼠标移动、点击、拖拽与滚轮经 `SingleWindowGeometry.MapClientToDesktop` 按宿主桌面物理宽高换算为 `[0, 1]` 归一化坐标，即使视频采用缩放编码也能逐像素精准命中；同时消费宿主推送的 `window.cursor` 在 `D3D11VideoHost` 的 `WM_SETCURSOR` 实时切换本机原生系统光标（I 型文本、手型链接、双向拖动等）。
- **实时状态推送、主窗口锚定防跳动与双向最小化闭环**：
  - 实时消费宿主 `window.updated`（< 40ms），点远端 `_` 最小化、`□` 最大化/还原、右键菜单弹起或标题变化即时生效；远端最小化时自动最小化本机窗口，用户从本机任务栏再次还原窗口时自动补发 `window.activate(noMaximize: true)` 同步还原远端窗口。
  - 利用宿主附带的主窗口锚点矩形 `mainX/Y/W/H` 与 `SingleWindowGeometry.AnchorExpandedWindow`，当仅右键菜单/下拉框向窗口边缘外扩或收起时同步反向补偿本机窗口 `Left / Top`，保持主应用画面像素纹丝不动。
- **自动小窗、1:1 锐利显示与系统菜单控制**：选中远程应用时自动进入无边框非置顶小窗（Windows 11 原生圆角阴影、放行双向文本/图片/文件剪贴板），默认按本机 DPI 换算等大，同时提供可选「1:1 物理像素锐利显示」模式；并在单窗口系统菜单（`Alt+Space` / 任务栏右键）注入「返回控制中心 (F11)」「窗口置顶 (Ctrl+Shift+T)」「恢复整屏显示」。
- **远端标题栏拖动监听接管（零误拦截自定义按钮）**：当宿主声明 `windowMove: true` 时关闭客户端硬编码顶栏拦截，所有自定义按钮、标签页与搜索框 100% 透传远端，仅在收到 `window.moveStart` 且本机左键仍按住时交由 Windows 原生移动本机窗口；连接旧宿主或 Linux X11 时自动保留本地顶栏 6px 拖拽兜底。
- **安全边界**：关闭或切换本机视图绝不关闭远端真实应用；断线、停播、撤权、关闭融合或目标窗口消失时自动恢复整屏并通知宿主 `window.crop(target: null)`。

[实现](../spec/window-single.md) · [任务](../task/20261230_1940_单窗口独立显示.md)
