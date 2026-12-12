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
    const ui = fs.readFileSync(path.resolve(__dirname, '../src/apps/web-mediacenter/ui/public/js/mmd-human-ik-ui.mjs'), 'utf8');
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


test('取消异步WASM初始化不会启用迟到模式或遗留场景资源', async () => {
    const { createHumanIK } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-ik.mjs');
    const previous = globalThis.window; globalThis.window = { addEventListener() {}, removeEventListener() {} };
    let finish;
    const ik = createHumanIK({ loadWasm: () => new Promise(resolve => { finish = resolve; }) });
    try {
        const loading = ik.setMode('physics'); ik.reset(); finish({}); await loading;
        assert.equal(ik.getState().enabled, false); assert.equal(ik.getState().mode, null);
        assert.equal(ik.getState().targets, 0); assert.equal(ik.getState().physics, null);
    } finally { ik.dispose(); globalThis.window = previous; }
});

test('正式人体物理在真实PMX骨架上求解并完整释放WASM分配', async () => {
    const { makeModel } = require('./helpers/mmd-human-real-pmx');
    const { createHumanPhysicsRig } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-physics-rig.mjs');
    const { createWasmHumanDrive } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-wasm.mjs');
    const wasm = new WebAssembly.Module(fs.readFileSync(path.join(ROOT, 'src/apps/web-mediacenter/ui/public/js/vendor/human-ik/human-ik-simd.wasm')));
    const { T, model } = await makeModel(false), rig = createHumanPhysicsRig(model), drive = createWasmHumanDrive(wasm, rig);
    const original = model.bones.map(item => item.bone.position.clone());
    const node = rig.nodes.find(item => item.semantic === 'leftWrist');
    const target = { node, target: model.bindings['bones:leftWrist'].bone.getWorldPosition(new T.Vector3()).add(new T.Vector3(0, 1, 1)), positionState: 'On', rotationState: 'Off' };
    try {
        assert.ok(drive.getState().allocations > 0);
        for (let frame = 0; frame < 120; frame++) {
            rig.restore(); const poses = drive.step(1 / 60, rig.animatedPoses(), frame < 60 ? [target] : [], { gravity: false });
            for (const pose of poses.values()) assert.ok([...pose.position.toArray(), ...pose.quaternion.toArray()].every(Number.isFinite));
        }
        drive.reset(); rig.restore();
        model.bones.forEach((item, index) => assert.ok(item.bone.position.distanceTo(original[index]) < 1e-8));
    } finally { drive.dispose(); }
    assert.equal(drive.getState().allocations, 0); assert.equal(drive.getState().disposed, true);
});

test('首载 URL 覆盖物理和光照，不改写偏好，受限存储也支持安全入口', async () => {
    const vm = require('node:vm');
    const launch = (search, blocked = false) => {
        const window = { location: { search } }, writes = [];
        const localStorage = {
            getItem() { if (blocked) throw new Error('禁止存储'); return 'vertex-cloth'; },
            setItem(key) { writes.push(key); }
        };
        const context = vm.createContext({ window, URLSearchParams, localStorage, console });
        for (const file of ['display-mmd-settings.js', 'display-mmd.js']) {
            const source = readSource('src/apps/web-mediacenter/ui/public/js/' + file);
            vm.runInContext(source.split("\nimport('./mmd-lipsync-ui.mjs")[0], context);
        }
        assert.deepEqual(writes, []);
        return window.DisplayMmd;
    };
    const off = launch('?physics=0');
    await off.setPhysicsEnabled(true);
    assert.equal(off.getState().physicsEnabled, false);
    assert.equal(off.startup.ikDisabled, false);
    const safe = launch('?physics=wasm&safe=1', true);
    safe.setLighting({ shadowSource: 'key', keyShadowEnabled: true, pmxAoEnabled: true });
    assert.equal(safe.getLighting().shadowEnabled, false);
    assert.equal(safe.getLighting().pmxAoEnabled, false);
    assert.equal(safe.getState().physicsEnabled, false);
    assert.equal(safe.startup.ikDisabled, true);
    const wasm = launch('?physics=wasm&ik=0');
    await wasm.setPhysicsEnabled(false);
    assert.equal(wasm.getState().physicsEnabled, true);
    assert.equal(wasm.getPhysicsSolver(), 'wasm-pgs');
    assert.equal(wasm.startup.ikDisabled, true);
    assert.equal(launch('').startup.physicsEnabled, null);
});

test('禁用人体 IK 时正式和独立控制器均跳过求解器加载', async () => {
    const original = global.window;
    global.window = { DisplayMmd: { startup: { ikDisabled: true } }, addEventListener() {}, removeEventListener() {} };
    try {
        for (const file of ['../src/apps/web-mediacenter/ui/public/js/mmd-human-ik.mjs', '../3rd/mmd-ar-test/web-human-ik.mjs']) {
            const { createHumanIK } = await import(file);
            let loads = 0;
            const load = async () => { loads++; return {}; };
            const api = createHumanIK({ loadWasm: load });
            try {
                assert.throws(() => api.setEnabled(true), /URL/);
                await assert.rejects(api.setMode('physics'), /URL/);
                assert.equal(api.getState().enabled, false);
                assert.equal(loads, 0);
            } finally { api.dispose(); }
        }
    } finally {
        if (original === undefined) delete global.window;
        else global.window = original;
    }
});
