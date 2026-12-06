# HIE 子工程与游戏任务桥接

## 猪关卡目标导航（进行中）

在 HIE 导航包声明猪关卡的采集、布局复核、auto 求解、路线执行和胜利核验目标。运行时以现有 GoalManager 记录目标进度，通过受限桥接调用 aasc-game；遇到未知物件时将截图和候选反馈给高层 AI，可在棋盘内单步试探并重新采集。完整路线必须由已支持机制的 auto 策略求解并独立重放，执行时再次匹配现场、逐步确认和验证胜利。

游戏宿主通过 PigNavigation 加载目标，GameTaskBridge 固定参数采集；模型可提交绑定截图的布局，并可在宿主校验后进行棋盘单步试探。试探后旧会话失效并重新采集；失败或中断时不盲目重放。炸弹猪完整求解与网页同步尚未完成。实时进度与成功状态以脚本实际证据为准。

HIE、retop 和 remote-gamepad 的实际目录分别位于 `subproject/aasc-hie`、`subproject/retop` 和 `subproject/remote-gamepad`。三个子工程及 aasc-game 使用 AASC 主仓库；原 HIE 与 retop 的本地 Git 元数据移出子工程工作树，旧历史不要求合并。模型、运行数据和重建产物按忽略规则留在本地。旧 HIE 和 retop 路径通过链接兼容。

HIE 提供游戏任务桥接，读取 aasc-game 关卡识别、计划、结果并可上报卡关；真实运行必须显式启用。脚本仍负责 X11 输入与逐步验证。当前需要调用方主动读取快照，不声称已经实现自动排障。详见子工程 `docs/design/game-task-bridge.md`。

自动测试依赖的固定截图与布局样本纳入仓库，其他关卡运行记录仍保存在本机；测试样本的例外不包含日志、模型、安装包或构建产物。

2026-11-13：按用户要求，所有 `references/` 目录改为 Git 忽略；已跟踪的游戏参考资源从索引移除、文件保留本机。已有远端提交仍包含历史文件；克隆后游戏提取脚本与部分测试需要单独提供本地模板和样本。

中层优先（进行中）：导航先尝试同关卡、棋盘像素完全一致且留有实机胜利证据的已复核布局，仍须完整求解和独立重放；其他画面明确上报缺口。中层调度可选跳过不必要的高层，默认兼容旧调用。未知朝向可以通过两帧稳定且一致的候选补充；新布局完整复核和炸弹机制仍需继续实现。

## 新 Vulkan YOLO 后端与 3D/2.5D 地形定位导航（2026-12-06）

- **`VisionApiYoloBackend`（`src/recognition/yolo-client.js`）**：仿照 `OcrClient` 调用主服务端 `POST /api/vision/yolo`，使 HIE 的 `YoloDetector` 直接使用本机 `server-gpu` 或 Android 显示端的 Vulkan GPU 推理，无需依赖本地 WASM。
- **`Localizer`（`src/computation/navigation/localizer.js`）**：新增多地标置信度加权定位（支持相对偏移反推）、相机/角色朝向 `yaw` 融合估计以及连续移动无位移的卡墙检测（`stuck` / `stuckFrames`）。
- **`TerrainObserver`（`src/recognition/terrain-observer.js`）**：采用“YOLO 检测框 + 可选 `DepthSource` 深度图”双输入架构，将障碍物底边透视位置与可选深度/悬崖信号融合为左/中/右三扇区净空与阻断状态，并输出建议转向与可直接喂给 `NavMeshBuilder` 的世界坐标障碍观测。
- **`Spatial3dNavigator`（`src/computation/navigation/map-navigator.js`）**：在世界路径规划基础上新增相机 `yaw` 相对摇杆变换、航向偏差大时的右屏转视角指令（`camera-turn`）、3D 高度差跳跃/攀爬提示，以及卡墙或前方障碍触发的局部绕障脱困指令（`avoid`）。
