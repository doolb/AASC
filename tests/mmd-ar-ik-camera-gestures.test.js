'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const readSource = relativePath => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');

test('镜头平移按视距、视场角和画布高度换算到当前相机平面', async () => {
    const { calculateCameraPanOffset } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-ar-camera-runtime.mjs');
    const input = {
        deltaX: 40,
        deltaY: 20,
        distance: 5,
        fovRadians: Math.PI / 4,
        viewportHeight: 100,
        right: [1, 0, 0],
        up: [0, 1, 0]
    };
    const offset = calculateCameraPanOffset(input);
    const unitsPerPixel = 2 * input.distance * Math.tan(input.fovRadians / 2) / input.viewportHeight;
    assert.ok(Math.abs(offset.x + 40 * unitsPerPixel) < 1e-12);
    assert.ok(Math.abs(offset.y - 20 * unitsPerPixel) < 1e-12);
    assert.equal(offset.z, 0);

    const halfViewportOffset = calculateCameraPanOffset({ ...input, viewportHeight: 200 });
    assert.ok(Math.abs(halfViewportOffset.x - offset.x / 2) < 1e-12);
    assert.equal(calculateCameraPanOffset({ ...input, viewportHeight: 0 }), null);
    assert.equal(calculateCameraPanOffset({ ...input, right: [1, 0] }), null);
});

test('IK控制点先截断指针，空白拖动按开始时的IK状态选择相机或模型', () => {
    const display = readSource('src/apps/web-mediacenter/ui/public/js/display-mmd.js');
    assert.match(readSource('3rd/mmd-ar-test/web-human-ik.mjs'), /createSharedIK/u);
    const ik = readSource('src/apps/web-mediacenter/ui/public/js/mmd-human-ik.mjs');
    assert.match(ik, /event\.stopImmediatePropagation\(\);\s*event\.preventDefault\(\)/u);
    assert.match(display, /function isInteractiveIKEnabled\(\)\s*\{\s*return state\.runtime\?\.getHumanInterface\?\.\(\)\?\.getInteractiveIKState\?\.\(\)\.enabled === true;/u);
    assert.match(display, /cameraControl: isInteractiveIKEnabled\(\)/u);
    assert.match(display, /const cameraControl = state\.rotationDrag\?\.cameraControl \?\? isInteractiveIKEnabled\(\)/u);
    assert.match(display, /if \(drag\.cameraControl\)\s*\{\s*rotateCameraViewByPixels\(deltaX, deltaY\);\s*\}\s*else\s*\{\s*state\.runtime\?\.rotateModelBy/u);
    assert.match(display, /rotateCameraViewBy\?\.\(\s*-deltaX \* ROTATION_RADIANS_PER_PIXEL/u);
    assert.match(display, /if \(gesture\.cameraControl\) state\.runtime\?\.panCameraByPixels\?\.\(deltaX, deltaY\);\s*else state\.runtime\?\.translateModelByPixels/u);
    assert.match(display, /if \(translation\.cameraControl\) state\.runtime\?\.panCameraByPixels\?\.\(deltaX, deltaY\);\s*else state\.runtime\?\.translateModelByPixels/u);
    assert.match(display, /!drag\.cameraControl && typeof state\.runtime\?\.finishModelRotation/u);
});

test('两端全身 IK 面板固定使用 WASM SIMD', () => {
    const ui = fs.readFileSync(path.resolve(__dirname, '../3rd/mmd-ar-test/web-human-ik-ui.mjs'), 'utf8');
    assert.match(ui, /data-body="backend">WASM SIMD 全身 IK/u);
    assert.doesNotMatch(ui, /data-body="mode"|PBD|Ammo/u);
});

test('自由镜头操作不覆盖正在运行的AR定位相机', () => {
    const runtime = readSource('src/apps/web-mediacenter/ui/public/js/display-pmx-runtime.js');
    const camera = readSource('src/apps/web-mediacenter/ui/public/js/mmd-ar-camera-runtime.mjs');
    assert.match(runtime, /if \(arCameraState\.active \|\| !Number\.isFinite\(yaw\) \|\| !Number\.isFinite\(pitch\)\) return null/u);
    assert.match(runtime, /wrappedYaw = \(\(cameraViewState\.targetYaw \+ yaw \+ Math\.PI\)/u);
    assert.match(camera, /if \(arCameraState\.active\) return false;\s*camera\.updateMatrixWorld\(true\)/u);
});
