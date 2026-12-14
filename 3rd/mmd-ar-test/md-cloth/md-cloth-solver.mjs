// MMD-AR 通用 MD 布料 XPBD 求解器（JS CPU 基准后端，保留统一约束布局便于 Phase 3 迁移 WebGPU Compute）
// 职责：执行裁片预热缝合、固定时间步 XPBD 约束投影、fitMode:'tight' O(1) 局部三角面爬山体表碰撞、
// 鞋内锚定、鼠标抓取拉扯与回弹、统一 SurfaceState 输出及 Three.js 渲染网格同步。

import {
  createFabricDepthMaterial,
  createFabricPbrMaterial,
  createFurShellMaterials,
  createLiquidFilmMaterial,
  hexToLinearRgb,
  syncSceneLighting,
} from './md-material-layers.mjs';
import { getClothWasmRuntime } from './md-cloth-wasm.mjs';

/**
 * 创建 MD 布料求解器实例
 * @param {object} garment buildGarmentFromPattern 返回的 GarmentInstance
 * @param {object} collider createBodyCollider 实例
 * @param {object} [options]
 * @param {number} [options.stepDt=1/90] 固定物理步长（秒）
 * @param {number} [options.maxSubsteps=6] 单帧最大子步数
 * @param {number} [options.iterations=4] 每子步约束迭代轮数
 * @param {number} [options.layerGapRatio=0.0012] 每衣层相对身高 H 的安全法向间隙
 * @param {number} [options.damping=0.92] 速度阻尼系数
 * @param {number} [options.skinAdhesion=0.22] tight 模式下未拉扯区对体表切向粘附强度
 * @returns {object}
 */
export function createMdClothSolver(garment, collider, options = {}) {
  const stepDt = options.stepDt ?? (1 / 90);
  const maxSubsteps = options.maxSubsteps ?? 6;
  const iterations = options.iterations ?? 4;
  const damping = options.damping ?? 0.92;
  const skinAdhesion = options.skinAdhesion ?? 0.22;
  const gravityY = options.gravityY ?? (-9.8 * (collider.modelHeight / 1.65));
  const layerGap = Math.max(1e-4, collider.modelHeight * (options.layerGapRatio ?? 0.0012));
  const targetGap = layerGap * Math.max(1, garment.layerOrder || 1);

  const vertexCount = garment.vertexCount;
  const stretchAccum = new Float32Array(vertexCount);
  const stretchCount = new Uint16Array(vertexCount);
  const prevBodyAnchor = new Float32Array(vertexCount * 3);
  const currBodyAnchor = new Float32Array(vertexCount * 3);
  const grabWeights = new Float32Array(vertexCount);

  let seamProgress = 0; // 0 -> 1 渐进收紧缝线
  let lastLocalWalkHits = 0;
  let lastQueryTotal = 0;

  /**
   * 采样所有已绑定顶点当前对应的体表三角面位置
   */
  function sampleAllBoundBodyPositions(out) {
    const bodyPos = collider.currPositions;
    const bodyIdx = collider.indices;
    const hints = garment.hintTriIndices;
    const bary = garment.surfaceBindings;
    for (let i = 0; i < vertexCount; i++) {
      const t = hints[i];
      const o = i * 3;
      if (t < 0 || t >= collider.triCount) {
        out[o] = garment.positions[o];
        out[o + 1] = garment.positions[o + 1];
        out[o + 2] = garment.positions[o + 2];
        continue;
      }
      const tb = t * 3;
      const i0 = bodyIdx[tb] * 3;
      const i1 = bodyIdx[tb + 1] * 3;
      const i2 = bodyIdx[tb + 2] * 3;
      const u = bary[o];
      const v = bary[o + 1];
      const w = bary[o + 2];
      out[o] = bodyPos[i0] * u + bodyPos[i1] * v + bodyPos[i2] * w;
      out[o + 1] = bodyPos[i0 + 1] * u + bodyPos[i1 + 1] * v + bodyPos[i2 + 1] * w;
      out[o + 2] = bodyPos[i0 + 2] * u + bodyPos[i1 + 2] * v + bodyPos[i2 + 2] * w;
    }
  }

  sampleAllBoundBodyPositions(prevBodyAnchor);

  /**
   * 单子步 XPBD 求解
   */
  function solveSubstep(dt, seamTightenFactor, grab) {
    const pos = garment.positions;
    const prev = garment.prevPositions;
    const vel = garment.velocities;
    const invMass = garment.invMass;
    const pinned = garment.pinnedMask;
    const isTight = garment.fitMode === 'tight';

    // 1. 计算当前帧绑定的体表位移（供 tight 模式蒙皮跟随与鞋内锚定）
    sampleAllBoundBodyPositions(currBodyAnchor);

    // 2. 抓取目标体表碰撞钳位 + 计算抓取高斯权重（防止把丝袜强行拖进身体内部）
    const hasGrab = Boolean(grab && Array.isArray(grab.target) && Number.isFinite(grab.vertexIndex) && grab.vertexIndex >= 0);
    let clampedGrabTarget = null;
    if (hasGrab) {
      const gIdx = grab.vertexIndex;
      const gx = pos[gIdx * 3];
      const gy = pos[gIdx * 3 + 1];
      const gz = pos[gIdx * 3 + 2];
      // 先对抓取目标本身做全局 BVH 碰撞推出，禁止抓取点进入角色体内
      const rawTarget = grab.target;
      const targetHit = collider.query(rawTarget, { hintTriIndex: -1 });
      if (targetHit.signedDistance < targetGap) {
        clampedGrabTarget = [
          targetHit.closestPoint[0] + targetHit.normal[0] * targetGap,
          targetHit.closestPoint[1] + targetHit.normal[1] * targetGap,
          targetHit.closestPoint[2] + targetHit.normal[2] * targetGap,
        ];
      } else {
        clampedGrabTarget = [rawTarget[0], rawTarget[1], rawTarget[2]];
      }

      const radius = Math.max(collider.modelHeight * 0.04, grab.radius ?? (collider.modelHeight * 0.08));
      const invTwoSigmaSq = 1 / (2 * (radius * 0.5) * (radius * 0.5));
      for (let i = 0; i < vertexCount; i++) {
        if (pinned[i]) {
          grabWeights[i] = 0;
          continue;
        }
        const o = i * 3;
        const dSq = (pos[o] - gx) ** 2 + (pos[o + 1] - gy) ** 2 + (pos[o + 2] - gz) ** 2;
        grabWeights[i] = dSq <= radius * radius ? Math.exp(-dSq * invTwoSigmaSq) : 0;
      }
    } else {
      grabWeights.fill(0);
    }

    // 3. 预测位置（外力 + tight 模式体表位移跟随）
    const dtSq = dt * dt;
    for (let i = 0; i < vertexCount; i++) {
      const o = i * 3;
      prev[o] = pos[o];
      prev[o + 1] = pos[o + 1];
      prev[o + 2] = pos[o + 2];

      const bodyDx = currBodyAnchor[o] - prevBodyAnchor[o];
      const bodyDy = currBodyAnchor[o + 1] - prevBodyAnchor[o + 1];
      const bodyDz = currBodyAnchor[o + 2] - prevBodyAnchor[o + 2];

      if (pinned[i] || invMass[i] === 0) {
        // 鞋内锚定顶点直接跟随体表点并维持外法向安全间隙
        const t = garment.hintTriIndices[i];
        const nx = t >= 0 ? collider.triNormals[t * 3] : 0;
        const ny = t >= 0 ? collider.triNormals[t * 3 + 1] : 0;
        const nz = t >= 0 ? collider.triNormals[t * 3 + 2] : 0;
        pos[o] = currBodyAnchor[o] + nx * targetGap;
        pos[o + 1] = currBodyAnchor[o + 1] + ny * targetGap;
        pos[o + 2] = currBodyAnchor[o + 2] + nz * targetGap;
        continue;
      }

      if (isTight) {
        // tight 模式贴肤状态由静摩擦平衡重力（避免在饰品棱角处被重力反复下拉再顶回引发微抖）
        const airborne = garment.state.airGap[i] > targetGap;
        pos[o] += bodyDx + vel[o] * dt * damping;
        pos[o + 1] += bodyDy + vel[o + 1] * dt * damping + (airborne ? gravityY * 0.08 * dtSq : 0);
        pos[o + 2] += bodyDz + vel[o + 2] * dt * damping;
      } else {
        pos[o] += vel[o] * dt * damping;
        pos[o + 1] += vel[o + 1] * dt * damping + gravityY * dtSq;
        pos[o + 2] += vel[o + 2] * dt * damping;
      }

      if (hasGrab && grabWeights[i] > 1e-3) {
        const gIdx = grab.vertexIndex * 3;
        const pullDx = clampedGrabTarget[0] - pos[gIdx];
        const pullDy = clampedGrabTarget[1] - pos[gIdx + 1];
        const pullDz = clampedGrabTarget[2] - pos[gIdx + 2];
        const pull = grabWeights[i] * (grab.strength ?? 0.45);
        pos[o] += pullDx * pull;
        pos[o + 1] += pullDy * pull;
        pos[o + 2] += pullDz * pull;
      }
    }

    // 4. XPBD 约束投影（按图着色分组迭代，无写冲突）
    const invDtSq = 1 / Math.max(dtSq, 1e-8);
    const seams = garment.seams;
    const targetSeamScale = Math.max(0, 1 - seamTightenFactor);

    const wasmRt = getClothWasmRuntime();
    for (let iter = 0; iter < iterations; iter++) {
      // 4.1 经纬、剪切与弹性边界约束（优先走 WASM SIMD 内核，自动回退 JS CPU）
      for (let g = 0; g < garment.colorGroups.length; g++) {
        const group = garment.colorGroups[g];
        if (wasmRt && wasmRt.runClothXpbdGroup({ positions: pos, invMass, group, invDtSq })) {
          continue;
        }
        const aArr = group.a;
        const bArr = group.b;
        const rArr = group.restLen;
        const cArr = group.compliance;
        for (let k = 0; k < group.count; k++) {
          const ia = aArr[k];
          const ib = bArr[k];
          const wa = invMass[ia];
          const wb = invMass[ib];
          const wSum = wa + wb;
          if (wSum <= 0) continue;

          const oa = ia * 3;
          const ob = ib * 3;
          const dx = pos[ob] - pos[oa];
          const dy = pos[ob + 1] - pos[oa + 1];
          const dz = pos[ob + 2] - pos[oa + 2];
          const len = Math.hypot(dx, dy, dz);
          if (len <= 1e-7) continue;

          const alpha = cArr[k] * invDtSq;
          const diff = (len - rArr[k]) / (wSum + alpha);
          const corr = diff / len;
          pos[oa] += dx * corr * wa;
          pos[oa + 1] += dy * corr * wa;
          pos[oa + 2] += dz * corr * wa;
          pos[ob] -= dx * corr * wb;
          pos[ob + 1] -= dy * corr * wb;
          pos[ob + 2] -= dz * corr * wb;
        }
      }

      // 4.2 缝线渐进零长度约束
      for (let s = 0; s < seams.count; s++) {
        const ia = seams.a[s];
        const ib = seams.b[s];
        const wa = invMass[ia];
        const wb = invMass[ib];
        const wSum = wa + wb;
        if (wSum <= 0) continue;
        const oa = ia * 3;
        const ob = ib * 3;
        const dx = pos[ob] - pos[oa];
        const dy = pos[ob + 1] - pos[oa + 1];
        const dz = pos[ob + 2] - pos[oa + 2];
        const len = Math.hypot(dx, dy, dz);
        const targetDist = seams.initialDist[s] * targetSeamScale;
        if (len <= targetDist + 1e-7) continue;
        const corr = ((len - targetDist) / wSum) / len;
        pos[oa] += dx * corr * wa;
        pos[oa + 1] += dy * corr * wa;
        pos[oa + 2] += dz * corr * wa;
        pos[ob] -= dx * corr * wb;
        pos[ob + 1] -= dy * corr * wb;
        pos[ob + 2] -= dz * corr * wb;
      }

      // 4.3 抓取锚点硬牵引（使用已做体表碰撞钳位的目标点），并对抓取顶点即时做体表推出
      if (hasGrab && !pinned[grab.vertexIndex]) {
        const go = grab.vertexIndex * 3;
        const blend = grab.strength ?? 0.65;
        pos[go] += (clampedGrabTarget[0] - pos[go]) * blend;
        pos[go + 1] += (clampedGrabTarget[1] - pos[go + 1]) * blend;
        pos[go + 2] += (clampedGrabTarget[2] - pos[go + 2]) * blend;
        const gHit = collider.query([pos[go], pos[go + 1], pos[go + 2]], { hintTriIndex: -1 });
        if (gHit.signedDistance < targetGap) {
          pos[go] = gHit.closestPoint[0] + gHit.normal[0] * targetGap;
          pos[go + 1] = gHit.closestPoint[1] + gHit.normal[1] * targetGap;
          pos[go + 2] = gHit.closestPoint[2] + gHit.normal[2] * targetGap;
        }
      }
    }

    // 5. 体表碰撞推出（未拉扯紧贴顶点走 O(1) 局部爬山，被拉扯顶点强制走全局 BVH）
    let localHits = 0;
    const airGap = garment.state.airGap;
    const pressure = garment.state.pressure;
    const hints = garment.hintTriIndices;
    const bary = garment.surfaceBindings;

    for (let i = 0; i < vertexCount; i++) {
      const o = i * 3;
      const isGrabbed = hasGrab && grabWeights[i] > 0.02;
      const hit = collider.query([pos[o], pos[o + 1], pos[o + 2]], {
        hintTriIndex: (isTight && !isGrabbed) ? hints[i] : -1,
      });
      if (hit.usedLocalWalk) localHits++;
      if (hit.triIndex >= 0) {
        hints[i] = hit.triIndex;
        bary[o] = hit.barycentric[0];
        bary[o + 1] = hit.barycentric[1];
        bary[o + 2] = hit.barycentric[2];
      }

      const signedDist = hit.signedDistance;
      const nx = hit.normal[0], ny = hit.normal[1], nz = hit.normal[2];
      const relX = pos[o] - hit.closestPoint[0];
      const relY = pos[o + 1] - hit.closestPoint[1];
      const relZ = pos[o + 2] - hit.closestPoint[2];
      // 垂直于三角面的真实有符号法向高度（区别于到边的欧氏距离，防止边外侧微正点被拽穿背面）
      const planeHeight = relX * nx + relY * ny + relZ * nz;

      let inContact = false;
      if (planeHeight < targetGap) {
        // 仅沿外法向增量推出，绝不将顶点横向瞬移到 closestPoint（根治边缘切向拉锯抖动）
        const push = targetGap - planeHeight;
        pos[o] += nx * push;
        pos[o + 1] += ny * push;
        pos[o + 2] += nz * push;
        airGap[i] = 0;
        pressure[i] = push / Math.max(layerGap, 1e-5);
        inContact = true;
      } else {
        // 未被拉扯的 tight 顶点悬空在体表上方时，沿法向施加平滑弹性回贴（绝不拽穿 targetGap）
        if (isTight && !isGrabbed && seamTightenFactor >= 1 && planeHeight > targetGap && planeHeight < collider.modelHeight * 0.12) {
          const factor = planeHeight < targetGap * 4 ? skinAdhesion : 0.08;
          const pull = (planeHeight - targetGap) * factor;
          pos[o] -= nx * pull;
          pos[o + 1] -= ny * pull;
          pos[o + 2] -= nz * pull;
          airGap[i] = Math.max(0, signedDist - targetGap - pull);
          inContact = planeHeight < targetGap * 4;
        } else {
          airGap[i] = Math.max(0, signedDist - targetGap);
        }
        pressure[i] = 0;
      }

      // 6. 写回速度：接触状态剔除法向反弹速度 + 贴肤静摩擦位置阻尼与低速死区，根治高频微抖
      const invDt = 1 / dt;
      if (isTight && !isGrabbed && inContact && seamTightenFactor >= 1) {
        const bodyMoveSq =
          (currBodyAnchor[o] - prevBodyAnchor[o]) ** 2 +
          (currBodyAnchor[o + 1] - prevBodyAnchor[o + 1]) ** 2 +
          (currBodyAnchor[o + 2] - prevBodyAnchor[o + 2]) ** 2;
        if (bodyMoveSq < 1e-10) {
          const dispSq = (pos[o] - prev[o]) ** 2 + (pos[o + 1] - prev[o + 1]) ** 2 + (pos[o + 2] - prev[o + 2]) ** 2;
          const staticEps = targetGap * 2.5;
          if (dispSq < staticEps * staticEps) {
            // 处于贴肤静摩擦平衡态：极小数值抖动直接阻尼收敛
            pos[o] = prev[o] + (pos[o] - prev[o]) * 0.15;
            pos[o + 1] = prev[o + 1] + (pos[o + 1] - prev[o + 1]) * 0.15;
            pos[o + 2] = prev[o + 2] + (pos[o + 2] - prev[o + 2]) * 0.15;
          }
        }
      }
      let vx = (pos[o] - prev[o]) * invDt;
      let vy = (pos[o + 1] - prev[o + 1]) * invDt;
      let vz = (pos[o + 2] - prev[o + 2]) * invDt;
      if (inContact) {
        const nx = hit.normal[0], ny = hit.normal[1], nz = hit.normal[2];
        const vn = vx * nx + vy * ny + vz * nz;
        // 剔除全部法向反弹速度（防止碰撞推出在下一帧变成向外弹射）
        vx -= vn * nx;
        vy -= vn * ny;
        vz -= vn * nz;
        // 贴肤切向摩擦衰减 + 静止微抖死区
        const friction = isGrabbed ? 0.55 : 0.2;
        vx *= friction;
        vy *= friction;
        vz *= friction;
        const sleepSpeed = collider.modelHeight * 0.04;
        if (vx * vx + vy * vy + vz * vz < sleepSpeed * sleepSpeed) {
          vx = 0; vy = 0; vz = 0;
        }
      }
      const maxSpeed = collider.modelHeight * 6;
      const speed = Math.hypot(vx, vy, vz);
      if (speed > maxSpeed) {
        const s = maxSpeed / speed;
        vx *= s; vy *= s; vz *= s;
      }
      vel[o] = vx;
      vel[o + 1] = vy;
      vel[o + 2] = vz;
    }

    lastLocalWalkHits = localHits;
    lastQueryTotal = vertexCount;
    sampleAllBoundBodyPositions(prevBodyAnchor);
  }

  /**
   * 统计每顶点的平均拉伸比 stretch，写入 garment.state.stretch
   */
  function updateStretchState() {
    stretchAccum.fill(0);
    stretchCount.fill(0);
    const pos = garment.positions;
    for (let g = 0; g < garment.colorGroups.length; g++) {
      const group = garment.colorGroups[g];
      for (let k = 0; k < group.count; k++) {
        // 只用经纬边统计主拉伸（kind 0/1）
        if (group.kind[k] > 1) continue;
        const ia = group.a[k];
        const ib = group.b[k];
        const oa = ia * 3;
        const ob = ib * 3;
        const len = Math.hypot(pos[ob] - pos[oa], pos[ob + 1] - pos[oa + 1], pos[ob + 2] - pos[oa + 2]);
        const ratio = len / Math.max(group.restLen[k], 1e-6);
        stretchAccum[ia] += ratio;
        stretchCount[ia]++;
        stretchAccum[ib] += ratio;
        stretchCount[ib]++;
      }
    }
    const out = garment.state.stretch;
    for (let i = 0; i < vertexCount; i++) {
      out[i] = stretchCount[i] > 0 ? (stretchAccum[i] / stretchCount[i]) : 1.0;
    }
  }

  /**
   * 试穿预热：将缝线从初始间距线性收紧至 0，使裁片紧贴体表并重置初速度
   * @param {number} [steps=24]
   */
  function warmup(steps = 24) {
    const count = Math.max(4, steps | 0);
    for (let s = 1; s <= count; s++) {
      seamProgress = Math.min(1, s / Math.max(1, Math.floor(count * 0.7)));
      solveSubstep(stepDt, seamProgress, null);
    }
    garment.velocities.fill(0);
    updateStretchState();
  }

  /**
   * 推进一帧物理仿真
   * @param {number} dt 帧间隔（秒）
   * @param {object} [controls] { grab?: { vertexIndex, target: [x,y,z], radius?, strength? } }
   */
  function step(dt = 1 / 60, controls = {}) {
    const clamped = Math.min(Math.max(dt, 1 / 240), 0.05);
    const substeps = Math.min(maxSubsteps, Math.max(1, Math.round(clamped / stepDt)));
    const subDt = clamped / substeps;
    for (let s = 0; s < substeps; s++) {
      seamProgress = Math.min(1, seamProgress + 0.08);
      solveSubstep(subDt, seamProgress, controls.grab || null);
    }
    updateStretchState();
  }

  /**
   * 采集质量与碰撞诊断指标（供自动化测试与面板监控）
   */
  function measureStats() {
    const pos = garment.positions;
    const penetrations = new Float32Array(vertexCount);
    let maxPenetration = 0;
    let maxAirGap = 0;
    let maxStretch = 1;
    let finite = true;

    for (let i = 0; i < vertexCount; i++) {
      const o = i * 3;
      const x = pos[o], y = pos[o + 1], z = pos[o + 2];
      if (!Number.isFinite(x + y + z)) finite = false;
      const hit = collider.query([x, y, z], { hintTriIndex: garment.hintTriIndices[i] });
      const pen = hit.signedDistance < 0 ? -hit.signedDistance : 0;
      penetrations[i] = pen;
      if (pen > maxPenetration) maxPenetration = pen;
      if (garment.state.airGap[i] > maxAirGap) maxAirGap = garment.state.airGap[i];
      if (garment.state.stretch[i] > maxStretch) maxStretch = garment.state.stretch[i];
    }

    penetrations.sort();
    const p95Penetration = penetrations[Math.min(vertexCount - 1, Math.floor(vertexCount * 0.95))] || 0;

    let maxSeamGap = 0;
    for (let s = 0; s < garment.seams.count; s++) {
      const oa = garment.seams.a[s] * 3;
      const ob = garment.seams.b[s] * 3;
      const d = Math.hypot(pos[ob] - pos[oa], pos[ob + 1] - pos[oa + 1], pos[ob + 2] - pos[oa + 2]);
      if (d > maxSeamGap) maxSeamGap = d;
    }

    return {
      finite,
      maxPenetration,
      p95Penetration,
      maxSeamGap,
      maxAirGap,
      maxStretch,
      localWalkRatio: lastQueryTotal > 0 ? lastLocalWalkHits / lastQueryTotal : 0,
    };
  }

  return {
    garment,
    collider,
    targetGap,
    warmup,
    step,
    measureStats,
  };
}

/**
 * 为 GarmentInstance 创建 Three.js 渲染网格与逐帧同步函数（Phase 2 透视分层 PBR + Material ID 查表）
 * @param {object} THREE
 * @param {object} garment
 * @param {object} [options]
 * @returns {{ mesh: object, material: object, sync: Function, dispose: Function }}
 */
export function createGarmentRenderMesh(THREE, garment, options = {}) {
  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(garment.positions, 3);
  posAttr.setUsage?.(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('uv', new THREE.BufferAttribute(garment.uvs, 2));

  // 绑定 SurfaceState 顶点属性，实时驱动拉扯变透、离肤空气间隙明暗与袜口勒紧压痕
  const stretchArr = garment.state?.stretch || new Float32Array(garment.vertexCount).fill(1.0);
  const airGapArr = garment.state?.airGap || new Float32Array(garment.vertexCount);
  const pressureArr = garment.state?.pressure || new Float32Array(garment.vertexCount);
  const stretchAttr = new THREE.BufferAttribute(stretchArr, 1);
  const airGapAttr = new THREE.BufferAttribute(airGapArr, 1);
  const pressureAttr = new THREE.BufferAttribute(pressureArr, 1);
  stretchAttr.setUsage?.(THREE.DynamicDrawUsage);
  airGapAttr.setUsage?.(THREE.DynamicDrawUsage);
  pressureAttr.setUsage?.(THREE.DynamicDrawUsage);
  geometry.setAttribute('aStretch', stretchAttr);
  geometry.setAttribute('aAirGap', airGapAttr);
  geometry.setAttribute('aPressure', pressureAttr);

  geometry.setIndex(new THREE.BufferAttribute(options.indices || garment.indices, 1));
  geometry.computeVertexNormals();

  const material = createFabricPbrMaterial(THREE, { materialId: options.materialId ?? 0 });
  const depthMaterial = createFabricDepthMaterial(THREE, material);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = options.name || `md-cloth-garment-${garment.id}`;
  mesh.userData.legSide = options.legSide || 'both';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.castShadow = options.castShadow !== false;
  mesh.customDepthMaterial = depthMaterial;
  mesh.renderOrder = 10 + (garment.layerOrder || 0);

  // 多 Pass 顶点外扩毛绒外壳组（共享同一份 BufferGeometry，零额外 CPU 顶点拷贝）
  const furShellPack = createFurShellMaterials(THREE, material, {
    preset: options.furPreset || 'short',
    modelHeight: options.modelHeight || 16.5,
  });
  const furShellMeshes = [];
  for (let i = 0; i < furShellPack.materials.length; i++) {
    const shellMesh = new THREE.Mesh(geometry, furShellPack.materials[i]);
    shellMesh.name = `md-cloth-fur-shell-${garment.id}-${i + 1}`;
    shellMesh.frustumCulled = false;
    shellMesh.receiveShadow = true;
    shellMesh.castShadow = false;
    shellMesh.visible = false;
    shellMesh.renderOrder = mesh.renderOrder + 1 + i;
    mesh.add(shellMesh);
    furShellMeshes.push(shellMesh);
  }

  /**
   * 开关与更新多 Pass 毛绒外扩（适配短绒 8 层 / 中绒 12 层 / 长绒 16 层）
   * 非毛绒材质且未启用毛绒分区时隐藏全部壳层（0 额外 draw call）
   */
  function setFurConfig(cfg = {}) {
    const enabled = Boolean(cfg.enabled);
    const resolved = furShellPack.applyConfig({
      preset: cfg.preset || 'short',
      lengthScale: cfg.lengthScale ?? 1.0,
      densityScale: cfg.densityScale ?? 1.0,
      gravity: cfg.gravity,
      modelHeight: cfg.modelHeight || options.modelHeight || 16.5,
    });
    for (let i = 0; i < furShellMeshes.length; i++) {
      furShellMeshes[i].visible = enabled && i < resolved.layers;
    }
    return { enabled, ...resolved };
  }

  // 3D 立体鼓起液膜壳层（共享丝袜 BufferGeometry，无液时隐藏零 draw call）
  const liquidFilmMaterial = createLiquidFilmMaterial(THREE, material, {
    color: options.liquidColor || '#c8e8ff',
    opacity: options.liquidOpacity ?? 0.24,
    filmDepth: (options.modelHeight || 16.5) * 0.0028,
  });
  const liquidFilmMesh = new THREE.Mesh(geometry, liquidFilmMaterial);
  liquidFilmMesh.name = `md-cloth-liquid-film-${garment.id}`;
  liquidFilmMesh.frustumCulled = false;
  liquidFilmMesh.receiveShadow = true;
  liquidFilmMesh.castShadow = false;
  liquidFilmMesh.visible = false;
  liquidFilmMesh.renderOrder = mesh.renderOrder + 1 + furShellPack.materials.length;
  mesh.add(liquidFilmMesh);

  // 3D 自由坠落液滴（最多 48 颗 InstancedMesh，受重力拉伸下坠并自动回收）
  const maxDrops = 48;
  const dropGeo = new THREE.SphereGeometry(1, 10, 8);
  const dropMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(options.liquidColor || '#c8e8ff'),
    roughness: 0.12,
    metalness: 0.0,
    transparent: true,
    opacity: 0.68,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
  });
  const liquidDropMesh = new THREE.InstancedMesh(dropGeo, dropMat, maxDrops);
  liquidDropMesh.name = `md-cloth-liquid-drops-${garment.id}`;
  liquidDropMesh.frustumCulled = false;
  liquidDropMesh.visible = false;
  liquidDropMesh.count = 0;
  liquidDropMesh.renderOrder = liquidFilmMesh.renderOrder + 1;
  mesh.add(liquidDropMesh);
  const dropMatrix = new THREE.Matrix4();
  const dropPos = new THREE.Vector3();
  const dropQuat = new THREE.Quaternion();
  const dropScale = new THREE.Vector3();

  /**
   * 同步 3D 液膜外观参数（颜色/不透明度/鼓起厚度）与 3D 坠落液滴实例矩阵
   */
  function syncLiquidVisuals(liquidSolver, filmDepth = 0.04) {
    if (!liquidSolver) {
      liquidFilmMesh.visible = false;
      liquidDropMesh.visible = false;
      return;
    }
    const cfg = liquidSolver.config;
    const [lr, lg, lb] = hexToLinearRgb(cfg.color);
    liquidFilmMaterial.uniforms.uLiquidColor.value.set(lr, lg, lb);
    liquidFilmMaterial.uniforms.uLiquidOpacity.value = cfg.opacity;
    liquidFilmMaterial.uniforms.uFilmDepth.value = filmDepth;
    liquidFilmMaterial.uniforms.uLiquidTexelSize.value.set(1 / liquidSolver.width, 1 / liquidSolver.height);

    const stats = liquidSolver.getStats();
    liquidFilmMesh.visible = stats.onMesh > 1e-3;

    const drops = liquidSolver.drops || [];
    if (drops.length === 0) {
      liquidDropMesh.visible = false;
      liquidDropMesh.count = 0;
      return;
    }
    dropMat.color.set(cfg.color);
    dropMat.opacity = Math.max(0.42, Math.min(0.95, cfg.opacity * 0.85 + 0.35));
    const count = Math.min(maxDrops, drops.length);
    for (let i = 0; i < count; i++) {
      const d = drops[i];
      const stretchY = 1.0 + Math.min(1.6, Math.abs(d.vy) / Math.max(d.radius * 40, 0.5));
      const squashXZ = 1.0 / Math.sqrt(stretchY);
      dropPos.set(d.x, d.y, d.z);
      dropScale.set(d.radius * squashXZ, d.radius * stretchY, d.radius * squashXZ);
      dropMatrix.compose(dropPos, dropQuat, dropScale);
      liquidDropMesh.setMatrixAt(i, dropMatrix);
    }
    liquidDropMesh.count = count;
    liquidDropMesh.instanceMatrix.needsUpdate = true;
    liquidDropMesh.visible = true;
  }

  function sync(scene = null) {
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.aStretch.needsUpdate = true;
    geometry.attributes.aAirGap.needsUpdate = true;
    geometry.attributes.aPressure.needsUpdate = true;
    geometry.computeVertexNormals();
    if (scene) syncSceneLighting(material, scene);
  }

  function dispose() {
    mesh.removeFromParent?.();
    furShellPack.dispose();
    liquidFilmMaterial.dispose();
    depthMaterial.dispose();
    dropGeo.dispose();
    dropMat.dispose();
    geometry.dispose();
    material.dispose();
  }

  return { mesh, material, furShellMeshes, liquidFilmMesh, liquidDropMesh, setFurConfig, syncLiquidVisuals, sync, dispose };
}
