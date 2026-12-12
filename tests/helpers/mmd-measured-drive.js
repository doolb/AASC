'use strict';
const fs = require('node:fs');
const path = require('node:path');
const wasm = new WebAssembly.Module(fs.readFileSync(path.resolve(__dirname,
    '../../src/apps/web-mediacenter/ui/public/js/vendor/human-ik/human-ik-simd.wasm')));

// 通过连续两帧的实际质心与朝向测量速度，测试无需访问内核私有内存。
async function measuredDrive(rig) {
    const { createWasmHumanDrive } = await import('../../src/apps/web-mediacenter/ui/public/js/mmd-human-wasm.mjs');
    const drive = createWasmHumanDrive(wasm, rig);
    return { ...drive, step(dt, ...args) {
        const before = drive.snapshot();
        const poses = drive.step(dt, ...args);
        for (const [node, pose] of poses) {
            const last = before.get(node);
            pose.speed = pose.position.distanceTo(last.position) / dt;
            pose.angularSpeed = pose.quaternion.clone().normalize().angleTo(last.quaternion.normalize()) / dt;
        }
        return poses;
    } };
}

module.exports = { measuredDrive, wasm };
