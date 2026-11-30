'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

async function fixture(count = 8) {
    const { createObjectTransition } = await import('../web/pig-level/3d/level-transition.mjs');
    const { Vector3 } = await import('../web/pig-level/vendor/three.module.min.js');
    const objects = Array.from({ length: count }, () => ({ scale: new Vector3(1, 2, 3) }));
    return { objects, createObjectTransition };
}

test('出入场时间线保留原比例、错峰回弹且最终严格还原', async () => {
    const { objects, createObjectTransition } = await fixture();
    const out = createObjectTransition(objects, { phase: 'out' });
    out.tick(60); assert.ok(objects[0].scale.x > 0 && objects[0].scale.x < 1);
    out.tick(60); await out.finished; assert.equal(objects[0].scale.x, 0);
    out.dispose();
    const enter = createObjectTransition(objects, { phase: 'in' });
    assert.ok(objects.every(object => object.scale.x < .001));
    enter.tick(100); assert.ok(objects[0].scale.x > objects[6].scale.x);
    enter.tick(220); await enter.finished;
    for (const object of objects) assert.deepEqual(object.scale.toArray(), [1, 2, 3]);
    enter.dispose();
});

test('出场与入场取消都拒绝旧回调并恢复比例，支持预先取消', async () => {
    const { objects, createObjectTransition } = await fixture();
    for (const phase of ['out', 'in']) {
        const abort = new AbortController();
        const animation = createObjectTransition(objects, { phase, signal: abort.signal });
        const rejected = assert.rejects(animation.finished, { name: 'AbortError' });
        animation.tick(60); abort.abort(); await rejected;
        animation.tick(900); animation.dispose();
        for (const object of objects) assert.deepEqual(object.scale.toArray(), [1, 2, 3]);
    }
    const abort = new AbortController(); abort.abort();
    await assert.rejects(createObjectTransition(objects, { phase: 'in', signal: abort.signal }).finished, { name: 'AbortError' });
});

test('减少动态效果不缩放物件，空场景和大帧间隔仍正常完成', async () => {
    const { objects, createObjectTransition } = await fixture();
    const reduced = createObjectTransition(objects, { phase: 'in', reduced: true });
    await reduced.finished; assert.deepEqual(objects[0].scale.toArray(), [1, 2, 3]);
    const empty = createObjectTransition([], { phase: 'out' });
    empty.tick(5000); await empty.finished;
});

test('四季粒子形状、雨天冷色和画质预算正确，销毁移除全部对象', async () => {
    const { createParticles } = await import('../web/pig-level/3d/particles.mjs');
    const { Group, Color } = await import('../web/pig-level/vendor/three.module.min.js');
    for (const [tier, budget] of [['low', 10], ['medium', 20], ['high', 30]]) {
        for (const [season, kind] of [['spring', 1], ['summer', 2], ['autumn', 2], ['winter', 3]]) {
            const scene = new Group();
            const particles = createParticles(scene, { particleAtlas: () => null }, tier);
            const count = particles.burstTransition(Array.from({ length: 80 }, () => ({ x: 1, z: 2 })), season, 'rain');
            assert.equal(count, budget);
            const geometry = scene.children.find(object => object.isPoints).geometry;
            assert.ok([...geometry.attributes.aKind.array.slice(0, count)].every(value => value === kind));
            const color = new Color('#c9e5f2');
            const actual = [...geometry.attributes.aColor.array.slice(0, 3)];
            assert.ok(actual.every((value, index) => Math.abs(value - color.toArray()[index]) < .00001));
            particles.dispose(); assert.equal(scene.children.length, 0);
        }
    }
});
