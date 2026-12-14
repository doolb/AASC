# MMD 刚体 WASM SIMD（高速 PGS）实现规范（伪代码）

对应源码：
- 求解器内核：`3rd/mmd-ar-test/wasm-pgs/ammo_pgs_simd.cpp`
- 编译脚本：`3rd/mmd-ar-test/wasm-pgs/build.sh`
- 测试端封装：`3rd/mmd-ar-test/web-dist/js/web-wasm-pgs-physics.mjs`
- 正式端封装：`src/apps/web-mediacenter/ui/public/js/mmd-wasm-pgs-physics.mjs`

## 1. 内存 ABI 与初始化

```text
WASM 静态线性内存（16 字节对齐）：
  刚体状态: g_pos[4](xyz, invM), g_quat[4], g_vel[4](xyz, linDamp), g_ang[4](xyz, angDamp)
  刚体几何: g_shape[4](w,h,d,boundR), g_invI[4](invIx,invIy,invIz,rest), g_meta[4](type,shape,grp,mask), g_fric
  锚点插值: g_anchorPrevPos/CurrPos, g_anchorPrevQuat/CurrQuat
  关节约束: g_jIds[2], g_jLocA/B, g_jQA/B, g_jLinLo/Hi, g_jAngLo/Hi, g_jSprLin/Ang

init_world(numBodies, numJoints):
  校验容量上限
  收集所有 type == 0 的 Kinematic 碰撞体索引到 g_kinIdx[0..g_numKin)
```

## 2. JS 侧步进与快速旋转自适应子步

```text
update(delta):
  cappedDelta = min(delta, 0.05)
  由 physicsRemainder 与 unitStep 计算基础子步数 steps (1..3)
  totalDt = steps * unitStep

  采样本帧所有 Kinematic / 位置驱动锚点 (anchorPrev -> anchorCurr)
  同时统计 Kinematic 锚点最大单帧旋转角:
    minAbsDot = min(|dot(prevQ, currQ)|)
  if minAbsDot < cos(4°):   // 单帧旋转 > 8°
    maxAngle = 2 * acos(clamp(minAbsDot, 0, 1))
    rotSteps = ceil(maxAngle / 0.14)  // 控制每子步转角 <= ~8°
    effectiveSteps = clamp(max(steps, rotSteps), steps, 8)
    effectiveH = totalDt / effectiveSteps
  else:
    effectiveSteps = steps
    effectiveH = unitStep

  stopErp = 1 - pow(1 - 0.475, stabilityReferenceHz * effectiveH)
  单次调用 wasm.step_world(effectiveSteps, pgsIters=10, effectiveH, gravity, stopErp, wind...)
  将 g_pos / g_quat 回写到动态骨骼
```

## 3. WASM `step_world` 单子步流程（含快速旋转防穿模）

```text
for step in 0 .. substeps-1:
  alpha = (step + 1) / substeps

  // 1. 锚点插值、Kinematic 线/角速度、重力/指数阻尼/风力
  for each body i:
    if type == 0:
      pos_new = lerp(anchorPrevPos, anchorCurrPos, alpha)
      q_new   = nlerp(anchorPrevQuat, anchorCurrQuat, alpha)
      g_vel[i] = (pos_new - g_pos[i]) * invH
      dq = q_new * conj(g_quat[i])
      g_ang[i] = (dq.w < 0 ? -2 : 2) * invH * dq.xyz   // 补全 Kinematic 旋转角速度
      g_pos[i] = pos_new; g_quat[i] = q_new
    else:
      应用指数阻尼 f_exp_neg(damp * h)、重力与风阻

  // 2. 4路 WASM SIMD 宽相 + 预测性接触（Speculative Contact）窄相
  更新 Kinematic 碰撞体 SoA AABB: g_kinMinX/MaxX/MinY/MaxY/MinZ/MaxZ（补齐至4的倍数）
  for each dynamic body i (type == 1):
    specMargin = clamp((|vx| + |vy| + |vz|) * h + 0.08, 0.08, 0.6)
    用 (boundR + specMargin) 构造扩展 AABB，经 wasm_f32x4 批量测试 4 个 Kinematic 碰撞体
    for each hit lane:
      校验 PMX 碰撞组与掩码
      调用 compute_kin_sdf(pos, dynR, col):
        Sphere / Capsule: 最近点到中心或线段；若点落在线段上则沿径向推出
        OBB Box: 若点在外部取最近面点；若点落入内部则按6个面最小深度取最近面法线
        返回 signedDist、世界法线 nW、碰撞体接触臂 rC
      if signedDist < specMargin:
        vSurf = g_vel[col] + cross(g_ang[col], rC)   // 计入旋转表面速度
        if signedDist < 0:
          pen = min(-signedDist, 2.0)
          bias = 0.45 * invH * max(0, pen - 0.002)
        else:
          bias = -signedDist * invH                  // Speculative Contact 阻挡冲穿
        记录 Contact(d4, c4, nW, vSurf, bias, invM, fric)

  // 3. 预计算 Bullet 6-DoF 约束行（外提四元数与世界逆惯量张量）
  构建 SolverRow 数组（含有效质量 invEff 与 rhs/lo/hi）

  // 4. 10 轮 PGS 序列冲量求解（内层零四元数）
  for iter in 0 .. pgsIters-1:
    求解所有关节 SolverRow
    for each Contact:
      relVel = g_vel[d4] - ct.vSurf
      vn = dot(relVel, nW)
      lamN = max(0, lamN + (ct.bias - vn) / invM)
      施加法向冲量；若 fric > 0 且 lamN > 0 施加库仑切向摩擦冲量

  // 5. 半隐式速度与姿态积分（放宽快速旋转速度上限）
  clamp g_vel in [-150, 150], g_ang in [-80, 80]
  更新 dynamic 位置与四元数

  // 6. 积分后硬位置投影（Post-Step Kinematic Depenetration）
  for each dynamic body i (type == 1):
    复用 g_kinMin/Max 的 4路 SIMD AABB 宽相（无 specMargin）
    for each hit lane:
      校验碰撞组掩码并调用 compute_kin_sdf(g_pos[i], dynR, col)
      if signedDist < -0.001:
        沿 nW 推出位置: g_pos[i] += nW * min(-signedDist, 1.5) * 0.9
        消除朝向碰撞体内部的法向速度分量:
          vSurf = g_vel[col] + cross(g_ang[col], rC)
          vn = dot(g_vel[i] - vSurf, nW)
          if vn < 0: g_vel[i] -= nW * vn
```
