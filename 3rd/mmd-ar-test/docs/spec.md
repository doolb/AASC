# 3rd/mmd-ar-test 实现文档索引

- [独立 MMD-AR：回复识别与动作调度实现](spec/mmd-ar-ai-reply.md)
- [MMD-AR Blender 工程工作区实现伪代码](spec/mmd-ar-blender-workbench.md)
- [独立 MMD-AR 手动表情实现](spec/mmd-ar-expressions.md)
- [MMD-AR HS2 ZIPMOD候选流程（伪代码，尚未实现）](spec/mmd-ar-hs2-zipmod.md)
- [MMD-AR 统一灯光预设实现规范（伪代码）](spec/mmd-ar-lighting-presets.md)
- [独立 MMD-AR 文字口型实现](spec/mmd-ar-lipsync.md)
- [独立 MMD-AR：MPL 编译播放实现](spec/mmd-ar-mpl.md)
- [MMD-AR PMX 文件导出实现伪代码](spec/mmd-ar-pmx-export.md)
- [MMD AR 独立测试 APK / HTTPS 网页实现规范（伪代码）](spec/mmd-ar-test-apk.md)
- [MMD-AR VAM接入候选流程（伪代码，尚未实现）](spec/mmd-ar-vam-models.md)
- [MMD刚体XPBD WebGL2实现（伪代码）](spec/mmd-xpbd-webgl.md)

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
