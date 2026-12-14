'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const THREE_URL = pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/three.module.js')).href;
const STYLES_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-hosiery-styles.mjs')).href;
const FLOW_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-surface-flow.mjs')).href;
const PBR_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-material-layers.mjs')).href;

test('原 siwa 16 款丝袜款式完整性与花纹贴图库按需缓存', async () => {
  const THREE = await import(THREE_URL);
  const { SIWA_HOSIERY_STYLES, getSiwaHosieryStyle, createHosieryPatternLibrary } = await import(STYLES_URL);

  assert.equal(SIWA_HOSIERY_STYLES.length, 16);
  const glossBlack = getSiwaHosieryStyle('gloss-black');
  assert.ok(glossBlack.gloss >= 2.0, '日系油亮黑丝光泽倍率应 >= 2.0');
  const gothicLace = getSiwaHosieryStyle('gothic-lace');
  assert.equal(gothicLace.pattern, 'lace');
  assert.equal(gothicLace.cutout, true);

  const lib = createHosieryPatternLibrary(THREE, null);
  const t1 = lib.getTexture('fineNet');
  const t2 = lib.getTexture('fineNet');
  assert.ok(t1 && t1 === t2, '相同花纹贴图应命中懒加载缓存');
  assert.equal(t1.wrapS, THREE.RepeatWrapping);
  assert.equal(t1.wrapT, THREE.RepeatWrapping);
  lib.dispose();
});

test('Phase 5 表面液体质量守恒（残差 <= 0.5%）、重力下滑、弯腿反转与一键烘干', async () => {
  const THREE = await import(THREE_URL);
  const { createSurfaceLiquidSolver } = await import(FLOW_URL);

  // 1. 无蒸发条件下：清水质量守恒残差 <= 0.5% 且质心以舒缓挂壁节奏向下流动
  const water = createSurfaceLiquidSolver(THREE, { width: 48, height: 72 });
  water.splash(0.5, 0.78, { type: 'water', radius: 4, amount: 80 });
  const initV = water.getStats().centerOfMassV;
  for (let i = 0; i < 60; i++) {
    water.step(1 / 60, { drying: 0, absorption: 0.6, gravitySign: -1 });
  }
  const sDown = water.getStats();
  assert.ok(sDown.conservationError <= 0.005, `质量守恒残差超标: ${sDown.conservationError}`);
  assert.ok(sDown.centerOfMassV < initV - 0.015 && sDown.centerOfMassV > initV - 0.25, `清水应沿重力舒缓下滑: ${initV} -> ${sDown.centerOfMassV}`);
  assert.ok(sDown.soakedMass > 0, '清水应向织物纤维渗透吸水');

  // 2. 重力反转（模拟弯腿/倒置）时质心向反方向移动
  const beforeInvertV = sDown.centerOfMassV;
  for (let i = 0; i < 60; i++) {
    water.step(1 / 60, { drying: 0, absorption: 0.1, gravitySign: 1 });
  }
  assert.ok(water.getStats().centerOfMassV > beforeInvertV + 0.005, '重力反转后液体应反向流动');

  // 3. 黏度差异：泡沫下流位移显著慢于清水
  const foam = createSurfaceLiquidSolver(THREE, { width: 48, height: 72 });
  foam.splash(0.5, 0.78, { type: 'foam', radius: 4, amount: 80 });
  const foamInitV = foam.getStats().centerOfMassV;
  for (let i = 0; i < 60; i++) {
    foam.step(1 / 60, { drying: 0, gravitySign: -1 });
  }
  const waterDrop = initV - sDown.centerOfMassV;
  const foamDrop = foamInitV - foam.getStats().centerOfMassV;
  assert.ok(foamDrop < waterDrop * 0.25, `泡沫应远慢于清水: waterDrop=${waterDrop}, foamDrop=${foamDrop}`);

  // 4. 一键烘干清零并休眠
  water.dryAll();
  const dried = water.getStats();
  assert.equal(dried.active, false);
  assert.equal(dried.onMesh, 0);

  water.dispose();
  foam.dispose();
});

test('默认丝袜阴影强度 150% 及花纹/液体 uniform 与毛绒外壳共享', async () => {
  const THREE = await import(THREE_URL);
  const { createFabricPbrMaterial, createFurShellMaterials } = await import(PBR_URL);
  const { createSurfaceLiquidSolver } = await import(FLOW_URL);

  const mat = createFabricPbrMaterial(THREE, { materialId: 0 });
  assert.equal(mat.uniforms.uShadowStrength.value, 1.5);
  assert.equal(mat.uniforms.uGlossBoost.value, 1.0);

  const liquid = createSurfaceLiquidSolver(THREE, { width: 32, height: 48 });
  mat.setLiquidTexture(liquid.texture);
  const furPack = createFurShellMaterials(THREE, mat, { preset: 'short', modelHeight: 16.5 });
  assert.equal(mat.uniforms.uUseLiquidMap.value, 1.0);
  assert.equal(furPack.materials[0].uniforms.uLiquidMap, mat.uniforms.uLiquidMap);
  assert.equal(furPack.materials[0].uniforms.uShadowStrength, mat.uniforms.uShadowStrength);

  furPack.dispose();
  mat.dispose();
  liquid.dispose();
});

test('参考 fabric-tear 升级：3D 液膜壳层鼓起厚度、stayWet 保湿与 3D 坠落液滴生成/重力回收', async () => {
  const THREE = await import(THREE_URL);
  const { createSurfaceLiquidSolver, computeLiquidFilmDepth, LIQUID_STYLE_PRESETS } = await import(FLOW_URL);
  const { createFabricPbrMaterial, createLiquidFilmMaterial } = await import(PBR_URL);

  // 1. 高黏度（蜂蜜）液膜鼓起厚度显著大于低黏度（清水）
  const waterDepth = computeLiquidFilmDepth(LIQUID_STYLE_PRESETS.water.viscosity, LIQUID_STYLE_PRESETS.water.surfaceTension, 16.5);
  const honeyDepth = computeLiquidFilmDepth(LIQUID_STYLE_PRESETS.honey.viscosity, LIQUID_STYLE_PRESETS.honey.surfaceTension, 16.5);
  assert.ok(honeyDepth > waterDepth * 2.5, `高黏度液膜鼓起应远大于清水: water=${waterDepth}, honey=${honeyDepth}`);

  // 2. stayWet: true 时蒸发为 0，且溢出触发 3D 坠落液滴并受重力下落最终回收
  const solver = createSurfaceLiquidSolver(THREE, { width: 48, height: 72, stayWet: true, drying: 0.8 });
  solver.splash(0.5, 0.08, { type: 'water', radius: 3, amount: 120 });
  let maxDropsSeen = 0;
  for (let i = 0; i < 30; i++) {
    solver.step(1 / 60, {
      modelHeight: 16.5,
      sampleDropPosition: () => [0, 3.0, 0],
    });
    if (solver.drops.length > maxDropsSeen) maxDropsSeen = solver.drops.length;
  }
  assert.equal(solver.getStats().totalEvaporated, 0, 'stayWet 开启时不应自然蒸发');
  assert.ok(maxDropsSeen > 0, '底部/高厚度溢出应生成 3D 坠落液滴');
  const firstY = solver.drops[0]?.y;
  solver.step(1 / 30, { modelHeight: 16.5 });
  if (solver.drops[0] && firstY !== undefined) {
    assert.ok(solver.drops[0].y < firstY, '3D 液滴应受重力持续下落');
  }

  // 3. 3D 液膜壳层材质共享 uLiquidMap / uDamageMap 并开启原生软阴影
  const baseMat = createFabricPbrMaterial(THREE, { materialId: 0 });
  baseMat.setLiquidTexture(solver.texture);
  const filmMat = createLiquidFilmMaterial(THREE, baseMat, { color: '#f7f3eb', opacity: 0.88, filmDepth: honeyDepth });
  assert.equal(filmMat.lights, true);
  assert.equal(filmMat.uniforms.uLiquidMap, baseMat.uniforms.uLiquidMap);
  assert.equal(filmMat.uniforms.uDamageMap, baseMat.uniforms.uDamageMap);
  assert.ok(filmMat.fragmentShader.includes('shadeLiquidInterface'));
  assert.ok(filmMat.fragmentShader.includes('getShadow('));

  filmMat.dispose();
  baseMat.dispose();
  solver.dispose();
});
