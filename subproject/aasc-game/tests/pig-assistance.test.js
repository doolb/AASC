'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const map = pigs => ({ id: 0, columns: 6, rows: 4, pigs, ducks: [], cages: [], steps: [] });
const pig = (id, x, y, direction = 'east', kind = 'normal', extra = {}) => ({ id, x, y, direction, kind, length: 2, ...extra });

test('分析真实离场、场内挪位和死局，模拟不修改棋盘', async () => {
    const { analyzeBoard } = await import('../web/pig-level/assistance.mjs');
    const { createState } = await import('../web/pig-level/engine.mjs');
    for (const [level, exits, progress, stuck] of [
        [map([pig(1, 0, 0)]), [1], [1], false],
        [map([pig(1, 0, 0), pig(2, 4, 0, 'west')]), [], [1, 2], false],
        [map([pig(1, 1, 0), pig(2, 3, 0, 'west')]), [], [], true],
        [map([pig(1, 0, 0, 'east', 'spring'), pig(2, 4, 0, 'west', 'spring')]), [], [], true],
        [map([pig(1, 1, 0, 'east', 'bomb', { bombCount: 3 }), pig(2, 3, 0, 'west', 'bomb', { bombCount: 3 })]), [], [], true],
        [map([pig(1, 0, 0, 'east', 'bomb', { bombCount: 1 }), pig(2, 4, 0, 'west', 'bomb', { bombCount: 1 })]), [], [], true],
        [map([pig(1, 0, 0, 'east', 'lock', { unlockAfter: 1 })]), [], [], true]
    ]) {
        const state = createState(level), before = structuredClone(state);
        assert.deepEqual(await analyzeBoard(level, state), { directExits: exits, safeProgress: progress, stuck });
        assert.deepEqual(state, before);
    }
    const level = map([pig(1, 0, 0)]), finished = createState(level); finished.pigs[0].gone = true;
    assert.equal((await analyzeBoard(level, finished)).stuck, false);
    finished.failed = true; assert.equal((await analyzeBoard(level, finished)).stuck, false);
});

test('15 秒边界、误点/暂停重计时、正常步骤不提示、卡死去重与过期分析', async () => {
    const { createAssistance, boardKey } = await import('../web/pig-level/assistance.mjs');
    const { createState } = await import('../web/pig-level/engine.mjs');
    let changes = 0, stuck = 0;
    const helper = createAssistance({ onChange: () => changes++, onStuck: () => stuck++ });
    const level = map([pig(1, 0, 0)]), state = createState(level);
    const active = { interactive: true, freePlay: true };
    const initialAnalysis = helper.update(level, state);
    helper.tick(14999, active); assert.equal(helper.getState().hintId, null);
    await initialAnalysis;
    helper.tick(1, active); assert.equal(helper.getState().hintId, 1);
    helper.tick(15000, active); assert.equal(changes, 1);
    helper.touch(); helper.tick(14999, active); assert.equal(helper.getState().hintId, null);
    helper.tick(80000, { interactive: false, freePlay: true });
    helper.tick(1, active); assert.equal(helper.getState().idle, 1);
    helper.tick(40000, { interactive: true, freePlay: false }); assert.equal(helper.getState().hintId, null);
    const movable = map([pig(1, 0, 0), pig(2, 4, 0, 'west')]);
    await helper.update(movable, createState(movable)); helper.tick(15000, active);
    assert.equal(helper.getState().hintId, null); assert.match(helper.getState().message, /先调整位置/);
    assert.equal(stuck, 0);
    const dead = map([pig(1, 1, 0), pig(2, 3, 0, 'west')]);
    await helper.update(dead, createState(dead)); helper.tick(0, active); helper.tick(20000, active); assert.equal(stuck, 1);
    helper.touch(); helper.tick(20000, active); assert.equal(stuck, 1);
    const timer = createState(map([pig(1, 0, 0, 'east', 'timer_bomb', { timerSeconds: 30 })]));
    const key = boardKey(timer); timer.pigs[0].timerSeconds--; assert.equal(boardKey(timer), key);
    const large = JSON.parse(readFileSync(join(__dirname, '../web/pig-level/level-48.json')));
    const obsolete = helper.update(large, createState(large));
    const current = helper.update(level, state); await Promise.all([obsolete, current]);
    assert.deepEqual(helper.getState().analysis.directExits, [1]);
    helper.dispose();
});

test('400 只动物分析有界并让出事件循环', async t => {
    const { analyzeBoard } = await import('../web/pig-level/assistance.mjs');
    const { createState } = await import('../web/pig-level/engine.mjs');
    const level = { ...map([]), columns: 32, rows: 32 };
    for (let id = 1; id <= 400; id++) level.pigs.push({ ...pig(id, (id - 1) % 20, Math.floor((id - 1) / 20)), length: 1 });
    let yielded = false; setTimeout(() => { yielded = true; }, 0);
    const start = performance.now(), result = await analyzeBoard(level, createState(level));
    const elapsed = performance.now() - start;
    assert.equal(result.stuck, false); assert.equal(yielded, true); assert.ok(elapsed < 15000);
    t.diagnostic(`400 只动物分析 ${elapsed.toFixed(1)}ms，可取消并分批让出主线程`);
});
