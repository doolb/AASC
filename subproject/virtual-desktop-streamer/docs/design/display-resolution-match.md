# 远程虚拟分辨率匹配本机当前屏幕（宿主插件）

## 使用场景

客户端在办公模式、插件视频或原协议（经辅助插件）连接 Windows 宿主时，用户希望一键将远程桌面分辨率调整为与本机当前所在显示器一致的真实物理分辨率，并在断开连接或主动点击恢复时自动还原宿主原始显示状态。

## 策略 A（主屏优先，虚拟屏兜底）与兼容约束

- **权限与能力**：复用既有 `display` 权限与协议 2 认证 WebSocket，不新增独立 HTTP 配置接口；当 `protocol == 2 && access.Has("display")` 且宿主运行于 Windows 交互桌面时，在 `session.ready` 声明 `displayResolution: true`。
- **协议消息**：
  - `display.resolution.status`：查询宿主当前主屏分辨率、刷新率、是否处于会话覆盖状态以及原始分辨率。
  - `display.resolution.match`（参数 `width`, `height`, 可选 `data: "exact" | "nearest"`，默认 `"nearest"`）：按策略 A 执行分辨率匹配，成功后返回 `display.resolution.current`（携带实际生效 `width, height, refreshRate, source, exact, active, originalWidth, originalHeight`）。
  - `display.resolution.restore`：恢复会话覆盖前的原始主屏分辨率或回收本次创建的临时虚拟屏，返回 `display.resolution.current`。
- **策略 A 执行顺序**：
  1. **主屏精确匹配优先（含旋转屏兼容）**：查询当前 Windows 主屏的当前方向（`dmDisplayOrientation`）及所有同方向 32 位模式（优先使用 `EDS_ROTATEDMODE (0x4)` 枚举，确保 Steam Deck/掌机/竖屏等旋转屏完整识别横屏模式且不误旋转）；若当前主屏已是目标尺寸则直接返回成功；若主屏驱动支持精确 `(width, height)`，先执行 `CDS_TEST` 预检，再用 `ChangeDisplaySettingsEx(..., 0)` 动态切换（**绝不写入注册表**），首次覆盖时保存原始模式供断开自动恢复。
  2. **原厂虚拟屏兜底（`Root\vdvmd` + 动态临时主屏）**：若主屏硬件不支持目标分辨率（例如小屏设备 `1280×800` 需匹配外接 `1920×1080` / `2560×1440`），通过宿主 `VirtualMonitorControl` 检查原厂虚拟屏：
     - 已有有效原厂虚拟屏时，优先精确调整其模式（若驱动模式表无精确项且允许近邻，则选取最接近的同比例模式），并记录其原始尺寸供断开恢复；
     - 无原厂虚拟屏时，优先走 `IHostSessionDisplayServices` (`monitor.session.add`)；若宿主机为旧版 SDK（未实现会话副屏接口但具备 `IHostVirtualMonitorServices`），兼容回退到 `monitor.add`（遇 `VirtualDesktop.Server` 首次冷启动管道超时自动等待并重试一次），仅跟踪本会话新建且 `owned=true` 的虚拟屏目标；
     - 虚拟屏就绪后，通过纯内存动态拓扑切换（`CDS_SET_PRIMARY | CDS_NORESET` + 坐标平移 + `ChangeDisplaySettingsEx(null, null, 0, 0, 0)`，**绝不写注册表**）将其临时设为 Windows 主屏，使办公新协议、GPU 视频及原协议采集直接按目标虚拟分辨率推流。
  3. **主屏近邻安全回退**：若虚拟屏不可用且允许近邻匹配，仅当主屏存在比当前分辨率更接近目标的受支持模式时才动态切换（绝不把小屏反向降级到更低分辨率），并如实标记 `exact: false`；否则返回明确错误码与主屏最大支持尺寸。
- **并发与自动恢复**：全进程共享会话显示锁，防止多连接互相覆盖原始分辨率基准；连接断开、主动恢复或插件卸载时按严格顺序还原：**先将原物理屏动态切回主屏 → 再移除本会话创建的临时虚拟屏（或恢复既有虚拟屏原模式）→ 校验并恢复原主屏分辨率**。

[实现](../spec/display-resolution-match.md) · [任务](../task/20261231_0940_远程虚拟分辨率匹配本机屏幕.md)
