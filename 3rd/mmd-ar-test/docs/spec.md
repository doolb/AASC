# 3rd/mmd-ar-test 实现文档索引

- [MMD AR 雨天花房浴室场景实现规范](spec/20261226_MMDAR雨天花房浴室场景.md)

- [独立 MMD-AR：回复识别与动作调度实现](spec/mmd-ar-ai-reply.md)
- [MMD-AR Blender 工程工作区实现伪代码](spec/mmd-ar-blender-workbench.md)
- [独立 MMD-AR 手动表情实现](spec/mmd-ar-expressions.md)
- [MMD-AR HS2 ZIPMOD候选流程（伪代码，尚未实现）](spec/mmd-ar-hs2-zipmod.md)
- [MMD-AR 统一灯光预设实现规范（伪代码）](spec/mmd-ar-lighting-presets.md)
- [MMD-AR 通用 MD 布料与分层材质/液体实现规范（伪代码，尚未实现）](spec/mmd-ar-md-cloth.md)
- [独立 MMD-AR 文字口型实现](spec/mmd-ar-lipsync.md)
- [独立 MMD-AR：MPL 编译播放实现](spec/mmd-ar-mpl.md)
- [MMD-AR PMX 文件导出实现伪代码](spec/mmd-ar-pmx-export.md)
- [MMD AR 独立测试 APK / HTTPS 网页实现规范（伪代码）](spec/mmd-ar-test-apk.md)
- [MMD-AR VAM接入候选流程（伪代码，尚未实现）](spec/mmd-ar-vam-models.md)
- [MMD刚体XPBD WebGL2实现（伪代码）](spec/mmd-xpbd-webgl.md)
- [MMD 刚体 WASM SIMD（高速 PGS）实现规范（伪代码）](spec/mmd-wasm-pgs-physics.md)

## 2026-12-12 安全启动

```text
构建时复用 display-mmd 的启动选项
首次加载 → 优先读取 safe 和 physics，旧 safePhysics=1 切 Ammo → 选项优先于保存的顶点后端
面板恢复 → 使用实际覆盖值，锁定受影响的开关，不写回存储
人体控制器 → ik 禁用时拒绝启用或异步加载
```

```text
生成独立包 → 复制 PGS 内核，初始化与构造器共享同一模块指纹
模型首载或切 VMD → 未启用物理则跳过加载，否则按当前后端初始化
动画助手 → 顶点和 WebGL 走专用分支，其他后端按选择构造 Ammo、XPBD 或 WASM PGS
```

## 独立页共用全身 IK 与内置动作

```text
构建 → 从正式目录复制动作和 IK 的依赖图与 WASM，按内容生成 URL，保留独立网页桥接
动作请求 → 已登记版本、服务端动作优先 → 内置动作生成 ik-targets → 准备人体控制器
准备 → 已禁用或手动接管时阻止自动动作 → 复用已加载模块或按需加载 SIMD，失败关闭 IK 并提示
混合 → IK 轨道按身体遮罩筛选 → 物理前将采样目标交给共享控制器
图片姿态 → 捕获绑定和相机 → 拟合结束验证代次与模型 → 批量提交目标
自测 → 直接提供 web-dist，验证默认动作、脚支撑、禁止切换后端、控制器与图片接口
```

```text
编辑器 → 自动播放与预览都返回实际采样计划，IK 源码可编辑并下载为 JSON，旧 MPL 仍按原格式编译和下载
```

## 全身 IK 仅使用 WASM SIMD

```text
打包 → 人体设置与驱动解耦，仅复制共享 SIMD、关节及动作依赖
初始化 → 检查 URL 和请求代次 → 只接受 physics → 加载并缓存有效 WASM 模块
启用 → 创建绑定与 WASM 世界 → 建立控制点，启用自动动作和手动牵引
求解 → 以手动或混合目标步进 → 更新误差和标记
失败 → 丢弃过时代次 → 释放世界和标记，恢复姿态，禁用 IK 并提示原因
面板 → 固定显示 WASM SIMD，保留参数和控制点，无后端选择框
```
