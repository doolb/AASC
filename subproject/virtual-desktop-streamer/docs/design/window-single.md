# 单窗口独立显示（RemoteApp 模式）· 宿主插件

## 使用场景

在既有任务栏融合与办公传输（含 `ClearCodec + RemoteFX`）基础上，为 Windows 与 Linux X11 宿主增加单窗口独立显示（类 RemoteApp）协议能力。宿主同步每个远程应用窗口的桌面物理像素矩形（含所属可见弹窗/下拉菜单联合边界），支持非最大化置顶激活、客户端拖动缩放同步远端窗口尺寸，并在单窗口激活期间对办公编码器执行按聚焦区域裁剪以节省背景桌面带宽。

## 兼容与约束

- 仅在具备 `windowSwitch`（`media + input + apps`）、支持 `ISingleAppWindows` 且处于协议 2 时，在 `session.ready` 声明 `windowSingle: true`（同时支持办公模式以及原协议/插件视频的辅助插件连接，不再仅限 `canOffice`）；支持 `IMoveAwareAppWindows` 时同步声明 `windowMove: true`。旧版客户端或仅实现 `IAppWindows` 的平台自动保持原行为。
- 复用既有 `wf-` 请求标识、授权校验和频率限制：
  - `window.list`：在原有窗口项中附加可选的桌面物理像素矩形 `x, y, width, height, minimized`、主窗口锚点矩形 `mainX, mainY, mainWidth, mainHeight` 以及会话内随机 16 位匿名进程分组标识 `group`（同一远程进程共享相同 `group`，不同进程分配不同 `group`，绝不泄露原始 PID 或路径，旧客户端自动忽略），同时在回执附带 `desktopWidth, desktopHeight` 供原协议视频缩放编码映射；Windows 宿主在计算窗口及所属可见弹窗联合边界时与目标窗口所在显示器工作区（`MONITORINFO.rcWork`）求交，自动排除未自动隐藏的远程任务栏像素。
  - `window.activate`：新增可选参数 `noMaximize: true`，激活并置顶目标窗口时保持窗口自身尺寸不强制最大化，并在 `window.activated` 中返回权威 `windowBounds`（含主窗口与所属可见弹窗联合边界）及 `desktopWidth, desktopHeight`。
  - `window.resize`：仅允许调整当前目录已知且未最小化的窗口尺寸，按当前采集桌面宽高安全限幅（最小 `160×120`，最大不超过桌面宽高），返回调整后的权威 `windowBounds` 与 `desktopWidth, desktopHeight`。
  - `window.crop`：显式绑定或清除当前聚焦窗口目标（`target` 为空表示恢复整屏）。
  - `window.moveStart`、`window.updated` 与 `window.cursor`（`IMoveAwareAppWindows` 与 `session.ready.windowMove` 能力）：当单窗口聚焦目标生效时，Windows 宿主在独立消息循环线程上通过 `SetWinEventHook`（`WINEVENT_OUTOFCONTEXT`）仅监听目标窗口所在 `(process, thread)` 的系统移动开始、最小化/还原、位置尺寸变化、弹出菜单开关与标题变化事件：
    - 检测到真实标题栏拖动开始（排除 `WM_NCHITTEST` `10..17` 拖边缩放）后，立即发 `WM_CANCELMODE`、注入左键抬起并必要时用 `SetWindowPos` 还原原位，同时推送 `{ type: "window.moveStart", target }`。
    - 检测到最小化、最大化、位置/尺寸、右键菜单弹出或标题变化时经 35ms 合并节流实时推送 `{ type: "window.updated", target, windowBounds, desktopWidth, desktopHeight, data: title }`，消除 1.5s 轮询延迟。
    - 聚焦单窗口期间以轻量 50ms 节流比对 `GetCursorInfo` 标准系统光标句柄（14 种 `IDC_*` 枚举），变化时推送 `{ type: "window.cursor", target, cursor }`（零图片带宽）。
- 权限要求：`window.resize` 与 `window.crop` 同样受 `HasWindowSwitch`（`media + input + apps`）约束，且禁止通过 WebRTC DataChannel 绕过主插件通道。
- **单窗口裁剪省流与基线一致性**：
  - 办公编码器 `OfficeEncoder` 在收到有效裁剪矩形时（非 `Reset` 首帧），仅对与裁剪矩形（含外扩安全边距与所属可见弹窗）相交的 128×128 区域进行变化编码，跳过背景桌面无关变化。
  - 被跳过的区域不覆写编码器已同步基线，确保窗口移动、弹出菜单或退出单窗口恢复整屏时自动补齐未发送区域，不产生残影或漏刷。
- 安全边界：不提供远程启动路径、不关闭远程真实应用；断线、撤权、桌面锁定或释放目录时自动清除裁剪状态。

## 交付验证

`RemoteGamepad`（`net471` + `net10.0`）已 0 错误编译通过；`HostTests` 共 1,205 项检查全部通过，覆盖 `ISingleAppWindows` 能力声明、`window.list` 矩形附带、`window.activate(noMaximize)`、`window.resize` 限幅与非法拒绝、`window.crop` 绑定清除、`SingleWindowGeometry` 坐标映射以及 `OfficeEncoder` 单窗口裁剪跳过背景区域且退出后逐像素零残影补齐。待 Windows 实机（61）与 WPF 联调复核。

[实现](../spec/window-single.md) · [任务](../task/20261230_1940_单窗口独立显示.md)
