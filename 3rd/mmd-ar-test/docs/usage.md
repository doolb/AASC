# 3rd/mmd-ar-test 使用文档索引

- [独立 MMD-AR：AI 回复与分层动作](usage/mmd-ar-ai-reply.md)
- [独立 MMD-AR 灯光预设](usage/mmd-ar-lighting-presets.md)
- [MMD AR 原生 ORB-SLAM3](usage/mmd-ar-native-slam.md)
- [MMD 图片姿态：HMR2.0b 与人物分割测试](usage/mmd-pose-model-testing.md)
- [MMD测试版刚体XPBD WebGL2](usage/mmd-xpbd-webgl.md)
- [Virt-A-Mate 1.x资源格式](usage/vam-resource-formats.md)

## 顶点卡顿恢复

打开独立网页时使用 `?physics=0` 关闭 PMX 和顶点物理，或用 `?physics=wasm` 强制使用 PGS。旧参数 `?safePhysics=1` 选用 Ammo。仅关闭人体 IK 用 `?ik=0`，全部关闭并禁用阴影和 AO 用 `?safe=1`。已有查询参数时改用 `&` 连接。去除参数并刷新后恢复原偏好。
