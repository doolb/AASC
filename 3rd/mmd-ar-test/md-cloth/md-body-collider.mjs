// MMD-AR 通用体表碰撞代理模块（纯 ESM，扁平类型化数组布局，兼容 WebGPU Storage Buffer）
// 职责：基于 SkinnedMesh 维护变形体表顶点、表面速度、通用身体分区（丝袜/内衣/内裤/外衣共用）、
// 扁平 escape-index 线性 BVH 以及面向 fitMode:'tight' 的 O(1) 局部三角面爬山最近点查询。

// 身体分区常量编码（与 Uint8Array 存储对应，便于直接上传 GPU）
export const BODY_ZONE_CODE = Object.freeze({
  other: 0,
  chest: 1,
  torso: 2,
  pelvis: 3,
  'leg-l': 4,
  'leg-r': 5,
  'in-shoe': 6,
  'hidden-garment': 7,
});

export const BODY_ZONE_NAMES = Object.freeze([
  'other',
  'chest',
  'torso',
  'pelvis',
  'leg-l',
  'leg-r',
  'in-shoe',
  'hidden-garment',
]);

// 默认材质名分区规则（优先于骨骼归类；装饰件优先于鞋体，避免“鞋子毛球”误拉高鞋口或“腿部水晶”扯偏丝袜）
const DEFAULT_MATERIAL_ZONE_RULES = Object.freeze([
  { zone: 'hidden-garment', pattern: /毛球|水晶|腿饰|腿环|脚饰|足饰|下环|anklet|garter|leg.?ring|sock.?ring|pom|crystal|leg.?ornament/iu },
  { zone: 'in-shoe', pattern: /shoe|boot|heel|sole|loafer|slipper|靴|鞋|シューズ|ブーツ|ヒール/iu },
  { zone: 'hidden-garment', pattern: /skirt|dress|coat|jacket|blazer|apron|cloak|cape|スカート|裙|外套|围裙/iu },
]);

// 存在独立皮肤/身体材质时可安全排除的外衣/裤鞋合并材质（让丝袜贴合内层皮肤、穿在鞋面装饰与裤裙里面）
const SKIN_BODY_MATERIAL_PATTERN = /躯|身体|skin|body|肌|素体/iu;
const OUTER_CLOTHES_WHEN_SKIN_EXISTS_RULE = Object.freeze({
  zone: 'hidden-garment',
  pattern: /clothes|pants|腰带/iu,
});

// 默认骨骼名多语言分区规则（覆盖日文 PMX 标准骨名、英文与中文别名）
const DEFAULT_BONE_ZONE_RULES = Object.freeze([
  { zone: 'leg-l', pattern: /左足|左ひざ|左膝|左足首|左つま先|左太もも|左脚|left.?leg|left.?thigh|left.?knee|left.?ankle|left.?foot|leg_l|thigh_l|calf_l|foot_l/iu },
  { zone: 'leg-r', pattern: /右足|右ひざ|右膝|右足首|右つま先|右太もも|右脚|right.?leg|right.?thigh|right.?knee|right.?ankle|right.?foot|leg_r|thigh_r|calf_r|foot_r/iu },
  { zone: 'pelvis', pattern: /下半身|腰|骨盤|hip|pelvis|butt|glute|crotch|下身/iu },
  { zone: 'chest', pattern: /上半身2|胸|乳|chest|upper.?chest|bust|breast|boob|spine2/iu },
  { zone: 'torso', pattern: /上半身|腹|背|spine|torso|waist|abdomen|belly/iu },
]);

/**
 * 按规则表匹配名称对应的分区编码
 * @param {string} name 材质名或骨骼名
 * @param {Array<{ zone: string, pattern: RegExp }>} rules 规则列表
 * @returns {number} 分区编码，未命中返回 0 (other)
 */
function matchZoneCode(name, rules) {
  if (!name) return BODY_ZONE_CODE.other;
  const hit = rules.find((rule) => rule.pattern.test(name));
  return hit ? (BODY_ZONE_CODE[hit.zone] ?? BODY_ZONE_CODE.other) : BODY_ZONE_CODE.other;
}

/**
 * 计算点 P 到三角形 ABC 的精确最近点与重心坐标（Real-Time Collision Detection Voronoi 算法）
 * @param {number} px 点 X
 * @param {number} py 点 Y
 * @param {number} pz 点 Z
 * @param {Float32Array} pos 顶点位置数组
 * @param {number} i0 顶点 A 索引
 * @param {number} i1 顶点 B 索引
 * @param {number} i2 顶点 C 索引
 * @param {Float32Array} out 输出缓冲区：[cx, cy, cz, u, v, w, distSq]
 */
export function closestPointOnTriangleInto(px, py, pz, pos, i0, i1, i2, out) {
  const a0 = i0 * 3;
  const b0 = i1 * 3;
  const c0 = i2 * 3;
  const ax = pos[a0], ay = pos[a0 + 1], az = pos[a0 + 2];
  const bx = pos[b0], by = pos[b0 + 1], bz = pos[b0 + 2];
  const cx = pos[c0], cy = pos[c0 + 1], cz = pos[c0 + 2];

  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return writeClosestOut(px, py, pz, ax, ay, az, 1, 0, 0, out);
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return writeClosestOut(px, py, pz, bx, by, bz, 0, 1, 0, out);
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return writeClosestOut(px, py, pz, ax + v * abx, ay + v * aby, az + v * abz, 1 - v, v, 0, out);
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return writeClosestOut(px, py, pz, cx, cy, cz, 0, 0, 1, out);
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return writeClosestOut(px, py, pz, ax + w * acx, ay + w * acy, az + w * acz, 1 - w, 0, w, out);
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return writeClosestOut(px, py, pz, bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz), 0, 1 - w, w, out);
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  return writeClosestOut(px, py, pz, ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w, u, v, w, out);
}

function writeClosestOut(px, py, pz, qx, qy, qz, u, v, w, out) {
  const dx = px - qx;
  const dy = py - qy;
  const dz = pz - qz;
  out[0] = qx;
  out[1] = qy;
  out[2] = qz;
  out[3] = u;
  out[4] = v;
  out[5] = w;
  out[6] = dx * dx + dy * dy + dz * dz;
  return out[6];
}

/**
 * 构建三角面一环邻接表：每个三角面记录 3 个通过共享边连接的邻居面索引（无邻居为 -1）
 * @param {Uint32Array} indices 三角面索引数组
 * @param {number} triCount 三角面数量
 * @returns {Int32Array} 长度 = triCount * 3
 */
function buildTriangleAdjacency(indices, triCount) {
  const neighbors = new Int32Array(triCount * 3);
  neighbors.fill(-1);
  const edgeMap = new Map();

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const v0 = indices[base];
    const v1 = indices[base + 1];
    const v2 = indices[base + 2];
    const edges = [
      [v0, v1, 0],
      [v1, v2, 1],
      [v2, v0, 2],
    ];
    for (let e = 0; e < 3; e++) {
      const a = edges[e][0];
      const b = edges[e][1];
      const slot = edges[e][2];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      // 使用 BigInt 避免顶点数超 65535 时的键碰撞
      const key = (BigInt(lo) << 32n) | BigInt(hi);
      const prev = edgeMap.get(key);
      if (prev === undefined) {
        edgeMap.set(key, t * 3 + slot);
      } else {
        const prevTri = Math.floor(prev / 3);
        const prevSlot = prev % 3;
        neighbors[base + slot] = prevTri;
        neighbors[prevTri * 3 + prevSlot] = t;
      }
    }
  }
  return neighbors;
}

/**
 * 扁平 escape-index 线性 BVH（面向三角面，无递归栈，支持快速 refit 与距离剪枝查询）
 */
class FlatTriangleBvh {
  constructor(positions, indices, activeTriangles) {
    this.indices = indices;
    this.triCount = activeTriangles.length;
    const maxNodes = Math.max(1, this.triCount * 2);
    this.left = new Int32Array(maxNodes).fill(-1);
    this.right = new Int32Array(maxNodes).fill(-1);
    this.escape = new Int32Array(maxNodes).fill(0);
    this.primitive = new Int32Array(maxNodes).fill(-1);
    this.nodeCount = 0;

    if (this.triCount > 0) {
      const centers = new Float32Array(this.triCount * 3);
      const order = new Int32Array(this.triCount);
      for (let i = 0; i < this.triCount; i++) {
        const t = activeTriangles[i];
        order[i] = t;
        const b = t * 3;
        const v0 = indices[b] * 3;
        const v1 = indices[b + 1] * 3;
        const v2 = indices[b + 2] * 3;
        centers[i * 3] = (positions[v0] + positions[v1] + positions[v2]) / 3;
        centers[i * 3 + 1] = (positions[v0 + 1] + positions[v1 + 1] + positions[v2 + 1]) / 3;
        centers[i * 3 + 2] = (positions[v0 + 2] + positions[v1 + 2] + positions[v2 + 2]) / 3;
      }
      const triToCenterIdx = new Int32Array(indices.length / 3).fill(-1);
      for (let i = 0; i < this.triCount; i++) triToCenterIdx[activeTriangles[i]] = i;

      const build = (start, end) => {
        const nodeIdx = this.nodeCount++;
        const count = end - start;
        if (count === 1) {
          this.primitive[nodeIdx] = order[start];
          this.escape[nodeIdx] = this.nodeCount;
          return nodeIdx;
        }
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = start; i < end; i++) {
          const ci = triToCenterIdx[order[i]] * 3;
          const x = centers[ci], y = centers[ci + 1], z = centers[ci + 2];
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
        const dx = maxX - minX;
        const dy = maxY - minY;
        const dz = maxZ - minZ;
        const axis = dx >= dy && dx >= dz ? 0 : (dy >= dz ? 1 : 2);
        const midCoord = axis === 0 ? (minX + maxX) * 0.5 : (axis === 1 ? (minY + maxY) * 0.5 : (minZ + maxZ) * 0.5);

        // 原地分区（Hoare partition），避免递归创建子数组
        let lo = start;
        let hi = end - 1;
        while (lo <= hi) {
          const c = centers[triToCenterIdx[order[lo]] * 3 + axis];
          if (c < midCoord) {
            lo++;
          } else {
            const tmp = order[lo];
            order[lo] = order[hi];
            order[hi] = tmp;
            hi--;
          }
        }
        const mid = (lo > start && lo < end) ? lo : ((start + end) >> 1);
        this.left[nodeIdx] = build(start, mid);
        this.right[nodeIdx] = build(mid, end);
        this.escape[nodeIdx] = this.nodeCount;
        return nodeIdx;
      };
      build(0, this.triCount);
    }

    this.min = new Float32Array(Math.max(1, this.nodeCount) * 4);
    this.max = new Float32Array(Math.max(1, this.nodeCount) * 4);
    this.refit(positions);
  }

  /**
   * 固定拓扑自底向上更新所有节点包围盒
   * @param {Float32Array} positions 当前帧变形顶点位置
   */
  refit(positions) {
    const indices = this.indices;
    const min = this.min;
    const max = this.max;
    for (let idx = this.nodeCount - 1; idx >= 0; idx--) {
      const o = idx * 4;
      const prim = this.primitive[idx];
      if (prim >= 0) {
        const b = prim * 3;
        const v0 = indices[b] * 3;
        const v1 = indices[b + 1] * 3;
        const v2 = indices[b + 2] * 3;
        min[o] = Math.min(positions[v0], positions[v1], positions[v2]);
        min[o + 1] = Math.min(positions[v0 + 1], positions[v1 + 1], positions[v2 + 1]);
        min[o + 2] = Math.min(positions[v0 + 2], positions[v1 + 2], positions[v2 + 2]);
        max[o] = Math.max(positions[v0], positions[v1], positions[v2]);
        max[o + 1] = Math.max(positions[v0 + 1], positions[v1 + 1], positions[v2 + 1]);
        max[o + 2] = Math.max(positions[v0 + 2], positions[v1 + 2], positions[v2 + 2]);
      } else {
        const lo = this.left[idx] * 4;
        const ro = this.right[idx] * 4;
        min[o] = min[lo] < min[ro] ? min[lo] : min[ro];
        min[o + 1] = min[lo + 1] < min[ro + 1] ? min[lo + 1] : min[ro + 1];
        min[o + 2] = min[lo + 2] < min[ro + 2] ? min[lo + 2] : min[ro + 2];
        max[o] = max[lo] > max[ro] ? max[lo] : max[ro];
        max[o + 1] = max[lo + 1] > max[ro + 1] ? max[lo + 1] : max[ro + 1];
        max[o + 2] = max[lo + 2] > max[ro + 2] ? max[lo + 2] : max[ro + 2];
      }
    }
  }

  /**
   * 距离剪枝查找全局最近三角面（无递归栈）
   */
  findClosest(px, py, pz, positions, scratchOut, bestOut) {
    if (this.nodeCount === 0) return -1;
    let bestTri = -1;
    let bestDistSq = Infinity;
    let idx = 0;
    const end = this.escape[0];
    const min = this.min;
    const max = this.max;
    const indices = this.indices;

    while (idx < end) {
      const o = idx * 4;
      const dx = px < min[o] ? min[o] - px : (px > max[o] ? px - max[o] : 0);
      const dy = py < min[o + 1] ? min[o + 1] - py : (py > max[o + 1] ? py - max[o + 1] : 0);
      const dz = pz < min[o + 2] ? min[o + 2] - pz : (pz > max[o + 2] ? pz - max[o + 2] : 0);
      if (dx * dx + dy * dy + dz * dz >= bestDistSq) {
        idx = this.escape[idx];
        continue;
      }
      const prim = this.primitive[idx];
      if (prim >= 0) {
        const b = prim * 3;
        const distSq = closestPointOnTriangleInto(
          px, py, pz, positions, indices[b], indices[b + 1], indices[b + 2], scratchOut
        );
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestTri = prim;
          bestOut.set(scratchOut);
        }
        idx = this.escape[idx];
      } else {
        idx = this.left[idx];
      }
    }
    return bestTri;
  }
}

/**
 * 构建通用体表碰撞代理（支持 SkinnedMesh 与裸几何测试数据）
 * @param {object} bridge createCharacterBridge 实例
 * @param {object} [options]
 * @param {Array<string>} [options.excludeZones] 不参与碰撞的分区列表（默认排除 'hidden-garment'）
 * @param {Array<{ zone: string, pattern: RegExp }>} [options.materialZoneRules] 自定义材质分区规则（优先于默认）
 * @param {Array<{ zone: string, pattern: RegExp }>} [options.boneZoneRules] 自定义骨骼分区规则（优先于默认）
 * @param {number} [options.bvhFallbackRatio] 局部爬山回退到 BVH 的距离比例阈值（相对身高 H，默认 0.06）
 * @returns {object} BodyCollider 实例
 */
export function createBodyCollider(bridge, options = {}) {
  const mesh = bridge?.getPrimaryMesh?.();
  if (!mesh?.geometry?.attributes?.position) {
    throw new Error('创建 BodyCollider 失败：当前角色缺少有效几何顶点');
  }
  const geometry = mesh.geometry;
  const posAttr = geometry.attributes.position;
  const vertexCount = posAttr.count;
  const restPositions = new Float32Array(posAttr.array);
  const currPositions = new Float32Array(restPositions);
  const prevPositions = new Float32Array(restPositions);
  const velocities = new Float32Array(vertexCount * 3);

  const skinIndexAttr = geometry.attributes.skinIndex || null;
  const skinWeightAttr = geometry.attributes.skinWeight || null;
  const skinIndices = skinIndexAttr ? new Uint16Array(skinIndexAttr.array) : null;
  const skinWeights = skinWeightAttr ? new Float32Array(skinWeightAttr.array) : null;

  const rawIndex = geometry.index?.array;
  let indices;
  if (rawIndex) {
    indices = new Uint32Array(rawIndex);
  } else {
    indices = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) indices[i] = i;
  }
  const triCount = Math.floor(indices.length / 3);
  const triNormals = new Float32Array(triCount * 3);
  const triZones = new Uint8Array(triCount);

  const materialRules = [...(options.materialZoneRules || []), ...DEFAULT_MATERIAL_ZONE_RULES];
  const boneRules = [...(options.boneZoneRules || []), ...DEFAULT_BONE_ZONE_RULES];
  const excludedSet = new Set(
    (options.excludeZones || ['hidden-garment']).map((z) => BODY_ZONE_CODE[z] ?? -1)
  );

  // 1. 预计算骨骼分区编码表
  const bones = mesh.skeleton?.bones || [];
  const boneZoneCodes = new Uint8Array(bones.length);
  for (let i = 0; i < bones.length; i++) {
    boneZoneCodes[i] = matchZoneCode(bones[i]?.name || '', boneRules);
  }

  // 2. 预计算三角面所属材质分区编码（依据 geometry.groups）
  const materials = Array.isArray(mesh.material) ? mesh.material : (mesh.material ? [mesh.material] : []);
  // 若模型本身具备独立皮肤/身体材质，则自动排除外衣/裤鞋合并材质（如西施 Pants_01 / 雪初音 腰带 花），避免丝袜包住鞋面装饰
  const hasSkinMaterial = materials.some((m) => SKIN_BODY_MATERIAL_PATTERN.test(String(m?.name || '')));
  const effectiveMaterialRules = hasSkinMaterial
    ? [...materialRules, OUTER_CLOTHES_WHEN_SKIN_EXISTS_RULE]
    : materialRules;
  const groups = Array.isArray(geometry.groups) && geometry.groups.length > 0
    ? geometry.groups
    : [{ start: 0, count: triCount * 3, materialIndex: 0 }];

  const triMaterialZones = new Uint8Array(triCount);
  for (const group of groups) {
    const matName = materials[group.materialIndex]?.name || '';
    const matZone = matchZoneCode(matName, effectiveMaterialRules);
    if (matZone === BODY_ZONE_CODE.other) continue;
    const startTri = Math.floor(group.start / 3);
    const endTri = Math.min(triCount, Math.ceil((group.start + group.count) / 3));
    for (let t = startTri; t < endTri; t++) triMaterialZones[t] = matZone;
  }

  // 3. 为每个三角面分配最终通用身体分区：材质特例（鞋/外衣）优先，其次按顶点最大权重骨骼归类
  const zoneCounts = Object.fromEntries(BODY_ZONE_NAMES.map((name) => [name, 0]));
  for (let t = 0; t < triCount; t++) {
    let code = triMaterialZones[t];
    if (code === BODY_ZONE_CODE.other && skinIndices && skinWeights && boneZoneCodes.length > 0) {
      code = resolveTriangleBoneZone(t, indices, skinIndices, skinWeights, boneZoneCodes);
    }
    triZones[t] = code;
    zoneCounts[BODY_ZONE_NAMES[code]]++;
  }

  const triNeighbors = buildTriangleAdjacency(indices, triCount);
  const bvhFallbackRatio = options.bvhFallbackRatio ?? 0.06;
  // space: 'local' 输出 Three.js SkinnedMesh.applyBoneTransform 局部空间坐标（旋转角色根节点时坐标严格不变），
  // space: 'world' 输出世界空间坐标（默认，兼容既有测试与外部世界坐标查询）。
  const coordinateSpace = options.space === 'local' ? 'local' : 'world';
  // 共享骨架的 detached 模式仍需将骨架坐标转换到当前网格。普通 attached 模式下
  // matrixWorld × bindMatrixInverse 为单位矩阵，不能再把角色的平移或缩放乘一次。
  const postSkin = coordinateSpace === 'world' && mesh.bindMode === 'detached' ? mesh.matrixWorld.clone() : null;
  let morphed = null;

  function sampleWorldPositions() {
    bridge.syncPose?.();
    const influences = mesh.morphTargetInfluences;
    const targets = geometry.morphAttributes?.position;
    let source = restPositions;
    // PMX 表情和体型形变发生在蒙皮之前。只有首个非零权重才需要复制静止顶点。
    for (let i = 0; i < (targets?.length || 0); i++) {
      const weight = influences?.[i];
      if (!weight) continue;
      if (source === restPositions) {
        morphed ??= new Float32Array(restPositions.length);
        morphed.set(restPositions);
        source = morphed;
      }
      const target = targets[i].array;
      const relative = geometry.morphTargetsRelative;
      for (let j = 0; j < source.length; j++) {
        source[j] += weight * (relative ? target[j] : target[j] - restPositions[j]);
      }
    }
    const bones = skinIndices && skinWeights ? bridge.getBoneMatrices?.() : null;
    const skinned = bones?.length >= 16;
    if (coordinateSpace === 'local') {
      if (!skinned) {
        currPositions.set(source);
        return;
      }
      const bindMat = bridge.getBindMatrix?.();
      computeSkinnedPositions(source, skinIndices, skinWeights, bones, bindMat, currPositions);
      const bindInv = mesh.bindMatrixInverse?.elements || null;
      if (bindInv && bindInv.length >= 16) {
        transformPositions(currPositions, bindInv, currPositions);
      }
      return;
    }
    const inputMatrix = skinned ? bridge.getBindMatrix?.() : (mesh.matrixWorld?.elements || bridge.getBindMatrix?.());
    computeSkinnedPositions(source, skinIndices, skinWeights, bones, inputMatrix, currPositions);
    if (skinned && postSkin) {
      postSkin.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
      transformPositions(currPositions, postSkin.elements, currPositions);
    }
  }

  // 先刷新父级变换，确保量体、首帧诊断、后续 BVH 和速度使用一致的尺度。
  sampleWorldPositions();
  let modelHeight = 1.0;
  if (coordinateSpace === 'local') {
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < vertexCount; i++) {
      const y = currPositions[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    modelHeight = Number.isFinite(maxY - minY) && maxY - minY > 1e-4 ? (maxY - minY) : 1.0;
  } else {
    modelHeight = bridge.getModelHeight ? bridge.getModelHeight() : 1.0;
  }
  prevPositions.set(currPositions);
  recomputeTriangleNormals(currPositions, indices, triCount, triNormals);
  // 剔除左右腿分区中法线指向腿轴内部的内翻面（如 PMX 描边背面、双面内衬），避免拉扯误推和抖动
  const inwardFacingMask = detectInwardLegTriangles(currPositions, indices, triNormals, triZones, triCount);
  const activeTriList = [];
  for (let t = 0; t < triCount; t++) {
    if (!excludedSet.has(triZones[t]) && !inwardFacingMask[t]) {
      activeTriList.push(t);
    }
  }
  const activeTriangles = new Int32Array(activeTriList);
  const bvh = new FlatTriangleBvh(currPositions, indices, activeTriangles);

  const scratchOut = new Float32Array(7);
  const bestOut = new Float32Array(7);
  const visitedEpoch = new Int32Array(triCount);
  let currentEpoch = 0;

  /**
   * 按当前骨骼矩阵更新变形体表、表面速度、面法线与 BVH 包围盒
   * @param {number} [dt=1/60] 时间步长（秒）
   */
  function update(dt = 1 / 60) {
    prevPositions.set(currPositions);
    sampleWorldPositions();
    const invDt = dt > 1e-6 ? 1 / dt : 0;
    for (let i = 0; i < currPositions.length; i++) {
      velocities[i] = (currPositions[i] - prevPositions[i]) * invDt;
    }
    recomputeTriangleNormals(currPositions, indices, triCount, triNormals);
    bvh.refit(currPositions);
  }

  /**
   * 从 hintTriIndex 出发做 O(1) 局部三角面邻域爬山
   */
  function localTriangleWalk(px, py, pz, hintTriIndex, maxSteps) {
    let curTri = hintTriIndex;
    const b0 = curTri * 3;
    let bestDistSq = closestPointOnTriangleInto(
      px, py, pz, currPositions, indices[b0], indices[b0 + 1], indices[b0 + 2], bestOut
    );
    currentEpoch = (currentEpoch + 1) | 0;
    if (currentEpoch <= 0) {
      visitedEpoch.fill(0);
      currentEpoch = 1;
    }
    visitedEpoch[curTri] = currentEpoch;

    for (let step = 0; step < maxSteps; step++) {
      let improvedTri = -1;
      const nbBase = curTri * 3;
      // 展开检查 1 环邻居及其相邻的 2 环邻居（处理细长三角面转角）
      for (let e = 0; e < 3; e++) {
        const n1 = triNeighbors[nbBase + e];
        if (n1 < 0 || excludedSet.has(triZones[n1]) || inwardFacingMask[n1]) continue;
        if (visitedEpoch[n1] !== currentEpoch) {
          visitedEpoch[n1] = currentEpoch;
          const nb = n1 * 3;
          const dSq = closestPointOnTriangleInto(
            px, py, pz, currPositions, indices[nb], indices[nb + 1], indices[nb + 2], scratchOut
          );
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestOut.set(scratchOut);
            improvedTri = n1;
          }
        }
        const n2Base = n1 * 3;
        for (let e2 = 0; e2 < 3; e2++) {
          const n2 = triNeighbors[n2Base + e2];
          if (n2 < 0 || visitedEpoch[n2] === currentEpoch || excludedSet.has(triZones[n2]) || inwardFacingMask[n2]) continue;
          visitedEpoch[n2] = currentEpoch;
          const nb2 = n2 * 3;
          const dSq2 = closestPointOnTriangleInto(
            px, py, pz, currPositions, indices[nb2], indices[nb2 + 1], indices[nb2 + 2], scratchOut
          );
          if (dSq2 < bestDistSq) {
            bestDistSq = dSq2;
            bestOut.set(scratchOut);
            improvedTri = n2;
          }
        }
      }
      if (improvedTri < 0) break;
      curTri = improvedTri;
    }
    return curTri;
  }

  /**
   * 查询任意点到变形体表的最近点、法线、带符号距离、表面速度与身体分区
   * @param {Array<number>|Float32Array} point [x, y, z]
   * @param {object} [queryOptions]
   * @param {number} [queryOptions.hintTriIndex=-1] 上一帧绑定三角面索引（≥0 时启用 O(1) 局部爬山）
   * @param {number} [queryOptions.maxLocalSteps=6] 局部爬山最大步数
   * @param {number} [queryOptions.bvhFallbackThreshold] 局部爬山回退 BVH 的距离阈值
   * @returns {object}
   */
  function query(point, queryOptions = {}) {
    const px = point[0];
    const py = point[1];
    const pz = point[2];
    const hintTri = queryOptions.hintTriIndex ?? -1;
    const maxSteps = queryOptions.maxLocalSteps ?? 6;
    const threshold = queryOptions.bvhFallbackThreshold ?? (modelHeight * bvhFallbackRatio);
    const thresholdSq = threshold * threshold;

    let triIndex = -1;
    let usedLocalWalk = false;

    if (hintTri >= 0 && hintTri < triCount && !excludedSet.has(triZones[hintTri]) && !inwardFacingMask[hintTri]) {
      const walkedTri = localTriangleWalk(px, py, pz, hintTri, maxSteps);
      if (bestOut[6] <= thresholdSq) {
        triIndex = walkedTri;
        usedLocalWalk = true;
      }
    }

    if (triIndex < 0) {
      triIndex = bvh.findClosest(px, py, pz, currPositions, scratchOut, bestOut);
      usedLocalWalk = false;
    }

    if (triIndex < 0) {
      return {
        closestPoint: [px, py, pz],
        normal: [0, 1, 0],
        signedDistance: Infinity,
        surfaceVelocity: [0, 0, 0],
        zoneTag: 'other',
        zoneCode: BODY_ZONE_CODE.other,
        triIndex: -1,
        barycentric: [1, 0, 0],
        usedLocalWalk: false,
        confidence: 0,
      };
    }

    const qx = bestOut[0], qy = bestOut[1], qz = bestOut[2];
    const u = bestOut[3], v = bestOut[4], w = bestOut[5];
    const nBase = triIndex * 3;
    const nx = triNormals[nBase];
    const ny = triNormals[nBase + 1];
    const nz = triNormals[nBase + 2];
    const dist = Math.sqrt(bestOut[6]);
    const dotSide = (px - qx) * nx + (py - qy) * ny + (pz - qz) * nz;
    const signedDistance = dotSide >= 0 ? dist : -dist;

    const i0 = indices[nBase] * 3;
    const i1 = indices[nBase + 1] * 3;
    const i2 = indices[nBase + 2] * 3;
    const vx = velocities[i0] * u + velocities[i1] * v + velocities[i2] * w;
    const vy = velocities[i0 + 1] * u + velocities[i1 + 1] * v + velocities[i2 + 1] * w;
    const vz = velocities[i0 + 2] * u + velocities[i1 + 2] * v + velocities[i2 + 2] * w;
    const zoneCode = triZones[triIndex];

    return {
      closestPoint: [qx, qy, qz],
      normal: [nx, ny, nz],
      signedDistance,
      surfaceVelocity: [vx, vy, vz],
      zoneTag: BODY_ZONE_NAMES[zoneCode],
      zoneCode,
      triIndex,
      barycentric: [u, v, w],
      usedLocalWalk,
      // 开放网格边缘单面查询给予中等置信度，内部高置信度
      confidence: (triNeighbors[nBase] >= 0 && triNeighbors[nBase + 1] >= 0 && triNeighbors[nBase + 2] >= 0) ? 1.0 : 0.7,
    };
  }

  /**
   * 导出扁平类型化数组快照，供 Phase 3 WebGPU Storage Buffer 上传
   */
  function exportGpuBuffers() {
    return {
      vertexCount,
      triCount,
      activeTriCount: activeTriangles.length,
      currPositions,
      velocities,
      indices,
      triNormals,
      triZones,
      triNeighbors,
      bvhNodeCount: bvh.nodeCount,
      bvhMin: bvh.min,
      bvhMax: bvh.max,
      bvhLeft: bvh.left,
      bvhRight: bvh.right,
      bvhEscape: bvh.escape,
      bvhPrimitive: bvh.primitive,
    };
  }

  /** 计算左右腿鞋口顶部高度 shoeTopY（来自 in-shoe 分区）与脚踝骨骼高度 ankleY */
  function computeFootInfo() {
    const legLCode = BODY_ZONE_CODE['leg-l'];
    const legRCode = BODY_ZONE_CODE['leg-r'];
    const shoeCode = BODY_ZONE_CODE['in-shoe'];
    let sumXL = 0, cntL = 0, sumXR = 0, cntR = 0;
    for (let t = 0; t < triCount; t++) {
      const z = triZones[t];
      if (z !== legLCode && z !== legRCode) continue;
      const b = t * 3;
      const mx = (currPositions[indices[b] * 3] + currPositions[indices[b + 1] * 3] + currPositions[indices[b + 2] * 3]) / 3;
      if (z === legLCode) { sumXL += mx; cntL++; }
      else { sumXR += mx; cntR++; }
    }
    const meanXL = cntL > 0 ? sumXL / cntL : 1;
    const meanXR = cntR > 0 ? sumXR / cntR : -1;
    const midX = (meanXL + meanXR) * 0.5;
    const leftPositive = meanXL >= midX;

    let shoeTopL = -Infinity;
    let shoeTopR = -Infinity;
    for (let t = 0; t < triCount; t++) {
      if (triZones[t] !== shoeCode) continue;
      const b = t * 3;
      const i0 = indices[b] * 3, i1 = indices[b + 1] * 3, i2 = indices[b + 2] * 3;
      const mx = (currPositions[i0] + currPositions[i1] + currPositions[i2]) / 3;
      const maxY = Math.max(currPositions[i0 + 1], currPositions[i1 + 1], currPositions[i2 + 1]);
      const isLeft = leftPositive ? mx >= midX : mx <= midX;
      if (isLeft) { if (maxY > shoeTopL) shoeTopL = maxY; }
      else { if (maxY > shoeTopR) shoeTopR = maxY; }
    }

    // 从脚踝骨骼提取当前坐标系下的高度（避开 IK 辅助骨）
    const bindInv = coordinateSpace === 'local' ? (mesh.bindMatrixInverse?.elements || null) : null;
    const findAnkleY = (pattern) => {
      for (let i = 0; i < bones.length; i++) {
        const bone = bones[i];
        const bname = bone?.name || '';
        if (!pattern.test(bname) || /ik|ＩＫ|親/iu.test(bname)) continue;
        const m = bone.matrixWorld?.elements;
        if (m && m.length >= 16) {
          const wx = m[12], wy = m[13], wz = m[14];
          if (bindInv && bindInv.length >= 16) {
            return bindInv[1] * wx + bindInv[5] * wy + bindInv[9] * wz + bindInv[13];
          }
          return wy;
        }
        if (bone.position && Number.isFinite(bone.position.y)) return bone.position.y;
      }
      return null;
    };
    const ankleL = findAnkleY(/左足首|left.?ankle|left.?foot|foot_l/iu);
    const ankleR = findAnkleY(/右足首|right.?ankle|right.?foot|foot_r/iu);
    return {
      left: { shoeTopY: Number.isFinite(shoeTopL) ? shoeTopL : null, ankleY: ankleL },
      right: { shoeTopY: Number.isFinite(shoeTopR) ? shoeTopR : null, ankleY: ankleR },
    };
  }

  return {
    vertexCount,
    triCount,
    activeTriCount: activeTriangles.length,
    activeTriangles,
    get footInfo() { return computeFootInfo(); },
    modelHeight,
    zoneCounts,
    currPositions,
    velocities,
    indices,
    triNormals,
    triZones,
    triNeighbors,
    update,
    query,
    exportGpuBuffers,
  };
}

/**
 * 依据三角面 3 个顶点的主导蒙皮权重投票决定骨骼分区
 */
function resolveTriangleBoneZone(triIndex, indices, skinIndices, skinWeights, boneZoneCodes) {
  const b = triIndex * 3;
  const scores = new Float32Array(BODY_ZONE_NAMES.length);
  for (let corner = 0; corner < 3; corner++) {
    const vIdx = indices[b + corner] * 4;
    for (let k = 0; k < 4; k++) {
      const w = skinWeights[vIdx + k];
      if (w <= 1e-4) continue;
      const boneIdx = skinIndices[vIdx + k];
      if (boneIdx < boneZoneCodes.length) {
        const z = boneZoneCodes[boneIdx];
        if (z !== BODY_ZONE_CODE.other) scores[z] += w;
      }
    }
  }
  let bestZone = BODY_ZONE_CODE.other;
  let bestScore = 0;
  for (let z = 1; z < scores.length; z++) {
    if (scores[z] > bestScore) {
      bestScore = scores[z];
      bestZone = z;
    }
  }
  return bestZone;
}

/** 仿射变换支持原位写入，便于共享骨架和普通网格复用。 */
function transformPositions(rest, matrix, out) {
  for (let i = 0; i < rest.length / 3; i++) {
    const v3 = i * 3;
    const rx = rest[v3], ry = rest[v3 + 1], rz = rest[v3 + 2];
    out[v3] = matrix[0] * rx + matrix[4] * ry + matrix[8] * rz + matrix[12];
    out[v3 + 1] = matrix[1] * rx + matrix[5] * ry + matrix[9] * rz + matrix[13];
    out[v3 + 2] = matrix[2] * rx + matrix[6] * ry + matrix[10] * rz + matrix[14];
  }
}

/**
 * CPU 线性蒙皮变形（与 Three.js SkinnedMesh 顶点着色器一致：v_world = sum(w_k * boneMatrix_k * bindMatrix * v_rest)）
 */
function computeSkinnedPositions(rest, skinIndices, skinWeights, boneMatrices, bindMatrix, out) {
  const vertexCount = rest.length / 3;
  const hasBind = Boolean(bindMatrix && bindMatrix.length >= 16);
  const hasSkin = Boolean(skinIndices && skinWeights && boneMatrices && boneMatrices.length >= 16);

  if (!hasSkin) {
    if (!hasBind) {
      out.set(rest);
      return;
    }
    transformPositions(rest, bindMatrix, out);
    return;
  }

  const maxBone = Math.floor(boneMatrices.length / 16);
  for (let i = 0; i < vertexCount; i++) {
    const v3 = i * 3;
    const v4 = i * 4;
    const rawX = rest[v3];
    const rawY = rest[v3 + 1];
    const rawZ = rest[v3 + 2];
    // 先将静止顶点经 bindMatrix 变换到绑定世界空间，再应用骨骼矩阵
    const rx = hasBind ? (bindMatrix[0] * rawX + bindMatrix[4] * rawY + bindMatrix[8] * rawZ + bindMatrix[12]) : rawX;
    const ry = hasBind ? (bindMatrix[1] * rawX + bindMatrix[5] * rawY + bindMatrix[9] * rawZ + bindMatrix[13]) : rawY;
    const rz = hasBind ? (bindMatrix[2] * rawX + bindMatrix[6] * rawY + bindMatrix[10] * rawZ + bindMatrix[14]) : rawZ;
    let ox = 0, oy = 0, oz = 0, totalW = 0;

    for (let k = 0; k < 4; k++) {
      const w = skinWeights[v4 + k];
      if (w <= 1e-6) continue;
      const bIdx = skinIndices[v4 + k];
      if (bIdx >= maxBone) continue;
      const m = bIdx * 16;
      ox += (boneMatrices[m] * rx + boneMatrices[m + 4] * ry + boneMatrices[m + 8] * rz + boneMatrices[m + 12]) * w;
      oy += (boneMatrices[m + 1] * rx + boneMatrices[m + 5] * ry + boneMatrices[m + 9] * rz + boneMatrices[m + 13]) * w;
      oz += (boneMatrices[m + 2] * rx + boneMatrices[m + 6] * ry + boneMatrices[m + 10] * rz + boneMatrices[m + 14]) * w;
      totalW += w;
    }

    if (totalW > 1e-5) {
      const inv = 1 / totalW;
      out[v3] = ox * inv;
      out[v3 + 1] = oy * inv;
      out[v3 + 2] = oz * inv;
    } else {
      out[v3] = rx;
      out[v3 + 1] = ry;
      out[v3 + 2] = rz;
    }
  }
}

/**
 * 检测左右腿分区中法线明显指向腿轴内部的内翻面（如 PMX 描边背面、双面内衬），
 * 仅在真实立体腿部（存在明显径向厚度）时剔除，不影响平面测试网格。
 */
function detectInwardLegTriangles(positions, indices, triNormals, triZones, triCount) {
  const mask = new Uint8Array(triCount);
  const legCodes = [BODY_ZONE_CODE['leg-l'], BODY_ZONE_CODE['leg-r']];
  const BINS = 16;
  for (const code of legCodes) {
    let count = 0;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let t = 0; t < triCount; t++) {
      if (triZones[t] !== code) continue;
      const b = t * 3;
      const i0 = indices[b] * 3, i1 = indices[b + 1] * 3, i2 = indices[b + 2] * 3;
      const my = (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3;
      const mz = (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3;
      if (my < minY) minY = my;
      if (my > maxY) maxY = my;
      if (mz < minZ) minZ = mz;
      if (mz > maxZ) maxZ = mz;
      count++;
    }
    if (count < 24 || maxZ - minZ < 1e-3 || maxY - minY < 1e-4) continue;

    // 按高度分 16 段计算各段局部腿轴中心，避免 S 形弯曲腿型的正常外侧腿皮被全局中心误杀
    const sumX = new Float64Array(BINS);
    const sumZ = new Float64Array(BINS);
    const cnt = new Int32Array(BINS);
    const spanY = maxY - minY;
    for (let t = 0; t < triCount; t++) {
      if (triZones[t] !== code) continue;
      const b = t * 3;
      const i0 = indices[b] * 3, i1 = indices[b + 1] * 3, i2 = indices[b + 2] * 3;
      const mx = (positions[i0] + positions[i1] + positions[i2]) / 3;
      const my = (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3;
      const mz = (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3;
      const bin = Math.min(BINS - 1, Math.max(0, Math.floor(((my - minY) / spanY) * BINS)));
      sumX[bin] += mx;
      sumZ[bin] += mz;
      cnt[bin]++;
    }
    const cxBin = new Float64Array(BINS);
    const czBin = new Float64Array(BINS);
    for (let i = 0; i < BINS; i++) {
      if (cnt[i] > 0) {
        cxBin[i] = sumX[i] / cnt[i];
        czBin[i] = sumZ[i] / cnt[i];
      }
    }
    for (let i = 0; i < BINS; i++) {
      if (cnt[i] > 0) continue;
      let nearest = -1;
      for (let d = 1; d < BINS; d++) {
        if (i - d >= 0 && cnt[i - d] > 0) { nearest = i - d; break; }
        if (i + d < BINS && cnt[i + d] > 0) { nearest = i + d; break; }
      }
      if (nearest >= 0) { cxBin[i] = cxBin[nearest]; czBin[i] = czBin[nearest]; }
    }

    for (let t = 0; t < triCount; t++) {
      if (triZones[t] !== code) continue;
      // 跳过脚底 12% 高度区域及近似水平面（脚底/足弓/脚背），防止误剔除脚底三角面
      if (Math.abs(triNormals[t * 3 + 1]) > 0.55) continue;
      const b = t * 3;
      const i0 = indices[b] * 3, i1 = indices[b + 1] * 3, i2 = indices[b + 2] * 3;
      const mx = (positions[i0] + positions[i1] + positions[i2]) / 3;
      const my = (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3;
      if (my < minY + spanY * 0.12) continue;
      const mz = (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3;
      const bin = Math.min(BINS - 1, Math.max(0, Math.floor(((my - minY) / spanY) * BINS)));
      const rx = mx - cxBin[bin];
      const rz = mz - czBin[bin];
      const rLen = Math.hypot(rx, rz);
      if (rLen < 1e-5) continue;
      const dot = (rx * triNormals[b] + rz * triNormals[b + 2]) / rLen;
      if (dot < -0.35) mask[t] = 1;
    }
  }
  return mask;
}

/**
 * 批量重算三角面单位外法线
 */
function recomputeTriangleNormals(positions, indices, triCount, outNormals) {
  for (let t = 0; t < triCount; t++) {
    const b = t * 3;
    const i0 = indices[b] * 3;
    const i1 = indices[b + 1] * 3;
    const i2 = indices[b + 2] * 3;
    const e1x = positions[i1] - positions[i0];
    const e1y = positions[i1 + 1] - positions[i0 + 1];
    const e1z = positions[i1 + 2] - positions[i0 + 2];
    const e2x = positions[i2] - positions[i0];
    const e2y = positions[i2 + 1] - positions[i0 + 1];
    const e2z = positions[i2 + 2] - positions[i0 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      const inv = 1 / len;
      outNormals[b] = nx * inv;
      outNormals[b + 1] = ny * inv;
      outNormals[b + 2] = nz * inv;
    } else {
      outNormals[b] = 0;
      outNormals[b + 1] = 1;
      outNormals[b + 2] = 0;
    }
  }
}
