# MMD-AR 通用 MD 布料与分层材质/液体核心设计（Phase 0–2 已实现）

> 版本：v0.3 · 2026-12-13  
> 变更说明：在 v0.2 基础上补充 **`fitMode: 'tight'` 贴身 MD 裁片特化加速策略**（O(1) 局部三角面爬山、活跃区 ROI 分流、按需自碰撞剔除、跳过弯曲约束与 WebGPU 骨骼矩阵直传）。

### 通用身体分区与同帧对齐

角色、碰撞体和分区着色使用同一帧的骨骼及顶点形变。量体使用模型本地纵轴长度和世界缩放，转动角色不应改变布料间隙。体表顶点只转换一次到世界空间，分区网格和衣物直接挂在主场景。使用主相机绘制前的场景回调，避开独立动画循环带来的一帧延迟。重复渲染不重复推进求解，脱下和重新量体要恢复原回调。

## 1. 设计目标与非目标

### 目标
1. **复用 `mmd-ar-test` 角色底座**：直接复用本地 PMX/VMD 解析、本地资源匹配、共享 WASM SIMD 全身 IK、动作播放、灯光预设、骨架选择和工程读写。
2. **用统一 MD（Marvelous Designer 风格）裁片做丝袜、内衣、内裤与通用服装**：
   - 大腿袜/过膝袜/短袜由腿筒 MD 裁片（85%–92% 预张力）+ 脚部缝线缝合贴合；连裤袜、内裤、内衣（前胸/侧围/肩带）均使用同一套预张力 MD 裁片与通用弹性边界（`elasticEdges`）；
   - 与围裙、裙摆、上衣共用同一套 2D 裁片、经向、缝线、物理求解、PBR 材质和表面液体管线，默认以 Miya 与雪初音（`/mnt/mmd/pmx/雪初音-全-次标准-调整骨.pmx`）为双模型基线，并天然适配任意本地导入 PMX 体型（不接入旧 `siwa` 的 Rio 模型）。
3. **WebGPU Compute 优先加速**：通过 WGSL Compute Shader 并行求解图着色 XPBD、体表碰撞、自碰撞与表面液体，支撑高密度丝袜网格；无 WebGPU 环境（非 HTTPS/localhost 或旧设备）自动回退到 WASM SIMD 或 JS CPU。
4. **统一透视 PBR 与可注册表面液体**：在 `mmd-ar-test` 的 `PerspectiveCamera` + Three.js r160 ESM 渲染管线内，实现 7 种面料预设（丝袜、丝绸、棉布、毛线、毛绒、皮革、乳胶）、复合贴图与质量守恒表面液体场。
5. **制作/试玩双模式隔离**：提供按需加载的独立工作模式入口，未保存草稿可直接试玩，返回编辑不污染原工程。

### 非目标
- **不整体搬运旧 `siwa` 页面代码**：不引入其 `three.min.js`（r174 全局脚本）、`engine.js`/`game.js` 单体脚本、正交相机、写死 128 边 Rio 腿部截面、2D 平面水面倒影及未核清授权的音频/模型缓存。
- **不再扩展 `build.js` 字符串替换补丁**：新增模块严禁通过 `web-*-inject.js` 文本替换方式侵入正式端源码；只通过单一 ESM 挂载点接入。
- **不替代工业制版或自由三维流体**：首版不做工业级放码/DXF 互换，也不做自由三维体积流体压力求解。

## 2. 总体架构与模块边界

所有新模块以纯 ESM（Three.js r160 兼容、零全局污染、可独立单测）组织在独立子目录（建议 `3rd/mmd-ar-test/md-cloth/`），通过唯一适配入口接入 `mmd-ar-test`：

```text
mmd-ar-test 底座（PMX/VMD、WASM SIMD 全身 IK、灯光预设、资源解析）
                            │
                    md-cloth-adapter（唯一挂载点）
                            │
        ┌───────────────────┼───────────────────┐
        ▼                   ▼                   ▼
 md-body-collider    md-pattern-editor   md-studio-mode
（只读变形体表代理）  （2D裁片/缝线/历史） （制作/试玩隔离）
        │                   │                   │
        └─────────┬─────────┘                   │
                  ▼                             ▼
           md-cloth-solver              输入路由 & 会话快照
     ┌────────────┼────────────┐
     ▼            ▼            ▼
  WebGPU      WASM SIMD     JS CPU
（默认首选）  （自动回退）  （单测基准）
                  │
                  ▼
     统一 MD Garment（丝袜 / 围裙 / 裙 / 上衣）
          ＋ md-hosiery-extras（袜口卷边 / 鞋内锚定 / 压痕增强）
                  │
                  ▼
     md-material-layers & md-surface-flow
    （透视分层 PBR + 可注册表面液体/天气）
```

### 模块职责清单

| 模块 | 职责边界 | 依赖约束 |
|---|---|---|
| `md-cloth-adapter.mjs` | 连接 `mmd-ar-test` 的当前模型、骨骼矩阵、相机、灯光、帧循环与输入事件；管理启停与资源释放 | 唯一感知 `mmd-ar-test` 宿主的模块 |
| `md-body-collider.mjs` | 从当前蒙皮网格构建只读体表碰撞代理：骨骼包围体粗筛 + 局部 BVH 最近点 + 局部一环邻域爬山 + 表面速度 | 不写回骨骼或 PMX 刚体；支持通用解剖分区（`torso`/`chest`/`pelvis`/`leg-l`/`leg-r`/`in-shoe`/`hidden-garment`） |
| `md-pattern-editor.mjs` | 2D 裁片多边形、经向、预张力（缩水率）、分区材质、边界固定点、按弧长缝线配对与历史撤销/重做 | 纯数据 + 独立 2D 画布，不耦合 3D 渲染循环 |
| `md-cloth-solver.mjs` | 统一约束布局与后端调度器，支持 `webgpu`（WGSL Compute）/ `wasm-simd` / `js-cpu` 三档无缝切换 | 统一处理经纬、剪切、弯曲、预张力缝线、体表与自碰撞 |
| `md-siwa-hosiery.mjs` | 贴身丝袜特化引擎（复用原 `siwa` Rest Surface 绑定 + `FabricDynamics` 局部补丁 XPBD）：运行时从 `BodyCollider`（`space: 'local'`）投射生成无缝环形高密袜面，未拉扯时 `O(N)` 跟随骨骼零抖动，拉扯时仅局部活跃补丁跑 XPBD 与外法向推出 | 保留 `md-cloth-solver.mjs` 给通用 MD 宽松裁片（围裙/裙摆/外套） |
| `md-material-layers.mjs` | 透视 PBR 材质层：丝袜各向异性 GGX/Charlie、Fresnel 掠射覆盖、拉伸/离肤动态透光、皮肤局部散射、水膜反射、7 套面料预设 | 兼容 `mmd-ar-test` 线性光照、阴影贴图与低档降级 |
| `md-surface-flow.mjs` | 可注册表面网格液体场：重力投影输运、跨缝连通、层间渗透、质量账本、示踪水滴/泡沫/黏液及吹风联动 | 支持在 WebGPU 后端并行步进；质量归属表面单元 |
| `md-studio-mode.mjs` | 独立工作模式 UI 与双模式控制器（制作 / 试玩 / 返回制作）、工程版本与本地快照管理 | 共享只读模型与贴图；草稿与试玩模拟态严格隔离 |

## 3. WebGPU Compute 加速与跨渲染器架构

由于 `mmd-ar-test` 当前使用 Three.js r160 `WebGLRenderer`（WebGL2），WebGPU Compute 与 WebGL2 无法直接零拷贝共享 GPU Buffer，因此必须遵守以下设计：

1. **整帧合批，禁止逐子步回读**：单帧全部物理子步（如 6–12 步）以及约束图着色迭代合并为**单次 `queue.submit`**，全程在 GPU Storage Buffer 内完成，绝不在子步间 `await mapAsync`。
2. **双缓冲异步回读流水线（Double-Buffered Staging）**：仅在整帧模拟结束后，向交替的两个 `MAP_READ` Staging Buffer 发起一次异步拷贝与 `mapAsync`，将结果顶点坐标与应变（4,000 顶点约 48–64 KB）回传 CPU 并通过 `bufferSubData` 更新 WebGL2 渲染缓冲，避免阻塞主线程渲染。
3. **三档后端自动降级**：
   - `webgpu`（默认首选）：需安全上下文（HTTPS/`localhost`）且存在 `navigator.gpu` 适配器；开启中高密度网格（如单件丝袜 2,000–8,000 顶点）、GPU 空间哈希/LBVH 自碰撞与并行表面液体。
   - `wasm-simd`（自动回退）：无 WebGPU 时自动启用，复用 `3rd/mmd-ar-test/wasm-pgs` 构建链，切换为低模模拟网格（300–1,200 顶点）+ 重心坐标高模插值。
   - `js-cpu`（测试基准）：供 Node 单元测试与 WebGPU/WASM 数值误差比对使用。
4. **未来零拷贝平滑演进**：WGSL Compute Buffer 布局与标准顶点属性对齐，未来若渲染端升级到 `WebGPURenderer`，可直接去除 Staging 回读步骤实现零拷贝渲染。

### 3.1 贴身 MD 裁片特化加速（`fitMode: 'tight'`）

不破坏统一 MD 裁片数据模型，只需在 `GarmentInstance` 上声明 `fitMode: 'tight' | 'loose'`，求解器对丝袜、紧身衣等贴身裁片自动启用快路径：

1. **O(1) 局部三角面爬山（Local Triangle Walk）替代全局 BVH**：贴身裁片缝合收紧后，为每个顶点记录初始绑定的体表三角面索引与重心坐标；后续帧优先沿该面 1–2 环邻域爬山求最近点，仅当局部顶点被拉离体表超过阈值（`airGap > bvhFallbackThreshold`）时才回退到 BVH 查询。
2. **紧贴区休眠 + 活跃区（ROI）精细求解**：静态紧贴区直接按绑定蒙皮位移 + 极少迭代的切向张力松弛；仅对拉扯半径内、膝弯褶皱带、袜口边界等活跃区执行完整多子步 XPBD。
3. **按需剔除自碰撞**：默认对平滑紧贴单腿区域关闭点面/边边自碰撞，仅对离肤拉扯区、膝后堆积带、双腿内侧接近带开启空间哈希自碰撞。
4. **跳过高成本弯曲约束**：贴身高弹薄料由面内预张力与体表支撑主导，跳过二面角弯曲约束，仅保留经纬距离、剪切与缝线约束，使 WebGPU 每子步图着色 Pass 数减半。
5. **WebGPU 骨骼矩阵直传（Skinning-on-GPU）**：WebGPU 后端每帧仅上传骨骼 `mat4` 数组（数 KB），由 Compute Shader 在 GPU 内直接计算体表代理顶点位置，省去整套蒙皮网格逐帧上传带宽。
6. **衣层顺序与通用弹性边界**：支持按 `layerOrder`（`0 = 体表`、`1 = 内衣/内裤`、`2 = 连裤袜/丝袜`、`3 = 外衣/裙摆`）自动叠加对下层贴身裁片的微小法向安全间隙，防止穿插闪烁；将袜口、腰头、腿口、下围、肩带统一抽象为 `elasticEdges` 弹性边界。

## 4. 与现有 `mmd-ar-test` 的共存与互斥规则

1. **物理求解严格互斥**：原 PMX 刚体（Ammo / WASM PGS / XPBD）与旧顶点布料（`web-vertex-cloth*.mjs`）不得与 MD 服装作用于同一衣物网格；角色躯干仅通过 `BodyCollider` 单向驱动 MD 服装碰撞。
2. **输入与手势路由互斥**：同一时刻只允许一个工具捕获指针：`镜头控制`、`WASM 全身 IK 牵引`、`MD 裁片/选区编辑`、`游玩交互（拉扯/穿脱/浇水/吹风）` 严格互斥；切模式或失焦时自动释放捕获。
3. **渲染与相机对齐**：统一运行在 `PerspectiveCamera` + `mmd-ar-test` 灯光预设下；低档画质可关闭皮肤额外散射与高频粒子，不破坏原有 AR 透明背景、阴影与 AO/TAA 开关。
4. **按需加载与资产合规**：通过动态导入按需加载，不增大 `mmd-ar-test` 默认首屏与 Android APK 体积；不引入未核清授权的旧 `siwa` 音频或模型缓存。

## 5. 核心接口与数据结构约定

| 接口 / 数据 | 核心字段与职责 |
|---|---|
| `CharacterBridge` | `{ getSkeleton(), getSkinnedMeshes(), getRootTransform(), sampleBoneVelocities(dt), getModelFingerprint() }`，统一右手系、Y 轴向上、身高归一化尺度 `H` |
| `BodyCollider.query(point)` | 返回 `{ closestPoint, normal, signedDistance, surfaceVelocity, zoneTag, triIndex, barycentric, confidence }`；`zoneTag` 使用通用身体分区（`torso`/`chest`/`pelvis`/`leg-l`/`leg-r`/`in-shoe`/`hidden-garment`） |
| `PatternDocument` | `{ version, units, fitMode, layerOrder, panels[], seams[], pins[], elasticEdges[], shrinkRatio, materialZones[] }`，纯 JSON 可序列化，支持 `createHistory` 撤销重做 |
| `GarmentInstance` | `{ id, fitMode: 'tight' \| 'loose', simMesh, renderMesh, surfaceBindings?, backendHandle, warpWeftDirs, hosieryExtras?, state: SurfaceState }` |
| `MaterialProfile` | `{ id, version, preset, mechanics, optics, moisture, maps }`，颜色图 sRGB、参数图线性；不透明度优先级：破损/穿戴边界 > 100% 锁定 > 手动/自动 |
| `SurfaceState` | `{ stretch, areaRatio, airGap, pressure, wetness, foam, slime, integrity, visibleMask }`，供渲染、阴影、拾取、压痕与液体共享 |
| `StudioSession` | `{ draftDoc, playableSnapshot, playState, historyCursor }`；试玩与制作状态严格隔离 |

## 6. 分阶段实施路线（Miya 丝袜优先）

| 阶段 | 核心目标 | 交付物与最小验收标准 |
|---|---|---|
| **Phase 0 · 挂载点与 Miya 体表代理** | 在 `mmd-ar-test` 暴露单一 ESM 挂载点，实现 `CharacterBridge` 与 `BodyCollider` | Miya 输出腿部/全身分区、鞋内排除区与穿透热图；播 VMD/WASM-IK 锚点漂移 ≤ 0.1% H；不破坏 `test:mmd-production` |
| **Phase 1 · 最小 MD 裁片闭环（Miya 穿基础过膝袜）** | 实现 `md-pattern-editor` + `js-cpu` 基准求解器 + 预张力缝合与鞋内锚定 | 2 片腿筒 MD 裁片按弧长缝合并自动收紧贴合 Miya 双腿，播 VMD/屈膝不穿模、鞋内不穿出，支持横拖拉扯回弹、撤销与保存重载 |
| **Phase 2 · 透视分层 PBR（Miya 丝袜视觉成型）** | 实现 `md-material-layers`，对齐 `mmd-ar-test` 灯光预设、原生 ShadowMap 阴影与线性空间，并支持多 Pass 顶点外扩毛绒（Shell Fur） | **已实现**：内置 8 槽材质表（0–7）与 `uMaterialIdMap` 分区查表、丹数透肤、Fresnel 掠射覆盖、各向异性高光、拉伸变透、哑光度、100% 不透锁定与原生软阴影接收；毛绒（ID=5）采用多 Pass 法线外扩 + `h²` 重力垂坠 + 掠射角抗分层，自适应短绒（16 层）/ 中绒（24 层）/ 长绒（32 层），非毛绒区零额外 draw call |
| **Phase 3 · WebGPU Compute 加速与自碰撞** | 实现 WGSL 图着色 XPBD + 双缓冲异步回读 + GPU 碰撞 + WASM SIMD 自动回退 | **WASM SIMD / Scalar 双内核已落地**：新增零依赖 C++17 内核 `md-cloth/wasm/md_cloth_simd.cpp`（6.6 KB `md-cloth-simd.wasm` + 4.1 KB `md-cloth-scalar.wasm`）与 `md-cloth-wasm.mjs`，加速表面液体 96×144 步进/蒸发/RGBA 打包（稳态 **3.8×** 提速）、丝袜 Rest Surface 同步与局部 XPBD、通用 MD XPBD，支持 `auto` / `wasm-simd` / `wasm-scalar` / `js-cpu` 自动回退与 UI 手动切换；待按需补充 WebGPU Compute 与自碰撞 |
| **Phase 4 · 丝袜穿脱/卷边/压痕与多裁片双模式** | 实现 `md-hosiery-extras`（动态卷边环 + 袜口张力压痕 + 撕裂）与 `md-studio-mode`（制作/试玩隔离），扩展连裤袜与围裙样例 | **Phase 4A 已实现**：`md-hosiery-extras.mjs` 支持渐进卷边穿脱（立体螺旋卷边环）、袜口勒肉压痕（脱下 100% 无损还原）、动态 `uDamageMap` 破洞与纵向抽丝拉丝及一键修复，叠加 `uShadowStrength`（0%–150%）阴影强度控制；待推进 Phase 4B（内衣/内裤/连裤袜/围裙多裁片叠穿与制作/试玩双模式隔离） |
| **Phase 5 · 可注册表面液体与天气** | 实现 `md-surface-flow`（含四储层重力流动与 3D 坠落液滴）、`md-hosiery-styles`（原 `siwa` 16 款丝袜与 5 套花纹）与 3D 立体鼓起液膜壳层（参考 `fabric-tear`），支持颜色/不透明度/水量/半径/黏度/表面张力/浸透/干燥/保湿、弯月面法线与双柔和面光源 | **已实现**：合入原 `siwa` 16 款丝袜款式、3D 立体鼓起液膜壳层（`createLiquidFilmMaterial`，破洞不封口 + 弯月面法线 + 原生软阴影）与 48 颗 `InstancedMesh` 3D 坠落液滴，提供清水/牛奶/柔滑乳液/蜂蜜/透明黏液/沐浴泡沫 6 套预设与完整物理参数，默认丝袜阴影强度 `150%` |

## 7. 风险与待确认事项

1. **入口形态**：在 `mmd-ar-test` 独立网页中增加按需动态加载的「服装工坊 / MD Cloth」模式入口，不改动正式端 `display.html`。
2. **WebGPU 环境提示**：在局域网明文 HTTP 访问时 UI 明确显示“当前为非安全上下文，已自动回退 WASM SIMD”，避免误以为 WebGPU 失效。
3. **旧 `subproject/siwa` 定位**：实施期间保持只读基线与参考，待 Phase 4–5 功能覆盖后再决定归档或移除。
4. **授权边界**：新模块默认使用程序化纹理与已核验 CC0 素材，不直接搬运旧 `siwa` 未核清授权的录音与内置 PMX 缓存。

## 2026-12-15 丝袜鞋口自动收口与原袜/脚饰处理

- 需求：解决丝袜包住鞋子（含未单独拆鞋材质的西施原皮）、包住脚饰鼓包、以及透肉丝袜下透出原模型白袜/花纹袜的问题，且不得导致原袜子充当小腿网格的模型（如米娅）露空洞。
- 方案：脚饰归入 hidden-garment；基于 in-shoe 顶部与脚踝骨骼 nkleY 自动收口丝袜底边；穿丝袜时将原袜子安全肤色化并隐藏脚饰，脱下 100% 无损恢复，面板提供独立持久化开关。
