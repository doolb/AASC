# 2026-12-14 MMD-AR 通用 MD 布料 Phase 2 透视分层 PBR 与材质 ID 贴图

## 任务描述
按 [mmd-ar-md-cloth.md](../design/mmd-ar-md-cloth.md)（v0.3）实施 Phase 2：新增 `3rd/mmd-ar-test/md-cloth/md-material-layers.mjs`，借鉴后向/延迟渲染的 Material ID 查表机制，在单 Pass 透视 PBR 着色器中内置 8 组面料参数表（ID `0–7`），支持通过 `uMaterialIdMap`（`NearestFilter` 贴图）逐像素切换材质 ID、局部丹数与织纹遮罩，并与 `SurfaceState`（`stretch`、`airGap`）和 `mmd-ar-test` 场景主/补/环境光实时联动。

## Design 需求与 Spec 设计
- **内置 8 组材质表（ID `0–7`）**：`0=黑丝 20D`、`1=白色尼龙 64D`、`2=丝绸`、`3=棉布`、`4=毛线`、`5=毛绒`、`6=皮革`、`7=乳胶`。
- **材质 ID 贴图查表**：
  - `uMaterialIdMap` 强制使用 `NearestFilter` 与线性色彩空间，避免边界插值出错误 ID；
  - R 通道支持 `0..7` 精确字节或 `0..255` 8 档灰度映射，G 通道为局部丹数倍率，B 通道为局部织纹/镂空覆盖率；
  - 内置程序化分区样例（`加厚袜口 + 20D薄身 + 加固脚尖`、`丝绸蕾丝边 + 薄身 + 乳胶饰带`），并支持上传本地自定义 PNG 材质 ID 贴图。
- **透视分层 PBR 与不透明度优先级**：
  - `100% 不透锁定 > 丹数（8D–100D）× 掠射角 Fresnel 加深 × 拉伸变透 × 离肤调节 × 局部织纹`；
  - 实时读取顶点属性 `aStretch`、`aAirGap`，计算各向异性 GGX、Charlie 微纤维 Sheen、Schlick Fresnel、`fwidth` 微织纹过滤及哑光度；
  - `syncSceneLighting(material, scene)` 自动追踪 `mmd-ar-test` 灯光预设切换。

## 受影响的功能模块与代码
- 新增：`3rd/mmd-ar-test/md-cloth/md-material-layers.mjs`
- 更新：`3rd/mmd-ar-test/md-cloth/md-cloth-solver.mjs`（`createGarmentRenderMesh` 接入 PBR 材质并每帧同步 `aStretch`、`aAirGap` 与场景灯光）
- 更新：`3rd/mmd-ar-test/md-cloth/md-cloth-ui.mjs`（面板增加面料预设、材质 ID 分区样例/本地 PNG 导入、颜色、丹数、哑光度、拉伸变透、100% 不透锁定）
- 新增：`tests/mmd-ar-md-cloth-pbr.test.js`

## 自测用例与验收标准
1. 材质表完整性：8 组预设参数齐全且物理范围合法。
2. ID 解码准确性：`decodeMaterialIdChannel()` 正确识别 `0..7` 精确索引与 `0..255` 8 档灰度。
3. 光学覆盖率单调性：丹数越高越不透、掠射角（`NdotV` 越小）越不透、拉伸越大越透、`opaqueLock=true` 时无论丹数/拉伸/掠射始终输出 `1.0`。
4. 着色器与灯光同步：`createFabricPbrMaterial` 与 `syncSceneLighting` 在 Three.js r160 场景下正确绑定 uniform、属性与内置分区 `DataTexture`。
5. 独立网页构建与外网校验：`npm run build:web:mmd-ar-test` 通过，公网 HTTP 200 且 SHA-256 匹配。

## 预计工时
- 0.5 人日（含 PBR 模块、面板接入、单测与外网发布校验）。

## 实测验收结果（2026-12-14）
- 语法校验：`node --check 3rd/mmd-ar-test/md-cloth/*.mjs` 全部通过。
- 全量单元测试：`node --test tests/mmd-ar-md-cloth-pbr.test.js tests/mmd-ar-md-siwa-hosiery.test.js tests/mmd-ar-md-cloth-collider.test.js tests/mmd-ar-md-cloth-solver.test.js` **12/12 全部通过**：
  - 8 槽内置材质调色板完整性、ID 通道解码（精确 `0..7` 与 `0..255` 分段）通过；
  - 丹数单调递增、掠射角 Fresnel 加深、拉伸变透、`opaqueLock=true` 绝对优先（恒为 `1.0`）全部通过；
  - Three.js r160 PBR 材质构建、内置分区样例 `DataTexture`（强制 `NearestFilter` 与线性空间）及场景主光/补光/环境光同步全部通过。
