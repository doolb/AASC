// MMD-AR 通用 MD 布料与表面液体 WASM SIMD / Scalar 运行时封装（纯 ESM，零全局污染）
// 职责：自动探测 WASM SIMD 支持并按需异步加载 md-cloth-simd.wasm / md-cloth-scalar.wasm，
// 管理线性内存扩容与安全视图，提供液体网格步进、丝袜 Rest Surface 同步与 XPBD 约束投影接口；
// 当环境不支持或用户切到 js-cpu 时无缝降级为 JS CPU 基准后端。

import { hasWasmSimdSupport } from './md-cloth-adapter.mjs';

const PAGE_BYTES = 65536;
const MAX_WASM_BYTES = 32 * 1024 * 1024;

// 模块级运行时状态（按需加载缓存，不污染 globalThis）
let preferredMode = 'auto'; // 'auto' | 'wasm-simd' | 'wasm-scalar' | 'js-cpu'
let activeRuntime = null;
let loadingPromise = null;
const cachedRuntimes = new Map();

/**
 * 读取 .wasm 二进制（兼容浏览器 fetch 与 Node.js file:// 环境）
 * @param {string} fileName
 * @returns {Promise<ArrayBuffer>}
 */
async function loadWasmBytes(fileName) {
  const url = new URL(`./wasm/${fileName}`, import.meta.url);
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const fs = await import('node:fs/promises');
    const buf = await fs.readFile(url);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`加载 WASM 失败 HTTP ${resp.status}: ${url.href}`);
  }
  return resp.arrayBuffer();
}

/**
 * 封装单个 WASM 实例的内存与内核调用器
 * @param {WebAssembly.Instance} instance
 * @param {'wasm-simd'|'wasm-scalar'} backendName
 */
function createRuntimeWrapper(instance, backendName) {
  const exportsObj = instance.exports;
  const memory = exportsObj.memory;
  const hasSimd = Boolean(exportsObj.cloth_has_simd && exportsObj.cloth_has_simd() === 1);

  /**
   * 确保线性内存容量足够容纳 base + neededBytes
   * @param {number} neededBytes
   */
  function ensureCapacity(neededBytes) {
    const base = exportsObj.cloth_heap_base ? exportsObj.cloth_heap_base() : 65536;
    const required = base + neededBytes + 4096;
    const current = memory.buffer.byteLength;
    if (required <= current) return true;
    if (required > MAX_WASM_BYTES) return false;
    const growPages = Math.ceil((required - current) / PAGE_BYTES);
    try {
      memory.grow(growPages);
      return true;
    } catch (_error) {
      return false;
    }
  }

  /**
   * 在一次批量调用中执行表面液体 3 通道步进 + 蒸发 + RGBA 贴图打包
   */
  function runLiquidStep({
    reservoirs,
    channels,
    soaked,
    rgba,
    width,
    height,
    dt,
    viscosity,
    tension,
    absorption,
    mobility,
    pinThreshold,
    downStep,
    evapWater,
    evapHeavy,
  }) {
    const count = width * height;
    const fBytes = count * 4;
    const totalBytes = fBytes * 5 + count * 4 + 256;
    if (!ensureCapacity(totalBytes)) return null;

    exportsObj.cloth_alloc_reset();
    const pSurface = exportsObj.cloth_alloc_bytes(fBytes);
    const pSoaked = exportsObj.cloth_alloc_bytes(fBytes);
    const pFoam = exportsObj.cloth_alloc_bytes(fBytes);
    const pSlime = exportsObj.cloth_alloc_bytes(fBytes);
    const pScratch = exportsObj.cloth_alloc_bytes(fBytes);
    const pRgba = exportsObj.cloth_alloc_bytes(count * 4);
    const pStats = exportsObj.cloth_alloc_bytes(32);

    const buf = memory.buffer;
    const fSurface = new Float32Array(buf, pSurface, count);
    const fSoaked = new Float32Array(buf, pSoaked, count);
    const fFoam = new Float32Array(buf, pFoam, count);
    const fSlime = new Float32Array(buf, pSlime, count);
    const uRgba = new Uint8Array(buf, pRgba, count * 4);
    const fStats = new Float32Array(buf, pStats, 6);

    fSurface.set(reservoirs.surface);
    fSoaked.set(soaked);
    fFoam.set(reservoirs.foam);
    fSlime.set(reservoirs.slime);

    // fStats[0..3] = { runoff, dripVal, dripU, dripV }
    fStats[0] = 0;
    fStats[1] = 0;
    fStats[2] = -1;
    fStats[3] = -1;

    const fieldPtrMap = {
      surface: pSurface,
      foam: pFoam,
      slime: pSlime,
    };

    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c];
      const chPtr = fieldPtrMap[ch.field];
      if (!chPtr) continue;
      const absorbRate = ch.field === 'surface' ? 0.34 : (ch.field === 'foam' ? 0.05 : 0.02);
      exportsObj.liquid_step_channel(
        chPtr,
        pScratch,
        pSoaked,
        width,
        height,
        dt,
        viscosity,
        tension,
        absorption,
        mobility,
        pinThreshold,
        ch.speed,
        ch.diffusion,
        absorbRate,
        downStep,
        pStats
      );
    }

    const runoff = fStats[0];
    const dripVal = fStats[1];
    const dripU = fStats[2];
    const dripV = fStats[3];

    // 蒸发 + 总质量统计 + RGBA 打包
    const pEvapStats = pStats + 16;
    exportsObj.liquid_evap_and_pack(
      pSurface,
      pSoaked,
      pFoam,
      pSlime,
      pRgba,
      count,
      evapWater,
      evapHeavy,
      pEvapStats
    );

    const deltaEvaporated = fStats[4];
    const remainingMass = fStats[5];

    reservoirs.surface.set(fSurface);
    soaked.set(fSoaked);
    reservoirs.foam.set(fFoam);
    reservoirs.slime.set(fSlime);
    rgba.set(uRgba);

    return {
      runoff,
      dripVal,
      dripU,
      dripV,
      deltaEvaporated,
      remainingMass,
    };
  }

  /**
   * 仅执行 RGBA 贴图打包（用于 splash / dryAll）
   */
  function runLiquidPack({ reservoirs, soaked, rgba, count }) {
    const fBytes = count * 4;
    if (!ensureCapacity(fBytes * 4 + count * 4 + 128)) return false;

    exportsObj.cloth_alloc_reset();
    const pSurface = exportsObj.cloth_alloc_bytes(fBytes);
    const pSoaked = exportsObj.cloth_alloc_bytes(fBytes);
    const pFoam = exportsObj.cloth_alloc_bytes(fBytes);
    const pSlime = exportsObj.cloth_alloc_bytes(fBytes);
    const pRgba = exportsObj.cloth_alloc_bytes(count * 4);
    const pStats = exportsObj.cloth_alloc_bytes(16);

    const buf = memory.buffer;
    new Float32Array(buf, pSurface, count).set(reservoirs.surface);
    new Float32Array(buf, pSoaked, count).set(soaked);
    new Float32Array(buf, pFoam, count).set(reservoirs.foam);
    new Float32Array(buf, pSlime, count).set(reservoirs.slime);

    exportsObj.liquid_evap_and_pack(pSurface, pSoaked, pFoam, pSlime, pRgba, count, 0, 0, pStats);
    rgba.set(new Uint8Array(buf, pRgba, count * 4));
    return true;
  }

  /**
   * 执行贴身丝袜 Rest Surface 蒙皮重心插值同步
   */
  function runHosierySyncRest({
    bodyPos,
    bodyIdx,
    bodyNormals,
    bindTris,
    bindBary,
    restPositions,
    restNormals,
    vertexCount,
    triCount,
    targetGap,
  }) {
    const needed =
      bodyPos.byteLength +
      bodyIdx.byteLength +
      bodyNormals.byteLength +
      bindTris.byteLength +
      bindBary.byteLength +
      restPositions.byteLength +
      restNormals.byteLength +
      512;
    if (!ensureCapacity(needed)) return false;

    exportsObj.cloth_alloc_reset();
    const pBodyPos = exportsObj.cloth_alloc_bytes(bodyPos.byteLength);
    const pBodyIdx = exportsObj.cloth_alloc_bytes(bodyIdx.byteLength);
    const pBodyNorm = exportsObj.cloth_alloc_bytes(bodyNormals.byteLength);
    const pBindTris = exportsObj.cloth_alloc_bytes(bindTris.byteLength);
    const pBindBary = exportsObj.cloth_alloc_bytes(bindBary.byteLength);
    const pRestPos = exportsObj.cloth_alloc_bytes(restPositions.byteLength);
    const pRestNorm = exportsObj.cloth_alloc_bytes(restNormals.byteLength);

    const buf = memory.buffer;
    new Float32Array(buf, pBodyPos, bodyPos.length).set(bodyPos);
    new Uint32Array(buf, pBodyIdx, bodyIdx.length).set(bodyIdx);
    new Float32Array(buf, pBodyNorm, bodyNormals.length).set(bodyNormals);
    new Int32Array(buf, pBindTris, bindTris.length).set(bindTris);
    new Float32Array(buf, pBindBary, bindBary.length).set(bindBary);
    const outRestPos = new Float32Array(buf, pRestPos, restPositions.length);
    const outRestNorm = new Float32Array(buf, pRestNorm, restNormals.length);
    outRestPos.set(restPositions);
    outRestNorm.set(restNormals);

    exportsObj.hosiery_sync_rest_surface(
      pBodyPos,
      pBodyIdx,
      pBodyNorm,
      pBindTris,
      pBindBary,
      pRestPos,
      pRestNorm,
      vertexCount,
      triCount,
      targetGap
    );

    restPositions.set(outRestPos);
    restNormals.set(outRestNorm);
    return true;
  }

  /**
   * 执行贴身丝袜局部活跃补丁 XPBD 边约束投影
   */
  function runHosieryXpbdEdges({
    positions,
    invMass,
    edges,
    activeEdges,
    activeEdgeCount,
    invDtSq,
  }) {
    if (activeEdgeCount <= 0) return true;
    const needed =
      positions.byteLength +
      invMass.byteLength +
      edges.a.byteLength +
      edges.b.byteLength +
      edges.restLen.byteLength +
      edges.compliance.byteLength +
      edges.lambda.byteLength +
      activeEdgeCount * 4 +
      512;
    if (!ensureCapacity(needed)) return false;

    exportsObj.cloth_alloc_reset();
    const pPos = exportsObj.cloth_alloc_bytes(positions.byteLength);
    const pInvMass = exportsObj.cloth_alloc_bytes(invMass.byteLength);
    const pA = exportsObj.cloth_alloc_bytes(edges.a.byteLength);
    const pB = exportsObj.cloth_alloc_bytes(edges.b.byteLength);
    const pRest = exportsObj.cloth_alloc_bytes(edges.restLen.byteLength);
    const pComp = exportsObj.cloth_alloc_bytes(edges.compliance.byteLength);
    const pLambda = exportsObj.cloth_alloc_bytes(edges.lambda.byteLength);
    const pAct = exportsObj.cloth_alloc_bytes(activeEdgeCount * 4);

    const buf = memory.buffer;
    const fPos = new Float32Array(buf, pPos, positions.length);
    const fLambda = new Float32Array(buf, pLambda, edges.lambda.length);
    const iAct = new Int32Array(buf, pAct, activeEdgeCount);
    fPos.set(positions);
    new Float32Array(buf, pInvMass, invMass.length).set(invMass);
    new Int32Array(buf, pA, edges.a.length).set(edges.a);
    new Int32Array(buf, pB, edges.b.length).set(edges.b);
    new Float32Array(buf, pRest, edges.restLen.length).set(edges.restLen);
    new Float32Array(buf, pComp, edges.compliance.length).set(edges.compliance);
    fLambda.set(edges.lambda);
    for (let k = 0; k < activeEdgeCount; k++) {
      iAct[k] = activeEdges[k];
    }

    exportsObj.hosiery_xpbd_edges(
      pPos,
      pInvMass,
      pA,
      pB,
      pRest,
      pComp,
      pLambda,
      pAct,
      activeEdgeCount,
      invDtSq
    );

    positions.set(fPos);
    edges.lambda.set(fLambda);
    return true;
  }

  /**
   * 执行通用 MD 布料 XPBD 约束组投影
   */
  function runClothXpbdGroup({
    positions,
    invMass,
    group,
    invDtSq,
  }) {
    const edgeCount = group.count;
    if (edgeCount <= 0) return true;
    const needed =
      positions.byteLength +
      invMass.byteLength +
      edgeCount * 16 +
      512;
    if (!ensureCapacity(needed)) return false;

    exportsObj.cloth_alloc_reset();
    const pPos = exportsObj.cloth_alloc_bytes(positions.byteLength);
    const pInvMass = exportsObj.cloth_alloc_bytes(invMass.byteLength);
    const pA = exportsObj.cloth_alloc_bytes(edgeCount * 4);
    const pB = exportsObj.cloth_alloc_bytes(edgeCount * 4);
    const pRest = exportsObj.cloth_alloc_bytes(edgeCount * 4);
    const pComp = exportsObj.cloth_alloc_bytes(edgeCount * 4);

    const buf = memory.buffer;
    const fPos = new Float32Array(buf, pPos, positions.length);
    fPos.set(positions);
    new Float32Array(buf, pInvMass, invMass.length).set(invMass);
    new Int32Array(buf, pA, edgeCount).set(group.a);
    new Int32Array(buf, pB, edgeCount).set(group.b);
    new Float32Array(buf, pRest, edgeCount).set(group.restLen);
    new Float32Array(buf, pComp, edgeCount).set(group.compliance);

    exportsObj.cloth_xpbd_group(pPos, pInvMass, pA, pB, pRest, pComp, edgeCount, invDtSq);
    positions.set(fPos);
    return true;
  }

  return {
    backend: backendName,
    hasSimd,
    ready: true,
    runLiquidStep,
    runLiquidPack,
    runHosierySyncRest,
    runHosieryXpbdEdges,
    runClothXpbdGroup,
  };
}

/**
 * 异步初始化并激活 MD 布料 WASM 内核
 * @param {{ mode?: 'auto'|'wasm-simd'|'wasm-scalar'|'js-cpu' }} [options]
 * @returns {Promise<{ activeBackend: string, ready: boolean, runtime: object|null, reason: string }>}
 */
export async function initClothWasm(options = {}) {
  const mode = options.mode || preferredMode || 'auto';
  preferredMode = mode;

  if (mode === 'js-cpu') {
    activeRuntime = null;
    return {
      activeBackend: 'js-cpu',
      ready: false,
      runtime: null,
      reason: '已切换为 JS CPU 基准后端',
    };
  }

  const simdSupported = hasWasmSimdSupport();
  const targetBackend =
    mode === 'wasm-scalar'
      ? 'wasm-scalar'
      : (simdSupported ? 'wasm-simd' : 'wasm-scalar');

  if (cachedRuntimes.has(targetBackend)) {
    activeRuntime = cachedRuntimes.get(targetBackend);
    return {
      activeBackend: activeRuntime.backend,
      ready: true,
      runtime: activeRuntime,
      reason: activeRuntime.backend === 'wasm-simd' ? 'WASM SIMD128 已就绪' : 'WASM Scalar 已就绪',
    };
  }

  const fileName = targetBackend === 'wasm-simd' ? 'md-cloth-simd.wasm' : 'md-cloth-scalar.wasm';
  loadingPromise = (async () => {
    try {
      const bytes = await loadWasmBytes(fileName);
      const { instance } = await WebAssembly.instantiate(bytes, {});
      const wrapper = createRuntimeWrapper(instance, targetBackend);
      cachedRuntimes.set(targetBackend, wrapper);
      activeRuntime = wrapper;
      return {
        activeBackend: wrapper.backend,
        ready: true,
        runtime: wrapper,
        reason: wrapper.backend === 'wasm-simd' ? 'WASM SIMD128 已就绪' : 'WASM Scalar 已就绪',
      };
    } catch (error) {
      // 若 SIMD 失败，自动回退尝试 Scalar，再不行回退 JS CPU
      if (targetBackend === 'wasm-simd' && mode === 'auto') {
        try {
          const fallbackBytes = await loadWasmBytes('md-cloth-scalar.wasm');
          const { instance } = await WebAssembly.instantiate(fallbackBytes, {});
          const wrapper = createRuntimeWrapper(instance, 'wasm-scalar');
          cachedRuntimes.set('wasm-scalar', wrapper);
          activeRuntime = wrapper;
          return {
            activeBackend: 'wasm-scalar',
            ready: true,
            runtime: wrapper,
            reason: 'WASM SIMD 加载失败，已回退 WASM Scalar',
          };
        } catch (_fallbackErr) {
          // 继续回退 JS CPU
        }
      }
      activeRuntime = null;
      return {
        activeBackend: 'js-cpu',
        ready: false,
        runtime: null,
        reason: `WASM 加载失败（${error?.message || String(error)}），已自动回退 JS CPU`,
      };
    }
  })();

  return loadingPromise;
}

/**
 * 获取当前已激活的 WASM 运行时（同步只读；若未初始化或为 js-cpu 模式返回 null）
 */
export function getClothWasmRuntime() {
  if (preferredMode === 'js-cpu') return null;
  return activeRuntime;
}

/**
 * 获取当前激活后端名称
 * @returns {'wasm-simd'|'wasm-scalar'|'js-cpu'}
 */
export function getActiveClothBackend() {
  if (preferredMode === 'js-cpu' || !activeRuntime) return 'js-cpu';
  return activeRuntime.backend;
}
