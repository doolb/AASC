'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ADAPTER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-cloth-adapter.mjs')).href;
const COLLIDER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-body-collider.mjs')).href;
const PATTERN_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-pattern-editor.mjs')).href;
const SOLVER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-cloth-solver.mjs')).href;
const MMD_PARSER_URL = pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/libs/mmdparser.module.js')).href;

const MIYA_PMX = path.join(
  PROJECT_ROOT,
  '3rd/mmd-ar-test/model-cache/ca07d84b494577f5dab90d71465bc08e01ec036fe66278a2393313b6febf56c6/mmd/miya/miya.pmx'
);
const SNOWMIKU_PMX = '/mnt/mmd/pmx/雪初音-全-次标准-调整骨.pmx';

function makeIdentityMat4() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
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
    const sIdx = v.skinIndices || [];
    const sW = v.skinWeights || [];
    for (let k = 0; k < 4; k++) {
      skinIndices[i * 4 + k] = Math.max(0, sIdx[k] ?? 0);
      skinWeights[i * 4 + k] = sW[k] ?? 0;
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
    const count = mat.faceCount * 3;
    groups.push({ start: cursor, count, materialIndex: m });
    materials.push({ name: mat.name || mat.englishName || `mat_${m}` });
    cursor += count;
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

test('PatternDocument 校验、序列化往返、历史撤销重做、图着色无冲突与反向缝线告警', async () => {
  const {
    PATTERN_DOC_VERSION,
    createPatternHistory,
    serializePatternDocument,
    deserializePatternDocument,
    buildGarmentFromPattern,
  } = await import(PATTERN_URL);

  const doc = {
    version: PATTERN_DOC_VERSION,
    fitMode: 'tight',
    layerOrder: 2,
    shrinkRatio: 0.9,
    panels: [
      { id: 'pA', cols: 4, rows: 6, placement: { origin: [-0.2, 0, 0], width: 0.3, height: 0.6 } },
      { id: 'pB', cols: 4, rows: 8, placement: { origin: [0.2, 0, 0], width: 0.3, height: 0.6 } },
    ],
    seams: [
      { id: 's1', panelA: 'pA', edgeA: 'right', panelB: 'pB', edgeB: 'left', reverse: true },
    ],
    elasticEdges: [{ id: 'e1', panelId: 'pA', edge: 'top', stiffness: 1.2 }],
  };

  // 序列化往返
  const roundtrip = deserializePatternDocument(serializePatternDocument(doc));
  assert.deepEqual(roundtrip, doc);

  // 撤销/重做与副本隔离
  const history = createPatternHistory(doc);
  const mutated = history.current();
  mutated.shrinkRatio = 0.85;
  history.push(mutated);
  assert.equal(history.current().shrinkRatio, 0.85);
  assert.equal(history.undo().shrinkRatio, 0.9);
  assert.equal(history.redo().shrinkRatio, 0.85);

  // 不同点数边按弧长配对 + 反向缝线告警 + 图着色同组无共享顶点冲突
  const garment = buildGarmentFromPattern(doc);
  assert.equal(garment.seams.count, 9);
  assert.ok(garment.warnings.some((w) => w.includes('方向翻转')), '应检测到反向缝线告警');

  for (const group of garment.colorGroups) {
    const seen = new Set();
    for (let i = 0; i < group.count; i++) {
      assert.equal(seen.has(group.a[i]), false, '同着色组出现共享顶点冲突');
      assert.equal(seen.has(group.b[i]), false, '同着色组出现共享顶点冲突');
      seen.add(group.a[i]);
      seen.add(group.b[i]);
    }
  }
});

test('Miya 与雪初音自动量体过膝袜：预热缝合、穿透门槛、拉扯与松手回弹', async (t) => {
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);
  const { createOverKneeStockingPattern, buildGarmentFromPattern } = await import(PATTERN_URL);
  const { createMdClothSolver } = await import(SOLVER_URL);

  const samples = [
    { label: 'Miya', file: MIYA_PMX },
    { label: 'SnowMiku', file: SNOWMIKU_PMX },
  ];

  for (const sample of samples) {
    if (!fs.existsSync(sample.file)) {
      t.skip(`缺少本机模型 ${sample.label}: ${sample.file}`);
      continue;
    }
    const mesh = await loadPmxAsMesh(sample.file);
    const bridge = createCharacterBridge({ mesh });
    const collider = createBodyCollider(bridge);
    const pattern = createOverKneeStockingPattern(collider, { preset: 'overknee', shrinkRatio: 0.88, cols: 6, rows: 12 });
    const garment = buildGarmentFromPattern(pattern, collider);
    assert.equal(garment.warnings.length, 0, `${sample.label} 自动过膝袜不应产生缝线告警`);

    const solver = createMdClothSolver(garment, collider);
    const t0 = performance.now();
    solver.warmup(18);
    const warmupMs = performance.now() - t0;

    const restStats = solver.measureStats();
    assert.equal(restStats.finite, true, `${sample.label} 预热后出现非有限坐标`);
    assert.ok(
      restStats.p95Penetration <= collider.modelHeight * 0.001,
      `${sample.label} 95分位穿透超标: ${restStats.p95Penetration} > ${collider.modelHeight * 0.001}`
    );
    assert.ok(restStats.localWalkRatio > 0.7, `${sample.label} 局部爬山命中率过低: ${restStats.localWalkRatio}`);

    // 静止抖动回归：连续 15 帧无外力步进后，最后 1 帧所有顶点最大位移应极小（<= 0.05% H）
    for (let f = 0; f < 14; f++) solver.step(1 / 60);
    const beforeCalm = new Float32Array(garment.positions);
    solver.step(1 / 60);
    let maxCalmDisp = 0;
    for (let i = 0; i < garment.vertexCount; i++) {
      const o = i * 3;
      const d = Math.hypot(
        garment.positions[o] - beforeCalm[o],
        garment.positions[o + 1] - beforeCalm[o + 1],
        garment.positions[o + 2] - beforeCalm[o + 2]
      );
      if (d > maxCalmDisp) maxCalmDisp = d;
    }
    assert.ok(
      maxCalmDisp <= collider.modelHeight * 0.0005,
      `${sample.label} 静止状态存在明显抖动: maxCalmDisp=${maxCalmDisp}`
    );

    // 选取中部一个非固定顶点向外拉扯 5% H
    let pickIdx = Math.floor(garment.vertexCount * 0.25);
    while (pickIdx < garment.vertexCount && garment.pinnedMask[pickIdx]) pickIdx++;
    const origX = garment.positions[pickIdx * 3];
    const origY = garment.positions[pickIdx * 3 + 1];
    const origZ = garment.positions[pickIdx * 3 + 2];
    const hit = collider.query([origX, origY, origZ], { hintTriIndex: garment.hintTriIndices[pickIdx] });
    const pullOffset = collider.modelHeight * 0.05;
    const grabTarget = [
      origX + hit.normal[0] * pullOffset,
      origY + hit.normal[1] * pullOffset,
      origZ + hit.normal[2] * pullOffset,
    ];

    for (let f = 0; f < 10; f++) {
      solver.step(1 / 60, { grab: { vertexIndex: pickIdx, target: grabTarget, strength: 0.7 } });
    }
    const pulledGap = garment.state.airGap[pickIdx];
    assert.ok(pulledGap > collider.modelHeight * 0.015, `${sample.label} 拉扯后离肤距离过小: ${pulledGap}`);

    // 松手回弹 25 帧
    for (let f = 0; f < 25; f++) {
      solver.step(1 / 60);
    }
    const reboundGap = garment.state.airGap[pickIdx];
    assert.ok(reboundGap < pulledGap * 0.5, `${sample.label} 松手后未有效回弹: pulled=${pulledGap}, rebound=${reboundGap}`);

    // 对抗测试：故意把抓取目标强行拖入腿部内部 5% H，验证碰撞阻挡不穿入体内
    const inwardTarget = [
      origX - hit.normal[0] * pullOffset,
      origY - hit.normal[1] * pullOffset,
      origZ - hit.normal[2] * pullOffset,
    ];
    for (let f = 0; f < 15; f++) {
      solver.step(1 / 60, { grab: { vertexIndex: pickIdx, target: inwardTarget, strength: 0.8 } });
    }
    const inwardStats = solver.measureStats();
    assert.ok(
      inwardStats.p95Penetration <= collider.modelHeight * 0.001,
      `${sample.label} 向腿内强行拖动时发生穿透: p95Pen=${inwardStats.p95Penetration}`
    );

    process.stdout.write(
      `[md-cloth-phase1] ${sample.label}: garmentVerts=${garment.vertexCount}, seams=${garment.seams.count}, ` +
      `warmup=${warmupMs.toFixed(1)}ms, p95Pen=${restStats.p95Penetration.toFixed(5)}, ` +
      `maxSeamGap=${restStats.maxSeamGap.toFixed(4)}, localWalk=${(restStats.localWalkRatio * 100).toFixed(1)}%, ` +
      `pulledGap=${pulledGap.toFixed(4)} -> reboundGap=${reboundGap.toFixed(4)}\n`
    );
  }
});

test('space:local 模式旋转角色根节点 90° 时体表与丝袜局部坐标变化量为 0', async () => {
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);
  const THREE = await import(pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/three.module.js')).href);

  const pivot = new THREE.Group();
  const rootBone = new THREE.Bone();
  rootBone.name = '左足';
  const geo = new THREE.BoxGeometry(0.4, 1.0, 0.4, 2, 4, 2);
  const vCount = geo.attributes.position.count;
  const skinIdx = new Uint16Array(vCount * 4);
  const skinW = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) skinW[i * 4] = 1;
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIdx, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinW, 4));

  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial({ name: 'Skin' }));
  mesh.add(rootBone);
  mesh.bind(new THREE.Skeleton([rootBone]));
  pivot.add(mesh);
  pivot.updateMatrixWorld(true);

  const bridge = createCharacterBridge({ mesh });
  const collider = createBodyCollider(bridge, { space: 'local' });
  const before = new Float32Array(collider.currPositions);

  // 模拟拖动空白处旋转镜头（旋转 currentRotationPivot 90° 并缩放）
  pivot.rotation.y = Math.PI * 0.5;
  pivot.position.set(1.5, -0.3, 0.8);
  pivot.updateMatrixWorld(true);
  collider.update(1 / 60);

  let maxDelta = 0;
  for (let i = 0; i < before.length; i++) {
    const d = Math.abs(collider.currPositions[i] - before[i]);
    if (d > maxDelta) maxDelta = d;
  }
  assert.ok(maxDelta < 1e-5, `旋转角色根节点后 local 体表坐标发生偏移: ${maxDelta}`);
});
