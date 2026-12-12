import { Quaternion, Vector3 } from 'three';
import { bodyDamping } from './mmd-human-body-damping.mjs';
import { normalizeBodySettings } from './mmd-human-physics-drive.mjs';

const STRIDE = 48;
const STEP = 1 / 90;
const DRIVE = { Off: 0, Comply: 0.42, On: 1, Hold: 1.4 };
let compiled;

// 仅共享编译结果。设备缺少 SIMD、资源未部署或编译失败时由上层选择 Ammo。
export async function loadHumanWasm() {
    if (compiled) return compiled;
    const url = new URL('./vendor/human-ik/human-ik-simd.wasm?v=2', import.meta.url);
    const response = await fetch(url);
    if (!response.ok) throw new Error('人体内核下载失败 HTTP ' + response.status);
    compiled = await WebAssembly.compile(await response.arrayBuffer());
    return compiled;
}

export function createWasmHumanDrive(module, rig) {
    let kernel = new WebAssembly.Instance(module, { math: Math }).exports;
    const nodes = rig.nodes;
    if (nodes.length > kernel.capacity()) throw new Error('人体骨骼超出内核容量');
    let data = new Float32Array(kernel.memory.buffer, kernel.buffer(), STRIDE * nodes.length);
    const poses = new Map(), indices = new Map();
    const feet = nodes.filter(node => node.semantic.endsWith('Ankle'));
    const ground = feet.length ? Math.min(...feet.map(node => node.position.y - node.radius)) : -0.1;
    let accumulator = 0, substeps = 0, frameMs = 0, contacts = 0, recovery = 0;
    const center = new Vector3();
    for (const [index, node] of nodes.entries()) {
        const start = index * STRIDE;
        indices.set(node, start);
        const parent = node.parentNode ? nodes.indexOf(node.parentNode) : -1;
        if (parent >= index || (index && parent < 0)) throw new Error('人体代理父链顺序异常');
        data.set([parent, node.mass, node.radius, node.hingeAxis ?? -1], start);
        node.offset.toArray(data, start + 4);
        node.jointFrameRotation.toArray(data, start + 8);
        data.set(node.limits.low, start + 12);
        data.set(node.limits.high, start + 16);
        poses.set(node, { position: new Vector3(), quaternion: new Quaternion() });
    }
    function animate(animated) {
        for (const [node, start] of indices) {
            const pose = animated.get(node);
            pose.position.toArray(data, start + 20);
            pose.quaternion.toArray(data, start + 24);
        }
    }
    function read() {
        for (const [node, start] of indices) {
            const pose = poses.get(node);
            pose.quaternion.fromArray(data, start + 44);
            // 内核输出关节原点，旧显示端和快照接口需要刚体质心。
            center.copy(node.offset).applyQuaternion(pose.quaternion);
            pose.position.fromArray(data, start + 40).add(center);
            if (!Number.isFinite(pose.position.lengthSq() + pose.quaternion.lengthSq())) throw new Error('人体内核输出无效');
        }
    }
    function reset(animated) {
        if (!kernel) return;
        rig.restore();
        animate(animated || rig.animatedPoses());
        if (!kernel.init(nodes.length, ground)) throw new Error('人体关节初始化失败');
        accumulator = recovery = substeps = contacts = frameMs = 0;
        read();
    }
    function updateTargets(seconds, targets, settings) {
        for (const [node, start] of indices) {
            data[start + 36] = data[start + 37] = data[start + 39] = 0;
            data[start + 38] = bodyDamping(settings, node.semantic);
        }
        for (const goal of targets) {
            const start = indices.get(goal.node);
            if (start === undefined) continue;
            // 动画的非显式目标保留较低权重，避免与手动牵引相互争抢。
            const gain = settings.strength * (goal.automatic && !goal.explicit && !goal.stance ? 0.25 : 1);
            if (DRIVE[goal.positionState]) {
                if (goal.positionState === 'Comply') {
                    center.fromArray(data, start + 40);
                    goal.target.lerp(rig.targetToWorld(center), 1 - Math.exp(-3 * seconds));
                }
                rig.targetToLocal(goal.target).toArray(data, start + 28);
                data[start + 36] = gain * DRIVE[goal.positionState];
                // drive.w 仅标记手动 On，保持和脚支撑不引入额外延迟。
                data[start + 39] = !goal.automatic && goal.positionState === 'On' ? 1 : 0;
            }
            if (DRIVE[goal.rotationState]) {
                if (goal.rotationState === 'Comply') {
                    const rotation = poses.get(goal.node).quaternion;
                    goal.targetRotation.slerp(rig.targetRotationToWorld(rotation), 1 - Math.exp(-3 * seconds));
                }
                rig.targetRotationToLocal(goal.targetRotation).toArray(data, start + 32);
                data[start + 37] = gain * DRIVE[goal.rotationState];
            }
        }
        // 骨盆释放时沿用支撑脚短暂回正。自由骨盆不产生隐式锚点。
        if (settings.freePelvis) { recovery = 0; return; }
        if (data[36]) recovery = 0.45;
        else if (recovery > 0) {
            recovery = Math.max(0, recovery - seconds);
            data.copyWithin(28, 20, 23);
            data[36] = 1;
        }
        if (recovery <= 0) return;
        // 回正过程中动画会恢复腿部默认目标，不能在脚锚定时又强拉膝盖回静止位。
        for (const item of targets) {
            if (!item.automatic || item.explicit || !/(Leg|Knee)$/u.test(item.node.semantic)) continue;
            const start = indices.get(item.node);
            data[start + 36] = data[start + 37] = 0;
        }
        for (const node of feet) {
            const start = indices.get(node);
            if (targets.some(item => item.node === node && (!item.automatic || item.explicit))) continue;
            node.position.toArray(data, start + 28);
            data[start + 36] = 1.25;
        }
    }
    function step(seconds, animated, targets, requested = {}) {
        if (!kernel) throw new Error('人体物理世界已释放');
        const started = performance.now();
        const settings = normalizeBodySettings(requested);
        const elapsed = Math.min(0.1, Math.max(0, Number.isFinite(seconds) ? seconds : 0));
        accumulator = Math.min(accumulator + elapsed, STEP * 8);
        substeps = Math.floor(accumulator / STEP + 1e-9);
        accumulator = Math.max(0, accumulator - substeps * STEP);
        animate(animated);
        updateTargets(elapsed, targets, settings);
        contacts = kernel.step(substeps, +settings.gravity, +settings.freePelvis);
        if (contacts < 0) throw new Error('人体内核步进异常');
        read();
        rig.write(poses, animated);
        frameMs = performance.now() - started;
        return poses;
    }
    function dispose() {
        if (!kernel) return;
        rig.restore();
        kernel = data = null;
        indices.clear();
        poses.clear();
    }
    reset();
    return { step, reset, dispose,
        snapshot: () => new Map([...poses].map(([node, pose]) => [node,
            { position: pose.position.clone(), quaternion: pose.quaternion.clone() }])),
        getState: () => ({ backend: 'wasm-simd', bodyCount: poses.size, jointCount: Math.max(0, poses.size - 1),
            frameMs, substeps, contacts, disposed: !kernel, allocations: kernel ? 1 : 0 }) };
}
