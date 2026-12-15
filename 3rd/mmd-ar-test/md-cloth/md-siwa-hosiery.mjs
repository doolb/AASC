// MMD-AR 贴身丝袜特化引擎（复用原 siwa 的 Rest Surface 绑定 + FabricDynamics 局部补丁 XPBD 算法）
// 职责：基于 BodyCollider（space:'local'）运行时为任意 PMX（Miya / 雪初音等）投射生成无缝环形高密丝袜，
// 未拉扯时直接 O(N) 跟随骨骼体表（零抖动、零穿模），抓取拉扯时仅对局部活跃补丁跑真 XPBD 求解与体表碰撞。

import { BODY_ZONE_CODE, closestPointOnTriangleInto } from './md-body-collider.mjs';
import { STOCKING_HEIGHT_PRESETS } from './md-pattern-editor.mjs';
import { applyProgressiveRollToRest } from './md-hosiery-extras.mjs';
import { getClothWasmRuntime } from './md-cloth-wasm.mjs';

/**
 * 收集属于指定腿部分区（仅限单腿，绝不包含另一条腿）的活跃外表面三角面，
 * 并预计算每个三角面的 Y 轴包围区间，用于毫秒级单腿专属最近点投射。
 */
function collectZoneTriangles(collider, zoneCodes) {
  const pos = collider.currPositions;
  const idx = collider.indices;
  const zones = collider.triZones;
  const codeSet = new Set(Array.isArray(zoneCodes) ? zoneCodes : [zoneCodes]);
  const tris = [];
  const minY = [];
  const maxY = [];
  let sumX = 0;

  const sourceTris = collider.activeTriangles;
  const limit = sourceTris ? sourceTris.length : collider.triCount;
  for (let i = 0; i < limit; i++) {
    const t = sourceTris ? sourceTris[i] : i;
    if (!codeSet.has(zones[t])) continue;
    const b = t * 3;
    const i0 = idx[b] * 3, i1 = idx[b + 1] * 3, i2 = idx[b + 2] * 3;
    const y0 = pos[i0 + 1], y1 = pos[i1 + 1], y2 = pos[i2 + 1];
    tris.push(t);
    minY.push(Math.min(y0, y1, y2));
    maxY.push(Math.max(y0, y1, y2));
    sumX += (pos[i0] + pos[i1] + pos[i2]) / 3;
  }
  return {
    tris: new Int32Array(tris),
    minY: new Float32Array(minY),
    maxY: new Float32Array(maxY),
    meanX: tris.length > 0 ? sumX / tris.length : 0,
  };
}

function collectSingleLegTriangles(collider, zoneCode) {
  return collectZoneTriangles(collider, zoneCode);
}

/**
 * 仅在当前单腿三角面集合内查找最近点（100% 物理隔离左右腿，杜绝两腿丝袜相连）
 */
function findClosestOnSingleLeg(px, py, pz, legSet, collider, scratch, bestOut) {
  const pos = collider.currPositions;
  const idx = collider.indices;
  const normals = collider.triNormals;
  const tris = legSet.tris;
  const minY = legSet.minY;
  const maxY = legSet.maxY;
  let bestTri = -1;
  let bestDistSq = Infinity;

  for (let k = 0; k < tris.length; k++) {
    // Y 轴快速剪枝：若垂直距离平方已超过当前最优则直接跳过
    const dy = py < minY[k] ? (minY[k] - py) : (py > maxY[k] ? (py - maxY[k]) : 0);
    if (dy * dy >= bestDistSq) continue;
    const t = tris[k];
    const b = t * 3;
    const dSq = closestPointOnTriangleInto(px, py, pz, pos, idx[b], idx[b + 1], idx[b + 2], scratch);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestTri = t;
      bestOut.set(scratch);
    }
  }

  if (bestTri < 0) return null;
  const nb = bestTri * 3;
  return {
    triIndex: bestTri,
    closestPoint: [bestOut[0], bestOut[1], bestOut[2]],
    barycentric: [bestOut[3], bestOut[4], bestOut[5]],
    normal: [normals[nb], normals[nb + 1], normals[nb + 2]],
    zoneCode: collider.triZones[bestTri],
  };
}

/**
 * 测量指定腿部分区沿高度的中心与半径切片
 */
function measureLegAxisSlices(collider, zoneCode, rows, bottomRatio, cuffRatio, footCutoff = null) {
  const pos = collider.currPositions;
  const idx = collider.indices;
  const zones = collider.triZones;
  const seen = new Uint8Array(collider.vertexCount);
  const verts = [];

  let minY = Infinity;
  let maxY = -Infinity;
  const sourceTris = collider.activeTriangles;
  const limit = sourceTris ? sourceTris.length : collider.triCount;
  for (let i = 0; i < limit; i++) {
    const t = sourceTris ? sourceTris[i] : i;
    if (zones[t] !== zoneCode) continue;
    const b = t * 3;
    for (let c = 0; c < 3; c++) {
      const v = idx[b + c];
      if (seen[v]) continue;
      seen[v] = 1;
      const y = pos[v * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      verts.push(v);
    }
  }
  if (verts.length < 12 || !Number.isFinite(minY) || maxY - minY < 1e-4) return null;

  const legHeight = maxY - minY;
  let yStart = minY + legHeight * bottomRatio;
  const yEnd = minY + legHeight * cuffRatio;
  // 鞋口自动收口：有独立鞋体（shoeTopY）时收口在鞋口上方不包鞋；无独立鞋体（裸脚/浅口鞋或外衣鞋已排除）时下探贴近脚底并支持微调
  if (footCutoff) {
    const offsetY = (Number(footCutoff.offsetRatio) || 0) * legHeight;
    const safeCap = yEnd - legHeight * 0.1;
    if (Number.isFinite(footCutoff.shoeTopY)) {
      yStart = Math.max(minY, Math.min(safeCap, Math.max(yStart, footCutoff.shoeTopY + offsetY)));
    } else {
      yStart = Math.max(minY, Math.min(safeCap, minY + legHeight * 0.005 + offsetY));
    }
  }
  const bandHalf = Math.max(((yEnd - yStart) / Math.max(rows, 1)) * 1.1, legHeight * 0.035);
  const slices = [];

  for (let r = 0; r <= rows; r++) {
    const y = yStart + ((yEnd - yStart) * r) / rows;
    let sumX = 0, sumZ = 0, count = 0;
    for (let i = 0; i < verts.length; i++) {
      const v3 = verts[i] * 3;
      if (Math.abs(pos[v3 + 1] - y) <= bandHalf) {
        sumX += pos[v3];
        sumZ += pos[v3 + 2];
        count++;
      }
    }
    if (count > 0) {
      const cx = sumX / count;
      const cz = sumZ / count;
      let maxR = 0;
      for (let i = 0; i < verts.length; i++) {
        const v3 = verts[i] * 3;
        if (Math.abs(pos[v3 + 1] - y) <= bandHalf) {
          const d = Math.hypot(pos[v3] - cx, pos[v3 + 2] - cz);
          if (d > maxR) maxR = d;
        }
      }
      slices.push({ y, cx, cz, radius: Math.max(legHeight * 0.04, maxR), valid: true });
    } else {
      slices.push({ y, cx: 0, cz: 0, radius: 0, valid: false });
    }
  }

  const validIdx = slices.map((s, i) => (s.valid ? i : -1)).filter((i) => i >= 0);
  if (validIdx.length === 0) return null;
  for (let i = 0; i < slices.length; i++) {
    if (slices[i].valid) continue;
    let prev = validIdx[0];
    let next = validIdx[validIdx.length - 1];
    for (const vi of validIdx) {
      if (vi < i) prev = vi;
      if (vi > i) { next = vi; break; }
    }
    const span = next - prev;
    const t = span > 0 ? (i - prev) / span : 0;
    slices[i].cx = slices[prev].cx + (slices[next].cx - slices[prev].cx) * t;
    slices[i].cz = slices[prev].cz + (slices[next].cz - slices[prev].cz) * t;
    slices[i].radius = slices[prev].radius + (slices[next].radius - slices[prev].radius) * t;
  }
  return slices;
}

/**
 * 创建原 siwa 特化丝袜网格与局部补丁 XPBD 求解器
 * @param {object} collider createBodyCollider 实例（建议使用 space:'local'）
 * @param {object} [options]
 * @param {string} [options.preset='overknee'] 高度预设（'calf' | 'overknee' | 'thigh'）
 * @param {number} [options.radialSegs=36] 单腿环向分段数（原 siwa 高密风格建议 36~56）
 * @param {number} [options.heightSegs=36] 单腿纵向分段数（建议 36~56）
 * @param {number} [options.shrinkRatio=0.88] 弹性张力系数（越小越紧、回弹越快）
 * @param {number} [options.layerOrder=2] 衣层顺序
 * @returns {object} SiwaHosierySolver
 */
export function createSiwaHosierySolver(collider, options = {}) {
  const presetInfo = STOCKING_HEIGHT_PRESETS[options.preset || 'overknee'] || STOCKING_HEIGHT_PRESETS.overknee;
  const bottomRatio = options.bottomRatio ?? presetInfo.bottomRatio;
  const cuffRatio = options.cuffRatio ?? presetInfo.cuffRatio;
  const radialSegs = Math.max(12, Math.round(options.radialSegs ?? 36));
  const heightSegs = Math.max(12, Math.round(options.heightSegs ?? 36));
  const shrinkRatio = options.shrinkRatio ?? 0.88;
  const layerOrder = options.layerOrder ?? 2;
  const avoidShoe = options.avoidShoe !== false;
  const shoeOffsetRatio = Number.isFinite(options.shoeOffsetRatio) ? options.shoeOffsetRatio : 0;
  const footInfo = avoidShoe ? (collider.footInfo || null) : null;
  // 紧贴皮肤的法向间隙（约 0.0009 H，配合材质 polygonOffset 兼顾贴肤无悬空与零穿模闪烁）
  const layerGap = Math.max(1e-4, collider.modelHeight * (options.layerGapRatio ?? 0.00045));
  const targetGap = layerGap * Math.max(1, layerOrder);

  // 1. 为左右腿分别投射构建无缝环形网格与体表绑定
  const legDefs = [
    { id: 'left', zone: 'leg-l', code: BODY_ZONE_CODE['leg-l'] },
    { id: 'right', zone: 'leg-r', code: BODY_ZONE_CODE['leg-r'] },
  ];
  const legs = [];
  const posList = [];
  const uvList = [];
  const indexList = [];
  const bindTriList = [];
  const bindBaryList = [];
  const pinnedList = [];
  const legIdList = [];

  let vertexCursor = 0;
  const scratch = new Float32Array(7);
  const bestOut = new Float32Array(7);

  // 预收集左右腿专属三角面集，并计算两腿中线 midX，防止内侧探测点越过中线
  const legSets = legDefs.map((d) => ({ def: d, set: collectSingleLegTriangles(collider, d.code) }));
  const hasBothLegs = legSets[0].set.tris.length > 0 && legSets[1].set.tris.length > 0;
  const midX = hasBothLegs ? (legSets[0].set.meanX + legSets[1].set.meanX) * 0.5 : 0;

  for (const { def: legDef, set: legSet } of legSets) {
    if (legSet.tris.length === 0) continue;
    const sideFoot = footInfo?.[legDef.id] || null;
    const footCutoff = sideFoot ? { ...sideFoot, offsetRatio: shoeOffsetRatio } : null;
    const slices = measureLegAxisSlices(collider, legDef.code, heightSegs, bottomRatio, cuffRatio, footCutoff);
    if (!slices) continue;

    const startVertex = vertexCursor;
    const cols = radialSegs; // 环向无缝闭环：c = cols 复用 c = 0
    const rows = heightSegs;
    const rawPts = new Float32Array((rows + 1) * cols * 3);
    const isPositiveSide = legSet.meanX >= midX;

    // 1.1 从本腿外侧沿垂直于腿轴切线的正交平面投射（纬线垂直腿轴、经线顺腿长走向，严格不越过两腿中线）
    for (let r = 0; r <= rows; r++) {
      const s = slices[r];
      const sPrev = slices[Math.max(0, r - 1)];
      const sNext = slices[Math.min(rows, r + 1)];
      let ax = sNext.cx - sPrev.cx;
      let ay = Math.max(sNext.y - sPrev.y, 1e-4);
      let az = sNext.cz - sPrev.cz;
      // 钳位腿轴切线水平倾角，防止前伸脚背导致底圈正交平面竖起扭曲到小腿
      const horiz = Math.hypot(ax, az);
      const maxHoriz = ay * 0.35;
      if (horiz > maxHoriz && horiz > 1e-6) {
        const sTilt = maxHoriz / horiz;
        ax *= sTilt;
        az *= sTilt;
      }
      const aLen = Math.hypot(ax, ay, az);
      if (aLen > 1e-6) {
        ax /= aLen; ay /= aLen; az /= aLen;
      } else {
        ax = 0; ay = 1; az = 0;
      }
      // 构造垂直于腿轴切线 axisDir 的局部正交环向基 (rightAxis, fwdAxis)
      let rx = ay;
      let ry = -ax;
      let rz = 0;
      const rLen = Math.hypot(rx, ry, rz);
      if (rLen > 1e-5) {
        rx /= rLen; ry /= rLen; rz /= rLen;
      } else {
        rx = 1; ry = 0; rz = 0;
      }
      // 构造垂直于腿轴切线 axisDir 的右手系局部正交环向基 (rightAxis, fwdAxis)
      // 当 axis=(0,1,0)、rx=(1,0,0) 时 fx = rx × axis = (0,0,+1)，保证环形三角面绕序与法线严格朝外
      const fx = ry * az - rz * ay;
      const fy = rz * ax - rx * az;
      const fz = rx * ay - ry * ax;

      for (let c = 0; c < cols; c++) {
        const theta = (c / cols) * Math.PI * 2;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);
        const rad = s.radius * 1.12;
        let probeX = s.cx + (rx * sinT + fx * cosT) * rad;
        const probeY = s.y + (ry * sinT + fy * cosT) * rad;
        const probeZ = s.cz + (rz * sinT + fz * cosT) * rad;
        if (hasBothLegs) {
          const margin = targetGap * 0.5;
          probeX = isPositiveSide ? Math.max(midX + margin, probeX) : Math.min(midX - margin, probeX);
        }
        const hit = findClosestOnSingleLeg(probeX, probeY, probeZ, legSet, collider, scratch, bestOut);
        const o = (r * cols + c) * 3;
        rawPts[o] = hit.closestPoint[0] + hit.normal[0] * targetGap;
        rawPts[o + 1] = hit.closestPoint[1] + hit.normal[1] * targetGap;
        rawPts[o + 2] = hit.closestPoint[2] + hit.normal[2] * targetGap;
      }
    }

    // 1.2 环向两轮轻量拉普拉斯平滑并重投影到本腿表面，消除低模折线锯齿
    const smoothPts = new Float32Array(rawPts);
    for (let pass = 0; pass < 2; pass++) {
      const src = pass === 0 ? rawPts : smoothPts;
      const dst = pass === 0 ? smoothPts : rawPts;
      for (let r = 0; r <= rows; r++) {
        for (let c = 0; c < cols; c++) {
          const prevC = (c - 1 + cols) % cols;
          const nextC = (c + 1) % cols;
          const o = (r * cols + c) * 3;
          const op = (r * cols + prevC) * 3;
          const on = (r * cols + nextC) * 3;
          dst[o] = src[o] * 0.5 + (src[op] + src[on]) * 0.25;
          dst[o + 1] = src[o + 1] * 0.5 + (src[op + 1] + src[on + 1]) * 0.25;
          dst[o + 2] = src[o + 2] * 0.5 + (src[op + 2] + src[on + 2]) * 0.25;
        }
      }
    }

    // 1.3 最终重投影仅在本腿三角面内记录精确绑定 { triIndex, barycentric }
    const legIndex = legs.length;
    for (let r = 0; r <= rows; r++) {
      const vCoord = r / rows;
      for (let c = 0; c < cols; c++) {
        const uCoord = c / cols;
        const o = (r * cols + c) * 3;
        const hit = findClosestOnSingleLeg(rawPts[o], rawPts[o + 1], rawPts[o + 2], legSet, collider, scratch, bestOut);
        posList.push(
          hit.closestPoint[0] + hit.normal[0] * targetGap,
          hit.closestPoint[1] + hit.normal[1] * targetGap,
          hit.closestPoint[2] + hit.normal[2] * targetGap
        );
        uvList.push(uCoord, vCoord);
        bindTriList.push(hit.triIndex);
        bindBaryList.push(hit.barycentric[0], hit.barycentric[1], hit.barycentric[2]);
        // 脚底边缘锚定
        pinnedList.push(r === 0 ? 1 : 0);
        legIdList.push(legIndex);
        vertexCursor++;
      }
    }

    // 1.35 脚底封口中心顶点（投射到本腿脚底表面，随骨骼同步变形，彻底闭合袜底开口）
    let capSumX = 0, capSumZ = 0, capMinY = Infinity;
    for (let c = 0; c < cols; c++) {
      const pIdx = (startVertex + c) * 3;
      capSumX += posList[pIdx];
      capMinY = Math.min(capMinY, posList[pIdx + 1]);
      capSumZ += posList[pIdx + 2];
    }
    const capDrop = (Number.isFinite(footCutoff?.shoeTopY) || (Number(footCutoff?.offsetRatio) || 0) > 0)
      ? 0
      : Math.max(0.05, (slices[rows].y - slices[0].y) * 0.08);
    const capHit = findClosestOnSingleLeg(
      capSumX / cols,
      capMinY - capDrop,
      capSumZ / cols,
      legSet,
      collider,
      scratch,
      bestOut
    );
    const capVertex = vertexCursor;
    posList.push(
      capHit.closestPoint[0] + capHit.normal[0] * targetGap,
      capHit.closestPoint[1] + capHit.normal[1] * targetGap,
      capHit.closestPoint[2] + capHit.normal[2] * targetGap
    );
    uvList.push(0.5, 0.0);
    bindTriList.push(capHit.triIndex);
    bindBaryList.push(capHit.barycentric[0], capHit.barycentric[1], capHit.barycentric[2]);
    pinnedList.push(1);
    legIdList.push(legIndex);
    vertexCursor++;

    // 1.4 生成无缝环形三角面索引（同时记录左右腿各自独立索引区间，支持左右脚完全独立渲染与运算）
    const legIndices = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cNext = (c + 1) % cols;
        const i00 = startVertex + r * cols + c;
        const i10 = startVertex + r * cols + cNext;
        const i01 = startVertex + (r + 1) * cols + c;
        const i11 = startVertex + (r + 1) * cols + cNext;
        indexList.push(i00, i10, i11, i00, i11, i01);
        legIndices.push(i00, i10, i11, i00, i11, i01);
      }
    }
    // 脚底闭合扇面（朝下外法线）
    for (let c = 0; c < cols; c++) {
      const cNext = (c + 1) % cols;
      const i00 = startVertex + c;
      const i10 = startVertex + cNext;
      indexList.push(capVertex, i10, i00);
      legIndices.push(capVertex, i10, i00);
    }

    legs.push({
      id: legDef.id,
      startVertex,
      cols,
      rows,
      count: (rows + 1) * cols + 1,
      indices: new Uint32Array(legIndices),
    });
  }

  // 1.5 连裤袜模式（pantyhose）：额外在骨盆/下腰部（pelvis + 下段 torso）投射生成无缝腰臀裤身段
  if (presetInfo.includeWaist) {
    const waistSet = collectZoneTriangles(collider, [BODY_ZONE_CODE.pelvis, BODY_ZONE_CODE.torso]);
    if (waistSet.tris.length >= 24) {
      const pelvisSlices = measureLegAxisSlices(
        collider,
        BODY_ZONE_CODE.pelvis,
        Math.max(10, Math.round(heightSegs * 0.45)),
        0.02,
        0.98
      );
      if (pelvisSlices) {
        const startVertex = vertexCursor;
        const cols = radialSegs;
        const rows = pelvisSlices.length - 1;
        const rawPts = new Float32Array((rows + 1) * cols * 3);
        for (let r = 0; r <= rows; r++) {
          const s = pelvisSlices[r];
          for (let c = 0; c < cols; c++) {
            const theta = (c / cols) * Math.PI * 2;
            const probeX = s.cx + Math.sin(theta) * s.radius * 1.15;
            const probeZ = s.cz + Math.cos(theta) * s.radius * 1.15;
            const hit = findClosestOnSingleLeg(probeX, s.y, probeZ, waistSet, collider, scratch, bestOut);
            const o = (r * cols + c) * 3;
            rawPts[o] = hit.closestPoint[0] + hit.normal[0] * targetGap;
            rawPts[o + 1] = hit.closestPoint[1] + hit.normal[1] * targetGap;
            rawPts[o + 2] = hit.closestPoint[2] + hit.normal[2] * targetGap;
          }
        }
        const smoothPts = new Float32Array(rawPts);
        for (let pass = 0; pass < 2; pass++) {
          const src = pass === 0 ? rawPts : smoothPts;
          const dst = pass === 0 ? smoothPts : rawPts;
          for (let r = 0; r <= rows; r++) {
            for (let c = 0; c < cols; c++) {
              const prevC = (c - 1 + cols) % cols;
              const nextC = (c + 1) % cols;
              const o = (r * cols + c) * 3;
              const op = (r * cols + prevC) * 3;
              const on = (r * cols + nextC) * 3;
              dst[o] = src[o] * 0.5 + (src[op] + src[on]) * 0.25;
              dst[o + 1] = src[o + 1] * 0.5 + (src[op + 1] + src[on + 1]) * 0.25;
              dst[o + 2] = src[o + 2] * 0.5 + (src[op + 2] + src[on + 2]) * 0.25;
            }
          }
        }
        const waistIndex = legs.length;
        for (let r = 0; r <= rows; r++) {
          const vCoord = r / rows;
          for (let c = 0; c < cols; c++) {
            const o = (r * cols + c) * 3;
            const hit = findClosestOnSingleLeg(rawPts[o], rawPts[o + 1], rawPts[o + 2], waistSet, collider, scratch, bestOut);
            posList.push(
              hit.closestPoint[0] + hit.normal[0] * targetGap,
              hit.closestPoint[1] + hit.normal[1] * targetGap,
              hit.closestPoint[2] + hit.normal[2] * targetGap
            );
            uvList.push(c / cols, vCoord);
            bindTriList.push(hit.triIndex);
            bindBaryList.push(hit.barycentric[0], hit.barycentric[1], hit.barycentric[2]);
            pinnedList.push(r === rows ? 1 : 0); // 腰口上缘锚定
            legIdList.push(waistIndex);
            vertexCursor++;
          }
        }
        const waistIndices = [];
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const cNext = (c + 1) % cols;
            const i00 = startVertex + r * cols + c;
            const i10 = startVertex + r * cols + cNext;
            const i01 = startVertex + (r + 1) * cols + c;
            const i11 = startVertex + (r + 1) * cols + cNext;
            indexList.push(i00, i10, i11, i00, i11, i01);
            waistIndices.push(i00, i10, i11, i00, i11, i01);
          }
        }
        legs.push({
          id: 'waist',
          startVertex,
          cols,
          rows,
          count: (rows + 1) * cols,
          indices: new Uint32Array(waistIndices),
        });
      }
    }
  }

  if (legs.length === 0) {
    throw new Error('未识别到左右腿分区，无法生成 siwa 特化丝袜');
  }

  const vertexCount = vertexCursor;
  const restPositions = new Float32Array(posList);
  const restNormals = new Float32Array(vertexCount * 3);
  const positions = new Float32Array(restPositions);
  const prevPositions = new Float32Array(restPositions);
  const uvs = new Float32Array(uvList);
  const indices = new Uint32Array(indexList);
  const bindTris = new Int32Array(bindTriList);
  const bindBary = new Float32Array(bindBaryList);
  const pinnedMask = new Uint8Array(pinnedList);
  const legIds = new Uint8Array(legIdList);
  const activeMask = new Uint8Array(vertexCount);
  const invMass = new Float32Array(vertexCount);

  // 2. 预构建经向、纬向、对角剪切与跨针弯曲边表（复用 siwa FabricDynamics 拓扑结构）
  const edgeA = [];
  const edgeB = [];
  const edgeRestLen = [];
  const edgeCompliance = [];
  const edgeKind = []; // 0=纬向, 1=经向, 2=对角剪切, 3=跨针弯曲

  const pushEdge = (a, b, compliance, kind) => {
    const oa = a * 3, ob = b * 3;
    const len = Math.hypot(restPositions[ob] - restPositions[oa], restPositions[ob + 1] - restPositions[oa + 1], restPositions[ob + 2] - restPositions[oa + 2]);
    if (len > 1e-6) {
      edgeA.push(a);
      edgeB.push(b);
      edgeRestLen.push(len);
      edgeCompliance.push(compliance);
      edgeKind.push(kind);
    }
  };

  for (const leg of legs) {
    const { startVertex, cols, rows } = leg;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i00 = startVertex + r * cols + c;
        const i10 = startVertex + r * cols + ((c + 1) % cols);
        const i20 = startVertex + r * cols + ((c + 2) % cols);
        // 纬向 & 纬向跨针弯曲
        pushEdge(i00, i10, 0.00018, 0);
        pushEdge(i00, i20, 0.0025, 3);
        if (r < rows) {
          const i01 = startVertex + (r + 1) * cols + c;
          const i11 = startVertex + (r + 1) * cols + ((c + 1) % cols);
          // 经向 & 对角剪切
          pushEdge(i00, i01, 0.00012, 1);
          pushEdge(i00, i11, 0.0007, 2);
          pushEdge(i10, i01, 0.0007, 2);
        }
        if (r + 2 <= rows) {
          // 经向跨针弯曲
          const i02 = startVertex + (r + 2) * cols + c;
          pushEdge(i00, i02, 0.0022, 3);
        }
      }
    }
  }

  const baseCompliance = new Float32Array(edgeCompliance);
  const edges = {
    count: edgeA.length,
    a: new Int32Array(edgeA),
    b: new Int32Array(edgeB),
    restLen: new Float32Array(edgeRestLen),
    compliance: new Float32Array(edgeCompliance),
    kind: new Uint8Array(edgeKind),
    lambda: new Float32Array(edgeA.length),
  };

  const defaultMechanics = () => ({
    materialId: 0,
    patternKind: 'solid',
    warpScale: 1.0,
    weftScale: 1.0,
    shearScale: 1.0,
    bendScale: 1.0,
    maxPullScale: 1.0,
    toughnessScale: 1.0,
    reboundScale: 1.0,
    audioKind: 'nylon',
  });
  const mechanicsByLeg = {
    left: defaultMechanics(),
    right: defaultMechanics(),
    waist: defaultMechanics(),
  };

  /**
   * 按指定腿（left / right / waist / both）动态调制经向/纬向/剪切/弯曲边柔度、最大拉距与回弹速率
   */
  function setMechanicsProfile(profile = {}, side = 'both') {
    const weftS = Math.max(0.15, Math.min(2.5, Number(profile.weftScale) || 1.0));
    const warpS = Math.max(0.15, Math.min(2.5, Number(profile.warpScale) || 1.0));
    const shearS = Math.max(0.15, Math.min(2.8, Number(profile.shearScale) || 1.0));
    const bendS = Math.max(0.15, Math.min(2.5, Number(profile.bendScale) || 1.0));
    const resolved = {
      materialId: Number.isFinite(profile.materialId) ? profile.materialId : 0,
      patternKind: profile.patternKind || 'solid',
      warpScale: warpS,
      weftScale: weftS,
      shearScale: shearS,
      bendScale: bendS,
      maxPullScale: Math.max(0.35, Math.min(1.45, Number(profile.maxPullScale) || 1.0)),
      toughnessScale: Math.max(0.65, Math.min(2.4, Number(profile.toughnessScale) || 1.0)),
      reboundScale: Math.max(0.5, Math.min(1.6, Number(profile.reboundScale) || 1.0)),
      audioKind: profile.audioKind || 'nylon',
    };
    const targetSides = side === 'both' ? ['left', 'right', 'waist'] : [side];
    for (const s of targetSides) {
      if (mechanicsByLeg[s]) {
        mechanicsByLeg[s] = { ...resolved };
      }
    }
    const kindScalesByLegIdx = legs.map((leg) => {
      const m = mechanicsByLeg[leg.id] || mechanicsByLeg.left;
      return [m.weftScale, m.warpScale, m.shearScale, m.bendScale];
    });
    for (let e = 0; e < edges.count; e++) {
      const lIdx = legIds[edges.a[e]];
      const scales = kindScalesByLegIdx[lIdx];
      edges.compliance[e] = baseCompliance[e] * (scales ? (scales[edges.kind[e]] ?? 1.0) : 1.0);
    }
    return side === 'both'
      ? { left: { ...mechanicsByLeg.left }, right: { ...mechanicsByLeg.right }, waist: { ...mechanicsByLeg.waist } }
      : { ...(mechanicsByLeg[side] || mechanicsByLeg.left) };
  }

  const state = {
    stretch: new Float32Array(vertexCount).fill(1.0),
    airGap: new Float32Array(vertexCount),
    pressure: new Float32Array(vertexCount),
    wetness: new Float32Array(vertexCount),
    integrity: new Float32Array(vertexCount).fill(1.0),
    visibleMask: new Uint8Array(vertexCount).fill(1),
  };

  const stretchAccum = new Float32Array(vertexCount);
  const stretchCount = new Uint16Array(vertexCount);

  let isSleeping = true;
  let lastActiveCount = 0;
  let smoothedGrabTarget = null;
  const rollProgress = { left: 0, right: 0, waist: 0 };
  const rollDragU = { left: null, right: null, waist: null };
  let lastCuffStates = [];

  /**
   * 按当前 BodyCollider 变形体表 O(N) 刷新 Rest Surface（严格零抖动）
   * 若启用渐进卷边穿脱，同步将已褪下袜筒在当前袜口处卷成立体螺旋圆环。
   */
  function updateRestSurface() {
    const bodyPos = collider.currPositions;
    const bodyIdx = collider.indices;
    const bodyNormals = collider.triNormals;
    const wasmRt = getClothWasmRuntime();
    const syncedByWasm = Boolean(
      wasmRt &&
      wasmRt.runHosierySyncRest({
        bodyPos,
        bodyIdx,
        bodyNormals,
        bindTris,
        bindBary,
        restPositions,
        restNormals,
        vertexCount,
        triCount: collider.triCount,
        targetGap,
      })
    );
    if (!syncedByWasm) {
      for (let i = 0; i < vertexCount; i++) {
        const t = bindTris[i];
        const o = i * 3;
        if (t < 0 || t >= collider.triCount) continue;
        const tb = t * 3;
        const i0 = bodyIdx[tb] * 3;
        const i1 = bodyIdx[tb + 1] * 3;
        const i2 = bodyIdx[tb + 2] * 3;
        const u = bindBary[o];
        const v = bindBary[o + 1];
        const w = bindBary[o + 2];
        const nx = bodyNormals[tb];
        const ny = bodyNormals[tb + 1];
        const nz = bodyNormals[tb + 2];
        restNormals[o] = nx;
        restNormals[o + 1] = ny;
        restNormals[o + 2] = nz;
        restPositions[o] = bodyPos[i0] * u + bodyPos[i1] * v + bodyPos[i2] * w + nx * targetGap;
        restPositions[o + 1] = bodyPos[i0 + 1] * u + bodyPos[i1 + 1] * v + bodyPos[i2 + 1] * w + ny * targetGap;
        restPositions[o + 2] = bodyPos[i0 + 2] * u + bodyPos[i1 + 2] * v + bodyPos[i2 + 2] * w + nz * targetGap;
      }
    }

    lastCuffStates = legs.map((leg) =>
      applyProgressiveRollToRest(
        leg,
        restPositions,
        restNormals,
        rollProgress[leg.id] ?? 0,
        collider.modelHeight,
        state.pressure,
        { dragU: rollDragU[leg.id] }
      )
    );
  }

  /**
   * 设置渐进卷边穿脱进度（0=完全穿上，0.88=褪至脚踝），支持传入拖动方位角 dragU 生成自然手推斜率
   * @param {number} value 0..0.88
   * @param {'both'|'left'|'right'} [side='both']
   * @param {{ dragU?: number|null }} [opts]
   */
  function setRollProgress(value, side = 'both', opts = {}) {
    const clamped = Math.max(0, Math.min(0.88, Number(value) || 0));
    const hasDragU = opts && Number.isFinite(opts.dragU);
    if (side === 'left' || side === 'both') {
      rollProgress.left = clamped;
      if (hasDragU) rollDragU.left = opts.dragU;
      else if (clamped <= 1e-4) rollDragU.left = null;
    }
    if (side === 'right' || side === 'both') {
      rollProgress.right = clamped;
      if (hasDragU) rollDragU.right = opts.dragU;
      else if (clamped <= 1e-4) rollDragU.right = null;
    }
    updateRestSurface();
    if (isSleeping) {
      positions.set(restPositions);
      prevPositions.set(restPositions);
    }
    return { ...rollProgress };
  }

  updateRestSurface();
  positions.set(restPositions);
  prevPositions.set(restPositions);

  /**
   * 推进一帧特化丝袜仿真：未抓取且休眠时直接 O(N) 跟随 Rest Surface；
   * 抓取或回弹期间仅对局部活跃补丁执行原 siwa FabricDynamics XPBD 求解。
   */
  function step(dt = 1 / 60, controls = {}) {
    // 1. 记录旧 rest 用于将局部偏移无缝叠加到新一帧骨骼姿态上
    const oldRestX = isSleeping ? null : new Float32Array(restPositions);
    updateRestSurface();

    const grab = controls.grab || null;
    const hasGrab = Boolean(grab && Array.isArray(grab.target) && Number.isFinite(grab.vertexIndex) && grab.vertexIndex >= 0);

    // 2. 休眠快路径：无抓取且已完全贴合时，零物理开销、严格零抖动
    if (!hasGrab && isSleeping) {
      positions.set(restPositions);
      prevPositions.set(restPositions);
      state.airGap.fill(0);
      state.stretch.fill(1.0);
      lastActiveCount = 0;
      return;
    }

    // 3. 将上一帧相对 rest 的局部形变携带到新骨骼姿态，保证动作中拉扯不漂移
    if (oldRestX) {
      for (let i = 0; i < positions.length; i++) {
        const deltaRest = restPositions[i] - oldRestX[i];
        positions[i] += deltaRest;
        prevPositions[i] += deltaRest;
      }
    }

    // 4. 确定局部活跃补丁（抓取点半径内 + 尚未回弹归零的顶点），补丁外围 invMass = 0 锚定 rest
    const sleepEps = collider.modelHeight * 0.00025;
    const sleepEpsSq = sleepEps * sleepEps;
    const patchRadius = Math.max(collider.modelHeight * 0.10, grab?.radius ?? (collider.modelHeight * 0.18));
    const patchRadiusSq = patchRadius * patchRadius;
    let grabTarget = null;
    let grabLeg = -1;
    let gx = 0, gy = 0, gz = 0;

    if (hasGrab) {
      const gi = grab.vertexIndex;
      grabLeg = legIds[gi];
      gx = restPositions[gi * 3];
      gy = restPositions[gi * 3 + 1];
      gz = restPositions[gi * 3 + 2];
      // 抓取目标先做全局 BVH 体表碰撞钳位，并按该腿当前材质/花纹弹性上限做物理饱和
      const grabLegId = legs[grabLeg]?.id || 'left';
      const grabMech = mechanicsByLeg[grabLegId] || mechanicsByLeg.left;
      let rawTx = grab.target[0];
      let rawTy = grab.target[1];
      let rawTz = grab.target[2];
      const maxPull = collider.modelHeight * 0.165 * grabMech.maxPullScale;
      const pdx = rawTx - gx, pdy = rawTy - gy, pdz = rawTz - gz;
      const pLen = Math.hypot(pdx, pdy, pdz);
      if (pLen > maxPull) {
        const sat = maxPull / pLen;
        rawTx = gx + pdx * sat;
        rawTy = gy + pdy * sat;
        rawTz = gz + pdz * sat;
      }
      const tHit = collider.query([rawTx, rawTy, rawTz], { hintTriIndex: -1 });
      if (tHit.signedDistance < targetGap) {
        rawTx = tHit.closestPoint[0] + tHit.normal[0] * targetGap;
        rawTy = tHit.closestPoint[1] + tHit.normal[1] * targetGap;
        rawTz = tHit.closestPoint[2] + tHit.normal[2] * targetGap;
      }
      // 一阶低通滤波平滑抓取目标，消除指针像素跳变引起的拉扯高频抖动
      if (!smoothedGrabTarget) {
        smoothedGrabTarget = [rawTx, rawTy, rawTz];
      } else {
        const alpha = 0.42;
        smoothedGrabTarget[0] += (rawTx - smoothedGrabTarget[0]) * alpha;
        smoothedGrabTarget[1] += (rawTy - smoothedGrabTarget[1]) * alpha;
        smoothedGrabTarget[2] += (rawTz - smoothedGrabTarget[2]) * alpha;
      }
      grabTarget = smoothedGrabTarget;
    } else {
      smoothedGrabTarget = null;
    }

    activeMask.fill(0);
    invMass.fill(0);
    const activeVerts = [];

    for (let i = 0; i < vertexCount; i++) {
      const o = i * 3;
      if (pinnedMask[i]) {
        positions[o] = restPositions[o];
        positions[o + 1] = restPositions[o + 1];
        positions[o + 2] = restPositions[o + 2];
        prevPositions[o] = restPositions[o];
        prevPositions[o + 1] = restPositions[o + 1];
        prevPositions[o + 2] = restPositions[o + 2];
        continue;
      }
      const offSq =
        (positions[o] - restPositions[o]) ** 2 +
        (positions[o + 1] - restPositions[o + 1]) ** 2 +
        (positions[o + 2] - restPositions[o + 2]) ** 2;
      let w = 0;
      if (hasGrab && legIds[i] === grabLeg) {
        const dSq = (restPositions[o] - gx) ** 2 + (restPositions[o + 1] - gy) ** 2 + (restPositions[o + 2] - gz) ** 2;
        if (dSq < patchRadiusSq) {
          const t = 1 - Math.sqrt(dSq) / patchRadius;
          w = t * t * (3 - 2 * t); // smoothstep 从补丁边缘 0 连续平滑过渡到中心 1
        }
      }
      if (w > 1e-3 || offSq > sleepEpsSq) {
        activeMask[i] = 1;
        // 补丁边缘 invMass 严格连续过渡（不再阶跃到 0.25），彻底消除边缘跳动；
        // 松手回弹阶段按回弹权重平滑收敛。
        invMass[i] = hasGrab ? w : Math.min(1, Math.sqrt(offSq) / Math.max(patchRadius * 0.15, 1e-4));
        activeVerts.push(i);
      } else {
        positions[o] = restPositions[o];
        positions[o + 1] = restPositions[o + 1];
        positions[o + 2] = restPositions[o + 2];
        prevPositions[o] = restPositions[o];
        prevPositions[o + 1] = restPositions[o + 1];
        prevPositions[o + 2] = restPositions[o + 2];
      }
    }

    // 抓取锚点设为运动学约束（invMass = 0），彻底消除锚点与相邻边约束互相“拔河”抖动
    if (hasGrab && !pinnedMask[grab.vertexIndex]) {
      invMass[grab.vertexIndex] = 0;
    }

    lastActiveCount = activeVerts.length;
    if (activeVerts.length === 0) {
      isSleeping = true;
      state.airGap.fill(0);
      state.stretch.fill(1.0);
      return;
    }
    isSleeping = false;

    // 5. 收集涉及活跃顶点的局部约束边（O(patchEdges)，极快）
    const activeEdges = [];
    for (let e = 0; e < edges.count; e++) {
      if (activeMask[edges.a[e]] || activeMask[edges.b[e]]) {
        activeEdges.push(e);
      }
    }

    // 6. 固定子步执行 XPBD：拉扯按住期间采用纯准静态松弛（decay = 0，6 轮迭代，物理上杜绝大拉距过冲抖动）；
    //    松手后启用弹性惯性回弹（decay = exp(-subDt * 18)）。
    const clampedDt = Math.min(Math.max(dt, 1 / 240), 0.033);
    const substeps = 2;
    const subDt = clampedDt / substeps;
    const decay = hasGrab ? 0 : Math.exp(-subDt * 18);
    const iterPasses = hasGrab ? 6 : 4;
    const invDtSq = 1 / (subDt * subDt);
    // 弹性复位速率：由预张力 shrinkRatio 与对应腿材质回弹速率共同控制（黑丝/乳胶利落，棉布/毛绒柔和）
    const activeLegId = grabLeg >= 0 ? (legs[grabLeg]?.id || 'left') : (legs[legIds[activeVerts[0]]]?.id || 'left');
    const activeMech = mechanicsByLeg[activeLegId] || mechanicsByLeg.left;
    const restPullRate = Math.min(0.42, (1.15 - shrinkRatio) * 0.55 * activeMech.reboundScale);

    for (let stepIdx = 0; stepIdx < substeps; stepIdx++) {
      // 6.1 速度阻尼积分（松手阶段执行弹性回贴预测；拉扯阶段将软复位并入迭代避免拉锯抖动）
      for (let k = 0; k < activeVerts.length; k++) {
        const i = activeVerts[k];
        const o = i * 3;
        if (hasGrab && i === grab.vertexIndex && !pinnedMask[i]) {
          prevPositions[o] = positions[o];
          prevPositions[o + 1] = positions[o + 1];
          prevPositions[o + 2] = positions[o + 2];
          const blend = grab.strength ?? 0.65;
          positions[o] += (grabTarget[0] - positions[o]) * blend;
          positions[o + 1] += (grabTarget[1] - positions[o + 1]) * blend;
          positions[o + 2] += (grabTarget[2] - positions[o + 2]) * blend;
          continue;
        }
        const px = positions[o], py = positions[o + 1], pz = positions[o + 2];
        let nx = px + (px - prevPositions[o]) * decay;
        let ny = py + (py - prevPositions[o + 1]) * decay;
        let nz = pz + (pz - prevPositions[o + 2]) * decay;
        prevPositions[o] = px;
        prevPositions[o + 1] = py;
        prevPositions[o + 2] = pz;

        if (!hasGrab) {
          nx += (restPositions[o] - nx) * restPullRate;
          ny += (restPositions[o + 1] - ny) * restPullRate;
          nz += (restPositions[o + 2] - nz) * restPullRate;
        }
        positions[o] = nx;
        positions[o + 1] = ny;
        positions[o + 2] = nz;
      }

      // 6.2 清除本次子步的 XPBD lambda 乘子
      for (let idxE = 0; idxE < activeEdges.length; idxE++) {
        edges.lambda[activeEdges[idxE]] = 0;
      }

      // 6.3 XPBD 迭代（经纬/剪切/跨针 + 拉扯软复位协同收敛 + 局部体表外法向推出）
      const iterRestPull = restPullRate * 0.035;
      const wasmRt = getClothWasmRuntime();
      for (let pass = 0; pass < iterPasses; pass++) {
        const solvedByWasm = Boolean(
          wasmRt &&
          wasmRt.runHosieryXpbdEdges({
            positions,
            invMass,
            edges,
            activeEdges,
            activeEdgeCount: activeEdges.length,
            invDtSq,
          })
        );
        if (!solvedByWasm) {
          for (let idxE = 0; idxE < activeEdges.length; idxE++) {
            const e = activeEdges[idxE];
            const ia = edges.a[e], ib = edges.b[e];
            const wa = invMass[ia], wb = invMass[ib];
            const wSum = wa + wb;
            if (wSum <= 0) continue;
            const oa = ia * 3, ob = ib * 3;
            const dx = positions[oa] - positions[ob];
            const dy = positions[oa + 1] - positions[ob + 1];
            const dz = positions[oa + 2] - positions[ob + 2];
            const len = Math.hypot(dx, dy, dz);
            if (len < 1e-8) continue;
            const alpha = edges.compliance[e] * invDtSq;
            const dl = (edges.restLen[e] - len - alpha * edges.lambda[e]) / (wSum + alpha);
            edges.lambda[e] += dl;
            const corr = dl / len;
            positions[oa] += dx * corr * wa;
            positions[oa + 1] += dy * corr * wa;
            positions[oa + 2] += dz * corr * wa;
            positions[ob] -= dx * corr * wb;
            positions[ob + 1] -= dy * corr * wb;
            positions[ob + 2] -= dz * corr * wb;
          }
        }

        if (hasGrab) {
          for (let k = 0; k < activeVerts.length; k++) {
            const i = activeVerts[k];
            if (i === grab.vertexIndex) continue;
            const o = i * 3;
            const anchorPull = iterRestPull * (1 - invMass[i] * 0.75);
            positions[o] += (restPositions[o] - positions[o]) * anchorPull;
            positions[o + 1] += (restPositions[o + 1] - positions[o + 1]) * anchorPull;
            positions[o + 2] += (restPositions[o + 2] - positions[o + 2]) * anchorPull;
          }
        }

        // 每轮迭代都对活跃顶点做体表外法向单侧推出（确保任何拖动方向都不穿入腿内）
        for (let k = 0; k < activeVerts.length; k++) {
          const i = activeVerts[k];
          const o = i * 3;
          const hit = collider.query([positions[o], positions[o + 1], positions[o + 2]], { hintTriIndex: bindTris[i] });
          const nx = hit.normal[0], ny = hit.normal[1], nz = hit.normal[2];
          const planeH =
            (positions[o] - hit.closestPoint[0]) * nx +
            (positions[o + 1] - hit.closestPoint[1]) * ny +
            (positions[o + 2] - hit.closestPoint[2]) * nz;
          if (planeH < targetGap) {
            const push = targetGap - planeH;
            positions[o] += nx * push;
            positions[o + 1] += ny * push;
            positions[o + 2] += nz * push;
            // 同步收敛 prevPositions 防止下一帧把碰撞推出当成向外反弹速度造成高频抖动
            prevPositions[o] += nx * push;
            prevPositions[o + 1] += ny * push;
            prevPositions[o + 2] += nz * push;
          }
        }
      }
    }

    // 7. 刷新 SurfaceState（airGap 与 stretch）并检查是否可休眠归零
    let maxOffsetSq = 0;
    state.airGap.fill(0);
    stretchAccum.fill(0);
    stretchCount.fill(0);

    for (let k = 0; k < activeVerts.length; k++) {
      const i = activeVerts[k];
      const o = i * 3;
      const dx = positions[o] - restPositions[o];
      const dy = positions[o + 1] - restPositions[o + 1];
      const dz = positions[o + 2] - restPositions[o + 2];
      const offSq = dx * dx + dy * dy + dz * dz;
      if (offSq > maxOffsetSq) maxOffsetSq = offSq;
      state.airGap[i] = Math.sqrt(offSq);
    }

    for (let idxE = 0; idxE < activeEdges.length; idxE++) {
      const e = activeEdges[idxE];
      if (edges.kind[e] > 1) continue;
      const ia = edges.a[e], ib = edges.b[e];
      const oa = ia * 3, ob = ib * 3;
      const len = Math.hypot(positions[ob] - positions[oa], positions[ob + 1] - positions[oa + 1], positions[ob + 2] - positions[oa + 2]);
      const ratio = len / Math.max(edges.restLen[e], 1e-6);
      stretchAccum[ia] += ratio; stretchCount[ia]++;
      stretchAccum[ib] += ratio; stretchCount[ib]++;
    }
    state.stretch.fill(1.0);
    for (let k = 0; k < activeVerts.length; k++) {
      const i = activeVerts[k];
      if (stretchCount[i] > 0) state.stretch[i] = stretchAccum[i] / stretchCount[i];
    }

    if (!hasGrab && maxOffsetSq <= sleepEpsSq) {
      positions.set(restPositions);
      prevPositions.set(restPositions);
      state.airGap.fill(0);
      state.stretch.fill(1.0);
      isSleeping = true;
      lastActiveCount = 0;
    }
  }

  function measureStats() {
    let finite = true;
    let maxAirGap = 0;
    let maxStretch = 1;
    let maxPenetration = 0;
    const pens = new Float32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      const o = i * 3;
      if (!Number.isFinite(positions[o] + positions[o + 1] + positions[o + 2])) finite = false;
      const hit = collider.query([positions[o], positions[o + 1], positions[o + 2]], { hintTriIndex: bindTris[i] });
      const pen = hit.signedDistance < 0 ? -hit.signedDistance : 0;
      pens[i] = pen;
      if (pen > maxPenetration) maxPenetration = pen;
      if (state.airGap[i] > maxAirGap) maxAirGap = state.airGap[i];
      if (state.stretch[i] > maxStretch) maxStretch = state.stretch[i];
    }
    pens.sort();
    return {
      finite,
      isSleeping,
      activeCount: lastActiveCount,
      maxPenetration,
      p95Penetration: pens[Math.min(vertexCount - 1, Math.floor(vertexCount * 0.95))] || 0,
      maxAirGap,
      maxStretch,
      localWalkRatio: 1.0,
    };
  }

  /**
   * 采样指定腿在当前骨骼姿势下“未卷起”的 3D 腿部中轴点列（r = 0..rows，局部空间），
   * 供当前视角屏幕折线 1:1 映射鼠标位置到卷边进度。
   */
  function getLegSpineLocal(legSide) {
    const leg = legs.find((l) => l.id === legSide);
    if (!leg) return [];
    const { startVertex, cols, rows } = leg;
    const bodyPos = collider.currPositions;
    const bodyIdx = collider.indices;
    const sampleCols = [
      0,
      Math.floor(cols * 0.25),
      Math.floor(cols * 0.5),
      Math.floor(cols * 0.75),
    ];
    const spine = [];
    for (let r = 0; r <= rows; r++) {
      let sx = 0, sy = 0, sz = 0, cnt = 0;
      for (let k = 0; k < sampleCols.length; k++) {
        const v = startVertex + r * cols + sampleCols[k];
        const t = bindTris[v];
        if (t < 0 || t >= collider.triCount) continue;
        const tb = t * 3;
        const i0 = bodyIdx[tb] * 3;
        const i1 = bodyIdx[tb + 1] * 3;
        const i2 = bodyIdx[tb + 2] * 3;
        const bo = v * 3;
        const u = bindBary[bo];
        const w1 = bindBary[bo + 1];
        const w2 = bindBary[bo + 2];
        sx += bodyPos[i0] * u + bodyPos[i1] * w1 + bodyPos[i2] * w2;
        sy += bodyPos[i0 + 1] * u + bodyPos[i1 + 1] * w1 + bodyPos[i2 + 1] * w2;
        sz += bodyPos[i0 + 2] * u + bodyPos[i1 + 2] * w1 + bodyPos[i2 + 2] * w2;
        cnt++;
      }
      if (cnt > 0) {
        spine.push([sx / cnt, sy / cnt, sz / cnt]);
      }
    }
    return spine;
  }

  return {
    garment: {
      id: `siwa-hosiery-${Date.now()}`,
      fitMode: 'tight',
      layerOrder,
      vertexCount,
      triCount: indices.length / 3,
      positions,
      restPositions,
      uvs,
      indices,
      bindTris,
      legIds,
      legParts: legs.map((l) => ({ id: l.id, indices: l.indices, startVertex: l.startVertex, count: l.count })),
      pinnedMask,
      state,
    },
    collider,
    targetGap,
    warmup() { updateRestSurface(); positions.set(restPositions); prevPositions.set(restPositions); },
    step,
    setRollProgress,
    getRollProgress: () => ({ ...rollProgress }),
    getCuffStates: () => lastCuffStates,
    getLegSpineLocal,
    setMechanicsProfile,
    getMechanicsProfile: (side = 'both') => (
      side === 'both'
        ? { left: { ...mechanicsByLeg.left }, right: { ...mechanicsByLeg.right }, waist: { ...mechanicsByLeg.waist } }
        : { ...(mechanicsByLeg[side] || mechanicsByLeg.left) }
    ),
    measureStats,
  };
}
