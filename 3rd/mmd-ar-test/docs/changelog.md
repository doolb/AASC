# 独立 MMD AR 变更记录

- ✅ [2026-12-07] 网页右侧的灯光、角色、动作、全身 IK 和定位面板在点击画面时保持打开。已在实际网页上逐个验证打开、点击画面和使用 Escape 关闭。
- ✅ [2026-12-07] 独立网页模型视口取消浏览器右键菜单，原有右键拖动平移继续可用。
- ✅ [2026-12-07] 将浏览器右键菜单拦截扩展到独立网页的覆盖层和背景。Linux 版 Edge 158 已验证画布及舞台外覆盖层的菜单取消、右键拖动和面板输入控件。

### 顶点模式安全启动

- ✅ [2026-12-12] web-panel-groups.js、web-physics-solver.js、web-human-ik.mjs 在首载采用共享 URL 选项，build.js 与 web-production-test-extras.js 保留求解器选择并统一 PGS 模块指纹。
  - Chromium 预存 vertex-cloth 后验证 safe=1、physics=0、physics=wasm&ik=0 和 safePhysics=1。安全模式模型就绪后物理未运行，IK 加载被拦截，保留原偏好。独立网页脚本在临时目录生成并通过语法检查，复用已构建的 Blender 模块。测试服务器提示 AR 定位图不可用，未验证定位。
