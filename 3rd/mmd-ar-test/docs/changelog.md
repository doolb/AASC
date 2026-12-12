# 独立 MMD AR 变更记录

- ✅ [2026-12-07] 网页右侧的灯光、角色、动作、全身 IK 和定位面板在点击画面时保持打开。已在实际网页上逐个验证打开、点击画面和使用 Escape 关闭。
- ✅ [2026-12-07] 独立网页模型视口取消浏览器右键菜单，原有右键拖动平移继续可用。
- ✅ [2026-12-07] 将浏览器右键菜单拦截扩展到独立网页的覆盖层和背景。Linux 版 Edge 158 已验证画布及舞台外覆盖层的菜单取消、右键拖动和面板输入控件。

### 顶点模式安全启动

- ✅ [2026-12-12] web-panel-groups.js、web-physics-solver.js、web-human-ik.mjs 在首载采用共享 URL 选项，build.js 与 web-production-test-extras.js 保留求解器选择并统一 PGS 模块指纹。
  - Chromium 预存 vertex-cloth 后验证 safe=1、physics=0、physics=wasm&ik=0 和 safePhysics=1。安全模式模型就绪后物理未运行，IK 加载被拦截，保留原偏好。独立网页脚本在临时目录生成并通过语法检查，复用已构建的 Blender 模块。测试服务器提示 AR 定位图不可用，未验证定位。

### 独立页共用人体物理和内置动作

- ✅ [2026-12-12] web-human-build.js 和 web-shared-ik-build.js 按依赖复制正式动作、混合器、人体内核和 WASM。web-human-interface.mjs、web-human-model.mjs 和 web-human-ik.mjs 保留图片姿态及本地动作优先级，内置动作按需启用全身 IK。web-human-ik-ui.mjs 和 web-human-ik-mode.mjs 支持切换 WASM SIMD 与 Ammo。
  - web-mpl-ui.mjs、web-reply-ui.mjs 按实际格式预览及下载。独立页真实浏览器检查 28 个动作、点击挥手、比心、庆祝、脚部支撑、暂停、取消和双后端切换。比心、猫爪、猫咪撒娇、晚安、开心和赞同的自动动作与编辑器计划逐帧一致。
  - test:mmd-production:independent 独立运行通过。临时目录重新生成页面脚本并复用本机模型与 Blender 模块，mmd-builtin-ik-browser.test.js 的真实面板和依赖指纹两项通过。未做手机测帧或 APK 发布。

### 全身 IK 仅使用 WASM SIMD

- ✅ [2026-12-12] 独立网页全身 IK 固定使用共享 WASM SIMD，保留图片姿态与 28 个内置动作。
  - 更新 web-human-ik*.mjs、web-human-interface.mjs、web-human-build.js 和 web-shared-ik-build.js，移除人体旧驱动及后端选择。真实米娅动作和共享模块指纹校验 2 项通过。
  - 动作和交互等回归 48 项通过。两份旧版拖动和图片浏览器用例已更新并通过语法检查，未完整运行。牵引与固定分别验收，脚踝 On 稳态误差约 20.17 毫米，Hold 小于 20 毫米。速度检查改用连续帧可见质心和朝向，保留末段稳定性与释放检查。
