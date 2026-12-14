import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_TARGETS = [
    { name: 'test-simd', file: path.resolve(__dirname, '../web-dist/js/vendor/wasm-pgs/ammo-pgs-simd.wasm') },
    { name: 'test-scalar', file: path.resolve(__dirname, '../web-dist/js/vendor/wasm-pgs/ammo-pgs-scalar.wasm') },
    { name: 'prod-simd', file: path.resolve(__dirname, '../../../src/apps/web-mediacenter/ui/public/js/vendor/wasm-pgs/ammo-pgs-simd.wasm') },
    { name: 'prod-scalar', file: path.resolve(__dirname, '../../../src/apps/web-mediacenter/ui/public/js/vendor/wasm-pgs/ammo-pgs-scalar.wasm') }
];

async function createWorld(wasmBytes, nb, nj) {
    const mod = await WebAssembly.compile(wasmBytes);
    const inst = new WebAssembly.Instance(mod);
    const e = inst.exports;
    const mem = e.memory.buffer;
    return {
        e,
        pos: new Float32Array(mem, e.ptr_pos(), nb * 4),
        quat: new Float32Array(mem, e.ptr_quat(), nb * 4),
        vel: new Float32Array(mem, e.ptr_vel(), nb * 4),
        ang: new Float32Array(mem, e.ptr_ang(), nb * 4),
        shape: new Float32Array(mem, e.ptr_shape(), nb * 4),
        invI: new Float32Array(mem, e.ptr_invI(), nb * 4),
        meta: new Int32Array(mem, e.ptr_meta(), nb * 4),
        fric: new Float32Array(mem, e.ptr_fric(), nb),
        aPrevPos: new Float32Array(mem, e.ptr_anchorPrevPos(), nb * 4),
        aCurrPos: new Float32Array(mem, e.ptr_anchorCurrPos(), nb * 4),
        aPrevQuat: new Float32Array(mem, e.ptr_anchorPrevQuat(), nb * 4),
        aCurrQuat: new Float32Array(mem, e.ptr_anchorCurrQuat(), nb * 4),
        jIds: new Int32Array(mem, e.ptr_jIds(), nj * 2),
        jLocA: new Float32Array(mem, e.ptr_jLocA(), nj * 4),
        jLocB: new Float32Array(mem, e.ptr_jLocB(), nj * 4),
        jQA: new Float32Array(mem, e.ptr_jQA(), nj * 4),
        jQB: new Float32Array(mem, e.ptr_jQB(), nj * 4),
        jLinLo: new Float32Array(mem, e.ptr_jLinLo(), nj * 4),
        jLinHi: new Float32Array(mem, e.ptr_jLinHi(), nj * 4),
        jAngLo: new Float32Array(mem, e.ptr_jAngLo(), nj * 4),
        jAngHi: new Float32Array(mem, e.ptr_jAngHi(), nj * 4),
        jSprLin: new Float32Array(mem, e.ptr_jSprLin(), nj * 4),
        jSprAng: new Float32Array(mem, e.ptr_jSprAng(), nj * 4)
    };
}

function setQuatY(arr, idx4, angle) {
    const half = angle * 0.5;
    arr[idx4] = 0;
    arr[idx4 + 1] = Math.sin(half);
    arr[idx4 + 2] = 0;
    arr[idx4 + 3] = Math.cos(half);
}

// 用例 1：OBB Box 内部最近面法线推出（+X 侧应沿 +X 推出，而非 +Y）
async function testBoxInteriorNormal(wasmBytes) {
    const w = await createWorld(wasmBytes, 2, 0);
    // Body 0: Kinematic Box (half-extents 1.0, 2.0, 1.0)
    w.pos.set([0, 0, 0, 0], 0);
    w.quat.set([0, 0, 0, 1], 0);
    w.aPrevPos.set([0, 0, 0, 0], 0);
    w.aCurrPos.set([0, 0, 0, 0], 0);
    w.aPrevQuat.set([0, 0, 0, 1], 0);
    w.aCurrQuat.set([0, 0, 0, 1], 0);
    w.shape.set([1.0, 2.0, 1.0, Math.hypot(1, 2, 1)], 0);
    w.meta.set([0, 1, 1, 0xffff], 0);

    // Body 1: Dynamic Sphere (r=0.2) 放置在 Box 内部靠近 +X 侧 (0.85, 0, 0)
    w.pos.set([0.85, 0, 0, 1.0], 4);
    w.quat.set([0, 0, 0, 1], 4);
    w.shape.set([0.2, 0.2, 0.2, 0.2], 4);
    w.invI.set([1, 1, 1, 0], 4);
    w.meta.set([1, 0, 1, 0xffff], 4);

    assert.equal(w.e.init_world(2, 0), 1);
    w.e.step_world(2, 10, 1 / 90, 0, 0, 0, 0.4, 0, 0, 0, 0, 0, 0, 0);
    // 应该被明显推向 +X（> 1.1），而不是被错误推向 +Y
    assert.ok(w.pos[4] > 1.1, `期望沿 +X 推出 > 1.1，实际 x=${w.pos[4]}`);
    assert.ok(Math.abs(w.pos[5]) < 0.05, `期望 Y 几乎不变，实际 y=${w.pos[5]}`);
}

// 用例 2：Speculative Contact 拦截高速单步冲穿
async function testSpeculativeContact(wasmBytes) {
    const w = await createWorld(wasmBytes, 2, 0);
    // Body 0: Kinematic Sphere (r=1.0) at origin
    w.pos.set([0, 0, 0, 0], 0);
    w.quat.set([0, 0, 0, 1], 0);
    w.aPrevPos.set([0, 0, 0, 0], 0);
    w.aCurrPos.set([0, 0, 0, 0], 0);
    w.aPrevQuat.set([0, 0, 0, 1], 0);
    w.aCurrQuat.set([0, 0, 0, 1], 0);
    w.shape.set([1.0, 1.0, 1.0, 1.0], 0);
    w.meta.set([0, 0, 1, 0xffff], 0);

    // Body 1: Dynamic Sphere (r=0.2) 在表面外 0.05 处 (x=1.25)，以高速 vx=-60 冲向球心
    w.pos.set([1.25, 0, 0, 1.0], 4);
    w.quat.set([0, 0, 0, 1], 4);
    w.vel.set([-60, 0, 0, 0], 4);
    w.shape.set([0.2, 0.2, 0.2, 0.2], 4);
    w.invI.set([1, 1, 1, 0], 4);
    w.meta.set([1, 0, 1, 0xffff], 4);

    assert.equal(w.e.init_world(2, 0), 1);
    w.e.step_world(1, 10, 1 / 90, 0, 0, 0, 0.4, 0, 0, 0, 0, 0, 0, 0);
    // 单步本会移动 -0.667 到 x=0.583（深穿 0.62），预测接触+推出应将其挡在表面 >= 1.18
    assert.ok(w.pos[4] >= 1.18, `高速冲撞应被预测接触拦住 (>=1.18)，实际 x=${w.pos[4]}`);
}

// 用例 3：高速旋转角色（45°/帧，2700°/s）裙摆环绕大腿不穿模
async function testFastRotationNoTunneling(wasmBytes) {
    // 1 个中心骨盆锚点(0) + 1 个偏心旋转大腿碰撞体(1, Capsule) + 1 个动态裙摆刚体(2) 挂在骨盆上
    const w = await createWorld(wasmBytes, 3, 1);
    // Body 0: 中心骨盆 Kinematic Sphere（无碰撞掩码，仅作关节父级）
    w.pos.set([0, 2, 0, 0], 0);
    w.quat.set([0, 0, 0, 1], 0);
    w.aPrevPos.set([0, 2, 0, 0], 0);
    w.aCurrPos.set([0, 2, 0, 0], 0);
    w.aPrevQuat.set([0, 0, 0, 1], 0);
    w.aCurrQuat.set([0, 0, 0, 1], 0);
    w.shape.set([0.5, 0.5, 0.5, 0.5], 0);
    w.meta.set([0, 0, 1, 0], 0);

    // Body 1: 偏心大腿 Kinematic Capsule (r=0.8, h=3.0)，绕 Y 轴半径 0.9 旋转
    const legOrbit = 0.9;
    w.pos.set([legOrbit, 0, 0, 0], 4);
    w.quat.set([0, 0, 0, 1], 4);
    w.aPrevPos.set([legOrbit, 0, 0, 0], 4);
    w.aCurrPos.set([legOrbit, 0, 0, 0], 4);
    w.aPrevQuat.set([0, 0, 0, 1], 4);
    w.aCurrQuat.set([0, 0, 0, 1], 4);
    w.shape.set([0.8, 3.0, 0.8, 0.8 + 1.5], 4);
    w.meta.set([0, 2, 2, 0xffff], 4);

    // Body 2: 动态裙摆刚体 (r=0.25)，初始在大腿外侧 (legOrbit + 1.1, 0, 0)
    w.pos.set([legOrbit + 1.1, 0, 0, 1.0], 8);
    w.quat.set([0, 0, 0, 1], 8);
    w.vel.set([0, 0, 0, 0.5], 8);
    w.ang.set([0, 0, 0, 0.5], 8);
    w.shape.set([0.25, 0.25, 0.25, 0.25], 8);
    w.invI.set([2, 2, 2, 0], 8);
    w.meta.set([1, 0, 4, 0xffff], 8);

    // Joint 0: 连接骨盆(0) 与裙摆(2)，允许一定摆动但保持连接
    w.jIds.set([0, 2], 0);
    w.jLocA.set([legOrbit + 1.1, -2, 0, 0], 0);
    w.jLocB.set([0, 0, 0, 0], 0);
    w.jQA.set([0, 0, 0, 1], 0);
    w.jQB.set([0, 0, 0, 1], 0);
    w.jLinLo.set([-0.2, -0.2, -0.2, 0], 0);
    w.jLinHi.set([0.2, 0.2, 0.2, 0], 0);
    w.jAngLo.set([-0.8, -0.8, -0.8, 0], 0);
    w.jAngHi.set([0.8, 0.8, 0.8, 0], 0);

    assert.equal(w.e.init_world(3, 1), 2);

    let angle = 0;
    const dAngle = Math.PI / 4; // 45°/帧，超高速旋转
    let maxPen = 0;
    for (let frame = 0; frame < 24; frame++) {
        const prevAngle = angle;
        angle += dAngle;

        // 更新骨盆与大腿锚点
        w.aPrevPos.set([0, 2, 0, 0], 0);
        w.aCurrPos.set([0, 2, 0, 0], 0);
        setQuatY(w.aPrevQuat, 0, prevAngle);
        setQuatY(w.aCurrQuat, 0, angle);

        w.aPrevPos.set([legOrbit * Math.cos(prevAngle), 0, -legOrbit * Math.sin(prevAngle), 0], 4);
        w.aCurrPos.set([legOrbit * Math.cos(angle), 0, -legOrbit * Math.sin(angle), 0], 4);
        setQuatY(w.aPrevQuat, 4, prevAngle);
        setQuatY(w.aCurrQuat, 4, angle);

        // 模拟 JS 侧自适应旋转子步（45° -> ceil(0.785 / 0.14) = 6 步）
        const totalDt = 1 / 60;
        const substeps = 6;
        const h = totalDt / substeps;
        const stopErp = 1 - Math.pow(1 - 0.475, 60 * h);
        w.e.step_world(substeps, 10, h, 0, -98, 0, stopErp, 0, 0, 0, 0, 0, 0, frame * totalDt);

        assert.ok(Number.isFinite(w.pos[8]) && Number.isFinite(w.pos[9]) && Number.isFinite(w.pos[10]), '位置不得出现 NaN');
        const dx = w.pos[8] - w.pos[4];
        const dz = w.pos[10] - w.pos[6];
        const dist = Math.hypot(dx, dz);
        const minAllowed = 0.8 + 0.25;
        const pen = Math.max(0, minAllowed - dist);
        if (pen > maxPen) maxPen = pen;
    }
    assert.ok(maxPen < 0.08, `45°/帧高速旋转下最大穿透应 < 0.08，实际 maxPen=${maxPen.toFixed(4)}`);
    return maxPen;
}

// 用例 4：721 刚体 / 1232 关节 / 36 Kinematic 性能基准
async function bench721Bodies(wasmBytes) {
    const nb = 721, nj = 1232, nKin = 36;
    const w = await createWorld(wasmBytes, nb, nj);
    for (let i = 0; i < nb; i++) {
        const i4 = i * 4;
        const isKin = i < nKin;
        const ang = (i / nb) * Math.PI * 2;
        const r = isKin ? 0.8 : 2.0 + (i % 5) * 0.2;
        const y = (i % 15) * 0.6;
        w.pos.set([Math.cos(ang) * r, y, Math.sin(ang) * r, isKin ? 0 : 1.0], i4);
        w.quat.set([0, 0, 0, 1], i4);
        w.aPrevPos.set([Math.cos(ang) * r, y, Math.sin(ang) * r, 0], i4);
        w.aCurrPos.set([Math.cos(ang) * r, y, Math.sin(ang) * r, 0], i4);
        w.aPrevQuat.set([0, 0, 0, 1], i4);
        w.aCurrQuat.set([0, 0, 0, 1], i4);
        w.vel.set([0, 0, 0, 0.5], i4);
        w.ang.set([0, 0, 0, 0.5], i4);
        w.shape.set([0.3, 0.3, 0.3, 0.52], i4);
        w.invI.set([2, 2, 2, 0], i4);
        w.meta.set([isKin ? 0 : 1, isKin ? 2 : 1, 1, 0xffff], i4);
        w.fric[i] = 0.5;
    }
    for (let j = 0; j < nj; j++) {
        const a = j % nKin;
        const b = nKin + (j % (nb - nKin));
        w.jIds.set([a, b], j * 2);
        const j4 = j * 4;
        w.jLocA.set([0.5, 0, 0, 0], j4);
        w.jLocB.set([-0.5, 0, 0, 0], j4);
        w.jQA.set([0, 0, 0, 1], j4);
        w.jQB.set([0, 0, 0, 1], j4);
        w.jLinLo.set([0, 0, 0, 0], j4);
        w.jLinHi.set([0, 0, 0, 0], j4);
        w.jAngLo.set([-0.5, -0.5, -0.5, 0], j4);
        w.jAngHi.set([0.5, 0.5, 0.5, 0], j4);
    }
    assert.equal(w.e.init_world(nb, nj), nKin);
    // Warmup
    for (let k = 0; k < 5; k++) w.e.step_world(2, 10, 1 / 90, 0, -98, 0, 0.4, 0, 0, 0, 0, 0, 0, k / 60);
    const iters = 30;
    const t0 = performance.now();
    for (let k = 0; k < iters; k++) w.e.step_world(2, 10, 1 / 90, 0, -98, 0, 0.4, 0, 0, 0, 0, 0, 0, k / 60);
    return (performance.now() - t0) / iters;
}

for (const target of WASM_TARGETS) {
    const bytes = fs.readFileSync(target.file);
    await testBoxInteriorNormal(bytes);
    await testSpeculativeContact(bytes);
    const maxPen = await testFastRotationNoTunneling(bytes);
    const avgMs = await bench721Bodies(bytes);
    console.log(`[PASS] ${target.name} (${bytes.length} B): fastRotMaxPen=${maxPen.toFixed(4)}, 721B_2substeps=${avgMs.toFixed(2)} ms`);
}
