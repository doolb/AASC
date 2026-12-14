'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ADAPTER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-cloth-adapter.mjs')).href;
const COLLIDER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-body-collider.mjs')).href;
const SIWA_HOSIERY_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-siwa-hosiery.mjs')).href;
const MMD_PARSER_URL = pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/libs/mmdparser.module.js')).href;

const MIYA_PMX = path.join(
  PROJECT_ROOT,
  '3rd/mmd-ar-test/model-cache/ca07d84b494577f5dab90d71465bc08e01ec036fe66278a2393313b6febf56c6/mmd/miya/miya.pmx'
);
const SNOWMIKU_PMX = '/mnt/mmd/pmx/雪初音-全-次标准-调整骨.pmx';

function makeIdentityMat4() {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

async function loadPmxAsMesh(pmxPath) {
  const { Parser } = await import(MMD_PARSER_URL);
  const bytes = fs.readFileSync(pmxPath);
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const pmx = new Parser().parsePmx(arrayBuffer, true);
  const vCount = pmx.vertices.length;
  const positions = new Float32Array(vCount * 3);
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) {
    const v = pmx.vertices[i];
    positions[i * 3] = v.position[0];
    positions[i * 3 + 1] = v.position[1];
    positions[i * 3 + 2] = v.position[2];
    for (let k = 0; k < 4; k++) {
      skinIndices[i * 4 + k] = Math.max(0, v.skinIndices?.[k] ?? 0);
      skinWeights[i * 4 + k] = v.skinWeights?.[k] ?? 0;
    }
  }
  const faceCount = pmx.faces.length;
  const indices = new Uint32Array(faceCount * 3);
  for (let f = 0; f < faceCount; f++) {
    const tri = pmx.faces[f].indices;
    indices[f * 3] = tri[0];
    indices[f * 3 + 1] = tri[1];
    indices[f * 3 + 2] = tri[2];
  }
  const groups = [];
  const materials = [];
  let cursor = 0;
  for (let m = 0; m < pmx.materials.length; m++) {
    const mat = pmx.materials[m];
    groups.push({ start: cursor, count: mat.faceCount * 3, materialIndex: m });
    materials.push({ name: mat.name || mat.englishName || `mat_${m}` });
    cursor += mat.faceCount * 3;
  }
  const bones = pmx.bones.map((b) => ({ name: b.name || b.englishName || '' }));
  const boneMatrices = new Float32Array(bones.length * 16);
  const id = makeIdentityMat4();
  for (let i = 0; i < bones.length; i++) boneMatrices.set(id, i * 16);

  return {
    isSkinnedMesh: true,
    material: materials,
    skeleton: { bones, boneMatrices, update() {} },
    geometry: {
      attributes: {
        position: { array: positions, count: vCount },
        skinIndex: { array: skinIndices, count: vCount },
        skinWeight: { array: skinWeights, count: vCount },
      },
      index: { array: indices, count: indices.length },
      groups,
    },
    updateMatrixWorld() {},
  };
}

test('Siwa 特化丝袜（Miya 与雪初音）：高密投射零穿模、静止零抖动、外拉回弹与内推防穿透', async (t) => {
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);
  const { createSiwaHosierySolver } = await import(SIWA_HOSIERY_URL);

  for (const [label, file] of [['Miya', MIYA_PMX], ['SnowMiku', SNOWMIKU_PMX]]) {
    if (!fs.existsSync(file)) {
      t.skip(`缺少本机模型 ${label}: ${file}`);
      continue;
    }
    const mesh = await loadPmxAsMesh(file);
    const bridge = createCharacterBridge({ mesh });
    const collider = createBodyCollider(bridge, { space: 'local' });

    const t0 = performance.now();
    const solver = createSiwaHosierySolver(collider, { preset: 'overknee', radialSegs: 36, heightSegs: 36 });
    const buildMs = performance.now() - t0;
    const g = solver.garment;
    assert.equal(g.triCount, 36 * 36 * 4);

    // 0. 左右腿严格隔离校验：左腿丝袜 100% 仅绑定 leg-l，右腿丝袜 100% 仅绑定 leg-r，绝不跨腿相连
    const { BODY_ZONE_CODE } = await import(COLLIDER_URL);
    for (let i = 0; i < g.vertexCount; i++) {
      const expectedZone = g.legIds[i] === 0 ? BODY_ZONE_CODE['leg-l'] : BODY_ZONE_CODE['leg-r'];
      assert.equal(
        collider.triZones[g.bindTris[i]],
        expectedZone,
        `${label} 丝袜顶点 ${i} 发生跨腿吸附（legId=${g.legIds[i]}）`
      );
    }

    // 1. 静止零抖动：连续 10 帧位移必须严格为 0，且处于休眠态
    const before = new Float32Array(g.positions);
    const s0 = performance.now();
    for (let f = 0; f < 10; f++) solver.step(1 / 60);
    const calmMs = (performance.now() - s0) / 10;
    let maxCalmDisp = 0;
    for (let i = 0; i < before.length; i++) {
      const d = Math.abs(g.positions[i] - before[i]);
      if (d > maxCalmDisp) maxCalmDisp = d;
    }
    assert.equal(maxCalmDisp, 0, `${label} 静止状态必须严格零抖动`);

    const restStats = solver.measureStats();
    assert.equal(restStats.finite, true);
    assert.equal(restStats.isSleeping, true);
    assert.ok(restStats.p95Penetration <= collider.modelHeight * 0.001, `${label} 初始贴合穿透超标: ${restStats.p95Penetration}`);

    // 1.5 验证丝袜环形三角面绕序与面法线严格朝向腿部外侧（防止毛绒/液膜反向凹陷歪斜）
    let outwardDotSum = 0;
    let outwardCount = 0;
    const idxArr = g.indices;
    for (let t = 0; t < idxArr.length; t += 21) {
      const i0 = idxArr[t] * 3;
      const i1 = idxArr[t + 1] * 3;
      const i2 = idxArr[t + 2] * 3;
      const ax = g.positions[i1] - g.positions[i0];
      const ay = g.positions[i1 + 1] - g.positions[i0 + 1];
      const az = g.positions[i1 + 2] - g.positions[i0 + 2];
      const bx = g.positions[i2] - g.positions[i0];
      const by = g.positions[i2 + 1] - g.positions[i0 + 1];
      const bz = g.positions[i2 + 2] - g.positions[i0 + 2];
      let fnx = ay * bz - az * by;
      let fny = az * bx - ax * bz;
      let fnz = ax * by - ay * bx;
      const flen = Math.hypot(fnx, fny, fnz);
      if (flen <= 1e-8) continue;
      fnx /= flen; fny /= flen; fnz /= flen;
      const cx = (g.positions[i0] + g.positions[i1] + g.positions[i2]) / 3;
      const cy = (g.positions[i0 + 1] + g.positions[i1 + 1] + g.positions[i2 + 1]) / 3;
      const cz = (g.positions[i0 + 2] + g.positions[i1 + 2] + g.positions[i2 + 2]) / 3;
      const q = collider.query([cx, cy, cz]);
      const d = fnx * q.normal[0] + fny * q.normal[1] + fnz * q.normal[2];
      if (Number.isFinite(d)) {
        outwardDotSum += d;
        outwardCount++;
      }
    }
    const avgOutwardDot = outwardDotSum / Math.max(1, outwardCount);
    assert.ok(avgOutwardDot > 0.55, `${label} 丝袜三角面法线未严格朝外（avgDot=${avgOutwardDot.toFixed(4)}）`);

    // 2. 向外拉扯 5% H，验证局部活跃补丁激活、产生显著离肤距离
    let pickIdx = Math.floor(g.vertexCount * 0.25);
    while (pickIdx < g.vertexCount && g.pinnedMask[pickIdx]) pickIdx++;
    const ox = g.positions[pickIdx * 3], oy = g.positions[pickIdx * 3 + 1], oz = g.positions[pickIdx * 3 + 2];
    const hit = collider.query([ox, oy, oz]);
    const pullDist = collider.modelHeight * 0.05;
    const outTarget = [ox + hit.normal[0] * pullDist, oy + hit.normal[1] * pullDist, oz + hit.normal[2] * pullDist];

    const p0 = performance.now();
    for (let f = 0; f < 8; f++) {
      solver.step(1 / 60, { grab: { vertexIndex: pickIdx, target: outTarget, strength: 0.75 } });
    }
    const pullFrameMs = (performance.now() - p0) / 8;
    const pulledGap = g.state.airGap[pickIdx];
    const pulledStats = solver.measureStats();
    assert.ok(pulledGap > collider.modelHeight * 0.015, `${label} 拉扯离肤距离不足: ${pulledGap}`);
    assert.ok(pulledStats.activeCount > 0 && pulledStats.activeCount < g.vertexCount * 0.5, '应仅激活局部补丁');

    // 3. 松手回弹，验证平滑回到休眠贴合态
    for (let f = 0; f < 45; f++) solver.step(1 / 60);
    const reboundGap = g.state.airGap[pickIdx];
    assert.ok(reboundGap < pulledGap * 0.1, `${label} 松手后未平滑回弹: ${pulledGap} -> ${reboundGap}`);

    // 4. 向腿部内部强行拖动，验证体表外法向碰撞阻挡
    const inTarget = [ox - hit.normal[0] * pullDist, oy - hit.normal[1] * pullDist, oz - hit.normal[2] * pullDist];
    for (let f = 0; f < 10; f++) {
      solver.step(1 / 60, { grab: { vertexIndex: pickIdx, target: inTarget, strength: 0.8 } });
    }
    const inwardStats = solver.measureStats();
    assert.ok(inwardStats.p95Penetration <= collider.modelHeight * 0.001, `${label} 向内拖动发生穿透: ${inwardStats.p95Penetration}`);

    process.stdout.write(
      `[siwa-hosiery] ${label}: tris=${g.triCount}, build=${buildMs.toFixed(1)}ms, calm=${calmMs.toFixed(2)}ms/f, ` +
      `pull=${pullFrameMs.toFixed(2)}ms/f (active=${pulledStats.activeCount}/${g.vertexCount}), ` +
      `pulledGap=${pulledGap.toFixed(4)} -> rebound=${reboundGap.toFixed(5)}, inwardP95Pen=${inwardStats.p95Penetration.toFixed(5)}\n`
    );
  }
});
