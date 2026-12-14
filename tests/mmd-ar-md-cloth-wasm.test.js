'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const MD_CLOTH_DIR = path.resolve(__dirname, '../3rd/mmd-ar-test/md-cloth');

async function importMd(fileName) {
  return import(pathToFileURL(path.join(MD_CLOTH_DIR, fileName)).href);
}

function createMockThree() {
  class DataTexture {
    constructor(data, width, height) {
      this.image = { data, width, height };
      this.needsUpdate = false;
    }
    dispose() {}
  }
  return {
    DataTexture,
    RGBAFormat: 1023,
    UnsignedByteType: 1009,
    LinearFilter: 1006,
    RepeatWrapping: 1000,
    ClampToEdgeWrapping: 1001,
    NoColorSpace: '',
  };
}

test('WASM SIMD 与 Scalar 双内核加载与指令集标识正确', async () => {
  const { initClothWasm, getActiveClothBackend } = await importMd('md-cloth-wasm.mjs');

  const simdRes = await initClothWasm({ mode: 'wasm-simd' });
  assert.equal(simdRes.ready, true);
  assert.equal(simdRes.activeBackend, 'wasm-simd');
  assert.equal(simdRes.runtime.hasSimd, true);
  assert.equal(getActiveClothBackend(), 'wasm-simd');

  const scalarRes = await initClothWasm({ mode: 'wasm-scalar' });
  assert.equal(scalarRes.ready, true);
  assert.equal(scalarRes.activeBackend, 'wasm-scalar');
  assert.equal(scalarRes.runtime.hasSimd, false);
  assert.equal(getActiveClothBackend(), 'wasm-scalar');

  const jsRes = await initClothWasm({ mode: 'js-cpu' });
  assert.equal(jsRes.ready, false);
  assert.equal(jsRes.activeBackend, 'js-cpu');
  assert.equal(getActiveClothBackend(), 'js-cpu');
});

test('表面液体 96x144 多帧求解：WASM SIMD / Scalar 与 JS CPU 数值严格一致且质量守恒', async () => {
  const { initClothWasm } = await importMd('md-cloth-wasm.mjs');
  const { createSurfaceLiquidSolver } = await importMd('md-surface-flow.mjs');
  const THREE = createMockThree();

  async function runScenario(mode) {
    await initClothWasm({ mode });
    const solver = createSurfaceLiquidSolver(THREE, { width: 96, height: 144, stayWet: false, drying: 0.15 });
    solver.splash(0.01, 0.80, { type: 'water', radius: 6, amount: 42 }); // 测试 x=0 环向跨边界
    solver.splash(0.50, 0.72, { type: 'foam', radius: 5, amount: 24 });
    solver.splash(0.75, 0.65, { type: 'slime', radius: 5, amount: 28 });

    const t0 = performance.now();
    for (let f = 0; f < 40; f++) {
      solver.step(1 / 60, { viscosity: 1.6, surfaceTension: 0.85, absorption: 1.0, drying: 0.15 });
    }
    const elapsedMs = performance.now() - t0;
    const stats = solver.getStats();
    const rgbaCopy = new Uint8Array(solver.texture.image.data);
    solver.dispose();
    return { stats, rgbaCopy, elapsedMs };
  }

  const jsOut = await runScenario('js-cpu');
  const simdOut = await runScenario('wasm-simd');
  const scalarOut = await runScenario('wasm-scalar');

  // 质量守恒误差 < 0.5%
  assert.ok(simdOut.stats.conservationError < 0.005, `SIMD 质量误差过大: ${simdOut.stats.conservationError}`);
  assert.ok(scalarOut.stats.conservationError < 0.005, `Scalar 质量误差过大: ${scalarOut.stats.conservationError}`);

  // 总质量与质心与 JS CPU 误差 < 1e-4
  for (const [label, out] of [['wasm-simd', simdOut], ['wasm-scalar', scalarOut]]) {
    assert.ok(
      Math.abs(out.stats.onMesh - jsOut.stats.onMesh) / Math.max(1, jsOut.stats.onMesh) < 1e-4,
      `${label} onMesh 偏差过大: ${out.stats.onMesh} vs ${jsOut.stats.onMesh}`
    );
    assert.ok(
      Math.abs(out.stats.centerOfMassV - jsOut.stats.centerOfMassV) < 1e-4,
      `${label} centerOfMassV 偏差过大: ${out.stats.centerOfMassV} vs ${jsOut.stats.centerOfMassV}`
    );
    let maxRgbaDiff = 0;
    for (let i = 0; i < jsOut.rgbaCopy.length; i++) {
      const diff = Math.abs(out.rgbaCopy[i] - jsOut.rgbaCopy[i]);
      if (diff > maxRgbaDiff) maxRgbaDiff = diff;
    }
    assert.ok(maxRgbaDiff <= 1, `${label} RGBA 打包最大误差应 <= 1，实际 ${maxRgbaDiff}`);
  }

  console.log(
    `[WASM 液体基准 96x144 x40帧] js-cpu=${jsOut.elapsedMs.toFixed(2)}ms | wasm-scalar=${scalarOut.elapsedMs.toFixed(2)}ms | wasm-simd=${simdOut.elapsedMs.toFixed(2)}ms (加速 ${(jsOut.elapsedMs / Math.max(0.01, simdOut.elapsedMs)).toFixed(2)}x)`
  );
});

test('丝袜 Rest Surface 同步、局部 XPBD 边约束与通用 MD XPBD 约束组：WASM SIMD 与 JS 误差 < 1e-5', async () => {
  const { initClothWasm } = await importMd('md-cloth-wasm.mjs');
  const { runtime } = await initClothWasm({ mode: 'wasm-simd' });

  // 1. 测试 hosiery_sync_rest_surface
  const bodyPos = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
  ]);
  const bodyIdx = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const bodyNormals = new Float32Array([0, 0, 1, 1, 0, 0]);
  const bindTris = new Int32Array([0, 1]);
  const bindBary = new Float32Array([0.2, 0.3, 0.5, 0.1, 0.4, 0.5]);
  const restPos = new Float32Array(6);
  const restNorm = new Float32Array(6);

  const okSync = runtime.runHosierySyncRest({
    bodyPos,
    bodyIdx,
    bodyNormals,
    bindTris,
    bindBary,
    restPositions: restPos,
    restNormals: restNorm,
    vertexCount: 2,
    triCount: 2,
    targetGap: 0.02,
  });
  assert.equal(okSync, true);
  assert.ok(Math.abs(restPos[0] - 0.3) < 1e-5);
  assert.ok(Math.abs(restPos[1] - 0.5) < 1e-5);
  assert.ok(Math.abs(restPos[2] - 0.02) < 1e-5);
  assert.ok(Math.abs(restPos[3] - 0.02) < 1e-5);
  assert.ok(Math.abs(restPos[4] - 0.4) < 1e-5);
  assert.ok(Math.abs(restPos[5] - 0.5) < 1e-5);

  // 2. 测试 hosiery_xpbd_edges 与 cloth_xpbd_group 精确拉回距离约束
  const posH = new Float32Array([0, 0, 0, 2, 0, 0]);
  const invMass = new Float32Array([0, 1]);
  const edges = {
    a: new Int32Array([0]),
    b: new Int32Array([1]),
    restLen: new Float32Array([1.0]),
    compliance: new Float32Array([0.0]),
    lambda: new Float32Array([0.0]),
  };
  const okH = runtime.runHosieryXpbdEdges({
    positions: posH,
    invMass,
    edges,
    activeEdges: [0],
    activeEdgeCount: 1,
    invDtSq: 3600,
  });
  assert.equal(okH, true);
  assert.ok(Math.abs(posH[3] - 1.0) < 1e-5, `hosiery_xpbd_edges 应将点 1 拉回 x=1.0，实际 ${posH[3]}`);

  const posC = new Float32Array([0, 0, 0, 2.5, 0, 0]);
  const okC = runtime.runClothXpbdGroup({
    positions: posC,
    invMass,
    group: {
      count: 1,
      a: new Int32Array([0]),
      b: new Int32Array([1]),
      restLen: new Float32Array([1.0]),
      compliance: new Float32Array([0.0]),
    },
    invDtSq: 3600,
  });
  assert.equal(okC, true);
  assert.ok(Math.abs(posC[3] - 1.0) < 1e-5, `cloth_xpbd_group 应将点 1 拉回 x=1.0，实际 ${posC[3]}`);

  // 恢复默认 auto 模式
  await initClothWasm({ mode: 'auto' });
});
