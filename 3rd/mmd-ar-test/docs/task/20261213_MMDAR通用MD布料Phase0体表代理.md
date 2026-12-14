# 2026-12-13 MMD-AR 通用 MD 布料 Phase 0 体表代理

## 任务描述
按 [mmd-ar-md-cloth.md](../design/mmd-ar-md-cloth.md)（v0.3）与 [spec/mmd-ar-md-cloth.md](../spec/mmd-ar-md-cloth.md) 实施 Phase 0：在 `3rd/mmd-ar-test/md-cloth/` 下建立零文本注入、纯 ESM 的宿主桥接、后端能力检测、通用身体分区体表碰撞代理（含扁平线性 BVH 与 `O(1)` 局部三角面爬山）及轻量可视化诊断辅助，并用本机 Miya PMX 模型完成自测验证（不接入 Rio 模型）。

## Design 需求与 Spec 设计
- **宿主桥接与后端检测**（`md-cloth-adapter.mjs`）：兼容 `createEditorBridge` 闭包上下文与纯测试上下文，暴露骨架、蒙皮网格、骨骼矩阵、模型指纹、锚点采样与 `detectClothBackend()`（`webgpu` / `wasm-simd` / `js-cpu`）。
- **通用体表碰撞代理**（`md-body-collider.mjs`）：
  - 支持从 SkinnedMesh / 原始网格构建静态拓扑（索引、边共享一环邻接表、扁平 escape-index 线性 BVH）；
  - 每帧增量更新变形顶点、面法线、表面速度与 BVH 包围盒（拓扑不变不重建树）；
  - 支持按骨骼主导权重与材质名规则划分通用身体分区（`chest`、`torso`、`pelvis`、`leg-l`、`leg-r`、`in-shoe`、`hidden-garment`、`other`），同时服务丝袜、内衣、内裤与外衣；
  - `query(point, options)` 支持 `hintTriIndex` 触发 `O(1)` 局部三角面爬山快路径（离肤超阈值自动回退 BVH），返回 `{ closestPoint, normal, signedDistance, surfaceVelocity, zoneTag, triIndex, barycentric, usedLocalWalk, confidence }`。
- **轻量诊断可视化**（`md-collider-debug.mjs`）：将身体分区与最近点采样线渲染为独立 Three.js 调试组，可一键挂载与彻底释放。

## 受影响的功能模块与代码
- 新增：`3rd/mmd-ar-test/md-cloth/md-cloth-adapter.mjs`
- 新增：`3rd/mmd-ar-test/md-cloth/md-body-collider.mjs`
- 新增：`3rd/mmd-ar-test/md-cloth/md-collider-debug.mjs`
- 新增：`tests/mmd-ar-md-cloth-collider.test.js`
- 不改动：`3rd/mmd-ar-test/build.js`、`src/apps/web-mediacenter/ui/public/display.html`（确保正式端与独立网页零回归）。

## 自测用例与验收标准
1. 后端检测：分别模拟安全上下文+WebGPU、无 WebGPU+WASM SIMD、无 SIMD 环境，正确返回 `webgpu` / `wasm-simd` / `js-cpu`。
2. 几何最近点精度：构造变形网格，对比 `query()`（BVH 路径与 `hintTriIndex` 局部爬山路径）与全量暴力遍历最近点，距离误差 ≤ `1e-5`。
3. 表面速度与锚点稳定性：旋转骨骼并更新代理，表面锚点随骨骼跟随漂移 ≤ `0.1% H`，表面速度与理论位移一致。
4. 真实模型验证：加载本机 Miya PMX，构建 `BodyCollider` 并核对 `chest`、`torso`、`pelvis`、`leg-l`、`leg-r`、`in-shoe` 分区非空、BVH refit 与批量最近点查询无异常、耗时可控。

## 兼容性、性能与风险评估
- **兼容性**：纯标准 ES Module，不依赖浏览器全局对象，Node 与浏览器双端可运行；不破坏现有 `npm run test:mmd-production`。
- **性能**：扁平 `Float32Array` / `Int32Array` 布局，无逐帧对象分配，便于 Phase 3 直接映射到 WebGPU Storage Buffer。
- **风险**：不同 PMX 模型骨骼命名（日文/英文/中文）和鞋材质命名差异可能导致部分分区归类为 `other`；通过多语言别名表 + 外部可覆写 `zoneRules` 配置降低误判，并在后续制作模式允许手动修正。

## 预计工时
- 0.5 人日（含核心模块实现、双模型实测与文档同步）。

## 实测验收结果（2026-12-13）
- 语法校验：`node --check 3rd/mmd-ar-test/md-cloth/md-cloth-adapter.mjs 3rd/mmd-ar-test/md-cloth/md-body-collider.mjs 3rd/mmd-ar-test/md-cloth/md-collider-debug.mjs` 全部通过。
- 单元测试：`node --test tests/mmd-ar-md-cloth-collider.test.js` 3/3 通过：
  - `detectClothBackend` 正确覆盖 `webgpu` / `wasm-simd` / `js-cpu` 自动回退。
  - 合成变形网格骨骼 45° 旋转后锚点漂移 < `1e-5`（远低于 `0.1% H`），BVH 与 `O(1)` 局部三角面爬山最近点误差 < `1e-5`，离肤超阈值自动回退 BVH。
  - **本机 Miya 实测**：`verts=79,848, tris=113,995, activeTris=93,441`，构建 `653.3ms`，400 次混合查询 `85.6ms`（局部爬山命中 `190/200`）；通用分区全命中：`chest=4704, torso=1147, pelvis=3470, leg-l=3416, leg-r=3416, in-shoe=5528, hidden-garment=20554`。
  - **本机雪初音实测**（`/mnt/mmd/pmx/雪初音-全-次标准-调整骨.pmx`）：`verts=37,651, tris=46,887, activeTris=39,153`，400 次混合查询 `386.5ms`（局部爬山命中 `186/200`）；通用分区全命中：`chest=2517, torso=464, pelvis=2461, leg-l=2640, leg-r=2615, in-shoe=452, hidden-garment=7734`。不接入 Rio 模型。
