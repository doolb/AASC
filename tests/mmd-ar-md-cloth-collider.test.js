'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ADAPTER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-cloth-adapter.mjs')).href;
const COLLIDER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-body-collider.mjs')).href;
const MMD_PARSER_URL = pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/libs/mmdparser.module.js')).href;

const MIYA_PMX = path.join(
  PROJECT_ROOT,
  '3rd/mmd-ar-test/model-cache/ca07d84b494577f5dab90d71465bc08e01ec036fe66278a2393313b6febf56c6/mmd/miya/miya.pmx'
);
const SNOWMIKU_PMX = '/mnt/mmd/pmx/雪初音-全-次标准-调整骨.pmx';

/**
 * 生成绕 Z 轴旋转的列主序 4x4 矩阵
 */
function makeRotationZMat4(rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return new Float32Array([
    c, s, 0, 0,
    -s, c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

/**
 * 构造单位 4x4 矩阵
 */
function makeIdentityMat4() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

/**
 * 构造合成测试角色：包含骨盆平面、左腿细分区与鞋区三角面
 */
function createSyntheticCharacterMesh() {
  // 4x5 规则网格（Y: 0 ~ 4，X: -1 ~ 1，Z: 0）
  // r=0~1: 鞋区；r=1~2: 纯左腿区(全部顶点绑 bone 1)；r=3~4: 骨盆区(绑 bone 0)
  const cols = 4;
  const rows = 5;
  const positions = [];
  const skinIndices = [];
  const skinWeights = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -1 + (c / (cols - 1)) * 2;
      const y = r;
      const z = 0;
      positions.push(x, y, z);
      const boneIdx = r >= 3 ? 0 : 1;
      skinIndices.push(boneIdx, 0, 0, 0);
      skinWeights.push(1, 0, 0, 0);
    }
  }

  const indices = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i0 = r * cols + c;
      const i1 = i0 + 1;
      const i2 = i0 + cols;
      const i3 = i2 + 1;
      indices.push(i0, i1, i3, i0, i3, i2);
    }
  }

  // 最底行 6 个三角面归属高跟鞋材质，其余归属皮肤材质
  const groups = [
    { start: 0, count: 18, materialIndex: 0 },
    { start: 18, count: indices.length - 18, materialIndex: 1 },
  ];
  const boneMatrices = new Float32Array(32);
  boneMatrices.set(makeIdentityMat4(), 0);
  boneMatrices.set(makeIdentityMat4(), 16);

  return {
    isSkinnedMesh: true,
    material: [{ name: 'Heel_Shoes' }, { name: 'Body_Skin' }],
    skeleton: {
      bones: [{ name: '下半身' }, { name: '左足' }],
      boneMatrices,
      update() {},
    },
    geometry: {
      attributes: {
        position: { array: new Float32Array(positions), count: positions.length / 3 },
        skinIndex: { array: new Uint16Array(skinIndices), count: positions.length / 3 },
        skinWeight: { array: new Float32Array(skinWeights), count: positions.length / 3 },
      },
      index: { array: new Uint32Array(indices), count: indices.length },
      groups,
    },
    updateMatrixWorld() {},
  };
}

/**
 * 使用 mmdparser 将真实 PMX 文件解析为轻量兼容 SkinnedMesh（无需 WebGL/DOM）
 */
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

test('detectClothBackend 正确区分 WebGPU / WASM SIMD / JS CPU 回退', async () => {
  const { detectClothBackend } = await import(ADAPTER_URL);

  const gpuRes = await detectClothBackend({
    scope: {
      isSecureContext: true,
      navigator: { gpu: { requestAdapter: async () => ({ name: 'mock-gpu' }) } },
      WebAssembly,
    },
  });
  assert.equal(gpuRes.backend, 'webgpu');
  assert.equal(gpuRes.capabilities.webgpu, true);

  const httpFallback = await detectClothBackend({
    scope: {
      isSecureContext: false,
      navigator: { gpu: { requestAdapter: async () => ({ name: 'mock-gpu' }) } },
      WebAssembly,
    },
  });
  assert.equal(httpFallback.backend, 'wasm-simd');
  assert.equal(httpFallback.capabilities.webgpu, false);

  const cpuFallback = await detectClothBackend({
    scope: {
      isSecureContext: false,
      navigator: {},
      WebAssembly: { validate: () => false },
    },
  });
  assert.equal(cpuFallback.backend, 'js-cpu');
});

test('BodyCollider 合成网格：分区识别、骨骼旋转锚点跟随、BVH 与局部爬山精度对齐', async () => {
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider, closestPointOnTriangleInto } = await import(COLLIDER_URL);

  const mesh = createSyntheticCharacterMesh();
  const bridge = createCharacterBridge({ mesh });
  const collider = createBodyCollider(bridge);

  assert.equal(collider.zoneCounts['in-shoe'], 6);
  assert.ok(collider.zoneCounts['leg-l'] > 0);
  assert.ok(collider.zoneCounts.pelvis > 0);
  assert.match(bridge.getModelFingerprint(), /^pmx-[0-9a-f]{8}$/);

  // 初始查询腿部前方一点，记录绑定三角面与重心坐标
  const probe = [0.2, 1.4, 0.08];
  const initialHit = collider.query(probe);
  assert.equal(initialHit.zoneTag, 'leg-l');
  assert.ok(Math.abs(initialHit.signedDistance - 0.08) < 1e-4);

  // 旋转左腿骨骼 45 度并更新体表代理
  const dt = 1 / 60;
  const angle = Math.PI / 4;
  mesh.skeleton.boneMatrices.set(makeRotationZMat4(angle), 16);
  collider.update(dt);

  // 验证绑定锚点随骨骼旋转后的理论坐标无漂移（误差 <= 1e-5，远低于 0.1% H）
  const anchorAfter = bridge.sampleSurfaceAnchor(collider.currPositions, collider.indices, initialHit);
  const expectedX = initialHit.closestPoint[0] * Math.cos(angle) - initialHit.closestPoint[1] * Math.sin(angle);
  const expectedY = initialHit.closestPoint[0] * Math.sin(angle) + initialHit.closestPoint[1] * Math.cos(angle);
  const drift = Math.hypot(anchorAfter[0] - expectedX, anchorAfter[1] - expectedY, anchorAfter[2] - initialHit.closestPoint[2]);
  assert.ok(drift < 1e-5, `锚点漂移过大: ${drift}`);

  // 验证表面速度非零且方向与位移一致
  const nearRotated = [anchorAfter[0], anchorAfter[1], anchorAfter[2] + 0.03];
  const walkedHit = collider.query(nearRotated, { hintTriIndex: initialHit.triIndex });
  const bvhHit = collider.query(nearRotated);
  assert.equal(walkedHit.usedLocalWalk, true);
  assert.equal(bvhHit.usedLocalWalk, false);
  assert.ok(Math.abs(walkedHit.signedDistance - bvhHit.signedDistance) < 1e-5);
  assert.ok(Math.hypot(...walkedHit.surfaceVelocity) > 1.0);

  // 远离体表超阈值时，局部爬山必须自动回退到全局 BVH
  const farPoint = [anchorAfter[0], anchorAfter[1], anchorAfter[2] + collider.modelHeight * 0.5];
  const farHit = collider.query(farPoint, { hintTriIndex: initialHit.triIndex });
  assert.equal(farHit.usedLocalWalk, false);

  // 与全量暴力遍历比对 BVH 最近点精度
  const scratch = new Float32Array(7);
  let bruteMinDistSq = Infinity;
  for (let t = 0; t < collider.triCount; t++) {
    const b = t * 3;
    const dSq = closestPointOnTriangleInto(
      farPoint[0], farPoint[1], farPoint[2],
      collider.currPositions, collider.indices[b], collider.indices[b + 1], collider.indices[b + 2],
      scratch
    );
    if (dSq < bruteMinDistSq) bruteMinDistSq = dSq;
  }
  assert.ok(Math.abs(Math.abs(farHit.signedDistance) - Math.sqrt(bruteMinDistSq)) < 1e-5);

  const gpuBuffers = collider.exportGpuBuffers();
  assert.equal(gpuBuffers.vertexCount, collider.vertexCount);
  assert.ok(gpuBuffers.bvhNodeCount > 0);

  // 验证非单位 bindMatrix（缩放 0.1 + Y 平移 -0.5）下世界空间坐标严格对齐，且后续旋转 matrixWorld 不覆盖 bindMatrix
  const scaledMesh = createSyntheticCharacterMesh();
  scaledMesh.bindMode = 'attached';
  scaledMesh.bindMatrix = {
    elements: new Float32Array([
      0.1, 0, 0, 0,
      0, 0.1, 0, 0,
      0, 0, 0.1, 0,
      0, -0.5, 0, 1,
    ]),
  };
  // 模拟角色旋转后的 matrixWorld（不应被 getBindMatrix 误用导致双重旋转）
  scaledMesh.matrixWorld = { elements: makeRotationZMat4(Math.PI / 3) };
  const scaledBridge = createCharacterBridge({ mesh: scaledMesh });
  const scaledCollider = createBodyCollider(scaledBridge);
  assert.ok(Math.abs(scaledCollider.modelHeight - 0.4) < 1e-5, `缩放后模型高度错误: ${scaledCollider.modelHeight}`);
  // 静止顶点 (x=-1, y=0, z=0) 经 bindMatrix 后世界坐标应为 (-0.1, -0.5, 0)
  assert.ok(Math.abs(scaledCollider.currPositions[0] - (-0.1)) < 1e-5);
  assert.ok(Math.abs(scaledCollider.currPositions[1] - (-0.5)) < 1e-5);
});

test('真实双模型验证（Miya 与雪初音）：通用身体分区、BVH 构建与批量最近点查询', async (t) => {
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);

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
    const t0 = performance.now();
    const collider = createBodyCollider(bridge);
    const buildMs = performance.now() - t0;

    // 校验通用身体分区（丝袜、内衣、内裤所需的关键区域均应识别出非空三角面）
    assert.ok(collider.zoneCounts['leg-l'] > 0, `${sample.label} 缺少 leg-l 分区`);
    assert.ok(collider.zoneCounts['leg-r'] > 0, `${sample.label} 缺少 leg-r 分区`);
    assert.ok(collider.zoneCounts.pelvis > 0, `${sample.label} 缺少 pelvis 分区`);
    assert.ok(collider.zoneCounts.chest > 0 || collider.zoneCounts.torso > 0, `${sample.label} 缺少上身/胸部分区`);
    assert.ok(collider.activeTriCount > 0);

    // 批量测试 200 个体表邻近点的 BVH 与 O(1) 局部爬山查询
    const qStart = performance.now();
    let localWalkHits = 0;
    const step = Math.max(1, Math.floor(collider.vertexCount / 200));
    for (let v = 0; v < collider.vertexCount; v += step) {
      const p = [
        collider.currPositions[v * 3] + 0.002,
        collider.currPositions[v * 3 + 1],
        collider.currPositions[v * 3 + 2] + 0.002,
      ];
      const hit1 = collider.query(p);
      assert.ok(Number.isFinite(hit1.signedDistance));
      const p2 = [p[0] + 0.001, p[1] + 0.001, p[2]];
      const hit2 = collider.query(p2, { hintTriIndex: hit1.triIndex });
      assert.ok(Number.isFinite(hit2.signedDistance));
      if (hit2.usedLocalWalk) localWalkHits++;
    }
    const queryMs = performance.now() - qStart;
    assert.ok(localWalkHits > 100, `${sample.label} 局部爬山命中率过低: ${localWalkHits}`);

    process.stdout.write(
      `[md-cloth-phase0] ${sample.label}: verts=${collider.vertexCount}, tris=${collider.triCount}, ` +
      `activeTris=${collider.activeTriCount}, build=${buildMs.toFixed(1)}ms, 400queries=${queryMs.toFixed(1)}ms, ` +
      `localWalkHits=${localWalkHits}, zones=${JSON.stringify(collider.zoneCounts)}\n`
    );
  }
});

test('身体分区与 Three.js 同帧对齐，覆盖父级缩放旋转、骨骼动作、两种绑定与 Morph', async () => {
  const THREE = await import('three');
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);
  const { createColliderDebugOverlay } = await import(new URL('./md-collider-debug.mjs', COLLIDER_URL));

  for (const mode of ['attached', 'detached', 'static']) {
    const scene = new THREE.Scene();
    const pivot = new THREE.Group();
    scene.add(pivot);
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex([0, 1, 2]);
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 2, 0], 3));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(12), 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1,0,0,0, 1,0,0,0, 1,0,0,0], 4));
    geometry.morphTargetsRelative = mode === 'attached';
    geometry.morphAttributes.position = [new THREE.Float32BufferAttribute([0,0,0, 1,0,0, 0,2,0.5], 3)];
    const mesh = mode === 'static' ? new THREE.Mesh(geometry) : new THREE.SkinnedMesh(geometry);
    pivot.add(mesh);
    mesh.position.set(0.3, -0.6, 0.1);
    const bone = new THREE.Bone();
    if (mesh.isSkinnedMesh) {
      (mode === 'attached' ? mesh : scene).add(bone);
      mesh.bindMode = mode;
      scene.updateMatrixWorld(true);
      mesh.bind(new THREE.Skeleton([bone]));
    }

    // 故意在量体前不刷新 pivot，防止旧的世界矩阵掩盖首帧错误。
    pivot.scale.setScalar(0.2);
    pivot.rotation.set(0.8, 0.3, -0.4);
    pivot.position.set(0.2, 0.3, 0.5);
    const collider = createBodyCollider(createCharacterBridge({ mesh }));
    const overlay = createColliderDebugOverlay(THREE, collider);
    scene.add(overlay.group);
    assert.ok(Math.abs(collider.modelHeight - 0.4) < 1e-6);
    function checkFrame() {
      scene.updateMatrixWorld(true);
      const debug = overlay.group.children[0];
      for (let i = 0; i < 3; i++) {
        const expected = mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
        const point = new THREE.Vector3().fromBufferAttribute(debug.geometry.attributes.position, i);
        assert.ok(point.applyMatrix4(debug.matrixWorld).distanceTo(expected) < 1e-6, mode + ' 顶点 ' + i);
      }
    }
    checkFrame();
    for (const weight of [0.6, 0]) {
      mesh.morphTargetInfluences[0] = weight;
      pivot.position.x += 0.3;
      pivot.rotation.y += 0.5;
      pivot.scale.multiplyScalar(1.2);
      bone.rotation.z += 0.4;
      if (mode === 'detached') bone.updateMatrixWorld(true);
      collider.update();
      overlay.syncFromCollider();
      checkFrame();
    }
    overlay.dispose();
    assert.equal(overlay.group.parent, null);
  }
});

test('主相机绘制前只更新一次，保留场景回调并在脱下后还原', async (t) => {
  const { attachClothFrame } = await import(new URL('./md-cloth-ui.mjs', COLLIDER_URL));
  const timeline = { currentTime: 100 };
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });
  globalThis.document = { timeline };
  const calls = [];
  const camera = {};
  const scene = { onBeforeRender() { assert.equal(this, scene); calls.push('host'); } };
  const old = scene.onBeforeRender;
  const detach = attachClothFrame({ scene, camera }, now => calls.push(now));
  const draw = view => scene.onBeforeRender(null, scene, view, null);
  draw({});
  draw(camera);
  draw(camera);
  timeline.currentTime = 116;
  draw(camera);
  detach();
  assert.equal(scene.onBeforeRender, old);
  draw(camera);
  assert.deepEqual(calls, ['host', 'host', 100, 'host', 'host', 116, 'host']);
});
