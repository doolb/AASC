// MMD-AR 通用体表碰撞代理可视化诊断模块（纯 ESM，按需挂载与完整释放）
// 职责：将通用身体分区（chest/torso/pelvis/leg-l/leg-r/in-shoe）与最近点采样线绘制为独立调试组。

import { BODY_ZONE_CODE } from './md-body-collider.mjs';

// 各身体分区诊断配色表（RGB 0~1）
const ZONE_DEBUG_COLORS = Object.freeze({
  [BODY_ZONE_CODE.other]: [0.45, 0.48, 0.54],
  [BODY_ZONE_CODE.chest]: [0.95, 0.45, 0.65],
  [BODY_ZONE_CODE.torso]: [0.96, 0.72, 0.32],
  [BODY_ZONE_CODE.pelvis]: [0.85, 0.42, 0.92],
  [BODY_ZONE_CODE['leg-l']]: [0.28, 0.78, 0.96],
  [BODY_ZONE_CODE['leg-r']]: [0.32, 0.90, 0.62],
  [BODY_ZONE_CODE['in-shoe']]: [0.95, 0.30, 0.25],
  [BODY_ZONE_CODE['hidden-garment']]: [0.22, 0.24, 0.28],
});

/**
 * 创建体表分区与最近点采样诊断视图
 * @param {object} THREE Three.js 命名空间
 * @param {object} collider createBodyCollider 实例
 * @param {object} [options]
 * @param {number} [options.opacity=0.45] 分区覆盖层不透明度
 * @returns {object} { group, syncFromCollider, updateQueryRays, dispose }
 */
export function createColliderDebugOverlay(THREE, collider, options = {}) {
  if (!THREE || !collider) {
    throw new Error('创建体表碰撞诊断层失败：缺少 THREE 或 collider');
  }
  const group = new THREE.Group();
  group.name = 'md-cloth-body-collider-debug';

  const triCount = collider.triCount;
  const zonePositions = new Float32Array(triCount * 9);
  const zoneColors = new Float32Array(triCount * 9);

  // 一次性写入静态分区顶点颜色
  for (let t = 0; t < triCount; t++) {
    const color = ZONE_DEBUG_COLORS[collider.triZones[t]] || ZONE_DEBUG_COLORS[0];
    const base = t * 9;
    for (let c = 0; c < 3; c++) {
      zoneColors[base + c * 3] = color[0];
      zoneColors[base + c * 3 + 1] = color[1];
      zoneColors[base + c * 3 + 2] = color[2];
    }
  }

  const zoneGeometry = new THREE.BufferGeometry();
  zoneGeometry.setAttribute('position', new THREE.BufferAttribute(zonePositions, 3));
  zoneGeometry.setAttribute('color', new THREE.BufferAttribute(zoneColors, 3));
  const zoneMaterial = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: options.opacity ?? 0.45,
    wireframe: Boolean(options.wireframe),
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const zoneMesh = new THREE.Mesh(zoneGeometry, zoneMaterial);
  zoneMesh.frustumCulled = false;
  group.add(zoneMesh);

  // 最近点 / 穿透诊断连线（青色=外侧，红色=内部穿透）
  const rayGeometry = new THREE.BufferGeometry();
  rayGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  rayGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(0), 3));
  const rayMaterial = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false });
  const rayLines = new THREE.LineSegments(rayGeometry, rayMaterial);
  rayLines.frustumCulled = false;
  rayLines.renderOrder = 100;
  group.add(rayLines);

  /**
   * 从当前体表代理同步变形顶点到分区调试网格
   */
  function syncFromCollider() {
    const pos = collider.currPositions;
    const idx = collider.indices;
    for (let t = 0; t < triCount; t++) {
      const tb = t * 3;
      const outBase = t * 9;
      for (let c = 0; c < 3; c++) {
        const v3 = idx[tb + c] * 3;
        zonePositions[outBase + c * 3] = pos[v3];
        zonePositions[outBase + c * 3 + 1] = pos[v3 + 1];
        zonePositions[outBase + c * 3 + 2] = pos[v3 + 2];
      }
    }
    zoneGeometry.attributes.position.needsUpdate = true;
  }

  /**
   * 更新采样点到最近体表点的连线（正距离青色，负距离穿透红色）
   * @param {Array<{ point: number[], result: { closestPoint: number[], signedDistance: number } }>} samples
   */
  function updateQueryRays(samples = []) {
    const count = samples.length;
    const positions = new Float32Array(count * 6);
    const colors = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const { point, result } = samples[i];
      const o = i * 6;
      positions[o] = point[0];
      positions[o + 1] = point[1];
      positions[o + 2] = point[2];
      positions[o + 3] = result.closestPoint[0];
      positions[o + 4] = result.closestPoint[1];
      positions[o + 5] = result.closestPoint[2];
      const isPenetrating = result.signedDistance < 0;
      const r = isPenetrating ? 1.0 : 0.15;
      const g = isPenetrating ? 0.2 : 0.92;
      const b = isPenetrating ? 0.2 : 0.95;
      colors[o] = r; colors[o + 1] = g; colors[o + 2] = b;
      colors[o + 3] = r; colors[o + 4] = g; colors[o + 5] = b;
    }
    rayGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    rayGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  /**
   * 释放所有 GPU 几何与材质资源并脱离场景
   */
  function dispose() {
    group.removeFromParent?.();
    zoneGeometry.dispose();
    zoneMaterial.dispose();
    rayGeometry.dispose();
    rayMaterial.dispose();
  }

  syncFromCollider();
  return { group, syncFromCollider, updateQueryRays, dispose };
}
