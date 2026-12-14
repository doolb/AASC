// MMD-AR 通用 MD 裁片编辑、自动量体与缝线装配模块（纯 ESM，零全局污染）
// 职责：管理 PatternDocument 校验/历史/序列化、基于 BodyCollider 通用身体分区的自动量体裁片生成、
// 模拟网格构建、图着色约束分组（面向 WebGPU Compute）与按弧长缝线配对。

import { BODY_ZONE_CODE } from './md-body-collider.mjs';

export const PATTERN_DOC_VERSION = 1;

// 袜口高度预设（相对于腿部分区高度 [minY, maxY] 的比例；pantyhose 额外延展至骨盆腰部连裤袜）
export const STOCKING_HEIGHT_PRESETS = Object.freeze({
  calf: { label: '膝下袜', bottomRatio: 0.04, cuffRatio: 0.44, includeWaist: false },
  overknee: { label: '过膝袜', bottomRatio: 0.04, cuffRatio: 0.68, includeWaist: false },
  thigh: { label: '大腿袜', bottomRatio: 0.04, cuffRatio: 0.86, includeWaist: false },
  pantyhose: { label: '连裤袜（含腰臀）', bottomRatio: 0.04, cuffRatio: 0.96, includeWaist: true },
});

/**
 * 创建基于 JSON 快照的裁片编辑历史（撤销/重做，上限默认 100 步）
 * @param {object} initialDoc 初始 PatternDocument
 * @param {number} [limit=100] 最大历史步数
 * @returns {object}
 */
export function createPatternHistory(initialDoc, limit = 100) {
  const clone = (doc) => JSON.parse(JSON.stringify(doc));
  const stack = [clone(initialDoc)];
  let cursor = 0;

  return {
    current: () => clone(stack[cursor]),
    canUndo: () => cursor > 0,
    canRedo: () => cursor < stack.length - 1,
    size: () => stack.length,
    cursor: () => cursor,
    push(nextDoc) {
      stack.splice(cursor + 1);
      stack.push(clone(nextDoc));
      if (stack.length > limit) {
        stack.shift();
      }
      cursor = stack.length - 1;
      return clone(stack[cursor]);
    },
    undo() {
      if (cursor > 0) cursor--;
      return clone(stack[cursor]);
    },
    redo() {
      if (cursor < stack.length - 1) cursor++;
      return clone(stack[cursor]);
    },
  };
}

/**
 * 校验 PatternDocument 基本合法性
 * @param {object} doc
 */
export function validatePatternDocument(doc) {
  if (!doc || typeof doc !== 'object') throw new Error('PatternDocument 不能为空');
  if (doc.version !== PATTERN_DOC_VERSION) {
    throw new Error(`不支持的 PatternDocument 版本：${doc.version}`);
  }
  if (!Array.isArray(doc.panels) || doc.panels.length === 0) {
    throw new Error('PatternDocument 至少需要一块裁片');
  }
  const shrink = Number(doc.shrinkRatio ?? 0.9);
  if (!Number.isFinite(shrink) || shrink <= 0.4 || shrink > 1.3) {
    throw new Error(`预张力 shrinkRatio 超出合理范围：${doc.shrinkRatio}`);
  }
  const panelIds = new Set();
  for (const panel of doc.panels) {
    if (!panel?.id || panelIds.has(panel.id)) {
      throw new Error(`裁片标识无效或重复：${panel?.id}`);
    }
    panelIds.add(panel.id);
    if ((panel.cols | 0) < 2 || (panel.rows | 0) < 2) {
      throw new Error(`裁片 ${panel.id} 网格细分至少为 2x2`);
    }
  }
  for (const seam of doc.seams || []) {
    if (!panelIds.has(seam.panelA) || !panelIds.has(seam.panelB)) {
      throw new Error(`缝线引用了不存在的裁片：${seam.panelA} -> ${seam.panelB}`);
    }
  }
}

/**
 * 序列化与反序列化 PatternDocument（带校验）
 */
export function serializePatternDocument(doc) {
  validatePatternDocument(doc);
  return JSON.stringify(doc);
}

export function deserializePatternDocument(jsonText) {
  let doc;
  try {
    doc = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`解析 PatternDocument JSON 失败：${error.message}`);
  }
  validatePatternDocument(doc);
  return doc;
}

/**
 * 从 BodyCollider 的指定腿部分区沿 Y 轴切片测量每层中心与半径
 * @param {object} collider createBodyCollider 实例
 * @param {number} zoneCode BODY_ZONE_CODE['leg-l'] 或 'leg-r'
 * @param {number} rows 纵向分段数
 * @param {number} bottomRatio 底部起算比例
 * @param {number} cuffRatio 顶部袜口比例
 * @returns {Array<{ y: number, cx: number, cz: number, radius: number }>}
 */
function measureLegSlices(collider, zoneCode, rows, bottomRatio, cuffRatio) {
  const pos = collider.currPositions;
  const idx = collider.indices;
  const zones = collider.triZones;
  const seen = new Uint8Array(collider.vertexCount);
  const verts = [];

  let minY = Infinity;
  let maxY = -Infinity;
  for (let t = 0; t < collider.triCount; t++) {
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

  if (verts.length < 6 || !Number.isFinite(minY) || maxY - minY < 1e-4) {
    return null;
  }

  const legHeight = maxY - minY;
  const yStart = minY + legHeight * bottomRatio;
  const yEnd = minY + legHeight * cuffRatio;
  const bandHalf = Math.max((yEnd - yStart) / Math.max(rows, 1) * 0.75, legHeight * 0.03);
  const slices = [];

  for (let r = 0; r <= rows; r++) {
    const y = yStart + ((yEnd - yStart) * r) / rows;
    let sumX = 0;
    let sumZ = 0;
    let count = 0;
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
      let sumR = 0;
      let maxR = 0;
      for (let i = 0; i < verts.length; i++) {
        const v3 = verts[i] * 3;
        if (Math.abs(pos[v3 + 1] - y) <= bandHalf) {
          const dist = Math.hypot(pos[v3] - cx, pos[v3 + 2] - cz);
          sumR += dist;
          if (dist > maxR) maxR = dist;
        }
      }
      // 使用平均半径与最大半径加权，避免单侧突出或凹陷导致初始网格穿模
      const radius = Math.max(legHeight * 0.04, (sumR / count) * 0.65 + maxR * 0.35);
      slices.push({ y, cx, cz, radius, valid: true });
    } else {
      slices.push({ y, cx: 0, cz: 0, radius: 0, valid: false });
    }
  }

  // 对空切片用最近有效切片插值平滑
  const validIndices = slices.map((s, i) => (s.valid ? i : -1)).filter((i) => i >= 0);
  if (validIndices.length === 0) return null;
  for (let i = 0; i < slices.length; i++) {
    if (slices[i].valid) continue;
    let prev = validIndices[0];
    let next = validIndices[validIndices.length - 1];
    for (const vi of validIndices) {
      if (vi < i) prev = vi;
      if (vi > i) {
        next = vi;
        break;
      }
    }
    const span = next - prev;
    const t = span > 0 ? (i - prev) / span : 0;
    slices[i].cx = slices[prev].cx + (slices[next].cx - slices[prev].cx) * t;
    slices[i].cz = slices[prev].cz + (slices[next].cz - slices[prev].cz) * t;
    slices[i].radius = slices[prev].radius + (slices[next].radius - slices[prev].radius) * t;
  }

  return slices.map(({ y, cx, cz, radius }) => ({ y, cx, cz, radius }));
}

/**
 * 基于 BodyCollider 自动量体生成左右腿各 2 片（前/后）对称过膝袜 MD 裁片文档
 * @param {object} collider createBodyCollider 实例
 * @param {object} [options]
 * @param {string} [options.preset='overknee'] 高度预设（'calf' | 'overknee' | 'thigh'）
 * @param {number} [options.cuffRatio] 自定义袜口高度比例（覆盖 preset）
 * @param {number} [options.shrinkRatio=0.88] 纬向预张力（越小越紧，建议 0.84~0.94）
 * @param {number} [options.cols=8] 单片横向网格列数
 * @param {number} [options.rows=18] 单片纵向网格行数
 * @returns {object} PatternDocument
 */
export function createOverKneeStockingPattern(collider, options = {}) {
  const presetInfo = STOCKING_HEIGHT_PRESETS[options.preset || 'overknee'] || STOCKING_HEIGHT_PRESETS.overknee;
  const bottomRatio = options.bottomRatio ?? presetInfo.bottomRatio;
  const cuffRatio = options.cuffRatio ?? presetInfo.cuffRatio;
  const shrinkRatio = options.shrinkRatio ?? 0.88;
  const cols = Math.max(4, Math.round(options.cols ?? 8));
  const rows = Math.max(6, Math.round(options.rows ?? 18));

  const panels = [];
  const seams = [];
  const elasticEdges = [];
  const legDefs = [
    { id: 'left', zone: 'leg-l', code: BODY_ZONE_CODE['leg-l'] },
    { id: 'right', zone: 'leg-r', code: BODY_ZONE_CODE['leg-r'] },
  ];

  for (const leg of legDefs) {
    const slices = measureLegSlices(collider, leg.code, rows, bottomRatio, cuffRatio);
    if (!slices) continue;

    // 前片覆盖角度 [-PI/2, +PI/2]（+Z 朝前），后片覆盖角度 [+PI/2, +3PI/2]（-Z 朝后）
    // 两片在左右两侧（-PI/2 与 +PI/2）通过缝线收紧闭合
    const frontId = `${leg.id}-front`;
    const backId = `${leg.id}-back`;

    panels.push({
      id: frontId,
      side: leg.id,
      zone: leg.zone,
      cols,
      rows,
      placement: { kind: 'cylinder-arc', angleStart: -Math.PI * 0.5, angleEnd: Math.PI * 0.5, radialClearance: 1.08, slices },
    });
    panels.push({
      id: backId,
      side: leg.id,
      zone: leg.zone,
      cols,
      rows,
      placement: { kind: 'cylinder-arc', angleStart: Math.PI * 0.5, angleEnd: Math.PI * 1.5, radialClearance: 1.08, slices },
    });

    // 右侧缝线：front 右边(col=cols) 缝合到 back 左边(col=0)
    seams.push({
      id: `${leg.id}-seam-a`,
      panelA: frontId,
      edgeA: 'right',
      panelB: backId,
      edgeB: 'left',
      reverse: false,
    });
    // 左侧缝线：front 左边(col=0) 缝合到 back 右边(col=cols)
    seams.push({
      id: `${leg.id}-seam-b`,
      panelA: frontId,
      edgeA: 'left',
      panelB: backId,
      edgeB: 'right',
      reverse: false,
    });

    // 顶部袜口弹性边（高预张力 + 后续用于压痕与卷边）
    elasticEdges.push({ id: `${leg.id}-cuff-front`, panelId: frontId, edge: 'top', stiffness: 1.4, shrink: shrinkRatio * 0.96 });
    elasticEdges.push({ id: `${leg.id}-cuff-back`, panelId: backId, edge: 'top', stiffness: 1.4, shrink: shrinkRatio * 0.96 });
  }

  if (panels.length === 0) {
    throw new Error('未能从当前角色体表代理识别到左右腿分区，无法自动量体生成过膝袜裁片');
  }

  return {
    version: PATTERN_DOC_VERSION,
    units: 'scene',
    fitMode: 'tight',
    layerOrder: 2,
    shrinkRatio,
    hosieryExtras: { enabled: true, anchorInShoe: true },
    panels,
    seams,
    elasticEdges,
  };
}

/**
 * 提取裁片某条边界的有序顶点索引列表（从起端到末端）
 */
function getPanelEdgeVertices(panelMeta, edgeName) {
  const { startVertex, cols, rows } = panelMeta;
  const stride = cols + 1;
  const list = [];
  const builders = {
    left: () => { for (let r = 0; r <= rows; r++) list.push(startVertex + r * stride); },
    right: () => { for (let r = 0; r <= rows; r++) list.push(startVertex + r * stride + cols); },
    bottom: () => { for (let c = 0; c <= cols; c++) list.push(startVertex + c); },
    top: () => { for (let c = 0; c <= cols; c++) list.push(startVertex + rows * stride + c); },
  };
  const fn = builders[edgeName];
  if (!fn) throw new Error(`未知裁片边界名：${edgeName}`);
  fn();
  return list;
}

/**
 * 计算折线各顶点的归一化弧长数组（0 ~ 1）
 */
function computeNormalizedArcLengths(vertexIds, positions) {
  const n = vertexIds.length;
  const cum = new Float32Array(n);
  let total = 0;
  for (let i = 1; i < n; i++) {
    const a = vertexIds[i - 1] * 3;
    const b = vertexIds[i] * 3;
    total += Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]);
    cum[i] = total;
  }
  if (total > 1e-6) {
    for (let i = 1; i < n; i++) cum[i] /= total;
  } else {
    for (let i = 1; i < n; i++) cum[i] = i / Math.max(1, n - 1);
  }
  return { cum, total };
}

/**
 * 贪心图着色：将约束边拆分为若干组，确保同组内任意两条约束不共享顶点（供 WebGPU 并行求解）
 * @param {Array<{ a: number, b: number, restLen: number, compliance: number, kind: number }>} constraints
 * @param {number} vertexCount
 * @returns {Array<{ a: Int32Array, b: Int32Array, restLen: Float32Array, compliance: Float32Array, kind: Uint8Array }>}
 */
export function buildConstraintColorGroups(constraints, vertexCount) {
  const usedInColor = [];
  const buckets = [];

  for (let i = 0; i < constraints.length; i++) {
    const c = constraints[i];
    let colorIdx = -1;
    for (let g = 0; g < usedInColor.length; g++) {
      if (!usedInColor[g][c.a] && !usedInColor[g][c.b]) {
        colorIdx = g;
        break;
      }
    }
    if (colorIdx < 0) {
      colorIdx = usedInColor.length;
      usedInColor.push(new Uint8Array(vertexCount));
      buckets.push([]);
    }
    usedInColor[colorIdx][c.a] = 1;
    usedInColor[colorIdx][c.b] = 1;
    buckets[colorIdx].push(c);
  }

  return buckets.map((list) => {
    const n = list.length;
    const a = new Int32Array(n);
    const b = new Int32Array(n);
    const restLen = new Float32Array(n);
    const compliance = new Float32Array(n);
    const kind = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      a[i] = list[i].a;
      b[i] = list[i].b;
      restLen[i] = list[i].restLen;
      compliance[i] = list[i].compliance;
      kind[i] = list[i].kind;
    }
    return { count: n, a, b, restLen, compliance, kind };
  });
}

/**
 * 将 PatternDocument 装配为可求解的 GarmentInstance
 * @param {object} patternDoc
 * @param {object} [collider] 可选 BodyCollider（用于识别鞋内锚定区与初始体表绑定）
 * @returns {object} GarmentInstance
 */
export function buildGarmentFromPattern(patternDoc, collider = null) {
  validatePatternDocument(patternDoc);
  const shrinkRatio = patternDoc.shrinkRatio ?? 0.88;
  const positionsList = [];
  const rest2dList = [];
  const uvsList = [];
  const indicesList = [];
  const panelMetaMap = new Map();
  const rawConstraints = [];
  const warnings = [];

  let vertexCursor = 0;

  // 1. 生成每块裁片的初始 3D 摆放坐标、2D 静止坐标（含纬向预张力）及三角面
  for (const panel of patternDoc.panels) {
    const cols = panel.cols | 0;
    const rows = panel.rows | 0;
    const stride = cols + 1;
    const startVertex = vertexCursor;
    panelMetaMap.set(panel.id, { id: panel.id, startVertex, cols, rows, zone: panel.zone || 'other' });

    const placement = panel.placement;
    for (let r = 0; r <= rows; r++) {
      const vCoord = r / rows;
      const slice = placement?.slices?.[r] || { y: vCoord, cx: 0, cz: 0, radius: 0.1 };
      const arcSpan = (placement?.angleEnd ?? Math.PI) - (placement?.angleStart ?? 0);
      const radialScale = placement?.radialClearance ?? 1.06;
      const effRadius = slice.radius * radialScale;
      const restWidth = Math.abs(arcSpan) * slice.radius * shrinkRatio;

      for (let c = 0; c <= cols; c++) {
        const uCoord = c / cols;
        if (placement?.kind === 'cylinder-arc') {
          const theta = placement.angleStart + arcSpan * uCoord;
          // 约定 theta=0 朝 +Z（正前方），theta=+PI/2 朝 +X
          const x = slice.cx + Math.sin(theta) * effRadius;
          const z = slice.cz + Math.cos(theta) * effRadius;
          positionsList.push(x, slice.y, z);
        } else {
          // 通用平面裁片摆放回退
          const origin = placement?.origin || [0, 0, 0];
          const w = placement?.width ?? 0.3;
          const h = placement?.height ?? 0.4;
          positionsList.push(origin[0] + (uCoord - 0.5) * w, origin[1] + vCoord * h, origin[2]);
        }
        rest2dList.push((uCoord - 0.5) * restWidth, slice.y);
        uvsList.push(uCoord, vCoord);
        vertexCursor++;
      }
    }

    // 生成三角面与经/纬/剪切约束
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i00 = startVertex + r * stride + c;
        const i10 = i00 + 1;
        const i01 = i00 + stride;
        const i11 = i01 + 1;
        indicesList.push(i00, i10, i11, i00, i11, i01);

        // 纬向（横向）距离约束
        push2dConstraint(rawConstraints, rest2dList, i00, i10, 0.0002, 0);
        // 经向（纵向）距离约束
        push2dConstraint(rawConstraints, rest2dList, i00, i01, 0.00015, 1);
        // 剪切（对角）约束
        push2dConstraint(rawConstraints, rest2dList, i00, i11, 0.0008, 2);
        push2dConstraint(rawConstraints, rest2dList, i10, i01, 0.0008, 2);
        if (c === cols - 1) push2dConstraint(rawConstraints, rest2dList, i10, i11, 0.00015, 1);
        if (r === rows - 1) push2dConstraint(rawConstraints, rest2dList, i01, i11, 0.0002, 0);
      }
    }
  }

  const vertexCount = vertexCursor;
  const positions = new Float32Array(positionsList);
  const restPositions = new Float32Array(positions);
  const prevPositions = new Float32Array(positions);
  const velocities = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(uvsList);
  const indices = new Uint32Array(indicesList);

  // 2. 弹性边界增强约束（袜口/腰头/腿口/下围/肩带统一机制）
  const elasticVertexMask = new Uint8Array(vertexCount);
  for (const elastic of patternDoc.elasticEdges || []) {
    const meta = panelMetaMap.get(elastic.panelId);
    if (!meta) continue;
    const edgeVerts = getPanelEdgeVertices(meta, elastic.edge);
    const shrink = elastic.shrink ?? shrinkRatio;
    for (let i = 0; i < edgeVerts.length; i++) elasticVertexMask[edgeVerts[i]] = 1;
    for (let i = 0; i < edgeVerts.length - 1; i++) {
      const a = edgeVerts[i];
      const b = edgeVerts[i + 1];
      const baseLen = Math.hypot(rest2dList[b * 2] - rest2dList[a * 2], rest2dList[b * 2 + 1] - rest2dList[a * 2 + 1]);
      rawConstraints.push({
        a,
        b,
        restLen: baseLen * (shrink / Math.max(shrinkRatio, 0.1)),
        compliance: 0.00005 / Math.max(elastic.stiffness ?? 1, 0.1),
        kind: 3,
      });
    }
  }

  // 3. 按归一化弧长匹配缝线（支持不同点数边 + 自动检测反向告警）
  const seamPairsA = [];
  const seamPairsB = [];
  const seamInitialDist = [];
  for (const seam of patternDoc.seams || []) {
    const metaA = panelMetaMap.get(seam.panelA);
    const metaB = panelMetaMap.get(seam.panelB);
    const edgeA = getPanelEdgeVertices(metaA, seam.edgeA);
    const edgeB = getPanelEdgeVertices(metaB, seam.edgeB);
    if (seam.reverse) edgeB.reverse();

    // 检测缝合起点到终点方向是否明显交叉翻转
    const aStart = edgeA[0] * 3;
    const aEnd = edgeA[edgeA.length - 1] * 3;
    const bStart = edgeB[0] * 3;
    const bEnd = edgeB[edgeB.length - 1] * 3;
    const directDist =
      Math.hypot(positions[aStart] - positions[bStart], positions[aStart + 1] - positions[bStart + 1], positions[aStart + 2] - positions[bStart + 2]) +
      Math.hypot(positions[aEnd] - positions[bEnd], positions[aEnd + 1] - positions[bEnd + 1], positions[aEnd + 2] - positions[bEnd + 2]);
    const crossDist =
      Math.hypot(positions[aStart] - positions[bEnd], positions[aStart + 1] - positions[bEnd + 1], positions[aStart + 2] - positions[bEnd + 2]) +
      Math.hypot(positions[aEnd] - positions[bStart], positions[aEnd + 1] - positions[bStart + 1], positions[aEnd + 2] - positions[bStart + 2]);
    if (crossDist + 1e-4 < directDist * 0.85) {
      warnings.push(`缝线 ${seam.id || `${seam.panelA}-${seam.panelB}`} 可能存在方向翻转`);
    }

    const arcA = computeNormalizedArcLengths(edgeA, positions);
    const arcB = computeNormalizedArcLengths(edgeB, positions);

    // 将较密的一侧映射到较疏的一侧，确保每点都参与缝合
    const mapFromA = edgeA.length >= edgeB.length;
    const src = mapFromA ? edgeA : edgeB;
    const dst = mapFromA ? edgeB : edgeA;
    const srcArc = mapFromA ? arcA.cum : arcB.cum;
    const dstArc = mapFromA ? arcB.cum : arcA.cum;

    for (let i = 0; i < src.length; i++) {
      const targetS = srcArc[i];
      let bestJ = 0;
      let bestDiff = Infinity;
      for (let j = 0; j < dst.length; j++) {
        const diff = Math.abs(dstArc[j] - targetS);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestJ = j;
        }
      }
      const va = mapFromA ? src[i] : dst[bestJ];
      const vb = mapFromA ? dst[bestJ] : src[i];
      seamPairsA.push(va);
      seamPairsB.push(vb);
      const dist = Math.hypot(
        positions[va * 3] - positions[vb * 3],
        positions[va * 3 + 1] - positions[vb * 3 + 1],
        positions[va * 3 + 2] - positions[vb * 3 + 2]
      );
      seamInitialDist.push(dist);
    }
  }

  // 4. 计算逆质量与鞋内锚定掩码
  const invMass = new Float32Array(vertexCount).fill(1.0);
  const pinnedMask = new Uint8Array(vertexCount);
  const hintTriIndices = new Int32Array(vertexCount).fill(-1);
  const surfaceBindings = new Float32Array(vertexCount * 3); // [u, v, w]

  if (collider) {
    const anchorInShoe = Boolean(patternDoc.hosieryExtras?.anchorInShoe);
    for (let i = 0; i < vertexCount; i++) {
      const hit = collider.query([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]);
      hintTriIndices[i] = hit.triIndex;
      surfaceBindings[i * 3] = hit.barycentric[0];
      surfaceBindings[i * 3 + 1] = hit.barycentric[1];
      surfaceBindings[i * 3 + 2] = hit.barycentric[2];
      if (anchorInShoe && hit.zoneCode === BODY_ZONE_CODE['in-shoe']) {
        pinnedMask[i] = 1;
        invMass[i] = 0;
      }
    }
  }

  const colorGroups = buildConstraintColorGroups(rawConstraints, vertexCount);

  return {
    id: patternDoc.id || `garment-${Date.now()}`,
    fitMode: patternDoc.fitMode || 'tight',
    layerOrder: patternDoc.layerOrder ?? 2,
    shrinkRatio,
    vertexCount,
    triCount: indices.length / 3,
    positions,
    restPositions,
    prevPositions,
    velocities,
    uvs,
    indices,
    invMass,
    pinnedMask,
    elasticVertexMask,
    hintTriIndices,
    surfaceBindings,
    colorGroups,
    seams: {
      count: seamPairsA.length,
      a: new Int32Array(seamPairsA),
      b: new Int32Array(seamPairsB),
      initialDist: new Float32Array(seamInitialDist),
    },
    warnings,
    state: {
      stretch: new Float32Array(vertexCount).fill(1.0),
      airGap: new Float32Array(vertexCount),
      pressure: new Float32Array(vertexCount),
      wetness: new Float32Array(vertexCount),
      integrity: new Float32Array(vertexCount).fill(1.0),
      visibleMask: new Uint8Array(vertexCount).fill(1),
    },
  };
}

function push2dConstraint(list, rest2d, a, b, compliance, kind) {
  const restLen = Math.hypot(rest2d[b * 2] - rest2d[a * 2], rest2d[b * 2 + 1] - rest2d[a * 2 + 1]);
  if (restLen > 1e-6) {
    list.push({ a, b, restLen, compliance, kind });
  }
}
