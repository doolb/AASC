'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

test('两套全部关卡逐步存档恢复与规则状态一致', async () => {
    const { createState, movePig } = await import('../web/pig-level/engine.mjs');
    const { makeCheckpoint, parseCheckpoint, restoreCheckpoint } = await import('../web/pig-level/progress.mjs');
    let count = 0;
    for (const campaign of ['original', 'variant']) {
        const directory = join(__dirname, '../web/pig-level', campaign === 'original' ? 'original' : '');
        for (const name of readdirSync(directory).filter(name => /^level-\d+\.json$/.test(name))) {
            const level = JSON.parse(readFileSync(join(directory, name)));
            let state = createState(level), cursor = 0;
            function roundTrip() {
                const saved = parseCheckpoint(JSON.stringify(makeCheckpoint({ level, state, cursor, campaign, customLevel: false })), [String(level.id)]);
                assert.deepEqual(restoreCheckpoint(level, saved, campaign, false), { state, cursor }, `${campaign}/${name}/${cursor}`);
            }
            roundTrip();
            for (const step of level.steps) {
                const result = movePig(level, state, step.id);
                assert.ok(result.ok); state = result.state; cursor++; roundTrip();
            }
            count++;
        }
    }
    assert.equal(count, 216);
});

test('拒绝损坏、过期布局、非法机关与占格；不同目标不套用存档', async () => {
    const { createState } = await import('../web/pig-level/engine.mjs');
    const { makeCheckpoint, parseCheckpoint, restoreCheckpoint, MAX_PROGRESS_LENGTH } = await import('../web/pig-level/progress.mjs');
    const level = JSON.parse(readFileSync(join(__dirname, '../web/pig-level/level-2.json')));
    const saved = makeCheckpoint({ level, state: createState(level), cursor: 0, campaign: 'variant', customLevel: false });
    const restore = value => restoreCheckpoint(level, value, 'variant', false);
    for (const raw of ['{', '{}', 'x'.repeat(MAX_PROGRESS_LENGTH + 1)]) assert.throws(() => parseCheckpoint(raw, ['2']));
    assert.equal(restoreCheckpoint(level, saved, 'original', false), null);
    assert.throws(() => restore({ ...saved, identity: 'old' }));
    assert.throws(() => restore({ ...saved, cursor: -1 }));
    assert.throws(() => restore({ ...saved, pigs: saved.pigs.slice(1) }));
    const overlap = structuredClone(saved); overlap.pigs[1][1] = overlap.pigs[0][1]; overlap.pigs[1][2] = overlap.pigs[0][2];
    assert.throws(() => restore(overlap));
    for (const kind of ['bomb', 'timer_bomb']) {
        const map = { id: 0, columns: 4, rows: 4, pigs: [{ id: 1, x: 0, y: 0, direction: 'west', length: 2, kind, bombCount: 3, timerSeconds: 30 }], ducks: [], steps: [] };
        const state = createState(map);
        const field = kind === 'bomb' ? 'bombCount' : 'timerSeconds';
        state.pigs[0][field] = 0; state.failed = true;
        const checkpoint = makeCheckpoint({ level: map, state, cursor: null, campaign: 'variant', customLevel: true });
        assert.deepEqual(restoreCheckpoint(map, checkpoint, 'variant', true).state, state);
        const broken = structuredClone(checkpoint); broken.pigs[0][kind === 'bomb' ? 4 : 5] = 9999;
        assert.throws(() => restoreCheckpoint(map, broken, 'variant', true));
    }
});
