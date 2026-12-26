'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const puppeteer = require('puppeteer');

const output = path.join(__dirname, 'output/greenhouse-render');
const previewKey = 'aasc.mmdArTest.aoNormalPreview.v1';
const libraryKey = 'aasc.mmdArTest.lightingPresets.v1';

// 在同一个浏览器任务里操作复选框并绘制第一帧，避免等待多帧后才读到恢复的颜色。
// 只读取公开编辑器上下文，不替换模型、材质、着色器或相机。
function readFrame(click) {
    const { THREE, camera, scene, renderer, ambientOcclusion } = window.DisplayMmd.getEditorBridge().context;
    const house = scene.getObjectByName('MmdArRainyGreenhouse');
    const tub = house.getObjectByName('RainyGreenhouseTub');
    const rain = house.getObjectByProperty('isPoints', true).geometry.getAttribute('position');
    const toggle = document.querySelector('.mmd-ar-normal-preview input');
    if (click) toggle.click();
    ambientOcclusion.render();
    const gl = renderer.getContext();
    const point = tub.getWorldPosition(new THREE.Vector3()).project(camera);
    const x = Math.floor((point.x + 1) * gl.drawingBufferWidth / 2);
    const y = Math.floor((point.y + 1) * gl.drawingBufferHeight / 2);
    const pixel = new Uint8Array(4);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    const back = new THREE.Vector3(0, 1.9, -2.72).applyMatrix4(house.matrixWorld);
    return {
        preview: window.MmdArTestNormalPreview, checked: toggle.checked,
        tub: Array.from(pixel), glError: gl.getError(), override: scene.overrideMaterial?.type ?? null,
        far: camera.far, backDepth: -back.applyMatrix4(camera.matrixWorldInverse).z,
        fog: [scene.fog.near, scene.fog.far], rain: [rain.count, rain.version, rain.getY(1)],
        gi: window.MmdArScreenLighting.giEnabled, history: ambientOcclusion.getTemporalState().historyValid,
        renderer: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
    };
}

function checkMaterial(frame) {
    assert.equal(frame.preview, false);
    assert.equal(frame.checked, false);
    assert.equal(frame.glError, 0);
    assert.equal(frame.override, null);
    assert.ok(frame.far > frame.backDepth, '彩窗被相机远裁面截掉');
    assert.ok(frame.fog[0] < frame.backDepth && frame.backDepth < frame.fog[1]);
    const [red, green, blue] = frame.tub;
    assert.ok(Math.min(red, green, blue) > 135 && Math.max(red, green, blue) - Math.min(red, green, blue) < 65,
        `瓷面应呈浅色，实际 RGBA 为 ${frame.tub}`);
}

test('SwiftShader 真实 PMX 页面隔离旧诊断值，取消预览首帧恢复瓷面、SSGI 和 TAA', { timeout: 900000 }, async t => {
    const app = express();
    app.get('/favicon.ico', (_req, res) => res.sendStatus(204));
    app.use('/mnt/mmd-ar', express.static(path.join(__dirname, 'web-dist')));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
    t.after(() => server.close());
    fs.mkdirSync(output, { recursive: true });
    const browser = await puppeteer.launch({
        headless: true, protocolTimeout: 300000,
        args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(300000);
    await page.setViewport({ width: 820, height: 496, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error' || /WebGL.*(?:INVALID_|CONTEXT_LOST|shader error)/iu.test(message.text())) errors.push(message.text());
    });
    const ready = async () => {
        await page.waitForFunction(() => window.DisplayMmd?.getState().modelReady
            && window.DisplayMmd.getEditorBridge().context.currentPivot.visible
            && window.MmdArLightingPresetGroups?.aoPreview, { polling: 250 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    };
    const capture = async (name, click = false) => {
        const frame = await page.evaluate(readFrame, click);
        t.diagnostic(`${name} ${JSON.stringify(frame)}`);
        await page.screenshot({ path: path.join(output, name + '.png') });
        return frame;
    };
    // 同时模拟已保存的单项和旧 v1 命名预设，并保留一个非默认的渲染偏好。
    const legacy = JSON.parse(fs.readFileSync(path.join(__dirname, 'web-lighting-default-preset.json'), 'utf8'));
    legacy.presets[0].settings.aoPreview.enabled = true;
    legacy.presets[0].settings.render.taaEnabled = true;
    const seed = await page.evaluateOnNewDocument((key, library, file) => {
        localStorage.setItem(key, JSON.stringify({ enabled: true }));
        localStorage.setItem(library, JSON.stringify(file));
        localStorage.setItem('aasc.mmdArTest.render.v1', JSON.stringify(file.presets[0].settings.render));
    }, previewKey, libraryKey, legacy);
    await page.goto(`http://127.0.0.1:${server.address().port}/mnt/mmd-ar/`, { waitUntil: 'domcontentloaded' });
    await page.removeScriptToEvaluateOnNewDocument(seed.identifier);
    await ready();
    const initial = await capture('legacy');
    assert.match(initial.renderer, /SwiftShader/iu);
    checkMaterial(initial);
    assert.equal(initial.rain[0], 260);
    assert.ok(initial.gi && initial.history);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), previewKey), null);
    await page.select('#displayMmdLightingPreset', legacy.presets[0].id);
    assert.equal(await page.evaluate(() => window.MmdArTestNormalPreview), false);
    const diagnostic = await capture('normals', true);
    assert.ok(diagnostic.preview && diagnostic.checked);
    assert.equal(diagnostic.history, false);
    assert.equal(diagnostic.glError, 0);
    assert.ok(diagnostic.tub[2] - diagnostic.tub[0] > 65, '法线方向图应取代瓷面颜色');
    const saved = await page.evaluate((key, library) => {
        document.querySelector('[data-preset-name]').value = '手动预览期间保存';
        document.querySelector('[data-preset-action="save"]').click();
        return [localStorage.getItem(key), JSON.parse(localStorage.getItem(library)).presets.at(-1)];
    }, previewKey, libraryKey);
    assert.equal(saved[0], null);
    assert.equal(saved[1].name, '手动预览期间保存');
    assert.equal(saved[1].settings.aoPreview.enabled, false);
    const restored = await capture('restored', true);
    checkMaterial(restored);
    assert.ok(restored.gi && restored.history);
    assert.ok(restored.rain[1] > initial.rain[1]);
    assert.notEqual(restored.rain[2], initial.rain[2]);
    await page.$eval('.mmd-ar-normal-preview input', input => input.click());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready();
    checkMaterial(await capture('reloaded'));
    assert.deepEqual(errors, []);
});
