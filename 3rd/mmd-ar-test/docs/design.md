# 3rd/mmd-ar-test 设计文档索引

- [独立 MMD-AR：AI 回复表情与分层动作](design/mmd-ar-ai-reply.md)
- [MMD-AR Blender 工程工作区](design/mmd-ar-blender-workbench.md)
- [独立 MMD-AR 手动表情面板](design/mmd-ar-expressions.md)
- [MMD-AR Honey Select 2 ZIPMOD接入可行性（待样例，尚未实现）](design/mmd-ar-hs2-zipmod.md)
- [MMD-AR 统一灯光预设设计](design/mmd-ar-lighting-presets.md)
- [独立 MMD-AR 文字口型预览](design/mmd-ar-lipsync.md)
- [独立 MMD-AR：MPL 动作输入](design/mmd-ar-mpl.md)
- [MMD-AR PMX 文件导出](design/mmd-ar-pmx-export.md)
- [MMD AR 独立测试 APK / HTTPS 网页设计](design/mmd-ar-test-apk.md)
- [MMD-AR VAM角色接入可行性（待明确，尚未实现）](design/mmd-ar-vam-models.md)
- [MMD刚体XPBD WebGL2后端设计（测试版已实现）](design/mmd-xpbd-webgl.md)

## 2026-12-12 顶点卡顿恢复

网页启动参数在首次恢复求解器前生效。physics=0 跳过 PMX 和顶点物理，physics=wasm 指定 PGS，ik=0 关闭人体控制，safe=1 同时关闭物理、IK、阴影及 AO，safePhysics=1 兼容原有 Ammo 入口。去除参数恢复原偏好。
