'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = __dirname;
const sourcePath = path.join(root, 'web-rainy-greenhouse.mjs');
const buildPath = path.join(root, 'build.js');
const generatedPath = path.join(root, 'web-dist/js/web-rainy-greenhouse.mjs');
const generatedRuntimePath = path.join(root, 'web-dist/js/display-pmx-runtime.js');

// 用真实 Three.js 场景和最小的开关宿主验证数值，避免仅检查构建字符串就漏掉整屏雾色。
async function createFixture(t) {
    const THREE = await import('three');
    const { createRainyGreenhouse } = await import('./web-rainy-greenhouse.mjs');
    const camera = new THREE.PerspectiveCamera(28, 1312 / 794, 1, 200);
    const scene = new THREE.Scene();
    const originalFog = new THREE.FogExp2(0x334455, 0.01);
    scene.fog = originalFog;
    const toggle = new EventTarget();
    const ui = { style: {}, querySelector: () => toggle, remove() { this.removed = true; } };
    globalThis.document = { createElement: () => ui, getElementById: () => toggle, body: { append() {} } };
    globalThis.window = {};
    t.after(() => {
        delete globalThis.document;
        delete globalThis.window;
    });
    const greenhouse = createRainyGreenhouse({ THREE, scene, renderer: {}, camera });
    const group = scene.getObjectByName('MmdArRainyGreenhouse');
    return { camera, scene, greenhouse, group, originalFog, toggle, ui };
}

test('雨天花房模块保持独立页程序化实现', () => {
    const source = fs.readFileSync(sourcePath, 'utf8');
    assert.match(source, /createRainyGreenhouse/);
    assert.match(source, /MmdArRainyGreenhouse/);
    assert.match(source, /rainCount = 260/);
    assert.match(source, /mmdArRainyGreenhouseToggle/);
    assert.match(source, /fitToModelHeight/);
    assert.doesNotMatch(source, /https?:\/\//u);
});

test('构建脚本注入雨天模块并接入生命周期', () => {
    const build = fs.readFileSync(buildPath, 'utf8');
    assert.match(build, /web-rainy-greenhouse\.mjs/);
    assert.match(build, /rainyGreenhouse\.update/);
    assert.match(build, /rainyGreenhouse\.dispose/);
    assert.match(build, /rainyGreenhouse\.fitToModelHeight/);
    assert.match(build, /const rainyGreenhouseAnchor = '    const camera =/);
});

test('最近一次网页构建包含雨天模块和 runtime 引用', () => {
    assert.equal(fs.existsSync(generatedPath), true);
    assert.equal(fs.existsSync(generatedRuntimePath), true);
    const runtime = fs.readFileSync(generatedRuntimePath, 'utf8');
    assert.match(runtime, /web-rainy-greenhouse\.mjs\?v=/);
    assert.match(runtime, /rainyGreenhouse\.update/);
    assert.match(runtime, /rainyGreenhouse\.dispose/);
    const cameraIndex = runtime.indexOf('const camera = new THREE.PerspectiveCamera');
    assert.ok(cameraIndex >= 0 && cameraIndex < runtime.indexOf('createRainyGreenhouse({'));
    assert.match(runtime, /viewBounds\.union\(rainyGreenhouse\.getBounds\(\)\)/);
    assert.match(runtime, /calculatePmxCameraFrame\(viewBounds,/);
    assert.match(runtime, /cameraClip\.fit\(root, viewBounds, frame\.far\)/);
    assert.match(runtime, /applyAoRadius\(bounds\)/);

    // 验证源文件 → 场景模块 → PMX runtime → 页面入口的缓存指纹，防止浏览器继续加载旧副本。
    const version = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
    const entry = path.join(root, 'web-dist/js/display-mmd.js');
    assert.equal(version(generatedPath), version(sourcePath));
    assert.ok(runtime.includes(`web-rainy-greenhouse.mjs?v=${version(generatedPath)}`));
    assert.ok(fs.readFileSync(entry, 'utf8').includes(`display-pmx-runtime.js?v=${version(generatedRuntimePath)}`));
    assert.ok(fs.readFileSync(path.join(root, 'web-dist/index.html'), 'utf8').includes(`display-mmd.js?v=${version(entry)}`));
});

test('联合取景拉远及换角后，主体在清晰区，远窗有浅雾且局部灯光与雨粒按比例适配', async t => {
    const { camera, scene, group, greenhouse } = await createFixture(t);
    const fog = scene.fog;
    const lights = group.children.filter(child => child.isPointLight);
    const rain = group.getObjectByProperty('isPoints', true);
    assert.equal(lights.length, 3);
    const initialIntensity = lights[0].intensity;
    const initialSize = rain.material.size;
    for (const expected of [1, 11.54269, 0.25, 12, 1]) {
        const scale = greenhouse.fitToModelHeight(1.75 * expected);
        assert.ok(Math.abs(scale - expected) < 1e-10);
        assert.equal(group.scale.x, scale);
        assert.equal(lights[0].distance, 3.8 * scale);
        assert.equal(lights[0].intensity, initialIntensity * scale * scale);
        assert.equal(rain.material.size, initialSize * scale);
        for (const distance of [9.64, 14, 40]) {
            camera.position.set(0, 2.05 * scale, distance * scale);
            greenhouse.update(100, 0.016);
            const rearWindowDepth = camera.position.z - group.position.z + 2.72 * scale;
            assert.equal(scene.fog, fog);
            assert.ok(fog.near >= camera.position.z, '角色和更靠前的浴缸不能被雾淹没');
            assert.ok(fog.near < rearWindowDepth && rearWindowDepth < fog.far, '后墙位于雾的过渡区');
            assert.equal(scene.overrideMaterial, null);
        }
    }
    assert.equal(greenhouse.fitToModelHeight(NaN), 1);
    greenhouse.dispose();
});

test('花房开关控制雨幕、水滴和涟漪，关闭和释放恢复原雾', async t => {
    const { scene, group, greenhouse, originalFog, toggle, ui } = await createFixture(t);
    const fog = scene.fog;
    const rain = group.getObjectByProperty('isPoints', true).geometry.getAttribute('position');
    const buffer = rain.array;
    const drop = group.getObjectByName('RainyGreenhouseDrops').children[0];
    const ripple = group.getObjectByName('RainyGreenhouseRipples').children[0];
    const sample = () => [rain.getY(1), drop.position.y, ripple.scale.x];
    const start = sample();
    greenhouse.update(50, 0.05);
    assert.equal(rain.count, 260);
    assert.equal(rain.array, buffer);
    const moved = sample();
    assert.ok(moved.every((value, index) => value !== start[index]));
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    assert.equal(group.visible, false);
    assert.equal(scene.fog, originalFog);
    greenhouse.update(100, 0.05);
    assert.deepEqual(sample(), moved);
    greenhouse.setEnabled(true);
    assert.equal(toggle.checked, true);
    assert.equal(scene.fog, fog);
    greenhouse.dispose();
    greenhouse.dispose();
    assert.equal(greenhouse.setEnabled(true), false);
    assert.equal(scene.fog, originalFog);
    assert.equal(group.parent, null);
    assert.equal(ui.removed, true);
    assert.equal(window.MmdArRainyGreenhouse, undefined);
});
