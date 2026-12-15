const test = require('node:test');
const assert = require('node:assert/strict');

// 验证 PMX 材质档案仅对西施头发材质升级为 Blender 专用头发着色器，其他材质不受影响
test('头发材质升级为 Blender 头发着色器，其他材质不变', async () => {
    const { applyPmxMaterialProfile } = await import('../src/apps/web-mediacenter/ui/public/js/display-pmx-material-profile.mjs');
    const hair = {
        name: 'MI_010250100026_Hair_01',
        transparent: true,
        depthWrite: false,
        alphaToCoverage: true,
        uniforms: { alphaTest: { value: 0 } },
        map: { anisotropy: 1, needsUpdate: false },
        userData: {}
    };
    assert.equal(applyPmxMaterialProfile(hair), true);
    assert.equal(hair.userData.blenderHairShader, true);
    assert.equal(hair.transparent, false);
    assert.equal(hair.depthWrite, true);
    assert.equal(hair.alphaToCoverage, false);
    assert.equal(hair.alphaTest, 0.05);
    assert.equal(hair.uniforms.alphaTest.value, 0.05);
    assert.equal(hair.map.anisotropy, 16);
    assert.equal(hair.map.needsUpdate, true);
    assert.ok(hair.fragmentShader.includes('hairIgnHash'));
    assert.ok(hair.fragmentShader.includes('hairStrandSpecular'));
    assert.ok(hair.uniforms.pmxStandardLighting);
    assert.ok(hair.uniforms.pmxRimColor1);
    assert.equal(applyPmxMaterialProfile(hair), false);

    const other = { name: 'MI_01025020002_Eyelash', transparent: true, userData: {} };
    assert.equal(applyPmxMaterialProfile(other), false);
    assert.equal(other.transparent, true);
    assert.equal(other.userData.blenderHairShader, undefined);
});
