# 3rd/mmd-ar-test 使用文档索引

- [独立 MMD-AR：AI 回复与分层动作](usage/mmd-ar-ai-reply.md)
- [独立 MMD-AR 灯光预设](usage/mmd-ar-lighting-presets.md)
- [雨天花房、第三人称操作、光影和法线预览](usage/mmd-ar-greenhouse.md)
- [MMD AR 原生 ORB-SLAM3](usage/mmd-ar-native-slam.md)
- [MMD 图片姿态：HMR2.0b 与人物分割测试](usage/mmd-pose-model-testing.md)
- [MMD测试版刚体XPBD WebGL2](usage/mmd-xpbd-webgl.md)
- [Virt-A-Mate 1.x资源格式](usage/vam-resource-formats.md)

## 顶点卡顿恢复

打开独立网页时使用 `?physics=0` 关闭 PMX 和顶点物理，或用 `?physics=wasm` 强制使用 PGS。旧参数 `?safePhysics=1` 选用 Ammo。仅关闭人体 IK 用 `?ik=0`，全部关闭并禁用阴影和 AO 用 `?safe=1`。已有查询参数时改用 `&` 连接。去除参数并刷新后恢复原偏好。

## 共享人体物理和动作

在「动作」中点击内置动作即可按需启动全身 IK。打开「全身 IK」可看到控制点。人体仅使用 WASM SIMD，失败会关闭 IK 并显示原因，可重新启用。手动摆姿后先重置控制点再播放自动动作。已登记的同名动作和服务端动作优先于内置模板。

动作编辑器可直接预览和下载内置动作的 IK JSON，也可继续使用 MPL。URL 的 `physics=0` 只关 PMX 衣物等物理，可保留人体动作。若使用了 `safe=1` 或 `ik=0`，请移除参数再加载后播放身体动作。
