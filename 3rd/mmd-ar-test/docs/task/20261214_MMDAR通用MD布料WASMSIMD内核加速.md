# 2026-12-14 MMD-AR 通用 MD 布料 WASM SIMD 内核加速

## 1. 任务描述
在 `3rd/mmd-ar-test/md-cloth/` 中新增零依赖 C++17 + WebAssembly SIMD（`-msimd128`）与 Scalar（`-mno-simd128`）双版本内核，对表面液体网格步进与 RGBA 打包、贴身丝袜 Rest Surface 同步与局部 XPBD 约束、以及通用 MD 布料 XPBD 约束组执行原生向量化加速；提供 `auto` / `wasm-simd` / `wasm-scalar` / `js-cpu` 自动回退与 UI 手动切换能力。

## 2. Design 需求与 Spec 设计
- 对应设计文档：`3rd/mmd-ar-test/docs/design/mmd-ar-md-cloth.md` 第 3 节（三档后端自动降级中的 `wasm-simd` 档）。
- 对应实现规范：`3rd/mmd-ar-test/docs/spec/mmd-ar-md-cloth.md` 第 14 节。

## 3. 受影响的功能模块与代码
- 新增 `3rd/mmd-ar-test/md-cloth/wasm/md_cloth_simd.cpp`
- 新增 `3rd/mmd-ar-test/md-cloth/wasm/build.sh`（产物 `md-cloth-simd.wasm` / `md-cloth-scalar.wasm`）
- 新增 `3rd/mmd-ar-test/md-cloth/md-cloth-wasm.mjs`
- 修改 `3rd/mmd-ar-test/md-cloth/md-surface-flow.mjs`
- 修改 `3rd/mmd-ar-test/md-cloth/md-siwa-hosiery.mjs`
- 修改 `3rd/mmd-ar-test/md-cloth/md-cloth-solver.mjs`
- 修改 `3rd/mmd-ar-test/md-cloth/md-cloth-ui.mjs`
- 修改 `3rd/mmd-ar-test/build.js`（打包时过滤 `.cpp` / `.sh`，保留 `.wasm`）
- 新增 `tests/mmd-ar-md-cloth-wasm.test.js`

## 4. 自测、兼容性与性能验证
- **数值一致性**：`wasm-simd`、`wasm-scalar` 与 `js-cpu` 在液体步进、丝袜 Rest Surface 同步、局部 XPBD、通用 MD XPBD 下输出最大误差 `< 1e-4`，液体无蒸发质量守恒误差 `< 0.5%`。
- **兼容性**：支持浏览器 `fetch` 加载与 Node `fs` 本地加载；无 SIMD 环境自动回退 `wasm-scalar` 或 `js-cpu`；现有 18+ 项 MD 布料单测全部通过。
- **性能测试**：对比 `96×144` 液体多帧步进与丝袜蒙皮/XPBD 在 `wasm-simd` 与 `js-cpu` 下的真实耗时加速比。

## 5. 风险评估与预计工时
- 风险：WASM 线性内存越界或 `memory.grow()` 后 TypedArray 视图失效 → 每次调用前校验 `memory.buffer` 引用并按需增长内存（初始 8MB，上限 32MB）。
- 预计工时：1 小时。
