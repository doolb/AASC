const test = require('node:test');
const assert = require('node:assert/strict');

// 验证 WASM SIMD (wasm-pgs) 切动作/清理物理时走 resetMotion，不访问 Ammo 的 physics.manager.allocVector3
test('clearPmxPhysicsMotion 对 wasm-pgs 调用 resetMotion 而不访问 manager', async () => {
    const { clearPmxPhysicsMotion } = await import('../3rd/mmd-ar-test/web-motion-switch.mjs');
    let resetCalled = 0;
    const wasmPhysics = {
        engine: 'wasm-pgs',
        resetMotion() { resetCalled += 1; }
    };
    clearPmxPhysicsMotion(wasmPhysics);
    assert.equal(resetCalled, 1);
});
