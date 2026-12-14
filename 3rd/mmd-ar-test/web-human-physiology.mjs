import * as THREE from 'three';
const axisX = new THREE.Vector3(1, 0, 0);
const axisZ = new THREE.Vector3(0, 0, 1);

function smoothRange(a, b, x) {
    const t = Math.max(0, Math.min(1, (x - a) / Math.max(b - a, 1e-6)));
    return t * t * (3 - 2 * t);
}

export function createHumanPhysiology() {
    let options = { breathing: true, blinking: true, strength: 0.35 }, next = 2, blinkAt = -1;
    // 原 siwa 丝袜拉扯骨骼反射状态（临界阻尼弹簧 + 对侧腿柔和跟随 + 上半身重心微偏）
    const pullReflex = {
        active: false,
        side: -1, // -1=左腿, +1=右腿
        tension: 0,
        strength: 1.0,
        onset: 0,
        lastLoad: 0,
        excitation: 0,
        pulse: 0,
        value: 0,
        velocity: 0,
        following: 0,
        balance: 0,
        lastClock: null,
    };

    const afterIkSaved = new Map();
    const afterIkQuat = new THREE.Quaternion();

    function restoreAfterIK() {
        if (afterIkSaved.size === 0) return;
        for (const [bone, q] of afterIkSaved) {
            bone.quaternion.copy(q);
        }
        afterIkSaved.clear();
    }

    function applyBoneAfterIK(binding, axis, angle) {
        if (!binding || binding.dynamic || !binding.bone || Math.abs(angle) < 1e-5) return;
        const bone = binding.bone;
        if (!afterIkSaved.has(bone)) {
            afterIkSaved.set(bone, bone.quaternion.clone());
        }
        afterIkQuat.setFromAxisAngle(axis, angle);
        bone.quaternion.multiply(afterIkQuat).normalize();
    }

    function resetPullReflex() {
        restoreAfterIK();
        pullReflex.active = false;
        pullReflex.tension = 0;
        pullReflex.onset = 0;
        pullReflex.lastLoad = 0;
        pullReflex.excitation = 0;
        pullReflex.pulse = 0;
        pullReflex.value = 0;
        pullReflex.velocity = 0;
        pullReflex.following = 0;
        pullReflex.balance = 0;
        pullReflex.lastClock = null;
    }

    function pushBone(contributions, binding, axis, angle) {
        if (!binding || binding.dynamic || Math.abs(angle) < 1e-5) return;
        contributions.push({ kind: 'bone', index: binding.index, axis, angle });
    }

    function samplePullReflex(model, clock, contributions) {
        const dt = pullReflex.lastClock == null
            ? 1 / 60
            : Math.max(0, Math.min(0.05, clock - pullReflex.lastClock));
        pullReflex.lastClock = clock;

        const loaded = pullReflex.active && pullReflex.tension > 0.065;
        const elapsedBefore = pullReflex.onset;
        pullReflex.onset = loaded ? pullReflex.onset + dt : 0;
        const loadRate = loaded && dt > 1e-5 ? Math.max(0, (pullReflex.tension - pullReflex.lastLoad) / dt) : 0;
        pullReflex.lastLoad = loaded ? pullReflex.tension : 0;
        pullReflex.excitation = Math.max(
            pullReflex.excitation * Math.exp(-dt / 0.68),
            smoothRange(0.25, 1.6, loadRate)
        );
        if (pullReflex.onset > 0.055 && elapsedBefore <= 0.055) {
            pullReflex.excitation = 1;
        }
        pullReflex.pulse = Math.max(0, pullReflex.pulse - dt);

        const load = loaded && pullReflex.onset > 0.055 ? smoothRange(0.065, 0.66, pullReflex.tension) : 0;
        const target = Math.max(load * (0.49 + 0.51 * pullReflex.excitation), pullReflex.pulse > 0 ? 0.98 : 0);
        const omega = target > pullReflex.value ? 18 : 8.7;
        const error = pullReflex.value - target;
        const b = pullReflex.velocity + omega * error;
        const e = Math.exp(-omega * dt);
        pullReflex.value = Math.max(0, Math.min(1, target + (error + b * dt) * e));
        pullReflex.velocity = (pullReflex.velocity - omega * b * dt) * e;
        if (!target && pullReflex.value < 0.0003 && Math.abs(pullReflex.velocity) < 0.005) {
            pullReflex.value = 0;
            pullReflex.velocity = 0;
        }
        pullReflex.following += (pullReflex.value * 0.88 - pullReflex.following) * (1 - Math.exp(-dt * 8.2));
        pullReflex.balance += (pullReflex.side * pullReflex.following - pullReflex.balance) * (1 - Math.exp(-dt * 6.5));
        if (!pullReflex.value && pullReflex.following < 0.0006) {
            pullReflex.following = 0;
            pullReflex.balance = 0;
        }

        const scale = Math.max(0, Math.min(1.5, pullReflex.strength));
        if (scale <= 1e-4 || Math.abs(pullReflex.balance) <= 1e-4) {
            return;
        }
        const bindings = model?.bindings || {};
        // 上半身/腰部随重心微偏产生约 ±2° 柔和侧倾（不受腿部 CCDIK 覆写，走 onHumanPose）
        pushBone(contributions, bindings['bones:upperBody'], axisZ, -0.036 * pullReflex.balance * scale);
        pushBone(contributions, bindings['bones:hips'], axisZ, 0.018 * pullReflex.balance * scale);
    }

    function applyPullReflexAfterIK(model) {
        const scale = Math.max(0, Math.min(1.5, pullReflex.strength));
        if (!model || scale <= 1e-4 || (pullReflex.value <= 1e-4 && pullReflex.following <= 1e-4)) {
            return false;
        }
        const leftResp = (pullReflex.side < 0 ? pullReflex.value : pullReflex.following) * scale;
        const rightResp = (pullReflex.side > 0 ? pullReflex.value : pullReflex.following) * scale;
        const bindings = model.bindings || {};
        let applied = false;
        // 在 PMX CCDIKSolver 之后叠加被拉扯腿微屈内扣与对侧腿 0.88x 柔和跟随，防止被腿部 IK 覆写
        if (leftResp > 1e-4) {
            applyBoneAfterIK(bindings['bones:leftLeg'], axisX, -0.11 * leftResp);
            applyBoneAfterIK(bindings['bones:leftLeg'], axisZ, 0.065 * leftResp);
            applyBoneAfterIK(bindings['bones:leftKnee'], axisX, 0.19 * leftResp);
            applyBoneAfterIK(bindings['bones:leftAnkle'], axisX, -0.075 * leftResp);
            applied = true;
        }
        if (rightResp > 1e-4) {
            applyBoneAfterIK(bindings['bones:rightLeg'], axisX, -0.11 * rightResp);
            applyBoneAfterIK(bindings['bones:rightLeg'], axisZ, -0.065 * rightResp);
            applyBoneAfterIK(bindings['bones:rightKnee'], axisX, 0.19 * rightResp);
            applyBoneAfterIK(bindings['bones:rightAnkle'], axisX, -0.075 * rightResp);
            applied = true;
        }
        if (applied) {
            model.mesh?.updateMatrixWorld?.(true);
        }
        return applied;
    }

    return {
        set(value) {
            for (const key of ['breathing', 'blinking']) if (value[key] != null && typeof value[key] !== 'boolean') throw new Error('生理开关需要布尔值');
            const strength = value.strength ?? options.strength;
            if (!Number.isFinite(strength) || strength < 0 || strength > 1) throw new Error('生理强度需为0–1');
            options = { breathing: value.breathing ?? options.breathing, blinking: value.blinking ?? options.blinking, strength };
            return { ...options };
        },
        get: () => ({ ...options }),
        setPullReflex(input = {}) {
            pullReflex.active = Boolean(input.active);
            if (input.side === 'left' || input.side === -1) pullReflex.side = -1;
            else if (input.side === 'right' || input.side === 1) pullReflex.side = 1;
            if (Number.isFinite(input.tension)) {
                pullReflex.tension = Math.max(0, Math.min(1, input.tension));
            } else if (!pullReflex.active) {
                pullReflex.tension = 0;
            }
            if (Number.isFinite(input.strength)) {
                pullReflex.strength = Math.max(0, Math.min(1.5, input.strength));
            }
            if (input.tearPulse) {
                pullReflex.pulse = Math.max(pullReflex.pulse, 0.28);
                pullReflex.excitation = 1;
            }
            return {
                active: pullReflex.active,
                value: pullReflex.value,
                following: pullReflex.following,
                balance: pullReflex.balance,
            };
        },
        clearPullReflex() {
            resetPullReflex();
        },
        applyPullReflexAfterIK,
        restoreAfterIK,
        reset() { next = 2; blinkAt = -1; resetPullReflex(); },
        sample(model, clock, occupiedEyes, manual) {
            const contributions = [];
            if (options.breathing) {
                const amount = (Math.sin(clock * Math.PI / 2) + 1) / 2 * options.strength;
                const morph = model.bindings['morphs:breath'], chest = model.bindings['bones:chest'];
                if (morph) contributions.push({ kind: 'morph', index: morph.index, value: amount });
                else if (chest && !chest.dynamic) contributions.push({ kind: 'bone', index: chest.index, axis: axisX, angle: amount * 0.025 });
            }
            samplePullReflex(model, clock, contributions);
            const blink = model.bindings['morphs:blink'];
            const explicitEyes = manual.some(item => item.selected && item.panel === 2)
                || occupiedEyes || model.morphs.some(item => item.panel === 2 && model.mesh.morphTargetInfluences[item.index] > 0.1);
            if (!options.blinking || !blink || explicitEyes) {
                blinkAt = -1; next = clock + 2 + Math.random() * 4;
                return contributions;
            }
            if (clock >= next && blinkAt < 0) blinkAt = clock;
            if (blinkAt >= 0) {
                const elapsed = clock - blinkAt;
                const weight = elapsed < 0.08 ? elapsed / 0.08 : elapsed < 0.12 ? 1 : Math.max(0, 1 - (elapsed - 0.12) / 0.16);
                if (elapsed >= 0.28) { blinkAt = -1; next = clock + 2 + Math.random() * 4; }
                else contributions.push({ kind: 'morph', index: blink.index,
                    value: Math.max(model.mesh.morphTargetInfluences[blink.index] || 0, weight) });
            }
            return contributions;
        }
    };
}
