'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { measuredDrive, wasm } = require('./helpers/mmd-measured-drive');

test('分部位默认值具有支撑和活动差异，旧设置可直接使用且各实例字典独立', async () => {
    const { normalizeBodySettings } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-body-settings.mjs');
    const settings = normalizeBodySettings();
    assert.ok(settings.dampingMultipliers, '缺少分部位阻尼设置');
    const keys = ['pelvis', 'torso', 'neck', 'head', 'shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle'];
    assert.deepEqual(Object.keys(settings.dampingMultipliers), keys);
    assert.ok(new Set(Object.values(settings.dampingMultipliers)).size >= 5, '默认不能全部相同');
    assert.ok(settings.dampingMultipliers.pelvis > settings.dampingMultipliers.wrist);
    assert.ok(settings.dampingMultipliers.torso > settings.dampingMultipliers.elbow);
    settings.dampingMultipliers.wrist = 2;
    assert.notEqual(normalizeBodySettings().dampingMultipliers.wrist, 2, '实例共享了可变默认字典');
});

test('部位阻尼拒绝字符串/非有限值，逐项回退并限幅，不接收未知部位', async () => {
    const { normalizeBodySettings } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-body-settings.mjs');
    const defaults = normalizeBodySettings().dampingMultipliers;
    assert.ok(defaults, '缺少分部位阻尼设置');
    for (const invalid of [null, [], 'bad', 1]) {
        assert.deepEqual(normalizeBodySettings({ dampingMultipliers: invalid }).dampingMultipliers, defaults);
    }
    const input = { wrist: 0, head: 99, neck: NaN, pelvis: Infinity, knee: '1.2', elbow: 0.8, surprise: 2 };
    const result = normalizeBodySettings({ dampingMultipliers: input }).dampingMultipliers;
    assert.equal(result.wrist, 0.2); assert.equal(result.head, 2.5); assert.equal(result.elbow, 0.8);
    for (const key of ['neck', 'pelvis', 'knee']) assert.equal(result[key], defaults[key]);
    assert.ok(!Object.hasOwn(result, 'surprise'));
    input.elbow = 2; assert.equal(result.elbow, 0.8, '保留了输入引用');
});

test('真实 WASM 头部阻尼系数影响目标响应', async () => {
    const { makeModel } = require('./helpers/mmd-human-real-pmx');
    const { createHumanPhysicsRig } = await import('../3rd/mmd-ar-test/web-human-physics-rig.mjs');
    const { createWasmHumanDrive } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-wasm.mjs');
    const distances = [];
    for (const head of [0.4, 1.8]) {
        const { T, model } = await makeModel(), rig = createHumanPhysicsRig(model);
        const node = rig.nodes.find(item => item.semantic === 'head');
        const drive = createWasmHumanDrive(wasm, rig);
        const target = { node, target: rig.targetToWorld(node.position).add(new T.Vector3(0.4, 0, 0)),
            positionState: 'On', rotationState: 'Off' };
        try {
            drive.step(1 / 60, rig.animatedPoses(), [target], { dampingMultipliers: { head } });
            distances.push(rig.animatedPoses().get(node).position.distanceTo(node.position));
        } finally { drive.dispose(); }
    }
    assert.ok(distances[1] < distances[0], String(distances));
});

test('真实PMX十组默认系数逐部位牵引保持与Off释放，末段收敛且不增加原生分配', async t => {
    const { makeModel } = require('./helpers/mmd-human-real-pmx');
    const { createHumanPhysicsRig } = await import('../3rd/mmd-ar-test/web-human-physics-rig.mjs');
    const { BODY_DAMPING_PARTS } = await import('../3rd/mmd-ar-test/web-human-body-damping.mjs');
    const semantics = ['hips', 'chest', 'neck', 'head', 'leftArm', 'leftElbow', 'leftWrist', 'leftLeg', 'leftKnee', 'leftAnkle'];
    for (const [index, semantic] of semantics.entries()) {
        const { T, model } = await makeModel(), rig = createHumanPhysicsRig(model);
        const node = rig.nodes.find(item => item.semantic === semantic);
        assert.ok(node, '真实骨架缺少' + semantic);
        const drive = await measuredDrive(rig), allocations = drive.getState().allocations;
        const target = { node, target: rig.targetToWorld(node.position).add(new T.Vector3(0, 0.4, 0.4)),
            positionState: 'On', rotationState: 'Off' };
        const tail = [], elapsed = []; let heldError = 0, tailOmega = 0;
        try {
            for (let frame = 0; frame < 600; frame++) {
                rig.restore();
                const started = performance.now();
                const poses = drive.step(1 / 60, rig.animatedPoses(), frame < 180 ? [target] : [], {});
                elapsed.push(performance.now() - started);
                if (frame === 179) heldError = rig.animatedPoses().get(node).position.distanceTo(rig.targetToLocal(target.target));
                if (frame >= 540) {
                    tail.push(rig.animatedPoses());
                    tailOmega = Math.max(tailOmega, ...[...poses.values()].map(pose => pose.angularSpeed));
                }
            }
            let span = 0;
            for (const sample of tail) for (const [key, pose] of sample) {
                span = Math.max(span, pose.position.distanceTo(tail.at(-1).get(key).position));
            }
            assert.ok(heldError < 0.08, `${semantic}: 保持误差${heldError}m`);
            assert.ok(span < 0.005, `${semantic}: Off释放末秒漂移${span}m`);
            assert.ok(tailOmega < 0.1, `${semantic}: Off后仍高速运动${tailOmega}rad/s`);
            assert.equal(drive.getState().allocations, allocations);
            elapsed.sort((a, b) => a - b);
            t.diagnostic(`${BODY_DAMPING_PARTS[index].key}: factor=${BODY_DAMPING_PARTS[index].factor}, held=${(heldError * 1000).toFixed(2)}mm, Off span=${(span * 1000).toFixed(2)}mm, omega=${tailOmega.toFixed(4)}, CPU p95=${elapsed[Math.floor(elapsed.length * 0.95)].toFixed(2)}ms`);
        } finally { rig.restore(); drive.dispose(); }
        assert.equal(drive.getState().allocations, 0);
    }
});

test('全局与部位阻尼范围端点在真实PMX多目标及释放期间保持有界', async () => {
    const { makeModel } = require('./helpers/mmd-human-real-pmx');
    const { createHumanPhysicsRig } = await import('../3rd/mmd-ar-test/web-human-physics-rig.mjs');
    const { normalizeBodySettings } = await import('../src/apps/web-mediacenter/ui/public/js/mmd-human-body-settings.mjs');
    for (const damping of [0.2, 2.5]) for (const multiplier of [0.2, 2.5]) {
        const { T, model } = await makeModel(), rig = createHumanPhysicsRig(model);
        const drive = await measuredDrive(rig);
        const settings = { damping, dampingMultipliers: Object.fromEntries(Object.keys(normalizeBodySettings().dampingMultipliers).map(key => [key, multiplier])) };
        const targets = ['leftWrist', 'leftAnkle', 'head'].map((semantic, index) => {
            const node = rig.nodes.find(item => item.semantic === semantic);
            return { node, target: rig.targetToWorld(node.position).add(new T.Vector3(0, 0.4, 0.4)),
                targetRotation: rig.targetRotationToWorld(node.quaternion), positionState: ['On', 'Hold', 'Comply'][index], rotationState: 'On' };
        });
        const allocations = drive.getState().allocations;
        try {
            for (let frame = 0; frame < 240; frame++) {
                rig.restore();
                if (frame === 120) for (const target of targets) { target.positionState = 'Off'; target.rotationState = 'Off'; }
                const poses = drive.step(1 / 60, rig.animatedPoses(), targets, settings);
                for (const pose of poses.values()) {
                    assert.ok([...pose.position.toArray(), ...pose.quaternion.toArray()].every(Number.isFinite));
                    // 世界质心随整条父链移动，约束投影后的可见步幅与内核预测速度分别计量。
                    assert.ok(pose.speed / 60 < 0.25 && pose.angularSpeed / 60 < Math.PI / 2,
                        `第${frame}帧质心步幅${pose.speed / 60}m，转角${pose.angularSpeed / 60}rad`);
                }
            }
            assert.equal(drive.getState().allocations, allocations);
        } finally { rig.restore(); drive.dispose(); }
    }
});
