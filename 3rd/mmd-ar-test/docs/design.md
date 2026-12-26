# 3rd/mmd-ar-test 设计文档索引

- [MMD AR 雨天花房浴室场景](design/20261226_MMDAR雨天花房浴室场景.md)

- [独立 MMD-AR：AI 回复表情与分层动作](design/mmd-ar-ai-reply.md)
- [MMD-AR Blender 工程工作区](design/mmd-ar-blender-workbench.md)
- [独立 MMD-AR 手动表情面板](design/mmd-ar-expressions.md)
- [MMD-AR Honey Select 2 ZIPMOD接入可行性（待样例，尚未实现）](design/mmd-ar-hs2-zipmod.md)
- [MMD-AR 统一灯光预设设计](design/mmd-ar-lighting-presets.md)
- [MMD-AR 通用 MD 布料与分层材质/液体核心设计（待确认，尚未实现）](design/mmd-ar-md-cloth.md)
- [独立 MMD-AR 文字口型预览](design/mmd-ar-lipsync.md)
- [独立 MMD-AR：MPL 动作输入](design/mmd-ar-mpl.md)
- [MMD-AR PMX 文件导出](design/mmd-ar-pmx-export.md)
- [MMD AR 独立测试 APK / HTTPS 网页设计](design/mmd-ar-test-apk.md)
- [MMD-AR VAM角色接入可行性（待明确，尚未实现）](design/mmd-ar-vam-models.md)
- [MMD刚体XPBD WebGL2后端设计（测试版已实现）](design/mmd-xpbd-webgl.md)
- [MMD 刚体 WASM SIMD（高速 PGS）设计文档](design/mmd-wasm-pgs-physics.md)

## 2026-12-12 顶点卡顿恢复

网页启动参数在首次恢复求解器前生效。physics=0 跳过 PMX 和顶点物理，physics=wasm 指定 PGS，ik=0 关闭人体控制，safe=1 同时关闭物理、IK、阴影及 AO，safePhysics=1 兼容原有 Ammo 入口。去除参数恢复原偏好。

## 独立页共用全身 IK 与内置动作

独立网页直接复用正式端的动作模板、采样、混合、人体控制器和 SIMD 资源。保留本地动作、服务端动作、图片重定向、相机、服饰及调试面板。首次播放内置动作按需开启人体求解，仅使用 WASM SIMD，禁用 IK 时不得绕过启动限制。

## 全身 IK 仅使用 WASM SIMD

正式端与独立网页共用唯一人体求解器，移除人体 Ammo、PBD 选项和失败回退。控制状态、强度、阻尼、图片姿态和内置动作保留。加载、建模或步进异常时关闭人体 IK，恢复骨架并显示原因，允许重试。PMX 刚体、衣物和顶点物理仍按各自设置运行。
