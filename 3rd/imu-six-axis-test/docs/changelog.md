### 六轴 IMU 观察端

- ✅ [2026-12-06] 修复 APK 观察端（`source=remote`）姿态漂移、持续加速误判静稳与手持快停过严问题
  - 改动 `3rd/imu-six-axis-test/imu-engine.mjs`、`3rd/imu-six-axis-test/imu-stop-recovery.mjs`、`tests/imu-six-axis-engine.test.js`、`tests/imu-six-axis-stop-recovery.test.js` 及对应 design/spec/task 文档；无需重装 APK
  - 新增磁力计未激活时的独立低动态重力倾斜互补纠偏、不破坏显式 `gyroBias` 契约的远端在线陀螺零偏跟踪、`updateRemoteRest` 世界水平加速度残差门控，以及基于已学噪声包络的手持快停门槛
  - 验证：新增 3 项定向回归用例（4m 持续水平加速、无磁力计+零偏防漂移、已学手持噪声快停），单元与房间测试 89/89 通过

- ✅ [2026-12-06] 完成持续水平加速误判静稳的合成回放排查
  - 使用 imu-engine.mjs 实际入口复现，记录于 design 和 spec 的 imu-six-axis-test.md。理想 4 米平移最终估计水平位移约 0.027 米、竖直位移约 −0.213 米，修复待确认。

- ✅ [2026-12-06] 按移动端噪声反馈复核历史手机数据
  - 使用 imu-engine.mjs 回放 500 个样本，核对两种静稳策略和校准结果；本机当前采集的静置真值待验证。
