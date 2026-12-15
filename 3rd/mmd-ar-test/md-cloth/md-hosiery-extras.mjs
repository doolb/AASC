// MMD-AR Phase 4A 丝袜进阶互动模块（纯 ESM，Three.js r160 兼容）
// 职责：
// 1. 渐进卷边穿脱（applyProgressiveRollToRest）：将已褪下袜筒布料在当前袜口处卷成立体螺旋圆环；
// 2. 袜口勒肉皮肤压痕（createCuffSkinIndentController）：对腿部袜口窄带施加可控微凹，脱下时 100% 无损复原；
// 3. 勾丝与撕裂破洞（createHosieryDamageMap）：维护动态 uDamageMap（R=破洞、G=纵向抽丝、B=破口卷边）与一键修复。

import { BODY_ZONE_CODE } from './md-body-collider.mjs';

/**
 * 将单条腿已褪下的袜筒顶点绕当前活跃袜口外翻卷成饱满的螺旋圆环
 * @param {object} leg { id, startVertex, cols, rows }
 * @param {Float32Array} restPositions 丝袜 Rest Surface 顶点坐标（原地更新）
 * @param {Float32Array} restNormals 丝袜 Rest Surface 顶点法线
 * @param {number} rollProgress 卷边穿脱进度（0=完全穿上，0.88=褪至脚踝）
 * @param {number} modelHeight 模型身高（用于尺寸无关缩放）
 * @param {Float32Array} [pressureArr] 可选输出袜口压力权重（供着色器勒痕与加厚表现）
 * @returns {{ legId: string, activeRow: number, cuffY: number, torusRadius: number, rolledSpan: number }}
 */
export function applyProgressiveRollToRest(
  leg,
  restPositions,
  restNormals,
  rollProgress,
  modelHeight,
  pressureArr = null,
  options = {}
) {
  const { startVertex, cols, rows } = leg;
  const clampedRoll = Math.max(0, Math.min(0.88, Number(rollProgress) || 0));
  const baseActiveRow = Math.max(2, Math.min(rows, (1 - clampedRoll) * rows));
  const colCuffFractions = new Float32Array(cols);
  const dragU = Number.isFinite(options?.dragU) ? ((options.dragU % 1) + 1) % 1 : null;
  const sideSign = leg.id === 'right' ? -1 : 1;

  // 计算每列连续浮点活跃袜口行：叠加柔和腿部经纬微弧与手推方位角微下压（总落差约 2.5%~3.5% 腿长，避免过斜）
  const colActiveRow = new Float32Array(cols);
  const waveAmp = clampedRoll > 1e-4
    ? Math.min(rows * 0.026, rows * (0.008 + 0.024 * Math.sin(Math.min(1, clampedRoll / 0.88) * Math.PI)))
    : 0;
  for (let c = 0; c < cols; c++) {
    const u = c / cols;
    const theta = u * Math.PI * 2;
    let rowShift = waveAmp * (0.38 * Math.sin(theta * sideSign) + 0.22 * Math.cos(theta));
    if (dragU !== null && clampedRoll > 1e-4) {
      let du = Math.abs(u - dragU);
      if (du > 0.5) du = 1 - du;
      rowShift -= waveAmp * 0.45 * Math.cos(Math.min(1, du * 2) * Math.PI * 0.5) ** 2;
    }
    const rF = clampedRoll <= 1e-4 ? rows : Math.max(2, Math.min(rows - 0.01, baseActiveRow + rowShift));
    colActiveRow[c] = rF;
    colCuffFractions[c] = rF / Math.max(1, rows);
  }

  // 计算活跃袜口平均高度 cuffY 与平均卷起比例
  let cuffYSum = 0;
  let rolledSpanSum = 0;
  for (let c = 0; c < cols; c++) {
    const rF = colActiveRow[c];
    const r0 = Math.min(rows, Math.floor(rF));
    const r1 = Math.min(rows, r0 + 1);
    const frac = rF - r0;
    const y0 = restPositions[(startVertex + r0 * cols + c) * 3 + 1];
    const y1 = restPositions[(startVertex + r1 * cols + c) * 3 + 1];
    cuffYSum += y0 + (y1 - y0) * frac;
    rolledSpanSum += Math.max(0, rows - rF) / Math.max(1, rows);
  }
  const cuffY = cuffYSum / Math.max(1, cols);
  const rolledSpan = rolledSpanSum / Math.max(1, cols);

  // 按每列各自的连续活跃袜口行写入袜口勒紧压力权重
  if (pressureArr) {
    const bandRows = Math.max(2, Math.round(rows * 0.08));
    for (let c = 0; c < cols; c++) {
      const rF = colActiveRow[c];
      for (let r = 0; r <= rows; r++) {
        const distRows = Math.abs(r - rF);
        pressureArr[startVertex + r * cols + c] = distRows <= bandRows
          ? Math.pow(1 - distRows / (bandRows + 1), 1.6)
          : 0;
      }
    }
  }

  if (rolledSpan <= 1e-4 || clampedRoll <= 1e-4) {
    return { legId: leg.id, activeRow: rows, cuffY, torusRadius: 0, rolledSpan: 0, colCuffFractions };
  }

  // 卷边圆环半径随卷起布料长度平方根平滑增厚（纤细紧致，约 0.2%~0.78% 身高）
  const torusRadius = Math.max(
    modelHeight * 0.0020,
    Math.min(modelHeight * 0.0078, modelHeight * (0.0018 + 0.0058 * Math.sqrt(rolledSpan)))
  );

  for (let c = 0; c < cols; c++) {
    const rF = colActiveRow[c];
    const rLow = Math.max(1, Math.min(rows - 1, Math.floor(rF)));
    const rHigh = Math.min(rows, rLow + 1);
    const frac = rF - rLow;
    const rolledRowsCol = Math.max(1e-4, rows - rF);
    const colRolledSpan = rolledRowsCol / Math.max(1, rows);
    const colRadius = Math.max(
      modelHeight * 0.0018,
      Math.min(modelHeight * 0.0078, modelHeight * (0.0016 + 0.0056 * Math.sqrt(colRolledSpan)))
    );
    const totalTurns = Math.PI * (1.4 + 3.4 * colRolledSpan);

    const o0 = (startVertex + rLow * cols + c) * 3;
    const o1 = (startVertex + rHigh * cols + c) * 3;
    const oPrev = (startVertex + Math.max(0, rLow - 1) * cols + c) * 3;

    // 连续插值求出该列贴腿精确袜口点与外法线
    const cx = restPositions[o0] + (restPositions[o1] - restPositions[o0]) * frac;
    const cy = restPositions[o0 + 1] + (restPositions[o1 + 1] - restPositions[o0 + 1]) * frac;
    const cz = restPositions[o0 + 2] + (restPositions[o1 + 2] - restPositions[o0 + 2]) * frac;

    let nx = restNormals[o0] + (restNormals[o1] - restNormals[o0]) * frac;
    let ny = restNormals[o0 + 1] + (restNormals[o1 + 1] - restNormals[o0 + 1]) * frac;
    let nz = restNormals[o0 + 2] + (restNormals[o1 + 2] - restNormals[o0 + 2]) * frac;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-6) {
      nx /= nLen; ny /= nLen; nz /= nLen;
    } else {
      nx = 1; ny = 0; nz = 0;
    }

    // 沿该列真实腿部经线切向（而非世界垂直 Y），使卷边严格跟随腿部经纬走向外翻
    let ux = restPositions[o1] - restPositions[oPrev];
    let uy = restPositions[o1 + 1] - restPositions[oPrev + 1];
    let uz = restPositions[o1 + 2] - restPositions[oPrev + 2];
    const uDotN = ux * nx + uy * ny + uz * nz;
    ux -= uDotN * nx;
    uy -= uDotN * ny;
    uz -= uDotN * nz;
    const uLen = Math.hypot(ux, uy, uz);
    if (uLen > 1e-6) {
      ux /= uLen; uy /= uLen; uz /= uLen;
    } else {
      ux = 0; uy = 1; uz = 0;
    }

    const centerX = cx + nx * colRadius;
    const centerY = cy + ny * colRadius;
    const centerZ = cz + nz * colRadius;

    for (let r = Math.ceil(rF); r <= rows; r++) {
      const t = Math.max(0, Math.min(1, (r - rF) / rolledRowsCol));
      const theta = -Math.PI + t * totalTurns;
      const spiralR = colRadius * (0.48 + 0.52 * (1 - t));
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const vo = (startVertex + r * cols + c) * 3;
      restPositions[vo] = centerX + (nx * cosT + ux * sinT) * spiralR;
      restPositions[vo + 1] = centerY + (ny * cosT + uy * sinT) * spiralR;
      restPositions[vo + 2] = centerZ + (nz * cosT + uz * sinT) * spiralR;
    }
  }

  return { legId: leg.id, activeRow: Math.round(baseActiveRow), cuffY, torusRadius, rolledSpan, colCuffFractions };
}

/**
 * 角色腿部袜口皮肤微凹控制器（仅作用 leg-l / leg-r 顶点，脱下或换角 100% 无损还原）
 * @param {object} mesh Three.js SkinnedMesh
 * @param {object} collider createBodyCollider 实例
 */
export function createCuffSkinIndentController(mesh, collider) {
  const posAttr = mesh?.geometry?.attributes?.position;
  const nrmAttr = mesh?.geometry?.attributes?.normal;
  if (!posAttr?.array || !collider?.triZones) {
    return { apply() {}, triggerBounce() {}, step() {}, restore() {}, getModifiedCount: () => 0, getBounceCount: () => 0 };
  }

  const posArr = posAttr.array;
  const nrmArr = nrmAttr?.array || null;
  const idx = collider.indices;
  const zones = collider.triZones;
  const vertZone = new Uint8Array(collider.vertexCount);

  for (let t = 0; t < collider.triCount; t++) {
    const z = zones[t];
    if (z !== BODY_ZONE_CODE['leg-l'] && z !== BODY_ZONE_CODE['leg-r']) continue;
    const b = t * 3;
    vertZone[idx[b]] = z;
    vertZone[idx[b + 1]] = z;
    vertZone[idx[b + 2]] = z;
  }

  // 仅备份腿部分区顶点索引与原始绑定坐标，内存开销极小
  const legVerts = [];
  for (let v = 0; v < collider.vertexCount; v++) {
    if (vertZone[v] === BODY_ZONE_CODE['leg-l'] || vertZone[v] === BODY_ZONE_CODE['leg-r']) {
      legVerts.push(v);
    }
  }
  const legVertIndices = new Int32Array(legVerts);
  const legVertZones = new Uint8Array(legVerts.length);
  const baseCoords = new Float32Array(legVerts.length * 3);
  for (let i = 0; i < legVerts.length; i++) {
    const v = legVertIndices[i];
    const vo = v * 3;
    legVertZones[i] = vertZone[v];
    baseCoords[i * 3] = posArr[vo];
    baseCoords[i * 3 + 1] = posArr[vo + 1];
    baseCoords[i * 3 + 2] = posArr[vo + 2];
  }

  // 基于 PMX 骨骼关节坐标 + skinIndex/skinWeight 混合权重预计算每顶点关节软度系数（零每帧开销）
  // 膝盖与脚踝关节核衰减至 0.18x，大腿中段与小腿肚肌肉区保持 1.0x
  const jointSoftness = new Float32Array(legVerts.length).fill(1.0);
  const bones = mesh?.skeleton?.bones || [];
  const mmdBones = mesh?.geometry?.userData?.MMD?.bones || null;
  const findLegBone = (aliases) => {
    for (const alias of aliases) {
      const target = alias.toLowerCase();
      for (let bi = 0; bi < bones.length; bi++) {
        const bn = String(bones[bi]?.name || '').trim().toLowerCase();
        if (bn === target) {
          let pos = null;
          if (Array.isArray(mmdBones?.[bi]?.pos)) {
            pos = mmdBones[bi].pos;
          } else {
            let x = 0, y = 0, z = 0;
            let cur = bones[bi];
            while (cur && cur !== mesh) {
              x += cur.position?.x || 0;
              y += cur.position?.y || 0;
              z += cur.position?.z || 0;
              cur = cur.parent;
            }
            pos = [x, y, z];
          }
          return { index: bi, pos };
        }
      }
    }
    return null;
  };

  const legJointData = {
    [BODY_ZONE_CODE['leg-l']]: {
      hip: findLegBone(['左足', 'leftupleg', 'thigh_l', 'l_thigh']),
      knee: findLegBone(['左ひざ', 'leftleg', 'knee_l', 'calf_l', 'shin_l', 'l_knee']),
      ankle: findLegBone(['左足首', 'leftfoot', 'ankle_l', 'foot_l', 'l_ankle']),
    },
    [BODY_ZONE_CODE['leg-r']]: {
      hip: findLegBone(['右足', 'rightupleg', 'thigh_r', 'r_thigh']),
      knee: findLegBone(['右ひざ', 'rightleg', 'knee_r', 'calf_r', 'shin_r', 'r_knee']),
      ankle: findLegBone(['右足首', 'rightfoot', 'ankle_r', 'foot_r', 'r_ankle']),
    },
  };

  const skinIdxArr = mesh?.geometry?.attributes?.skinIndex?.array || null;
  const skinWgtArr = mesh?.geometry?.attributes?.skinWeight?.array || null;
  const kneeRadius = collider.modelHeight * 0.052;
  const ankleRadius = collider.modelHeight * 0.042;
  let jointBoneDetected = false;

  for (let i = 0; i < legVertIndices.length; i++) {
    const z = legVertZones[i];
    const jd = legJointData[z];
    if (!jd || (!jd.knee && !jd.ankle)) continue;
    jointBoneDetected = true;
    const bo = i * 3;
    const vx = baseCoords[bo];
    const vy = baseCoords[bo + 1];
    const vz = baseCoords[bo + 2];

    let distFactor = 1.0;
    if (jd.knee) {
      const dk = Math.hypot(vx - jd.knee.pos[0], vy - jd.knee.pos[1], vz - jd.knee.pos[2]);
      if (dk < kneeRadius) {
        const q = dk / kneeRadius;
        const s = q * q * (3 - 2 * q);
        distFactor = Math.min(distFactor, 0.18 + 0.82 * s);
      }
    }
    if (jd.ankle) {
      const da = Math.hypot(vx - jd.ankle.pos[0], vy - jd.ankle.pos[1], vz - jd.ankle.pos[2]);
      if (da < ankleRadius) {
        const q = da / ankleRadius;
        const s = q * q * (3 - 2 * q);
        distFactor = Math.min(distFactor, 0.18 + 0.82 * s);
      }
    }

    let blendFactor = 1.0;
    if (skinIdxArr && skinWgtArr) {
      const v = legVertIndices[i];
      const so = v * 4;
      let wHip = 0;
      let wKnee = 0;
      let wAnkle = 0;
      for (let k = 0; k < 4; k++) {
        const bIdx = skinIdxArr[so + k];
        const w = skinWgtArr[so + k];
        if (w <= 1e-4) continue;
        if (jd.hip && bIdx === jd.hip.index) wHip += w;
        else if (jd.knee && bIdx === jd.knee.index) wKnee += w;
        else if (jd.ankle && bIdx === jd.ankle.index) wAnkle += w;
      }
      const jointBlend = Math.min(1, 4 * (wHip * wKnee + wKnee * wAnkle));
      blendFactor = 1.0 - 0.82 * jointBlend;
    }

    jointSoftness[i] = Math.max(0.18, Math.min(distFactor, blendFactor));
  }

  let dirtyList = [];
  let lastKey = '';
  let cachedCuffStates = [];
  let cachedStrength = 0;
  // 腿部软肉松手回弹脉冲池：{ zoneCode, cx, cy, cz, radius, amplitude, age, duration, omega, zeta }
  const bounces = [];

  function restore() {
    if (dirtyList.length === 0) return;
    for (let k = 0; k < dirtyList.length; k++) {
      const i = dirtyList[k];
      const vo = legVertIndices[i] * 3;
      const bo = i * 3;
      posArr[vo] = baseCoords[bo];
      posArr[vo + 1] = baseCoords[bo + 1];
      posArr[vo + 2] = baseCoords[bo + 2];
    }
    dirtyList = [];
    lastKey = '';
    posAttr.needsUpdate = true;
  }

  function rebuildDeformation(force = false) {
    const s = cachedStrength;
    const hasCuff = s > 1e-4 && Array.isArray(cachedCuffStates) && cachedCuffStates.length > 0;
    const hasBounces = bounces.length > 0;
    if (!hasCuff && !hasBounces) {
      restore();
      return;
    }

    const leftCuff = hasCuff ? cachedCuffStates.find((c) => c.legId === 'left')?.cuffY : undefined;
    const rightCuff = hasCuff ? cachedCuffStates.find((c) => c.legId === 'right')?.cuffY : undefined;
    if (!force && !hasBounces) {
      const key = `${s.toFixed(3)}:${leftCuff?.toFixed(3) ?? 'n'}:${rightCuff?.toFixed(3) ?? 'n'}`;
      if (key === lastKey) return;
      lastKey = key;
    } else {
      lastKey = '';
    }

    restore();

    const maxCuffDepth = collider.modelHeight * 0.0028 * s;
    const bandHalf = collider.modelHeight * 0.011;
    const bodyPos = collider.currPositions;

    // 预计算每个活跃回弹脉冲当前时刻的欠阻尼位移因子（先压陷后弹起再阻尼收敛）
    const activeWaves = [];
    for (let b = 0; b < bounces.length; b++) {
      const w = bounces[b];
      const wave = -Math.exp(-w.zeta * w.omega * w.age) * Math.sin(w.omega * w.age);
      const disp = w.amplitude * wave;
      if (Math.abs(disp) > 1e-6) {
        activeWaves.push({
          zoneCode: w.zoneCode,
          cx: w.cx,
          cy: w.cy,
          cz: w.cz,
          rSq: w.radius * w.radius,
          invR: 1 / Math.max(w.radius, 1e-4),
          disp,
        });
      }
    }

    for (let i = 0; i < legVertIndices.length; i++) {
      const z = legVertZones[i];
      const v = legVertIndices[i];
      const vo = v * 3;
      let offset = 0;

      // 1. 袜口勒肉压痕（峰值上移精准对齐袜口实际边缘 targetY，上方紧贴极轻柔鼓起，并乘以骨骼关节软度权重）
      if (hasCuff) {
        const targetY = z === BODY_ZONE_CODE['leg-l'] ? leftCuff : rightCuff;
        if (Number.isFinite(targetY)) {
          const dy = bodyPos[vo + 1] - targetY;
          if (dy >= -bandHalf * 0.85 && dy <= bandHalf * 1.25) {
            let factor = 0;
            if (dy <= bandHalf * 0.35) {
              // 压陷中心精准落在 dy = 0（袜口上缘），不再整体偏下
              const t = dy <= 0 ? (dy / (bandHalf * 0.85)) : (dy / (bandHalf * 0.35));
              factor = Math.cos(Math.min(1, Math.abs(t)) * Math.PI * 0.5) ** 2;
            } else {
              // 袜口正上方微弱肌肉挤出
              const u = (dy - bandHalf * 0.35) / (bandHalf * 0.90);
              factor = -0.08 * Math.sin(Math.min(1, u) * Math.PI);
            }
            offset += -maxCuffDepth * factor;
          }
        }
      }

      // 2. 松手拍打大腿软肉欠阻尼回弹
      if (activeWaves.length > 0) {
        const px = bodyPos[vo];
        const py = bodyPos[vo + 1];
        const pz = bodyPos[vo + 2];
        for (let b = 0; b < activeWaves.length; b++) {
          const w = activeWaves[b];
          if (w.zoneCode !== z) continue;
          const dSq = (px - w.cx) ** 2 + (py - w.cy) ** 2 + (pz - w.cz) ** 2;
          if (dSq >= w.rSq) continue;
          const q = 1 - Math.sqrt(dSq) * w.invR;
          offset += w.disp * (q * q * (3 - 2 * q));
        }
      }

      offset *= jointSoftness[i];
      if (Math.abs(offset) <= 1e-6) continue;
      const nx = nrmArr ? nrmArr[vo] : 0;
      const ny = nrmArr ? nrmArr[vo + 1] : 0;
      const nz = nrmArr ? nrmArr[vo + 2] : 0;
      const bo = i * 3;
      posArr[vo] = baseCoords[bo] + nx * offset;
      posArr[vo + 1] = baseCoords[bo + 1] + ny * offset;
      posArr[vo + 2] = baseCoords[bo + 2] + nz * offset;
      dirtyList.push(i);
    }

    if (dirtyList.length > 0) {
      posAttr.needsUpdate = true;
    }
  }

  /**
   * 按当前左右腿袜口高度施加微凹压痕
   */
  function apply(cuffStates, strength = 0) {
    cachedCuffStates = Array.isArray(cuffStates) ? cuffStates : [];
    cachedStrength = Math.max(0, Math.min(1, Number(strength) || 0));
    rebuildDeformation(false);
  }

  /**
   * 丝袜松手拍回大腿时触发软肉欠阻尼回弹脉冲（最大形变 <= 0.8% H，自然衰减归零）
   */
  function triggerBounce({ legSide = 'left', center, radius, amplitude } = {}) {
    if (!Array.isArray(center) || !Number.isFinite(center[0] + center[1] + center[2])) return;
    const zoneCode = legSide === 'right' ? BODY_ZONE_CODE['leg-r'] : BODY_ZONE_CODE['leg-l'];
    const r = Math.max(collider.modelHeight * 0.04, radius ?? (collider.modelHeight * 0.085));
    const amp = Math.max(0, Math.min(collider.modelHeight * 0.0055, amplitude ?? (collider.modelHeight * 0.0042)));
    if (amp <= 1e-5) return;
    if (bounces.length >= 6) bounces.shift();
    bounces.push({
      zoneCode,
      cx: center[0],
      cy: center[1],
      cz: center[2],
      radius: r,
      amplitude: amp,
      age: 0,
      duration: 0.58,
      omega: 26,
      zeta: 0.30,
    });
  }

  /**
   * 逐帧推进腿部软肉回弹脉冲，脉冲全部结束后自动回归稳态
   */
  function step(dt = 1 / 60) {
    if (bounces.length === 0) return;
    const clampedDt = Math.min(Math.max(dt, 1 / 240), 0.04);
    for (let i = bounces.length - 1; i >= 0; i--) {
      bounces[i].age += clampedDt;
      if (bounces[i].age >= bounces[i].duration) {
        bounces.splice(i, 1);
      }
    }
    rebuildDeformation(true);
  }

  return {
    apply,
    triggerBounce,
    step,
    restore,
    getModifiedCount: () => dirtyList.length,
    getBounceCount: () => bounces.length,
    getJointSoftnessInfo: () => {
      let minSoft = 1;
      let maxSoft = 0;
      let attenuatedCount = 0;
      for (let i = 0; i < jointSoftness.length; i++) {
        if (jointSoftness[i] < minSoft) minSoft = jointSoftness[i];
        if (jointSoftness[i] > maxSoft) maxSoft = jointSoftness[i];
        if (jointSoftness[i] < 0.6) attenuatedCount++;
      }
      return { jointBoneDetected, minSoft, maxSoft, attenuatedCount, total: jointSoftness.length };
    },
  };
}

function smooth01(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / Math.max(b - a, 1e-6)));
  return t * t * (3 - 2 * t);
}

/**
 * 原 siwa 风格多条纵向脱针阶梯（drawLadders）：
 * 在破口上下两端绘制 12~22 条微弯抽丝轨、逐格横梁与跨轨残存纬丝。
 */
function drawSiwaLadders(ctx, rx, ry, rand, verticalPull) {
  const count = Math.max(10, Math.min(22, Math.round(rx * 0.36)));
  const span = rx * (0.76 + 0.12 * rand(40));
  const lean = (rand(61) - 0.5) * 0.19;
  const tensionSide = (rand(43) - 0.5) * 0.86;
  const lowerLong = verticalPull < 0.23;

  for (const sign of [-1, 1]) {
    const longSide = (sign > 0) === lowerLong;
    const offset = sign > 0 ? tensionSide : -tensionSide;
    const course = Math.max(2.6, Math.min(5.6, ry * 0.12));
    const track = (x, y) => {
      const t = Math.min(1, Math.abs(y) / Math.max(ry * 6, 1));
      return x + sign * y * lean * t * 0.45 + Math.sin(y * 0.04 + x * 0.02) * 1.4;
    };

    for (let lane = 0; lane < count; lane++) {
      const u0 = -1 + (2 * (lane + 0.15 + 0.7 * rand(10 + lane))) / count;
      const center = span * (u0 * 0.88 + offset * 0.35);
      const halfW = Math.max(1.1, (span / count) * (0.45 + 0.42 * rand(80 + lane)));
      const left = center - halfW;
      const right = center + halfW;
      const root = ry * Math.sqrt(Math.max(0.08, 1 - Math.min(0.95, (center / Math.max(rx, 1)) ** 2)));
      const baseLen = ry * (longSide ? (1.9 + 2.8 * rand(120 + lane)) : (0.9 + 1.5 * rand(140 + lane)));
      const length = Math.max(course * 2, baseLen * (1 - Math.abs(u0) * 0.45));
      const skew = (rand(92 + lane) - 0.5) * 2.6;

      for (let j = 0, d = 0; d < length; j++) {
        const t = d / Math.max(length, 1);
        const step = course * (0.75 + 0.65 * rand(150 + j + lane * 35));
        const y0 = sign * (root + d);
        const y1 = sign * (root + Math.min(length, d + step));
        const bar = (j % 5 === 1 ? 0.92 : 0.18) + 0.32 * rand(309 + j + lane);
        const inset = (right - left) * (0.085 + 0.11 * rand(lane + 200) + 0.26 * smooth01(0.54, 1, t));
        const x0 = left + inset;
        const x1 = right - inset;
        const tone = Math.round(28 + 74 * rand(241 + lane) + (140 + 12 * Math.sin(lane * 1.43)) * smooth01(0.39, 1, t));
        // R=残存纱线变薄，G=255 非结构破口，B=255
        ctx.fillStyle = `rgb(${tone},255,255)`;
        ctx.beginPath();
        ctx.moveTo(track(x0, y0), y0);
        ctx.lineTo(track(x1, y0), y0 + skew);
        ctx.lineTo(track(x1, y1), y1 + skew);
        ctx.lineTo(track(x0, y1), y1);
        ctx.closePath();
        ctx.fill();

        // 抽丝轨边缘聚拢经丝（B 通道降低标记聚拢加厚）
        ctx.strokeStyle = `rgb(238,255,${Math.round(78 + 172 * t)})`;
        ctx.lineWidth = 0.68;
        ctx.beginPath();
        ctx.moveTo(track(left, y0), y0);
        ctx.lineTo(track(left, y1), y1);
        ctx.stroke();
        d += step + bar;
      }
    }

    // 跨越多条脱针轨的未断横向细丝（微弧下垂）
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const crossCount = longSide ? 10 : 5;
    for (let k = 0; k < crossCount; k++) {
      const dist = sign * ry * (1.04 + k * 0.15 + 0.09 * rand(604 + k));
      const mid = span * (offset + 0.42 * (rand(630 + k) - 0.5));
      const half = span * (0.12 + 0.21 * rand(652 + k));
      const xL = track(mid - half, dist);
      const xR = track(mid + half, dist);
      ctx.strokeStyle = 'rgba(188,255,86,0.68)';
      ctx.lineWidth = 0.72 + 0.6 * rand(672 + k);
      ctx.beginPath();
      ctx.moveTo(xL, dist);
      ctx.quadraticCurveTo((xL + xR) * 0.5, dist + 2.2, xR, dist - 0.8);
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * 创建原 siwa 同款高精丝袜破损掩膜（512x768 CanvasTexture，无 DOM 单测环境自动回退 DataTexture）
 * 三通道语义（255=完好，darken 叠印）：
 *   R = 残存纱线覆盖率 (0..255)，G = 结构破口 (0=破洞, 255=非破洞)，B = 边缘聚拢断丝加厚 (0=最厚, 255=无聚拢)
 * @param {object} THREE
 * @param {object} [options]
 */
export function createHosieryDamageMap(THREE, options = {}) {
  const width = Math.max(128, Math.min(1024, options.width ?? 512));
  const height = Math.max(128, Math.min(1536, options.height ?? 768));
  const hasDom = typeof document !== 'undefined';

  let canvas = null;
  let ctx = null;
  let fallbackData = null;
  let texture = null;

  if (hasDom) {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    texture = new THREE.CanvasTexture(canvas);
  } else {
    fallbackData = new Uint8Array(width * height * 4).fill(255);
    texture = new THREE.DataTexture(fallbackData, width, height, THREE.RGBAFormat);
  }

  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  if ('colorSpace' in texture && THREE.NoColorSpace) {
    texture.colorSpace = THREE.NoColorSpace;
  }
  texture.needsUpdate = true;

  const holes = [];
  const undoStack = []; // 最多保留 10 步撕裂前快照，支持单步撤销
  const maxUndoSteps = 10;
  let tearCount = 0;

  function pushUndoSnapshot() {
    if (ctx) {
      undoStack.push({
        holes: holes.map((h) => ({ ...h })),
        tearCount,
        imageData: ctx.getImageData(0, 0, width, height),
      });
    } else if (fallbackData) {
      undoStack.push({
        holes: holes.map((h) => ({ ...h })),
        tearCount,
        bytes: new Uint8Array(fallbackData),
      });
    }
    if (undoStack.length > maxUndoSteps) undoStack.shift();
  }

  /**
   * 采样指定 UV 周围破洞边界应力（0..1，对齐原 siwa edgeStressAt）
   * 位于已有破洞边缘时返回较高应力，使二次拉扯更容易顺着原裂口撕大。
   */
  function sampleEdgeStress(u, v) {
    if (holes.length === 0) return 0;
    const cu = ((Number(u) || 0) % 1 + 1) % 1;
    const cv = Math.max(0, Math.min(1, Number(v) || 0.5));
    const cx = Math.floor(cu * width);
    const cy = Math.max(0, Math.min(height - 1, Math.floor((ctx ? (1 - cv) : cv) * height)));
    const rad = Math.max(8, Math.round(width * 0.032));
    const x0 = Math.max(0, cx - rad);
    const y0 = Math.max(0, cy - rad);
    const w = Math.min(width - x0, rad * 2 + 1);
    const h = Math.min(height - y0, rad * 2 + 1);
    if (w <= 0 || h <= 0) return 0;

    let openPx = 0;
    let intactPx = 0;
    if (ctx) {
      const data = ctx.getImageData(x0, y0, w, h).data;
      for (let i = 0; i < data.length; i += 4) {
        const g = data[i + 1];
        if (g < 95) openPx++;
        else if (g > 180) intactPx++;
      }
    } else if (fallbackData) {
      for (let y = y0; y < y0 + h; y++) {
        const rowOff = y * width;
        for (let x = x0; x < x0 + w; x++) {
          const g = fallbackData[(rowOff + x) * 4 + 1];
          if (g < 95) openPx++;
          else if (g > 180) intactPx++;
        }
      }
    }
    const total = w * h;
    if (!openPx || !intactPx) return openPx > 0 ? 0.55 : 0;
    const balance = 4 * (openPx / total) * (intactPx / total);
    return Math.max(0, Math.min(1, balance * 1.15));
  }

  function drawTearOnCanvas(cu, cv, params) {
    const cx = cu * width;
    const cy = (1 - cv) * height;
    const seed = cu * 198 + cv * 353 + holes.length * 42;
    const rand = (n) => {
      const x = Math.sin(n * 78.23 + seed * 41.5) * 43758.5;
      return x - Math.floor(x);
    };
    const rx = Math.max(10, (params.radius ?? 0.036) * width * (0.85 + 0.30 * rand(390)));
    const ry = Math.max(16, rx * (params.aspect ?? 1.55) * (0.86 + 0.28 * rand(493)));
    const verticalPull = Number(params.pullY) || 0;
    const tilt = Math.max(-0.18, Math.min(0.18, (rand(77) - 0.5) * 0.24));

    // 环向无缝包裹：在 cx-width / cx / cx+width 三个周期位置绘制，确保接缝处破洞与抽丝连续
    for (const shiftX of [-width, 0, width]) {
      const px = cx + shiftX;
      if (px + rx * 2.5 < 0 || px - rx * 2.5 > width) continue;

      ctx.save();
      ctx.translate(px, cy);
      ctx.rotate(tilt);
      ctx.globalCompositeOperation = 'darken';

      // 1. 多条纵向脱针阶梯（drawLadders）
      drawSiwaLadders(ctx, rx, ry, rand, verticalPull);

      // 2. 破口周围断丝聚拢加厚环（B 通道降低）
      ctx.strokeStyle = 'rgb(235,255,48)';
      ctx.lineWidth = Math.max(2.2, rx * 0.16);
      ctx.beginPath();
      for (let k = 0; k <= 110; k++) {
        const a = (k / 110) * Math.PI * 2;
        const ruffle = 1
          + 0.072 * Math.sin(3 * a + seed)
          + 0.036 * Math.cos(5 * a - seed * 0.2)
          + 0.022 * Math.cos(9 * a + seed * 0.3)
          + 0.014 * Math.sin(19 * a + seed);
        const x = (Math.cos(a) * ruffle + 0.12 * Math.sin(a) * Math.sin(seed)) * rx;
        const y = Math.sin(a) * ry * ruffle + x * 0.065;
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();

      // 3. 110 边形多频锯齿有机破口（RGB 全 0 镂空）
      ctx.fillStyle = '#000000';
      ctx.fill();

      // 4. 破洞内残存的 2~5 条悬垂断丝细线（bridges）
      ctx.globalCompositeOperation = 'source-over';
      const endSign = rand(42) > 0.5 ? 1 : -1;
      const bridges = 2 + Math.floor(rand(52) * 4);
      for (let k = 0; k < bridges; k++) {
        const frac = (k === bridges - 1 ? -endSign : endSign) * (0.42 + 0.48 * rand(k + 425));
        const bw = rx * Math.sqrt(Math.max(0.05, 1 - frac * frac));
        const by = ry * frac;
        const slant = (rand(k + 73) - 0.5) * 6.0;
        ctx.strokeStyle = 'rgba(176,0,58,0.78)';
        ctx.lineWidth = 0.8 + 0.72 * rand(k + 63);
        ctx.beginPath();
        ctx.moveTo(-1.02 * bw, by);
        ctx.bezierCurveTo(-0.43 * bw, by + slant, 0.26 * bw, by + 1.8 + slant, 1.02 * bw, by + slant * 0.72);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 5. 同经线双破口连通抽丝（Two failures on the same wale）
    for (const prev of holes) {
      let du = Math.abs(prev.u - cu);
      if (du > 0.5) du = 1 - du;
      const dv = Math.abs(prev.v - cv);
      if (du < 0.06 && dv > 0.04 && dv < 0.45) {
        const yTop = Math.min(1 - prev.v, 1 - cv) * height;
        const yBot = Math.max(1 - prev.v, 1 - cv) * height;
        ctx.save();
        ctx.globalCompositeOperation = 'darken';
        ctx.fillStyle = 'rgb(72,255,140)';
        ctx.fillRect(cx - rx * 0.25, yTop, rx * 0.5, yBot - yTop);
        ctx.restore();
      }
    }
  }

  function drawTearOnFallback(cu, cv, params) {
    const rx = Math.max(0.015, Math.min(0.12, params.radius ?? 0.036));
    const ry = rx * (params.aspect ?? 1.55);
    const ladderLen = Math.max(0.08, Math.min(0.45, params.ladderLength ?? 0.24));
    const minY = Math.max(0, Math.floor((cv - ladderLen) * height));
    const maxY = Math.min(height - 1, Math.ceil((cv + ladderLen) * height));
    const uSpan = Math.ceil((rx * 1.8) * width);
    const cxPix = Math.round(cu * width);

    for (let py = minY; py <= maxY; py++) {
      const pv = (py + 0.5) / height;
      const dv = pv - cv;
      const absDv = Math.abs(dv);
      for (let dx = -uSpan; dx <= uSpan; dx++) {
        const px = ((cxPix + dx) % width + width) % width;
        const du = dx / width;
        const o = (py * width + px) * 4;
        const angle = Math.atan2(dv, du);
        const jag = 1 + 0.08 * Math.sin(angle * 3) + 0.04 * Math.cos(angle * 9);
        const normDist = Math.hypot(du / (rx * jag), dv / (ry * jag));
        if (normDist < 1.0) {
          fallbackData[o] = 0;     // R=0 撕空
          fallbackData[o + 1] = 0; // G=0 结构破口
        } else if (normDist < 1.32) {
          fallbackData[o + 2] = Math.min(fallbackData[o + 2], 60); // B 低=边缘聚拢加厚
        }
        const ladderW = rx * 0.45 * Math.max(0.2, 1 - absDv / ladderLen);
        if (Math.abs(du) <= ladderW && absDv <= ladderLen && normDist >= 1.0) {
          const tone = Math.round(80 + 140 * (absDv / ladderLen));
          fallbackData[o] = Math.min(fallbackData[o], tone); // R 降低=抽丝变薄
        }
      }
    }
  }

  function addSnagOrTear(u, v, params = {}) {
    pushUndoSnapshot();
    const cu = ((Number(u) || 0) % 1 + 1) % 1;
    const cv = Math.max(0.02, Math.min(0.98, Number(v) || 0.5));
    const stress = Math.max(0, Math.min(1, Number(params.edgeStress) || 0));
    const boostedParams = {
      ...params,
      radius: (params.radius ?? 0.036) * (1 + 0.34 * stress),
    };
    if (ctx) {
      drawTearOnCanvas(cu, cv, boostedParams);
    } else {
      drawTearOnFallback(cu, cv, boostedParams);
    }
    holes.push({ u: cu, v: cv });
    tearCount++;
    texture.needsUpdate = true;
    return tearCount;
  }

  /**
   * 撤销最近一次撕裂（保留之前其它破洞）
   */
  function undoLastTear() {
    if (undoStack.length === 0) return false;
    const snap = undoStack.pop();
    if (ctx && snap.imageData) {
      ctx.putImageData(snap.imageData, 0, 0);
    } else if (fallbackData && snap.bytes) {
      fallbackData.set(snap.bytes);
    }
    holes.length = 0;
    for (const h of snap.holes) holes.push(h);
    tearCount = snap.tearCount;
    texture.needsUpdate = true;
    return true;
  }

  function repairAll() {
    if (ctx) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    } else if (fallbackData) {
      fallbackData.fill(255);
    }
    holes.length = 0;
    undoStack.length = 0;
    tearCount = 0;
    texture.needsUpdate = true;
  }

  function getDamageStats() {
    let holePixels = 0;
    let snagPixels = 0;
    const pixels = ctx ? ctx.getImageData(0, 0, width, height).data : fallbackData;
    if (pixels) {
      const step = ctx ? 16 : 4;
      for (let i = 0; i < pixels.length; i += step) {
        if (pixels[i + 1] < 95) holePixels++;
        else if (pixels[i] < 210) snagPixels++;
      }
    }
    return { tearCount, holePixels, snagPixels };
  }

  function dispose() {
    texture.dispose?.();
  }

  return {
    texture,
    width,
    height,
    addSnagOrTear,
    sampleEdgeStress,
    undoLastTear,
    canUndo: () => undoStack.length > 0,
    repairAll,
    getDamageStats,
    dispose,
  };
}

/**
 * 智能拖动意图分类（参考原 siwa auto 交互：袜口附近纵拖 → 卷边穿脱，其余 → 弹性拉扯）
 * @param {{ startUvY: number, cuffV: number, dx: number, dy: number, deadzonePx?: number }} params
 * @returns {'pending'|'roll'|'grab'}
 */
export function classifySmartDragIntent({ startUvY, cuffV, dx, dy, deadzonePx = 8 }) {
  const absX = Math.abs(Number(dx) || 0);
  const absY = Math.abs(Number(dy) || 0);
  if (Math.hypot(absX, absY) < deadzonePx) {
    return 'pending';
  }
  const nearCuff = Math.abs((Number(startUvY) || 0) - (Number(cuffV) || 1)) <= 0.16;
  if (nearCuff && absY > absX * 1.1) {
    return 'roll';
  }
  return 'grab';
}

/**
 * 判断拉扯位移是否超过丝袜韧性断裂阈值（支持破洞边缘应力 edgeStress 降低二次撕裂门槛）
 * @param {{ pullDistance: number, modelHeight: number, toughness?: number, edgeStress?: number }} params
 */
export function shouldTearUnderPull({ pullDistance, modelHeight, toughness = 1.0, edgeStress = 0 }) {
  const h = Math.max(0.5, Number(modelHeight) || 16.5);
  const t = Math.max(0.5, Math.min(2.0, Number(toughness) || 1.0));
  const stress = Math.max(0, Math.min(1, Number(edgeStress) || 0));
  // 已有破洞边缘最多降低 45% 断裂阈值，顺着原裂口更易二次撕大
  const threshold = h * 0.075 * t * (1 - 0.45 * stress);
  return (Number(pullDistance) || 0) >= threshold;
}

/**
 * 将屏幕点 (px, py) 投影到屏幕空间腿部中轴折线 screenPts = [[x0,y0], ..., [xN,yN]] 上，
 * 返回最近点在折线上的连续归一化比例 v ∈ [0, 1]（0 = 脚踝底端，1 = 袜口顶端）。
 * @param {Array<[number, number]>} screenPts
 * @param {number} px
 * @param {number} py
 * @returns {number|null}
 */
export function projectScreenPointToPolylineRatio(screenPts, px, py) {
  if (!Array.isArray(screenPts) || screenPts.length < 2) return null;
  const segCount = screenPts.length - 1;
  let bestDistSq = Infinity;
  let bestRatio = null;

  for (let i = 0; i < segCount; i++) {
    const ax = screenPts[i][0];
    const ay = screenPts[i][1];
    const bx = screenPts[i + 1][0];
    const by = screenPts[i + 1][1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-6) {
      t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    }
    const cx = ax + dx * t;
    const cy = ay + dy * t;
    const dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestRatio = (i + t) / segCount;
    }
  }
  return bestRatio;
}


// 原模型袜子与脚饰材质识别规则（用于穿 MD 丝袜时避免透出原白袜/花纹袜或脚饰穿模鼓包）
const ORIGINAL_SOCK_PATTERN = /袜|sock|stocking|tights|hose|靴下|ストッキング|ソックス/iu;
const ORIGINAL_ANKLET_PATTERN = /脚饰|足饰|下环|anklet|garter|leg.?ring|sock.?ring/iu;
const SKIN_MATERIAL_PATTERN = /躯|skin|body|肌|体|素体/iu;

/**
 * 创建原袜子肤色化与脚饰隐藏控制器：
 * - 原袜子（如 Miya 的 `袜`）常充当小腿网格，直接隐藏会露空洞，因此采用「安全肤色底模」替换；
 * - 脚饰/下环（如 `脚饰/脚饰反/下环`）直接隐藏，避免与新丝袜穿插鼓包；
 * - 脱下丝袜或销毁时 100% 无损还原原始材质状态。
 * @param {object} mesh Three.js SkinnedMesh
 */
export function createOriginalSockController(mesh) {
  const materials = Array.isArray(mesh?.material) ? mesh.material : (mesh?.material ? [mesh.material] : []);
  const sockMats = [];
  const ankletMats = [];
  let skinRgb = [0.89, 0.72, 0.63];

  for (const mat of materials) {
    const name = String(mat?.name || '');
    if (SKIN_MATERIAL_PATTERN.test(name) && mat?.color) {
      const r = Number(mat.color.r);
      const g = Number(mat.color.g);
      const b = Number(mat.color.b);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && (r + g + b) > 0.6) {
        // MMD 皮肤材质常为纯白乘贴图，收敛到自然肤色区间避免过白
        skinRgb = [Math.min(0.92, r * 0.90), Math.min(0.75, g * 0.73), Math.min(0.66, b * 0.64)];
      }
    }
    if (ORIGINAL_ANKLET_PATTERN.test(name)) {
      ankletMats.push(mat);
    } else if (ORIGINAL_SOCK_PATTERN.test(name)) {
      sockMats.push(mat);
    }
  }

  const snapshots = new Map();
  let applied = false;

  function capture(mat) {
    if (snapshots.has(mat)) return;
    snapshots.set(mat, {
      visible: mat.visible,
      map: mat.map,
      color: mat.color ? [mat.color.r, mat.color.g, mat.color.b] : null,
      uniformMap: mat.uniforms?.map ? mat.uniforms.map.value : undefined,
      uniformDiffuse: mat.uniforms?.diffuse?.value
        ? [mat.uniforms.diffuse.value.r, mat.uniforms.diffuse.value.g, mat.uniforms.diffuse.value.b]
        : null,
    });
  }

  function apply(enabled = true) {
    if (!enabled) {
      restore();
      return;
    }
    for (const mat of ankletMats) {
      capture(mat);
      mat.visible = false;
    }
    for (const mat of sockMats) {
      capture(mat);
      // 保留网格可见不露空洞，仅移除原袜子花纹贴图并置为安全腿部肤色
      mat.map = null;
      if (mat.uniforms?.map) mat.uniforms.map.value = null;
      if (mat.color?.setRGB) mat.color.setRGB(skinRgb[0], skinRgb[1], skinRgb[2]);
      if (mat.uniforms?.diffuse?.value?.setRGB) {
        mat.uniforms.diffuse.value.setRGB(skinRgb[0], skinRgb[1], skinRgb[2]);
      }
      mat.needsUpdate = true;
    }
    applied = true;
  }

  function restore() {
    if (!applied && snapshots.size === 0) return;
    for (const [mat, snap] of snapshots.entries()) {
      mat.visible = snap.visible;
      mat.map = snap.map;
      if (mat.uniforms?.map && snap.uniformMap !== undefined) {
        mat.uniforms.map.value = snap.uniformMap;
      }
      if (snap.color && mat.color?.setRGB) {
        mat.color.setRGB(snap.color[0], snap.color[1], snap.color[2]);
      }
      if (snap.uniformDiffuse && mat.uniforms?.diffuse?.value?.setRGB) {
        mat.uniforms.diffuse.value.setRGB(snap.uniformDiffuse[0], snap.uniformDiffuse[1], snap.uniformDiffuse[2]);
      }
      mat.needsUpdate = true;
    }
    snapshots.clear();
    applied = false;
  }

  return {
    sockCount: sockMats.length,
    ankletCount: ankletMats.length,
    apply,
    restore,
  };
}
