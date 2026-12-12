'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeModel } = require('./helpers/mmd-human-real-pmx');
const root = path.join(__dirname, '../src/apps/web-mediacenter/ui/public/js');
const wasm = new WebAssembly.Module(fs.readFileSync(path.join(root, 'vendor/human-ik/human-ik-simd.wasm')));

async function setup() {
    const { createHumanPhysicsRig } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-physics-rig.mjs');
    const { createWasmHumanDrive } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-wasm.mjs');
    const { model, T } = await makeModel(false);
    const rig = createHumanPhysicsRig(model);
    const drive = createWasmHumanDrive(wasm, rig);
    const node = key => rig.nodes.find(item => item.semantic === key);
    const position = key => rig.targetToLocal(node(key).bone.getWorldPosition(new T.Vector3()));
    function advance(targets, settings = {}, frames = 1) {
        for (let i = 0; i < frames; i++) {
            rig.restore();
            drive.step(1 / 60, rig.animatedPoses(), targets, settings);
        }
    }
    return { drive, rig, T, node, position, advance };
}

test('真实 PMX 拉手、屈膝、头部牵引能收敛，脚部保持支撑', async () => {
    const { drive, rig, T, node, position, advance } = await setup();
    try {
        for (const [key, offset, upstream] of [
            ['leftWrist', [-0.12, 0.14, 0.18], 'leftElbow'],
            ['leftAnkle', [0, 0.18, 0.1], 'leftKnee'],
            ['head', [0.15, 0, 0], 'neck'],
            ['hips', [0, -0.13, 0], 'leftKnee']
        ]) {
            drive.reset();
            const goal = node(key).position.clone().add(new T.Vector3(...offset));
            const target = { node: node(key), positionState: 'On', rotationState: 'Off', target: rig.targetToWorld(goal) };
            advance([target], {}, 70);
            const end = position(key);
            assert.ok(end.distanceTo(goal) < 0.035, key + ' 未收敛');
            assert.ok(position(upstream).distanceTo(node(upstream).position) > 0.025, upstream + ' 未联动');
            if (key === 'hips') assert.ok(position('leftAnkle').distanceTo(node('leftAnkle').position) < 0.01);
            advance([target], {}, 5);
            assert.ok(end.distanceTo(position(key)) < 0.001, key + ' 稳态抖动');
        }
        drive.reset();
        advance([], { gravity: true, freePelvis: true }, 60);
        assert.ok(drive.getState().contacts > 0);
        assert.ok(position('leftAnkle').y >= node('leftAnkle').position.y - 0.005);
        rig.restore();
        drive.step(3, rig.animatedPoses(), []);
        assert.equal(drive.getState().substeps, 8);
    } finally { drive.dispose(); drive.dispose(); }
    assert.equal(drive.getState().allocations, 0);
});

test('独立实例的非相邻球体碰撞使重叠减小，不影响另一实例', () => {
    // 使用两条关节链隔离自碰撞，地面远离模型且关闭重力和目标。
    function build() {
        const k = new WebAssembly.Instance(wasm, { math: Math }).exports;
        const data = new Float32Array(k.memory.buffer, k.buffer(), 5 * 48);
        for (const [i, [parent, x, y]] of [[-1,0,0],[0,-1,0],[0,1,0],[1,-0.02,1],[2,0.02,1]].entries()) {
            const start = i * 48;
            data.set([parent,1,0.1,-1], start);
            data[start + 11] = data[start + 27] = data[start + 38] = 1;
            data.set([-2,-2,-2], start + 12);
            data.set([2,2,2], start + 16);
            data.set([x,y,0], start + 20);
        }
        assert.equal(k.init(5,-10), 1);
        return { k, distance: () => data[4 * 48 + 40] - data[3 * 48 + 40] };
    }
    const a = build(), b = build();
    assert.ok(a.k.step(1,0,0) > 0);
    assert.ok(a.distance() > 0.15);
    assert.ok(b.distance() < 0.05);
    assert.equal(a.k.step(9,0,0), -1);
});

test('加载失败关闭 IK，拒绝旧模式，取消后可重新加载，建模失败释放资源', async () => {
    const { createHumanIK } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-ik.mjs');
    const original = global.window;
    global.window = { addEventListener() {}, removeEventListener() {} };
    let load = async () => { throw new Error('SIMD 不可用'); };
    const api = createHumanIK({ loadWasm: () => load() });
    try {
        await assert.rejects(api.setMode('physics'), /SIMD 不可用/u);
        assert.equal(api.getState().enabled, false);
        assert.match(api.getState().reason, /SIMD 不可用/u);
        for (const name of ['pbd', 'ammo']) await assert.rejects(api.setMode(name), /仅支持 WASM SIMD/u);
        let resolve;
        load = () => new Promise(done => { resolve = done; });
        const pending = api.setMode('physics');
        api.setEnabled(false);
        resolve(wasm);
        await pending;
        assert.equal(api.getState().mode, null);
        load = async () => wasm;
        assert.equal((await api.setMode('physics')).backend, 'wasm-simd');
        assert.throws(() => api.setEnabled(true, {}), /场景/u);
        assert.equal(api.getState().enabled, false);
        assert.equal(api.getState().physics, null);
        assert.equal(api.getState().targets, 0);
    } finally {
        api.dispose();
        if (original === undefined) delete global.window;
        else global.window = original;
    }
});

test('双手位置和旋转可独立保持，柔顺目标向实际姿态让步', async () => {
    const { drive, node, rig, T, position, advance } = await setup();
    const wrist = node('leftWrist'), right = node('rightWrist');
    const target = rig.targetToWorld(wrist.position.clone().add(new T.Vector3(0, 0.14, 0.1)));
    const rotation = rig.targetRotationToWorld(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 0.4).multiply(right.quaternion));
    const goals = [
        { node: wrist, target, positionState: 'Hold', rotationState: 'Off' },
        { node: right, targetRotation: rotation, positionState: 'Off', rotationState: 'Hold' }
    ];
    try {
        const initial = target.clone(), initialRotation = rotation.clone();
        advance(goals, {}, 50);
        assert.equal(target.distanceTo(initial), 0);
        assert.ok(rotation.angleTo(initialRotation) < 1e-6);
        assert.ok(right.bone.getWorldQuaternion(new T.Quaternion()).angleTo(rotation) < 0.03);
        assert.ok(position('leftWrist').y > wrist.position.y + 0.08);
        goals[0].positionState = goals[1].rotationState = 'Comply';
        target.y += 1;
        const previous = target.clone();
        rotation.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), 0.35));
        const prevRotation = rotation.clone();
        advance(goals);
        assert.ok(target.distanceTo(previous) > 0.001);
        assert.ok(rotation.angleTo(prevRotation) > 0.001);
    } finally { drive.dispose(); }
});

test('手动牵引首步限速，阻尼影响跟随，30/60 帧固定步一致且释放后能重新抓取', async () => {
    const { drive, rig, node, T, position } = await setup();
    try {
        const wrist = node('leftWrist'), start = wrist.position.clone();
        const target = { node: wrist, positionState: 'On', rotationState: 'Off',
            target: rig.targetToWorld(start.clone().add(new T.Vector3(-0.12, 0.14, 0.18))) };
        function sample(fps, frames, damping) {
            rig.restore();
            drive.reset();
            for (let i = 0; i < frames; i++) {
                rig.restore();
                drive.step(1 / fps, rig.animatedPoses(), [target], { damping });
            }
            return position('leftWrist');
        }
        const first = sample(90, 1, 1).distanceTo(start);
        assert.ok(first > 0 && first < 0.05, String(first));
        assert.ok(sample(60, 3, 0.3).distanceTo(start) > sample(60, 3, 2.5).distanceTo(start));
        assert.ok(sample(30, 6, 1).distanceTo(sample(60, 12, 1)) < 1e-5);
        rig.restore();
        drive.step(1 / 30, rig.animatedPoses(), []);
        const current = position('leftWrist');
        target.target = rig.targetToWorld(start);
        rig.restore();
        drive.step(1 / 90, rig.animatedPoses(), [target]);
        assert.ok(position('leftWrist').distanceTo(current) < 0.05);
    } finally { drive.dispose(); }
});
