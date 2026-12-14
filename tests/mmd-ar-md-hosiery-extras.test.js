'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const THREE_URL = pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/three.module.js')).href;
const MMDPARSER_URL = pathToFileURL(path.join(PROJECT_ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/three/libs/mmdparser.module.js')).href;
const ADAPTER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-cloth-adapter.mjs')).href;
const COLLIDER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-body-collider.mjs')).href;
const SIWA_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-siwa-hosiery.mjs')).href;
const EXTRAS_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-hosiery-extras.mjs')).href;
const PBR_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-material-layers.mjs')).href;

function buildMockSkinnedMeshFromPmx(THREE, pmx) {
  const vCount = pmx.vertices.length;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);

  for (let i = 0; i < vCount; i++) {
    const v = pmx.vertices[i];
    positions[i * 3] = v.position[0];
    positions[i * 3 + 1] = v.position[1];
    positions[i * 3 + 2] = v.position[2];
    normals[i * 3] = v.normal[0];
    normals[i * 3 + 1] = v.normal[1];
    normals[i * 3 + 2] = v.normal[2];
    for (let k = 0; k < 4; k++) {
      skinIndices[i * 4 + k] = Math.max(0, v.skinIndices[k] ?? 0);
      skinWeights[i * 4 + k] = v.skinWeights[k] ?? 0;
    }
  }

  const fCount = pmx.faces.length;
  const indices = new Uint32Array(fCount * 3);
  for (let i = 0; i < fCount; i++) {
    indices[i * 3] = pmx.faces[i].indices[0];
    indices[i * 3 + 1] = pmx.faces[i].indices[1];
    indices[i * 3 + 2] = pmx.faces[i].indices[2];
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeights, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  const bones = pmx.bones.map((b) => {
    const bone = new THREE.Bone();
    bone.name = b.name;
    return bone;
  });
  for (let i = 0; i < pmx.bones.length; i++) {
    const p = pmx.bones[i].parentIndex;
    const pos = pmx.bones[i].position;
    if (p >= 0 && p < bones.length) {
      const pPos = pmx.bones[p].position;
      bones[i].position.set(pos[0] - pPos[0], pos[1] - pPos[1], pos[2] - pPos[2]);
      bones[p].add(bones[i]);
    } else {
      bones[i].position.set(pos[0], pos[1], pos[2]);
    }
  }
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  for (const b of bones) {
    if (!b.parent) mesh.add(b);
  }
  mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);
  mesh.updateMatrixWorld(true);
  return mesh;
}

test('Phase 4A 渐进卷边穿脱与袜口皮肤微凹无损还原（真实 Miya 模型）', async () => {
  const pmxPath = path.join(PROJECT_ROOT, '3rd/mmd-ar-test/web-dist/mmd/miya/miya.pmx');
  assert.ok(fs.existsSync(pmxPath), '缺少 Miya 模型文件');

  const THREE = await import(THREE_URL);
  const { Parser } = await import(MMDPARSER_URL);
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);
  const { createSiwaHosierySolver } = await import(SIWA_URL);
  const { createCuffSkinIndentController } = await import(EXTRAS_URL);

  const buf = fs.readFileSync(pmxPath);
  const pmx = new Parser().parsePmx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const mesh = buildMockSkinnedMeshFromPmx(THREE, pmx);
  const origPositions = new Float32Array(mesh.geometry.attributes.position.array);

  const bridge = createCharacterBridge({ mesh });
  const collider = createBodyCollider(bridge, { space: 'local' });
  const solver = createSiwaHosierySolver(collider, { preset: 'overknee', radialSegs: 24, heightSegs: 24 });

  // 1. 渐进卷边进度 0 -> 0.35 -> 0.75：袜口高度单调下降，卷边环半径单调增大，全顶点有限无 NaN
  solver.setRollProgress(0, 'both');
  const s0 = solver.getCuffStates()[0];
  solver.setRollProgress(0.35, 'both', { dragU: 0.25 });
  const s35 = solver.getCuffStates()[0];
  solver.setRollProgress(0.75, 'both', { dragU: 0.25 });
  const s75 = solver.getCuffStates()[0];

  assert.equal(s0.torusRadius, 0);
  assert.ok(s35.cuffY < s0.cuffY && s75.cuffY < s35.cuffY, `卷边袜口高度应单调下降: ${s0.cuffY} -> ${s35.cuffY} -> ${s75.cuffY}`);
  assert.ok(s35.torusRadius > 0 && s75.torusRadius > s35.torusRadius, `卷边环半径应单调增厚: ${s35.torusRadius} -> ${s75.torusRadius}`);
  assert.ok(s75.torusRadius <= collider.modelHeight * 0.008, `细卷边半径应 <= 0.8% H: ${s75.torusRadius}`);
  // 卷边线应呈柔和自然微弧（既不死板水平，也不过分歪斜）
  const minFrac = Math.min(...s35.colCuffFractions);
  const maxFrac = Math.max(...s35.colCuffFractions);
  const span = maxFrac - minFrac;
  assert.ok(span > 0.006 && span < 0.045, `卷边环微弧落差应在柔和区间 (0.6%~4.5%): span=${span}`);
  for (let i = 0; i < solver.garment.positions.length; i++) {
    assert.ok(Number.isFinite(solver.garment.positions[i]), `顶点 ${i} 出现 NaN`);
  }

  // 2. 袜口勒肉皮肤压痕：施加后有受控微凹，restore() 后 100% 逐顶点无损还原
  const indent = createCuffSkinIndentController(mesh, collider);
  indent.apply(solver.getCuffStates(), 0.8);
  assert.ok(indent.getModifiedCount() > 0, '施加袜口压痕后应有腿部窄带顶点受影响');
  let maxDisp = 0;
  const curArr = mesh.geometry.attributes.position.array;
  for (let i = 0; i < curArr.length; i += 3) {
    const d = Math.hypot(curArr[i] - origPositions[i], curArr[i + 1] - origPositions[i + 1], curArr[i + 2] - origPositions[i + 2]);
    if (d > maxDisp) maxDisp = d;
  }
  assert.ok(maxDisp > 0 && maxDisp <= collider.modelHeight * 0.005, `皮肤压痕深度应在安全范围内: ${maxDisp}`);

  indent.restore();
  assert.equal(indent.getModifiedCount(), 0);
  for (let i = 0; i < curArr.length; i++) {
    assert.equal(curArr[i], origPositions[i], `restore 后顶点分量 ${i} 未无损还原`);
  }

  // 3. 腿部软肉松手回弹脉冲：触发后产生受控位移，衰减结束后自动归零且无损还原
  const leftStart = solver.garment.legParts[0].startVertex * 3;
  const bounceCenter = [
    solver.garment.restPositions[leftStart + 120],
    solver.garment.restPositions[leftStart + 121],
    solver.garment.restPositions[leftStart + 122],
  ];
  indent.apply([], 0);
  indent.triggerBounce({ legSide: 'left', center: bounceCenter, amplitude: collider.modelHeight * 0.007 });
  assert.equal(indent.getBounceCount(), 1);
  indent.step(0.05);
  assert.ok(indent.getModifiedCount() > 0, '软肉回弹峰值时应驱动腿部局部顶点形变');
  for (let s = 0; s < 40; s++) indent.step(0.02);
  assert.equal(indent.getBounceCount(), 0, '软肉回弹脉冲结束后应自动清理');
  assert.equal(indent.getModifiedCount(), 0, '无袜口压痕时软肉回弹结束应恢复 0 修改顶点');
  for (let i = 0; i < curArr.length; i++) {
    assert.equal(curArr[i], origPositions[i], `软肉回弹结束后顶点分量 ${i} 应无损归位`);
  }
});

test('Phase 4A 勾丝撕裂破洞贴图写入/修复与阴影强度 uniform 共享', async () => {
  const THREE = await import(THREE_URL);
  const { createHosieryDamageMap } = await import(EXTRAS_URL);
  const { createFabricPbrMaterial, createFurShellMaterials } = await import(PBR_URL);

  const damageMap = createHosieryDamageMap(THREE, { width: 128, height: 128 });
  assert.equal(damageMap.getDamageStats().tearCount, 0);

  damageMap.addSnagOrTear(0.5, 0.55, { radius: 0.04, ladderLength: 0.25 });
  const afterTear = damageMap.getDamageStats();
  assert.equal(afterTear.tearCount, 1);
  assert.ok(afterTear.holePixels > 10, `破洞像素数过少: ${afterTear.holePixels}`);
  assert.ok(afterTear.snagPixels > 20, `纵向抽丝像素数过少: ${afterTear.snagPixels}`);

  // 主材质与毛绒外壳共享 uShadowStrength 与 uDamageMap 引用
  const baseMat = createFabricPbrMaterial(THREE, { materialId: 0, shadowStrength: 1.25 });
  baseMat.setDamageTexture(damageMap.texture);
  const furPack = createFurShellMaterials(THREE, baseMat, { preset: 'short', modelHeight: 16.5 });
  assert.equal(baseMat.uniforms.uShadowStrength.value, 1.25);
  assert.equal(furPack.materials[0].uniforms.uShadowStrength, baseMat.uniforms.uShadowStrength);
  assert.equal(furPack.materials[0].uniforms.uDamageMap, baseMat.uniforms.uDamageMap);
  assert.equal(baseMat.uniforms.uUseDamageMap.value, 1.0);

  // 一键修复全部清零
  damageMap.repairAll();
  const afterRepair = damageMap.getDamageStats();
  assert.equal(afterRepair.tearCount, 0);
  assert.equal(afterRepair.holePixels, 0);
  assert.equal(afterRepair.snagPixels, 0);

  furPack.dispose();
  baseMat.dispose();
  damageMap.dispose();
});

test('智能拖动意图识别、左右脚独立运算与持续拉扯零抖动回归', async () => {
  const pmxPath = path.join(PROJECT_ROOT, '3rd/mmd-ar-test/web-dist/mmd/miya/miya.pmx');
  assert.ok(fs.existsSync(pmxPath));

  const THREE = await import(THREE_URL);
  const { Parser } = await import(MMDPARSER_URL);
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);
  const { createSiwaHosierySolver } = await import(SIWA_URL);
  const { classifySmartDragIntent, shouldTearUnderPull } = await import(EXTRAS_URL);

  // 1. 智能意图分类校验
  assert.equal(classifySmartDragIntent({ startUvY: 0.95, cuffV: 1.0, dx: 2, dy: 3 }), 'pending');
  assert.equal(classifySmartDragIntent({ startUvY: 0.92, cuffV: 1.0, dx: 4, dy: 26 }), 'roll');
  assert.equal(classifySmartDragIntent({ startUvY: 0.92, cuffV: 1.0, dx: 28, dy: 6 }), 'grab');
  assert.equal(classifySmartDragIntent({ startUvY: 0.50, cuffV: 1.0, dx: 4, dy: 30 }), 'grab');
  assert.equal(shouldTearUnderPull({ pullDistance: 0.5, modelHeight: 16.5, toughness: 1.0 }), false);
  assert.equal(shouldTearUnderPull({ pullDistance: 1.5, modelHeight: 16.5, toughness: 1.0 }), true);
  assert.equal(shouldTearUnderPull({ pullDistance: 1.5, modelHeight: 16.5, toughness: 1.6 }), false);

  // 2. 左右脚独立索引与单脚独立卷边（卷左脚，右脚保持 0）
  const buf = fs.readFileSync(pmxPath);
  const pmx = new Parser().parsePmx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const mesh = buildMockSkinnedMeshFromPmx(THREE, pmx);
  const bridge = createCharacterBridge({ mesh });
  const collider = createBodyCollider(bridge, { space: 'local' });
  const solver = createSiwaHosierySolver(collider, { preset: 'overknee', radialSegs: 24, heightSegs: 24 });

  assert.equal(solver.garment.legParts.length, 2);
  assert.equal(solver.garment.legParts[0].id, 'left');
  assert.equal(solver.garment.legParts[1].id, 'right');

  // 2D MD 板片展开轮廓提取校验（脚踝窄、大腿宽）
  const VIEWER_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-pattern-viewer.mjs')).href;
  const { extractLegPatternOutline } = await import(VIEWER_URL);
  const leftOutline = extractLegPatternOutline(solver.garment, solver.garment.legParts[0]);
  assert.ok(leftOutline && leftOutline.rows === 24 && leftOutline.cols === 24);
  assert.ok(leftOutline.maxWidth > 0 && leftOutline.totalHeight > 0);
  assert.ok(leftOutline.rowWidths.every((w) => Number.isFinite(w) && w > 0));

  solver.setRollProgress(0.45, 'left');
  const rolls = solver.getRollProgress();
  assert.equal(rolls.left, 0.45);
  assert.equal(rolls.right, 0);

  // 3. 超大幅度持续外拉左脚防抖回归：拉离 3.2 单位后按住不动时帧间抖动 <= 0.05% H，且右脚位移严格为 0
  solver.setRollProgress(0, 'both');
  const leftPart = solver.garment.legParts[0];
  const rightPart = solver.garment.legParts[1];
  const grabV = leftPart.startVertex + Math.floor(leftPart.count * 0.55);
  const o = grabV * 3;
  const grabHit = collider.query([
    solver.garment.restPositions[o],
    solver.garment.restPositions[o + 1],
    solver.garment.restPositions[o + 2],
  ]);
  const target = [
    solver.garment.restPositions[o] + grabHit.normal[0] * 3.4,
    solver.garment.restPositions[o + 1] + grabHit.normal[1] * 3.4,
    solver.garment.restPositions[o + 2] + grabHit.normal[2] * 3.4,
  ];
  const rightBefore = solver.garment.positions.slice(rightPart.startVertex * 3, (rightPart.startVertex + rightPart.count) * 3);

  for (let i = 0; i < 35; i++) {
    solver.step(1 / 60, { grab: { vertexIndex: grabV, target, strength: 0.65 } });
  }
  let maxHoldJitter = 0;
  for (let f = 0; f < 10; f++) {
    const prev = new Float32Array(solver.garment.positions);
    solver.step(1 / 60, { grab: { vertexIndex: grabV, target, strength: 0.65 } });
    for (let i = 0; i < prev.length; i += 3) {
      const d = Math.hypot(
        solver.garment.positions[i] - prev[i],
        solver.garment.positions[i + 1] - prev[i + 1],
        solver.garment.positions[i + 2] - prev[i + 2]
      );
      if (d > maxHoldJitter) maxHoldJitter = d;
    }
  }
  assert.ok(maxHoldJitter <= collider.modelHeight * 0.001, `持续拉扯抖动超标: ${maxHoldJitter}`);

  for (let i = 0; i < rightBefore.length; i++) {
    assert.equal(
      solver.garment.positions[rightPart.startVertex * 3 + i],
      rightBefore[i],
      '拉扯左脚时右脚顶点位移必须严格为 0'
    );
  }
});

test('丝袜选项 localStorage 持久化、恢复与非法字段容错回退', async () => {
  const UI_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-cloth-ui.mjs')).href;
  const {
    MD_CLOTH_PREFS_KEY,
    DEFAULT_MD_CLOTH_PREFS,
    loadMdClothPrefs,
    saveMdClothPrefs,
  } = await import(UI_URL);

  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  };

  // 1. 空存储返回默认值（毛绒 ID=5、短绒 10%、阴影 150%、智能拖动）
  const empty = loadMdClothPrefs(mockStorage);
  assert.deepEqual(empty, DEFAULT_MD_CLOTH_PREFS);
  assert.equal(empty.materialId, 5);
  assert.equal(empty.furPreset, 'short');
  assert.equal(empty.furLen, 10);
  assert.equal(empty.shadowStrength, 150);
  assert.equal(empty.gesture, 'smart');

  // 2. 保存自定义选用并无损读回
  saveMdClothPrefs({
    worn: true,
    style: 'gothic-lace',
    materialId: 5,
    furPreset: 'long',
    furLen: 25,
    denier: 48,
    liquidType: 'milk',
    liqStayWet: true,
    shadowStrength: 120,
  }, mockStorage);
  const loaded = loadMdClothPrefs(mockStorage);
  assert.equal(loaded.worn, true);
  assert.equal(loaded.style, 'gothic-lace');
  assert.equal(loaded.materialId, 5);
  assert.equal(loaded.furPreset, 'long');
  assert.equal(loaded.furLen, 25);
  assert.equal(loaded.liquidType, 'milk');
  assert.equal(loaded.liqStayWet, true);
  assert.equal(loaded.shadowStrength, 120);

  // 3. 损坏 JSON 或越界字段自动安全回退与钳位
  mockStorage.setItem(MD_CLOTH_PREFS_KEY, '{bad json');
  assert.deepEqual(loadMdClothPrefs(mockStorage), DEFAULT_MD_CLOTH_PREFS);
  mockStorage.setItem(MD_CLOTH_PREFS_KEY, JSON.stringify({
    style: 'not-exist',
    furLen: 1,
    denier: 999,
    color: 'invalid',
  }));
  const clamped = loadMdClothPrefs(mockStorage);
  assert.equal(clamped.style, DEFAULT_MD_CLOTH_PREFS.style);
  assert.equal(clamped.furLen, 10);
  assert.equal(clamped.denier, 100);
  assert.equal(clamped.color, DEFAULT_MD_CLOTH_PREFS.color);
});

test('丝袜体验补齐：WebAudio 安全回退、破洞边缘应力与单步撤销、喷射粒子/液桥与连裤袜腰臀段', async () => {
  const pmxPath = path.join(PROJECT_ROOT, '3rd/mmd-ar-test/web-dist/mmd/miya/miya.pmx');
  assert.ok(fs.existsSync(pmxPath));

  const THREE = await import(THREE_URL);
  const { Parser } = await import(MMDPARSER_URL);
  const { createCharacterBridge } = await import(ADAPTER_URL);
  const { createBodyCollider } = await import(COLLIDER_URL);
  const { createSiwaHosierySolver } = await import(SIWA_URL);
  const { createHosieryDamageMap, shouldTearUnderPull } = await import(EXTRAS_URL);
  const AUDIO_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-cloth-audio.mjs')).href;
  const PARTICLE_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-liquid-particles.mjs')).href;
  const FLOW_URL = pathToFileURL(path.join(PROJECT_ROOT, '3rd/mmd-ar-test/md-cloth/md-surface-flow.mjs')).href;
  const { createClothAudio } = await import(AUDIO_URL);
  const { createLiquidParticles } = await import(PARTICLE_URL);
  const { createSurfaceLiquidSolver } = await import(FLOW_URL);

  // 1. WebAudio 无浏览器环境安全静默
  const audio = createClothAudio({ enabled: true });
  audio.drag(0.8, 0.5);
  audio.tear();
  audio.snap(0.7);
  audio.setEnabled(false);
  assert.equal(audio.isEnabled(), false);
  audio.dispose();

  // 2. 破洞边缘应力增敏 + 单步撤销（保留第一次破洞，撤销第二次）
  const dmg = createHosieryDamageMap(THREE, { width: 128, height: 128 });
  assert.equal(dmg.sampleEdgeStress(0.5, 0.5), 0);
  dmg.addSnagOrTear(0.5, 0.5, { radius: 0.05 });
  const stressAtRim = dmg.sampleEdgeStress(0.55, 0.5);
  assert.ok(stressAtRim > 0, `破洞边缘应检测到应力: ${stressAtRim}`);
  assert.equal(shouldTearUnderPull({ pullDistance: 0.9, modelHeight: 16.5, toughness: 1.0, edgeStress: 0 }), false);
  assert.equal(shouldTearUnderPull({ pullDistance: 0.9, modelHeight: 16.5, toughness: 1.0, edgeStress: 0.8 }), true);
  dmg.addSnagOrTear(0.25, 0.7, { radius: 0.04 });
  assert.equal(dmg.getDamageStats().tearCount, 2);
  assert.equal(dmg.undoLastTear(), true);
  assert.equal(dmg.getDamageStats().tearCount, 1);
  assert.equal(dmg.undoLastTear(), true);
  assert.equal(dmg.getDamageStats().tearCount, 0);
  dmg.dispose();

  // 3. 喷射液柱粒子与湿润拉丝液桥
  const lp = createLiquidParticles(THREE, { color: '#c8e8ff' });
  lp.emitSpray([0, 8, 6], [0, 7, 0], { count: 10, modelHeight: 16.5 });
  assert.equal(lp.getParticleCount(), 10);
  lp.step(0.05, 16.5);
  assert.equal(lp.sprayMesh.visible, true);

  const liq = createSurfaceLiquidSolver(THREE, { width: 32, height: 48 });
  liq.splash(0.5, 0.5, { type: 'water', amount: 60 });
  const fakeGarment = {
    vertexCount: 16,
    positions: new Float32Array(48),
    restPositions: new Float32Array(48),
    state: { airGap: new Float32Array(16).fill(0.4) },
  };
  for (let i = 0; i < 16; i++) fakeGarment.positions[i * 3 + 2] = 0.4;
  const bridges = lp.updateBridges(fakeGarment, liq, { startVertex: 0, count: 16 }, 16.5);
  assert.ok(bridges > 0 && lp.bridgeMesh.visible === true, '湿润丝袜拉离体表应生成拉丝液桥');
  lp.dispose();
  liq.dispose();

  // 4. 连裤袜（pantyhose）在真实 Miya 模型上生成 left + right + waist 三段且全顶点有限
  const buf = fs.readFileSync(pmxPath);
  const pmx = new Parser().parsePmx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const mesh = buildMockSkinnedMeshFromPmx(THREE, pmx);
  const bridge = createCharacterBridge({ mesh });
  const collider = createBodyCollider(bridge, { space: 'local' });
  const pantyhose = createSiwaHosierySolver(collider, { preset: 'pantyhose', radialSegs: 20, heightSegs: 20 });
  const partIds = pantyhose.garment.legParts.map((p) => p.id);
  assert.deepEqual(partIds, ['left', 'right', 'waist']);
  for (let i = 0; i < pantyhose.garment.positions.length; i++) {
    assert.ok(Number.isFinite(pantyhose.garment.positions[i]));
  }

  // 5. 骨骼关节软度判定（真实 Miya 骨骼与 skinWeight 衰减膝盖/脚踝关节肌肉形变）
  const { createCuffSkinIndentController } = await import(
    pathToFileURL(path.resolve(__dirname, '../3rd/mmd-ar-test/md-cloth/md-hosiery-extras.mjs')).href
  );
  const indentCtrl = createCuffSkinIndentController(mesh, collider);
  const softInfo = indentCtrl.getJointSoftnessInfo();
  assert.equal(softInfo.jointBoneDetected, true, '应从 Miya 骨架识别到膝盖/脚踝骨骼');
  assert.ok(softInfo.minSoft <= 0.25, `关节核心软度应 <= 0.25，实际 ${softInfo.minSoft}`);
  assert.ok(softInfo.maxSoft >= 0.95, `非关节肌肉区软度应 >= 0.95，实际 ${softInfo.maxSoft}`);
  assert.ok(softInfo.attenuatedCount > 50, `应有足够关节顶点受到衰减，实际 ${softInfo.attenuatedCount}`);
  indentCtrl.restore();

  // 6. HumanInterfaceElement 生理层（web-human-physiology.mjs）拉扯骨骼反射响应（含 after-IK 腿骨防覆写）与无损归零
  const { createHumanPhysiology } = await import(
    pathToFileURL(path.resolve(__dirname, '../3rd/mmd-ar-test/web-human-physiology.mjs')).href
  );
  const phys = createHumanPhysiology();
  phys.set({ breathing: false, blinking: false, strength: 0.35 });
  const mkBone = () => ({ quaternion: new THREE.Quaternion() });
  const fakeBones = {
    leftLeg: mkBone(),
    leftKnee: mkBone(),
    leftAnkle: mkBone(),
    rightLeg: mkBone(),
    rightKnee: mkBone(),
    rightAnkle: mkBone(),
  };
  const fakeModel = {
    bindings: {
      'bones:leftLeg': { index: 1, dynamic: false, bone: fakeBones.leftLeg },
      'bones:leftKnee': { index: 2, dynamic: false, bone: fakeBones.leftKnee },
      'bones:leftAnkle': { index: 3, dynamic: false, bone: fakeBones.leftAnkle },
      'bones:rightLeg': { index: 4, dynamic: false, bone: fakeBones.rightLeg },
      'bones:rightKnee': { index: 5, dynamic: false, bone: fakeBones.rightKnee },
      'bones:rightAnkle': { index: 6, dynamic: false, bone: fakeBones.rightAnkle },
      'bones:upperBody': { index: 7, dynamic: false },
      'bones:hips': { index: 8, dynamic: false },
    },
    morphs: [],
    mesh: { morphTargetInfluences: [], updateMatrixWorld() {} },
  };
  phys.setPullReflex({ active: true, side: 'left', tension: 0.8 });
  let contribs = [];
  for (let f = 0; f < 20; f++) {
    phys.restoreAfterIK();
    contribs = phys.sample(fakeModel, f * (1 / 60), false, []);
    phys.applyPullReflexAfterIK(fakeModel);
  }
  assert.ok(contribs.some((c) => c.kind === 'bone' && c.index === 7 && Math.abs(c.angle) > 0.002), '拉扯应输出上半身重心微偏贡献');
  assert.ok(Math.abs(fakeBones.leftKnee.quaternion.x) > 0.02, 'after-IK 应驱动左膝盖骨骼旋转且不被 CCDIK 覆写');
  phys.clearPullReflex();
  assert.ok(Math.abs(fakeBones.leftKnee.quaternion.x) < 1e-6, 'clearPullReflex 后腿骨旋转必须严格归零');
  const afterClear = phys.sample(fakeModel, 1.0, false, []);
  assert.equal(afterClear.length, 0, 'clearPullReflex 后生理层拉扯骨骼贡献必须严格归零');

  // 7. 屏幕折线投影 1:1 卷边映射 + 袜口横条 uniform 校验
  const { projectScreenPointToPolylineRatio } = await import(
    pathToFileURL(path.resolve(__dirname, '../3rd/mmd-ar-test/md-cloth/md-hosiery-extras.mjs')).href
  );
  const spine2d = [[100, 500], [120, 300], [140, 100]]; // 脚踝(y=500) -> 袜口(y=100)
  assert.ok(Math.abs(projectScreenPointToPolylineRatio(spine2d, 120, 300) - 0.5) < 1e-4);
  assert.ok(Math.abs(projectScreenPointToPolylineRatio(spine2d, 140, 80) - 1.0) < 1e-4);
  assert.ok(Math.abs(projectScreenPointToPolylineRatio(spine2d, 100, 550) - 0.0) < 1e-4);

  const { createFabricPbrMaterial } = await import(
    pathToFileURL(path.resolve(__dirname, '../3rd/mmd-ar-test/md-cloth/md-material-layers.mjs')).href
  );
  const mat = createFabricPbrMaterial(THREE);
  assert.equal(mat.uniforms.uCuffV.value, 1.0);
  assert.equal(mat.uniforms.uRolled.value, 0.0);
  mat.dispose();

  // 8. 左右脚独立款式/材质持久化 + 单脚独立力学隔离校验
  const { normalizeMdClothPrefs } = await import(
    pathToFileURL(path.resolve(__dirname, '../3rd/mmd-ar-test/md-cloth/md-cloth-ui.mjs')).href
  );
  const { resolveClothMechanics } = await import(
    pathToFileURL(path.resolve(__dirname, '../3rd/mmd-ar-test/md-cloth/md-material-layers.mjs')).href
  );
  const mixedPrefs = normalizeMdClothPrefs({
    editTarget: 'right',
    legPrefs: {
      left: { style: 'milk-white', materialId: 5, furPreset: 'long' },
      right: { style: 'vertical-stripe', materialId: 6, furPreset: 'short' },
    },
  });
  assert.equal(mixedPrefs.editTarget, 'right');
  assert.equal(mixedPrefs.legPrefs.left.materialId, 5);
  assert.equal(mixedPrefs.legPrefs.left.style, 'milk-white');
  assert.equal(mixedPrefs.legPrefs.right.materialId, 6);
  assert.equal(mixedPrefs.legPrefs.right.style, 'vertical-stripe');

  pantyhose.setMechanicsProfile(resolveClothMechanics(6, null), 'left');
  pantyhose.setMechanicsProfile(resolveClothMechanics(0, 'wideNet'), 'right');
  const legMechs = pantyhose.getMechanicsProfile('both');
  assert.equal(legMechs.left.materialId, 6);
  assert.equal(legMechs.right.materialId, 0);
  assert.ok(legMechs.left.maxPullScale < legMechs.right.maxPullScale, '左右脚最大拉距应完全独立');
  assert.equal(legMechs.left.audioKind, 'heavy');
  assert.equal(legMechs.right.audioKind, 'nylon');
});
