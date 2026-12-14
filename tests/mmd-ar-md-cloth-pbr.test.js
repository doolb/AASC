'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PBR_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-material-layers.mjs')).href;
const THREE_URL = pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/three.module.js')).href;

test('内置 8 槽材质调色板完整性与 ID 通道解码（精确 0..7 与 0..255 分段）', async () => {
  const { FABRIC_MATERIAL_PALETTE, decodeMaterialIdChannel } = await import(PBR_URL);
  assert.equal(FABRIC_MATERIAL_PALETTE.length, 8);
  for (let i = 0; i < 8; i++) {
    const p = FABRIC_MATERIAL_PALETTE[i];
    assert.equal(p.id, i);
    assert.equal(p.color.length, 3);
    assert.ok(p.denier >= 8 && p.denier <= 100);
    assert.ok(p.ior >= 1.4 && p.ior <= 1.7);
    assert.equal(decodeMaterialIdChannel(i), i);
  }
  // 8 档灰度映射（如 32->1, 96->3, 240->7）
  assert.equal(decodeMaterialIdChannel(32), 1);
  assert.equal(decodeMaterialIdChannel(96), 3);
  assert.equal(decodeMaterialIdChannel(240), 7);
});

test('光学覆盖率单调性：丹数递增、掠射加深、拉伸变透与 100% 不透锁定优先级', async () => {
  const { computeEffectiveCoverage } = await import(PBR_URL);

  // 1. 丹数越高越不透明
  const c8 = computeEffectiveCoverage({ denier: 8 }, { ndotv: 1, stretch: 1 });
  const c20 = computeEffectiveCoverage({ denier: 20 }, { ndotv: 1, stretch: 1 });
  const c64 = computeEffectiveCoverage({ denier: 64 }, { ndotv: 1, stretch: 1 });
  const c100 = computeEffectiveCoverage({ denier: 100 }, { ndotv: 1, stretch: 1 });
  assert.ok(c8 < c20 && c20 < c64 && c64 < c100 && c100 === 1.0);

  // 2. 掠射角（NdotV 越小）边缘轮廓更不透
  const front = computeEffectiveCoverage({ denier: 20 }, { ndotv: 1.0, stretch: 1.0 });
  const edge = computeEffectiveCoverage({ denier: 20 }, { ndotv: 0.15, stretch: 1.0 });
  assert.ok(edge > front + 0.15, `掠射角加深不足: front=${front}, edge=${edge}`);

  // 3. 拉伸增大时织线稀疏变透
  const relaxed = computeEffectiveCoverage({ denier: 20, stretchSense: 1.0 }, { ndotv: 0.8, stretch: 1.0 });
  const stretched = computeEffectiveCoverage({ denier: 20, stretchSense: 1.0 }, { ndotv: 0.8, stretch: 1.45 });
  assert.ok(stretched < relaxed * 0.75, `拉伸变透不足: relaxed=${relaxed}, stretched=${stretched}`);

  // 4. 100% 不透锁定绝对优先（即使 8D 强拉伸也保持 1.0）
  const locked = computeEffectiveCoverage({ denier: 8, opaqueLock: true, stretchSense: 2.0 }, { ndotv: 1.0, stretch: 1.8 });
  assert.equal(locked, 1.0);
});

test('Three.js r160 PBR 材质构建、内置分区 Material ID 贴图（NearestFilter）与场景灯光同步', async () => {
  const THREE = await import(THREE_URL);
  const {
    createFabricPbrMaterial,
    createBuiltinMaterialIdTexture,
    syncSceneLighting,
  } = await import(PBR_URL);

  const mat = createFabricPbrMaterial(THREE, { materialId: 1 });
  assert.equal(mat.uniforms.uActiveMaterialId.value, 1);
  assert.equal(mat.uniforms.uPaletteColorDenier.value.length, 8);
  assert.equal(mat.uniforms.uUseMaterialIdMap.value, 0.0);

  // 切换内置分区样例贴图，验证强制 NearestFilter 与线性空间
  const tex = createBuiltinMaterialIdTexture(THREE, 'lace-latex-mix');
  assert.ok(tex);
  assert.equal(tex.magFilter, THREE.NearestFilter);
  assert.equal(tex.minFilter, THREE.NearestFilter);
  mat.setMaterialIdTexture(tex);
  assert.equal(mat.uniforms.uUseMaterialIdMap.value, 1.0);
  assert.equal(mat.uniforms.uMaterialIdMap.value, tex);

  // 清除贴图恢复占位
  mat.setMaterialIdTexture(null);
  assert.equal(mat.uniforms.uUseMaterialIdMap.value, 0.0);

  // 场景主光/补光/环境光同步
  const scene = new THREE.Scene();
  const key = new THREE.DirectionalLight(0xffeedd, 1.8);
  key.position.set(2, 4, 3);
  const fill = new THREE.DirectionalLight(0x88aaff, 0.6);
  fill.position.set(-3, 1, 2);
  const amb = new THREE.AmbientLight(0x404050, 0.9);
  scene.add(key, fill, amb);

  syncSceneLighting(mat, scene);
  assert.ok(mat.uniforms.uKeyLightColor.value.x > 1.5);
  assert.ok(mat.uniforms.uFillLightColor.value.z > 0.5);
  assert.ok(mat.uniforms.uAmbientColor.value.z > 0.05);

  mat.dispose();
});

test('多 Pass 顶点外扩毛绒（Shell Fur）：短/中/长绒自适应层数、重力垂坠、ID=5 过滤与主材质 uniform 共享', async () => {
  const THREE = await import(THREE_URL);
  const {
    createFabricPbrMaterial,
    createFurShellMaterials,
    createBuiltinMaterialIdTexture,
    resolveFurShellParams,
    MAX_FUR_SHELL_LAYERS,
  } = await import(PBR_URL);

  // 1. 默认档位为 short，支持 10% 最小长度倍率；短/中/长绒参数单调递增（16/24/32 层、长度、重力）
  const defaultCfg = resolveFurShellParams({ modelHeight: 16.5 });
  assert.equal(defaultCfg.presetKey, 'short');
  const minLenCfg = resolveFurShellParams({ preset: 'short', lengthScale: 0.1, modelHeight: 16.5 });
  assert.ok(Math.abs(minLenCfg.furLength - defaultCfg.furLength * 0.1) < 1e-6);

  const shortCfg = resolveFurShellParams({ preset: 'short', modelHeight: 16.5 });
  const medCfg = resolveFurShellParams({ preset: 'medium', modelHeight: 16.5 });
  const longCfg = resolveFurShellParams({ preset: 'long', modelHeight: 16.5 });
  assert.equal(shortCfg.layers, 16);
  assert.equal(medCfg.layers, 24);
  assert.equal(longCfg.layers, 32);
  assert.ok(shortCfg.furLength < medCfg.furLength && medCfg.furLength < longCfg.furLength);
  assert.ok(shortCfg.gravity < medCfg.gravity && medCfg.gravity < longCfg.gravity);
  assert.ok(shortCfg.density > medCfg.density && medCfg.density > longCfg.density);

  // 2. 毛绒袜口 + 20D 黑丝分区贴图在顶部含 ID=5（毛绒），中段含 ID=0（黑丝）
  const plushCuffTex = createBuiltinMaterialIdTexture(THREE, 'plush-cuff-sheer');
  assert.ok(plushCuffTex);
  const data = plushCuffTex.image.data;
  const width = plushCuffTex.image.width;
  const height = plushCuffTex.image.height;
  const topPixelOffset = ((height - 2) * width + Math.floor(width / 2)) * 4;
  const midPixelOffset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
  assert.equal(data[topPixelOffset], 5, '毛绒袜口顶部 R 通道应为 ID=5');
  assert.equal(data[midPixelOffset], 0, '中段袜身 R 通道应为 ID=0');
  plushCuffTex.dispose();

  // 3. 主材质与多 Pass 壳层均开启 Three.js 原生 ShadowMap（lights:true），且共享颜色/ID贴图/灯光 uniform 引用
  const baseMat = createFabricPbrMaterial(THREE, { materialId: 5 });
  assert.equal(baseMat.lights, true);
  assert.ok('directionalShadowMap' in baseMat.uniforms);
  assert.ok(baseMat.fragmentShader.includes('getShadow('));

  const furPack = createFurShellMaterials(THREE, baseMat, { preset: 'short', modelHeight: 16.5 });
  assert.equal(furPack.materials.length, MAX_FUR_SHELL_LAYERS);
  assert.equal(furPack.materials[0].lights, true);
  assert.ok('directionalShadowMap' in furPack.materials[0].uniforms);
  assert.equal(furPack.materials[0].uniforms.uActiveMaterialId, baseMat.uniforms.uActiveMaterialId);
  assert.equal(furPack.materials[0].uniforms.uKeyLightColor, baseMat.uniforms.uKeyLightColor);
  assert.ok(furPack.materials[0].uniforms.uShellHeight.value > 0);

  // 切换长绒后壳层高度步长按 32 层重算，外扩长度显著大于短绒
  const shortLen = furPack.sharedUniforms.uFurLength.value;
  furPack.applyConfig({ preset: 'long', lengthScale: 1.5, modelHeight: 16.5 });
  assert.ok(furPack.sharedUniforms.uFurLength.value > shortLen * 3);
  assert.ok(Math.abs(furPack.materials[0].uniforms.uShellHeight.value - 1 / 32) < 1e-6);

  // 4. 双边缘光（pmxRim1/2）共享 + 条纹法线扰动 + 自定义条纹投射阴影深度材质
  assert.equal(furPack.materials[0].uniforms.pmxRimColor1, baseMat.uniforms.pmxRimColor1);
  assert.equal(furPack.materials[0].uniforms.pmxRimIntensity2, baseMat.uniforms.pmxRimIntensity2);
  assert.ok(baseMat.fragmentShader.includes('pmxRimDirection1') && baseMat.fragmentShader.includes('pmxRimDirection2'));
  assert.ok(baseMat.fragmentShader.includes('patBump') && baseMat.fragmentShader.includes('dFold'));

  const { createFabricDepthMaterial, resolveClothMechanics } = await import(
    pathToFileURL(path.resolve(__dirname, '../3rd/mmd-ar-test/md-cloth/md-material-layers.mjs')).href
  );
  const depthMat = createFabricDepthMaterial(THREE, baseMat);
  assert.equal(depthMat.uniforms.uPatternMap, baseMat.uniforms.uPatternMap);
  assert.equal(depthMat.uniforms.uDamageMap, baseMat.uniforms.uDamageMap);
  assert.equal(depthMat.uniforms.uCuffV, baseMat.uniforms.uCuffV);
  assert.ok(depthMat.fragmentShader.includes('packDepthToRGBA') && depthMat.fragmentShader.includes('bayer4x4'));

  // 5. 材质与条纹/花纹差异化拉扯力学参数校验
  const mechSheer = resolveClothMechanics(0, null);
  const mechLeather = resolveClothMechanics(6, null);
  const mechLatex = resolveClothMechanics(7, null);
  const mechStripe = resolveClothMechanics(0, 'verticalStripe');
  const mechNet = resolveClothMechanics(0, 'wideNet');
  assert.ok(mechLeather.maxPullScale < mechSheer.maxPullScale && mechLeather.toughnessScale > mechSheer.toughnessScale);
  assert.ok(mechLatex.maxPullScale > mechSheer.maxPullScale && mechLatex.reboundScale > mechLeather.reboundScale);
  assert.ok(mechStripe.warpScale < mechStripe.weftScale, '竖条纹应经向抗拉加硬、纬向更易撑开');
  assert.ok(mechNet.shearScale > mechSheer.shearScale * 1.5, '渔网应显著提升对角剪切柔度');
  assert.equal(mechLeather.audioKind, 'heavy');
  assert.equal(resolveClothMechanics(5, null).audioKind, 'cotton');

  depthMat.dispose();
  furPack.dispose();
  baseMat.dispose();
});
