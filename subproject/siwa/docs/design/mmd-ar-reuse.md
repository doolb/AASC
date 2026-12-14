# SIWA 复用 mmd-ar-test 的可行性评估

2026-12-13，依据本机 AASC 工作区，HEAD 为 `02d48a55d`。评估包含源码阅读、两个本地 PMX 的内存验证和部分源项目测试。SIWA 运行代码未变更。

**建议优先复用 PMX 物理段读写、本地资源解析、编辑历史和布料接触算法。** 角色控制优先对接 AASC 共享 IK。保留 SIWA 的贴身生成、卷边、组织联动、分层光学和液体场。先用裙摆验证物理接入成本。

## 一、可复用清单

除特别注明外，文件位于 `/mnt/AASC/3rd/mmd-ar-test/`。阶段编号对应 `/mnt/AASC/subproject/siwa/goal/siwa.md`。下表列出建议的接入范围，尚未把模块加入运行页面。

| 优先级与阶段 | 源文件与接口 | SIWA 接入方式和限制 |
|---|---|---|
| 高 · 1.5 | `web-local-assets.mjs`，`createLocalModelSelection`、`resolveLocalAssetUrl` | 复用相对路径、大小写、歧义检测和资源释放。替换 `rig.js` 只取同名首张贴图的策略。保留缺图占位与手动重连 |
| 高 · 1.5、5.2 | `web-editor-pmx.mjs`，`inspectPmxPhysics`、`writePmxPhysics` | 与 `motion.js` 互补。扫描原始物理段，保留原文件索引，编辑器可导出物理变更。坐标、角度限制和骨骼相对位置须转换。不能据此导出新裁片和新网格 |
| 高 · 1.8 | `web-editor-document.mjs`，`createHistory` | 已验证普通配置的撤销、重做及读取副本隔离。JSON 克隆、上限 100 步，只放可序列化编辑参数。模拟粒子、纹理、模型字节留在资源层 |
| 高 · 2.2、2.4 | `web-vertex-cloth-bvh.mjs`、`-contact.mjs`、`-self.mjs` | 复用固定拓扑 BVH、最近点、点面和边边接触。向 `dynamics.js` 提供候选或接触修正，保留经纬柔度与组织反馈。现有算法未覆盖完整连续碰撞或全身体素 SDF |
| 高 · 2.1、5.1 | `web-vertex-cloth-topology.mjs`、`-seams.mjs`、`-surface.mjs` | 复用物理骨骼链、权重分组、相容接缝、两跳邻接排除和跨组附件。先展示候选并允许手动修正。自动分组可能混入硬饰品，接缝焊接不等于裁片缝线 |
| 适配 · 1.1–1.4 | `web-human-model.mjs`、`web-human-vmd.mjs`、`web-human-ik.mjs`、`web-shared-ik-build.js` | 语义骨骼别名、缺失报告、动作采样与全身 IK。实际 IK 源在 `src/apps/web-mediacenter/ui/public/js/mmd-human-ik.mjs`，依赖 WASM SIMD。先保留 SIWA 的 VMD 和局部 IK 回退 |
| 适配 · 1.7、5.7 | `web-editor-project.mjs`、`web-editor-build.js`、`web-skeleton-selection.mjs`、`web-rigid-body-debug.mjs` | 参考工程 ZIP、清单校验、骨架选择和刚体诊断。自定义 SIWA 工程版本，分开工程、试玩、可玩作品与个人搭配。打包依赖由源项目构建生成，单拷项目模块不能运行 |
| 适配 · 3.1、3.4 | `web-pmx-project-materials.mjs`、`web-lighting-preset-library.mjs` | 可按材质名映射 GLB 的 PBR 材质，适合衣服和鞋。保留袜面与皮肤专用着色器。灯光预设另用 SIWA 存储键、字段与版本 |
| 适配 · 4.5 | `web-physics-wind.mjs` | 复用风向、阵风和时间采样，再分别转成布面压力、粒子速度和蒸发率。刚体迎风面积不能直接套用到全部顶点 |
| 后评估 · 6.1 | `web-screen-lighting.mjs`、`web-temporal-aa.mjs`、`web-vertex-cloth-webgl.mjs` | 屏幕空间光照、时域抗锯齿与 GPU 布料独立测量。核对正交相机、透明层、阴影、拾取和历史清除。源项目的 500 ms 超时保护不能充当帧预算 |

**不建议整体搬入**　`web-xpbd-physics.mjs` 处理 PMX 刚体和关节。顶点布料另由 `web-vertex-cloth*.mjs` 实现，现有桥接依赖原骨骼物理，叠加重力和风可能导致重复施力。AR 追踪、摄像头、Android 包装、Blender WASM 和网页字符串注入不属于双模式首版的依赖。

## 二、两份模型实测

使用 SIWA 的 `MotionReader` 与 Three.js r174 构建几何，临时补入扫描得到的刚体和关节元数据。以 AASC 的 Three.js r160 加载路径做对照。两条路径在每份模型上的组数和排序后组内粒子数一致，仅验证这些统计量。全程未修改模型文件。

| 检查项 | SIWA 内置 Rio | mmd-ar-test 本地 Miya |
|---|---:|---:|
| 骨骼数 | 417 | 321 |
| 刚体 / 关节 | 311 / 378 | 183 / 261 |
| 顶点物理候选组 / 默认启用组 | 34 / 34 | 80 / 76 |
| 候选粒子总数 | 15,042 | 16,787 |
| 人体骨骼语义命中 | 26 / 27 | 27 / 27 |
| 未修改物理段重新写出 | 与源 PMX 逐字节相同 | 与源 PMX 逐字节相同 |

- Rio 的候选覆盖前后发、裙子、服装和装饰。原始 `Skirt` 一组，共 387 个点，其中固定点 73 个。没有 `Stockings` 组。主场景的程序裙摆与原始裙子不同，不能直接套用原始顶点索引。缺失的 `eyes` 为双眼联合控制项，左右眼分别存在。
- Miya 可作为本机第二拓扑验证样本。组名包含裙、内裙、蝴蝶结、发束及包链。按名称含“裙”筛选会连同装饰一起选入，因此必须允许预览和取消。未将模型复制或打包。
- 原版 Three.js 加载器缺少 `geometry.userData.MMD.morphs` 时，人体签名计算失败。按测试工程定制加载器补入表情简表后，语义映射通过。仅在此对照中使用了 r160。SIWA 正式接入应统一使用一个 Three.js 实例。
- 合成点穿三角面和两边靠近的用例分别得到 0.030 和 0.015 场景单位的接触修正深度，远离时均无接触。Rio 原始裙组在无身体碰撞体、微小平移目标下连续 8 个 CPU 子步位置有限，单步墙钟约 14–47 ms。该临时 Node 测试不代表浏览器帧率，已提示需要缩小求解区域或优化。未验证快速翻卷、人体穿插、真实动作和移动端。

## 三、已有测试的可信范围

在 `/mnt/AASC` 下执行。Node 版本为 26.8.1。

| 测试范围 | 本次结果 |
|---|---|
| `npm run test:mmd-human-ik` | 13 通过 |
| `node --test --test-name-pattern='^本地资源' tests/mmd-ar-local-assets.test.js` | 2 通过，未跑该文件中的浏览器场景 |
| `node --test tests/mmd-ar-{pmx-export,lighting-presets,motion-switch,physics-rate,physics-substeps}.test.js` | 42 项中 30 通过、12 失败。PMX 导出与灯光预设两组无失败 |

失败分布为动作切换 5、物理频率 6、物理子步 1。观察到新增求解器字段、3 与 30 的下限预期差异、注入脚本缺少上下文，以及从数据 URL 解析相对 WASM 依赖失败。需分别区分测试夹具过期和运行缺陷。以上是源工程检查，不能作为 SIWA 的集成通过记录。

## 四、推荐接入顺序

1. **制作模式先接资源与历史**。用同名贴图、撤销重做、未保存草稿试玩、保存失败恢复做验收。保留独立工作台和原有入口。
2. **把物理元数据接到角色适配器**。制作模式可查看骨骼匹配、刚体形状、每组固定点和衣层。先预览 Rio 原裙和发束，保持默认程序裙摆。补齐共享 IK 所需的骨骼、表情和 WASM 依赖。
3. **在低分辨率布片接 BVH 与点面、边边碰撞**。先跑可控折叠，再对照 Rio，最后看 Miya。记录每步时间、过度接触和最大穿透。仅当接触与帧预算通过时扩大区域。
4. **最后评估可选后端**。分别评估 GPU 布料、屏幕光照和时域抗锯齿。保留现有袜面贴合、压痕、编织光学、渐进穿脱、黏液、泡沫与湿润传播。

不依据候选模块数量直接缩短开发工期。复用前保留原版权和许可说明，优先使用可维护的源模块。静态服务只提供 SIWA 的 `site/`，公共依赖需要明确的构建或同步步骤，不能从浏览器直接读取兄弟目录。
