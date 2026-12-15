const test = require('node:test');
const assert = require('node:assert/strict');

/** 构造带左右腿圆柱体、可选鞋子与脚踝骨骼的测试网格 */
function makeLegMesh({ withShoeMat = true, ankleY = 1.0 } = {}) {
  const segs = 12;
  const rings = 10;
  const positions = [];
  const skinIndices = [];
  const skinWeights = [];
  const indices = [];
  const groups = [];

  function addCylinder(cx, y0, y1, r, boneIdx, matIdx) {
    const baseV = positions.length / 3;
    const startIdx = indices.length;
    for (let j = 0; j <= rings; j++) {
      const y = y0 + ((y1 - y0) * j) / rings;
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        positions.push(cx + Math.cos(a) * r, y, Math.sin(a) * r);
        skinIndices.push(boneIdx, 0, 0, 0);
        skinWeights.push(1, 0, 0, 0);
      }
    }
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < segs; i++) {
        const n = (i + 1) % segs;
        const a = baseV + j * segs + i;
        const b = baseV + j * segs + n;
        const c = baseV + (j + 1) * segs + i;
        const d = baseV + (j + 1) * segs + n;
        indices.push(a, d, b, a, c, d);
      }
    }
    groups.push({ start: startIdx, count: indices.length - startIdx, materialIndex: matIdx });
  }

  // 左腿 (x=+1, y=0..8) 与 右腿 (x=-1, y=0..8)
  addCylinder(1.0, 0.0, 8.0, 0.4, 0, 0);
  addCylinder(-1.0, 0.0, 8.0, 0.4, 1, 0);
  if (withShoeMat) {
    addCylinder(1.0, 0.0, 0.9, 0.46, 0, 1);
    addCylinder(-1.0, 0.0, 0.9, 0.46, 1, 1);
  }
  // 脚饰 (mat 2)
  addCylinder(1.0, 1.8, 2.2, 0.55, 0, 2);

  const bones = [
    { name: '左足', position: { x: 1, y: 7.5, z: 0 } },
    { name: '右足', position: { x: -1, y: 7.5, z: 0 } },
    { name: '左足首', position: { x: 1, y: ankleY, z: 0 } },
    { name: '右足首', position: { x: -1, y: ankleY, z: 0 } },
  ];
  const makeColor = (r, g, b) => ({
    r, g, b,
    setRGB(nr, ng, nb) { this.r = nr; this.g = ng; this.b = nb; },
  });
  const sockTex = { id: 'sock-tex' };
  const materials = [
    { name: '袜', visible: true, map: sockTex, color: makeColor(1, 1, 1), uniforms: { map: { value: sockTex }, diffuse: { value: makeColor(1, 1, 1) } }, needsUpdate: false },
    { name: '鞋', visible: true, color: makeColor(0.2, 0.2, 0.2), needsUpdate: false },
    { name: '脚饰', visible: true, color: makeColor(1, 0.8, 0.8), needsUpdate: false },
    { name: '躯', visible: true, color: makeColor(1, 0.95, 0.9), needsUpdate: false },
  ];

  return {
    geometry: {
      attributes: {
        position: { array: new Float32Array(positions), count: positions.length / 3 },
        skinIndex: { array: new Uint16Array(skinIndices) },
        skinWeight: { array: new Float32Array(skinWeights) },
      },
      index: { array: new Uint32Array(indices) },
      groups,
    },
    skeleton: { bones },
    material: materials,
    matrixWorld: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
    bindMatrix: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
    bindMatrixInverse: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] },
  };
}

test('鞋口自动收口：有鞋材质按 shoeTopY 收口，无鞋材质按脚踝骨骼 ankleY 收口，脚饰归入 hidden-garment', async () => {
  const { createBodyCollider } = await import('../3rd/mmd-ar-test/md-cloth/md-body-collider.mjs');
  const { createSiwaHosierySolver } = await import('../3rd/mmd-ar-test/md-cloth/md-siwa-hosiery.mjs');

  // 1. 有独立鞋材质（Miya 场景）
  const meshShoe = makeLegMesh({ withShoeMat: true, ankleY: 0.78 });
  const colShoe = createBodyCollider({ getPrimaryMesh: () => meshShoe }, { space: 'local' });
  assert.ok(colShoe.zoneCounts['hidden-garment'] > 0, '脚饰应归入 hidden-garment');
  assert.ok(colShoe.footInfo.left.shoeTopY >= 0.89 && colShoe.footInfo.left.shoeTopY <= 0.91);
  const solverShoe = createSiwaHosierySolver(colShoe, { preset: 'overknee', radialSegs: 12, heightSegs: 12, avoidShoe: true });
  let minYShoe = Infinity;
  for (let i = 1; i < solverShoe.garment.positions.length; i += 3) minYShoe = Math.min(minYShoe, solverShoe.garment.positions[i]);
  assert.ok(minYShoe >= 0.85, `有鞋时丝袜底边应收口在鞋口上方，实际 minY=${minYShoe}`);

  // 2. 无独立鞋材质（裸脚/浅口鞋如雪初音、或外衣鞋已排除的西施）：底边下探贴近脚底并带脚底封口扇面
  const meshNoShoe = makeLegMesh({ withShoeMat: false, ankleY: 1.04 });
  const colNoShoe = createBodyCollider({ getPrimaryMesh: () => meshNoShoe }, { space: 'local' });
  assert.equal(colNoShoe.footInfo.left.shoeTopY, null);
  assert.ok(Math.abs(colNoShoe.footInfo.left.ankleY - 1.04) < 1e-4);
  const solverAnkle = createSiwaHosierySolver(colNoShoe, { preset: 'overknee', radialSegs: 12, heightSegs: 12, avoidShoe: true });
  let minYAnkle = Infinity;
  for (let i = 1; i < solverAnkle.garment.positions.length; i += 3) minYAnkle = Math.min(minYAnkle, solverAnkle.garment.positions[i]);
  assert.ok(minYAnkle < 0.15, `无独立鞋材质时丝袜底边应下探贴近脚底并封口，实际 minY=${minYAnkle}`);
  // 验证脚底封口：每腿顶点数 = (rows+1)*cols + 1（含脚底中心封口点），三角面数含 cols 个封口面
  assert.equal(solverAnkle.garment.legParts[0].count, 13 * 12 + 1);
  assert.equal(solverAnkle.garment.legParts[0].indices.length, (12 * 12 * 2 + 12) * 3);

  // 2b. 鞋口微调偏移 +10% 应显著抬高底边
  const solverRaised = createSiwaHosierySolver(colNoShoe, { preset: 'overknee', radialSegs: 12, heightSegs: 12, avoidShoe: true, shoeOffsetRatio: 0.1 });
  let minYRaised = Infinity;
  for (let i = 1; i < solverRaised.garment.positions.length; i += 3) minYRaised = Math.min(minYRaised, solverRaised.garment.positions[i]);
  assert.ok(minYRaised > minYAnkle + 0.5, `正偏移应抬高鞋口底边: raised=${minYRaised}, base=${minYAnkle}`);

  // 3. 关闭 avoidShoe 时允许全脚包覆
  const solverFull = createSiwaHosierySolver(colNoShoe, { preset: 'overknee', radialSegs: 12, heightSegs: 12, avoidShoe: false });
  let minYFull = Infinity;
  for (let i = 1; i < solverFull.garment.positions.length; i += 3) minYFull = Math.min(minYFull, solverFull.garment.positions[i]);
  assert.ok(minYFull < 0.5, `关闭鞋口收口时应延伸至脚部，实际 minY=${minYFull}`);
});

test('createOriginalSockController 安全肤色化原袜子并隐藏脚饰，restore 后 100% 还原', async () => {
  const { createOriginalSockController } = await import('../3rd/mmd-ar-test/md-cloth/md-hosiery-extras.mjs');
  const mesh = makeLegMesh();
  const sockMat = mesh.material[0];
  const ankletMat = mesh.material[2];
  const origTex = sockMat.map;

  const ctrl = createOriginalSockController(mesh);
  assert.equal(ctrl.sockCount, 1);
  assert.equal(ctrl.ankletCount, 1);

  ctrl.apply(true);
  assert.equal(sockMat.visible, true, '原袜子保持可见不露空洞');
  assert.equal(sockMat.map, null, '原袜子贴图已临时移除');
  assert.equal(sockMat.uniforms.map.value, null);
  assert.ok(sockMat.color.r > 0.7 && sockMat.color.g < 0.8, '原袜子已切换为自然肤色');
  assert.equal(ankletMat.visible, false, '脚饰已隐藏');

  ctrl.restore();
  assert.equal(sockMat.visible, true);
  assert.equal(sockMat.map, origTex, '原袜子贴图已还原');
  assert.equal(sockMat.uniforms.map.value, origTex);
  assert.equal(sockMat.color.r, 1);
  assert.equal(ankletMat.visible, true, '脚饰可见性已还原');
});

test('鞋子毛球/腿部水晶归入 hidden-garment；存在皮肤材质时 Pants/Clothes 自动排除', async () => {
  const { createBodyCollider } = await import('../3rd/mmd-ar-test/md-cloth/md-body-collider.mjs');
  const mesh = makeLegMesh({ withShoeMat: true, ankleY: 1.5 });
  // 模拟雪初音鞋子毛球（原 mat[1]）与西施 Pants_01（原 mat[2]）
  mesh.material[1].name = '鞋子毛球';
  mesh.material[2].name = 'MI_0102503000001_Pants_01';
  const col = createBodyCollider({ getPrimaryMesh: () => mesh }, { space: 'local' });
  assert.equal(col.zoneCounts['in-shoe'], 0, '鞋子毛球不应误归入 in-shoe');
  assert.equal(col.footInfo.left.shoeTopY, null, '鞋子毛球不应拉高 shoeTopY');
  assert.ok(col.zoneCounts['hidden-garment'] > 0, '鞋子毛球与 Pants_01 均应归入 hidden-garment');
});
