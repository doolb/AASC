// MMD-AR Phase 5 丝袜表面液体流体与 3D 液滴求解器（纯 ESM）
// 参考 fabric-tear.vercel.app 物理架构：支持完整流体参数（颜色/不透明度/水量/半径/黏度/表面张力/浸透/干燥/保持湿润）、
// 3D 立体液膜厚度驱动与底部/高厚度溢出自由滴落 3D 水滴（drops），同时兼容水/泡沫/黏液/局部吹干；优先走 WASM SIMD 内核，自动回退 JS CPU。

import { getClothWasmRuntime } from './md-cloth-wasm.mjs';

export const SURFACE_LIQUID_TYPES = Object.freeze({
  water: Object.freeze({ key: 'water', field: 'surface', label: '清水（透明水膜）', speed: 7.5, diffusion: 0.45 }),
  foam: Object.freeze({ key: 'foam', field: 'foam', label: '沐浴泡沫（绵密气泡）', speed: 0.55, diffusion: 0.22 }),
  slime: Object.freeze({ key: 'slime', field: 'slime', label: '黏液（高光缓流）', speed: 1.8, diffusion: 0.10 }),
  dry: Object.freeze({ key: 'dry', field: 'dry', label: '局部吹干（擦除水分）', speed: 0, diffusion: 0 }),
});

// 参考 fabric-tear 的 5 套常用液体快捷预设
export const LIQUID_STYLE_PRESETS = Object.freeze({
  water: Object.freeze({
    key: 'water', label: '清水（清透水膜）', tool: 'water',
    color: '#c8e8ff', opacity: 0.24, volume: 22, radius: 14, viscosity: 1.4, surfaceTension: 0.85, absorption: 1.0, drying: 0.12,
  }),
  milk: Object.freeze({
    key: 'milk', label: '牛奶（浓白乳液）', tool: 'water',
    color: '#f7f3eb', opacity: 0.88, volume: 24, radius: 13, viscosity: 3.2, surfaceTension: 1.15, absorption: 0.65, drying: 0.08,
  }),
  lotion: Object.freeze({
    key: 'lotion', label: '柔滑乳液（浓稠挂壁）', tool: 'water',
    color: '#f2ece6', opacity: 0.82, volume: 22, radius: 11, viscosity: 5.6, surfaceTension: 1.55, absorption: 0.35, drying: 0.04,
  }),
  honey: Object.freeze({
    key: 'honey', label: '蜂蜜（琥珀高黏）', tool: 'water',
    color: '#d8891e', opacity: 0.78, volume: 20, radius: 11, viscosity: 6.8, surfaceTension: 1.7, absorption: 0.25, drying: 0.02,
  }),
  slime: Object.freeze({
    key: 'slime', label: '透明黏液（高光缓流）', tool: 'slime',
    color: '#d8f6ee', opacity: 0.56, volume: 22, radius: 12, viscosity: 5.2, surfaceTension: 1.65, absorption: 0.2, drying: 0.03,
  }),
  foam: Object.freeze({
    key: 'foam', label: '沐浴泡沫（绵密气泡）', tool: 'foam',
    color: '#eaf4fc', opacity: 0.90, volume: 26, radius: 16, viscosity: 4.5, surfaceTension: 1.3, absorption: 0.3, drying: 0.06,
  }),
});

const FLUID_CHANNELS = [
  SURFACE_LIQUID_TYPES.water,
  SURFACE_LIQUID_TYPES.foam,
  SURFACE_LIQUID_TYPES.slime,
];

const MAX_FALLING_DROPS = 48;

/**
 * 根据黏度与表面张力计算 3D 液膜鼓起厚度上限（参考 fabric-tear 物理标定）
 * @param {number} viscosity 1..8
 * @param {number} surfaceTension 0.2..2.0
 * @param {number} modelHeight
 */
export function computeLiquidFilmDepth(viscosity = 2.0, surfaceTension = 1.0, modelHeight = 16.5) {
  const visc01 = Math.max(0, Math.min(1, (viscosity - 1) / 7));
  const tens = Math.max(0.2, Math.min(2.0, surfaceTension));
  // 清水约 0.0020 * H，高黏度乳液/蜂蜜可达 0.0095 * H 的立体鼓起
  const ratio = (0.0018 + 0.0068 * Math.pow(visc01, 1.25)) * (0.82 + 0.18 * tens);
  return ratio * Math.max(0.5, modelHeight);
}

/**
 * 创建丝袜表面四储层流体 + 3D 自由坠落液滴求解器
 * 贴图通道约定：R = soaked（吸水湿透），G = film（立体液膜厚度），B = 128 + 127*tanh((foam - slime)*1.6)
 * @param {object} THREE
 * @param {object} [options]
 */
export function createSurfaceLiquidSolver(THREE, options = {}) {
  const width = Math.max(32, Math.min(192, options.width ?? 96));
  const height = Math.max(48, Math.min(288, options.height ?? 144));
  const count = width * height;

  const surface = new Float32Array(count);
  const soaked = new Float32Array(count);
  const foam = new Float32Array(count);
  const slime = new Float32Array(count);
  const scratch = new Float32Array(count);
  const reservoirs = { surface, foam, slime };

  const rgba = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    rgba[i * 4 + 2] = 128;
    rgba[i * 4 + 3] = 255;
  }

  const texture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  if ('colorSpace' in texture && THREE.NoColorSpace) {
    texture.colorSpace = THREE.NoColorSpace;
  }
  texture.needsUpdate = true;

  // 实时物理配置（支持面板即时调节）
  const config = {
    color: options.color ?? '#c8e8ff',
    opacity: options.opacity ?? 0.24,
    volume: options.volume ?? 22,
    radius: options.radius ?? 14,
    viscosity: options.viscosity ?? 1.8,
    surfaceTension: options.surfaceTension ?? 0.9,
    absorption: options.absorption ?? 1.0,
    drying: options.drying ?? 0.12,
    stayWet: Boolean(options.stayWet),
  };

  // 3D 自由坠落液滴池（局部空间坐标，随重力加速下坠并自动回收）
  const drops = [];
  let dropCooldown = 0;
  let active = false;
  let totalInjected = 0;
  let totalRunoff = 0;
  let totalEvaporated = 0;

  function packTexture() {
    const wasmRt = getClothWasmRuntime();
    if (wasmRt && wasmRt.runLiquidPack({ reservoirs, soaked, rgba, count })) {
      texture.needsUpdate = true;
      return;
    }
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const filmVal = surface[i] + slime[i] * 1.15 + foam[i] * 0.85;
      rgba[o] = Math.min(255, Math.round(soaked[i] * 165));
      rgba[o + 1] = Math.min(255, Math.round(filmVal * 155));
      rgba[o + 2] = 128 + Math.round(127 * Math.tanh((foam[i] - slime[i]) * 1.6));
      rgba[o + 3] = 255;
    }
    texture.needsUpdate = true;
  }

  function setConfig(patch = {}) {
    if (patch.color !== undefined) config.color = String(patch.color);
    if (patch.opacity !== undefined) config.opacity = Math.max(0, Math.min(1, Number(patch.opacity) || 0));
    if (patch.volume !== undefined) config.volume = Math.max(4, Math.min(80, Number(patch.volume) || 20));
    if (patch.radius !== undefined) config.radius = Math.max(4, Math.min(36, Number(patch.radius) || 14));
    if (patch.viscosity !== undefined) config.viscosity = Math.max(0.6, Math.min(8.0, Number(patch.viscosity) || 2.0));
    if (patch.surfaceTension !== undefined) config.surfaceTension = Math.max(0.2, Math.min(2.0, Number(patch.surfaceTension) || 0.9));
    if (patch.absorption !== undefined) config.absorption = Math.max(0, Math.min(3.0, Number(patch.absorption) || 0));
    if (patch.drying !== undefined) config.drying = Math.max(0, Math.min(1.5, Number(patch.drying) || 0));
    if (patch.stayWet !== undefined) config.stayWet = Boolean(patch.stayWet);
    return { ...config };
  }

  /**
   * 生成一颗 3D 坠落液滴（若液滴池已满则复用最早一颗）
   */
  function spawnDrop(pos3, radius = 0.08) {
    if (!pos3 || !Number.isFinite(pos3[0] + pos3[1] + pos3[2])) return;
    const drop = {
      x: pos3[0],
      y: pos3[1],
      z: pos3[2],
      vx: (Math.random() - 0.5) * radius * 1.2,
      vy: -radius * 3.5,
      vz: (Math.random() - 0.5) * radius * 1.2,
      radius,
      age: 0,
      maxAge: 1.6,
    };
    if (drops.length >= MAX_FALLING_DROPS) {
      drops.shift();
    }
    drops.push(drop);
  }

  /**
   * 在指定 UV 位置泼洒液体或局部吹干（按高斯核归一化注入，保证半径变化不虚增质量）
   */
  function splash(u, v, params = {}) {
    const kindKey = SURFACE_LIQUID_TYPES[params.type] ? params.type : 'water';
    const field = SURFACE_LIQUID_TYPES[kindKey].field;
    const cu = ((Number(u) || 0) % 1 + 1) % 1;
    const cv = Math.max(0.01, Math.min(0.99, Number(v) || 0.5));
    const cx = cu * width;
    const cy = cv * height;
    const r = Math.max(1.5, Math.min(18, params.radius ?? (config.radius * 0.34)));
    const doseTotal = Math.max(0.2, Math.min(350, params.amount ?? (config.volume * 2.2)));

    const minY = Math.max(0, Math.floor(cy - r * 3));
    const maxY = Math.min(height - 1, Math.ceil(cy + r * 3));
    const spanX = Math.ceil(r * 3);
    const invTwoR2 = 1 / (2 * r * r);

    const cells = [];
    let weightSum = 0;
    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let dx = -spanX; dx <= spanX; dx++) {
        const x = ((Math.floor(cx) + dx) % width + width) % width;
        const w = Math.exp(-(dx * dx + dy * dy) * invTwoR2);
        if (w > 1e-4) {
          cells.push(y * width + x, w);
          weightSum += w;
        }
      }
    }
    if (weightSum <= 1e-6) return;

    if (field === 'dry') {
      for (let k = 0; k < cells.length; k += 2) {
        const idx = cells[k];
        const lossCap = (doseTotal * 3 * cells[k + 1]) / weightSum;
        for (const arr of [surface, soaked, foam, slime]) {
          const loss = Math.min(arr[idx], lossCap);
          arr[idx] -= loss;
          totalEvaporated += loss;
        }
      }
      packTexture();
      return;
    }

    const target = reservoirs[field];
    for (let k = 0; k < cells.length; k += 2) {
      target[cells[k]] += (doseTotal * cells[k + 1]) / weightSum;
    }
    totalInjected += doseTotal;
    active = true;
    packTexture();
  }

  function drenchAll(type = 'water', intensity = 1.0) {
    const kindKey = SURFACE_LIQUID_TYPES[type] ? type : 'water';
    const amt = config.volume * 1.9 * Math.max(0.3, Math.min(2.5, intensity));
    for (let k = 0; k < 6; k++) {
      splash((k + 0.5) / 6, 0.84 - (k % 2) * 0.16, { type: kindKey, radius: Math.max(4.5, config.radius * 0.42), amount: amt });
    }
  }

  /**
   * 推进一帧表面液体流动、吸水、蒸发与 3D 液滴坠落
   * @param {number} dt 秒
   * @param {object} [params]
   */
  function step(dt = 1 / 60, params = {}) {
    const clampedDt = Math.min(Math.max(dt, 1 / 240), 0.04);
    const modelHeight = Math.max(0.5, Number(params.modelHeight) || 16.5);

    // 更新已有 3D 坠落液滴的重力运动
    if (drops.length > 0) {
      const gravity = modelHeight * 2.8;
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.age += clampedDt;
        d.vy -= gravity * clampedDt;
        d.x += d.vx * clampedDt;
        d.y += d.vy * clampedDt;
        d.z += d.vz * clampedDt;
        if (d.age >= d.maxAge || d.y < -modelHeight * 0.05) {
          drops.splice(i, 1);
        }
      }
    }

    if (!active) return;

    const viscosity = Math.max(0.4, params.viscosity ?? config.viscosity);
    const tension = Math.max(0.2, params.surfaceTension ?? config.surfaceTension);
    const absorption = Math.max(0, params.absorption ?? config.absorption);
    const stayWet = params.stayWet ?? config.stayWet;
    const baseDry = stayWet ? 0 : Math.max(0, params.drying ?? config.drying);
    const drying = baseDry + Math.max(0, params.windDry ?? 0) * 0.45;
    const downStep = (params.gravitySign ?? -1) < 0 ? -1 : 1;
    // 对齐参考站 fabric-tear 的黏度/张力流阻标定：viscosity^0.7 * (0.7 + 0.3 * tension)
    const flowDenom = Math.pow(viscosity, 0.7) * (0.7 + 0.3 * tension);
    const mobility = clampedDt / flowDenom;
    const pinThreshold = 0.045 * tension;
    const sampleDropPos = typeof params.sampleDropPosition === 'function' ? params.sampleDropPosition : null;
    dropCooldown = Math.max(0, dropCooldown - clampedDt);

    let dripCandidateU = -1;
    let dripCandidateV = -1;
    let dripCandidateVal = 0;
    const evapWater = Math.min(0.25, drying * 0.12 * clampedDt);
    const evapHeavy = Math.min(0.15, drying * 0.04 * clampedDt);

    // 优先走 WASM SIMD / Scalar 批量内核（三通道 + 蒸发 + RGBA 打包一次完成）
    const wasmRt = getClothWasmRuntime();
    const wasmResult = wasmRt
      ? wasmRt.runLiquidStep({
          reservoirs,
          channels: FLUID_CHANNELS,
          soaked,
          rgba,
          width,
          height,
          dt: clampedDt,
          viscosity,
          tension,
          absorption,
          mobility,
          pinThreshold,
          downStep,
          evapWater,
          evapHeavy,
        })
      : null;

    if (wasmResult) {
      totalRunoff += wasmResult.runoff;
      totalEvaporated += wasmResult.deltaEvaporated;
      dripCandidateVal = wasmResult.dripVal;
      dripCandidateU = wasmResult.dripU;
      dripCandidateV = wasmResult.dripV;

      if (sampleDropPos && dropCooldown <= 0 && dripCandidateU >= 0) {
        const pos3 = sampleDropPos(dripCandidateU, dripCandidateV);
        if (pos3) {
          const dropR = modelHeight * (0.0042 + Math.min(0.004, dripCandidateVal * 0.0012));
          spawnDrop(pos3, dropR);
          dropCooldown = 0.16 + 0.08 * viscosity;
        }
      }

      texture.needsUpdate = true;
      if (wasmResult.remainingMass < 1e-4) {
        active = false;
      }
      return;
    }

    for (const ch of FLUID_CHANNELS) {
      const a = reservoirs[ch.field];
      scratch.set(a);
      // 表面张力越高，水平摊开扩散越慢，液体越容易聚拢成饱满水团
      const spread = (0.75 * mobility * ch.diffusion) / tension;

      for (let y = 0; y < height; y++) {
        const rowOff = y * width;
        const nextY = y + downStep;
        for (let x = 0; x < width; x++) {
          const i = rowOff + x;
          const val = a[i];
          if (val < 1e-7) continue;

          // 1. 织物吸水（黏度越高，浸透越慢）
          const absorbRate = ch.field === 'surface' ? 0.34 : (ch.field === 'foam' ? 0.05 : 0.02);
          const absorb = Math.min(
            val * 0.40,
            (val * clampedDt * absorption * absorbRate) / ((1 + viscosity * 0.22) * (1 + soaked[i]))
          );
          scratch[i] -= absorb;
          soaked[i] += absorb;
          let rem = val - absorb;

          // 2. 环向水平扩散（低厚度时受表面张力抑制，保持清晰接触角边缘）
          const leftIdx = rowOff + (x === 0 ? width - 1 : x - 1);
          const rightIdx = rowOff + (x === width - 1 ? 0 : x + 1);
          const edgeHold = val < pinThreshold * 1.8 ? 0.28 : 1.0;
          const dL = Math.min(rem * 0.12, Math.max(0, val - a[leftIdx]) * spread * edgeHold);
          const dR = Math.min(rem * 0.12, Math.max(0, val - a[rightIdx]) * spread * edgeHold);
          scratch[i] -= (dL + dR);
          scratch[leftIdx] += dL;
          scratch[rightIdx] += dR;
          rem -= (dL + dR);

          // 3. 接触线表面张力滞留（薄液膜挂壁不下滑，只有聚成较厚液团时才缓缓顺腿流下）
          const overPin = Math.max(0, (rem - pinThreshold) / Math.max(pinThreshold * 2.2, 1e-4));
          const pinFactor = overPin >= 1 ? 1 : (overPin * overPin * (3 - 2 * overPin));
          const down = rem * pinFactor * Math.min(0.45, ch.speed * mobility * (0.45 + Math.min(0.85, rem * 0.65)));
          scratch[i] -= down;
          if (nextY >= 0 && nextY < height) {
            scratch[nextY * width + x] += down;
            if (rem > 1.45 * tension && rem > dripCandidateVal) {
              dripCandidateVal = rem;
              dripCandidateU = (x + 0.5) / width;
              dripCandidateV = (y + 0.5) / height;
            }
          } else {
            totalRunoff += down;
            if (down > 0.012 && down > dripCandidateVal * 0.1) {
              dripCandidateVal = Math.max(dripCandidateVal, down * 14);
              dripCandidateU = (x + 0.5) / width;
              dripCandidateV = (y + 0.5) / height;
            }
          }
        }
      }
      a.set(scratch);
    }

    // 触发 3D 自由滴落液滴
    if (sampleDropPos && dropCooldown <= 0 && dripCandidateU >= 0) {
      const pos3 = sampleDropPos(dripCandidateU, dripCandidateV);
      if (pos3) {
        const dropR = modelHeight * (0.0042 + Math.min(0.004, dripCandidateVal * 0.0012));
        spawnDrop(pos3, dropR);
        dropCooldown = 0.16 + 0.08 * viscosity;
      }
    }

    // 4. 蒸发衰减（对齐参考站 0.02 * drying 缓慢干燥，stayWet 为 true 时跳过）
    let remainingMass = 0;
    for (let i = 0; i < count; i++) {
      if (evapWater > 0) {
        const ds = Math.min(surface[i], surface[i] * evapWater + 1e-4 * evapWater);
        const dk = Math.min(soaked[i], soaked[i] * evapWater * 0.65 + 1e-4 * evapWater);
        surface[i] -= ds;
        soaked[i] -= dk;
        totalEvaporated += ds + dk;
      }
      if (evapHeavy > 0) {
        const df = Math.min(foam[i], foam[i] * evapHeavy);
        const dl = Math.min(slime[i], slime[i] * evapHeavy);
        foam[i] -= df;
        slime[i] -= dl;
        totalEvaporated += df + dl;
      }
      remainingMass += surface[i] + soaked[i] + foam[i] + slime[i];
    }

    packTexture();
    if (remainingMass < 1e-4) {
      active = false;
    }
  }

  function dryAll() {
    surface.fill(0);
    soaked.fill(0);
    foam.fill(0);
    slime.fill(0);
    drops.length = 0;
    totalInjected = 0;
    totalRunoff = 0;
    totalEvaporated = 0;
    active = false;
    packTexture();
  }

  function getStats() {
    let surfaceMass = 0;
    let soakedMass = 0;
    let foamMass = 0;
    let slimeMass = 0;
    let weightedY = 0;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const i = rowOff + x;
        surfaceMass += surface[i];
        soakedMass += soaked[i];
        foamMass += foam[i];
        slimeMass += slime[i];
        weightedY += (surface[i] + soaked[i] + foam[i] + slime[i]) * (y / (height - 1));
      }
    }
    const onMesh = surfaceMass + soakedMass + foamMass + slimeMass;
    const accounted = onMesh + totalRunoff + totalEvaporated;
    const conservationError = totalInjected > 1e-6
      ? Math.abs(accounted - totalInjected) / totalInjected
      : 0;
    return {
      active,
      dropCount: drops.length,
      totalInjected,
      onMesh,
      totalRunoff,
      totalEvaporated,
      conservationError,
      centerOfMassV: onMesh > 1e-6 ? weightedY / onMesh : 0.5,
      surfaceMass,
      soakedMass,
      foamMass,
      slimeMass,
    };
  }

  function dispose() {
    drops.length = 0;
    texture.dispose?.();
  }

  return {
    texture,
    width,
    height,
    config,
    drops,
    setConfig,
    spawnDrop,
    splash,
    drenchAll,
    step,
    dryAll,
    getStats,
    dispose,
  };
}
