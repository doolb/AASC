'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const level = pigs => ({ columns: 10, rows: 10, title: '快捷编辑', pigs, ducks: [], cages: [] });
const pig = (extra = {}) => ({ id: 7, x: 2, y: 2, direction: 'east', kind: 'normal', length: 3, width: 1, ...extra });
const selection = { type: 'pig', index: 0 };

test('普通动物、不规则小象和铁笼四次旋转恢复原占格，快照不变', async () => {
    const { normalizeLevel } = await import('../web/pig-level/level-data.mjs');
    const { planEditorAction } = await import('../web/pig-level/editor-actions.mjs');
    for (const data of [level([pig()]), level([pig({ kind: 'elephant', shape: [[1, 1], [2, 1], [1, 2]] })]),
        { ...level([]), cages: [{ cells: [[2, 2], [3, 2], [2, 3]], unlockAfter: 8 }] }]) {
        const initial = normalizeLevel(data, { allowEmpty: true }), snapshot = structuredClone(initial);
        const selected = initial.pigs.length ? selection : { type: 'cage', index: 0 };
        let current = initial;
        for (let i = 0; i < 4; i++) current = planEditorAction(current, selected, { kind: 'rotate' }).candidate;
        assert.deepEqual(current, initial); assert.deepEqual(initial, snapshot);
    }
});

test('类型替换、跨集合引用与字段清理，草稿和压缩 URL 保持兼容', async () => {
    const { normalizeLevel, KINDS } = await import('../web/pig-level/level-data.mjs');
    const { planEditorAction } = await import('../web/pig-level/editor-actions.mjs');
    const { encodeMap, decodeMap } = await import('../web/pig-level/share-codec.mjs');
    const initial = normalizeLevel(level([pig({ kind: 'elephant', shape: [[0, 0], [1, 0], [1, 1]] })]));
    for (const kind of [...KINDS, 'duck', 'cage']) {
        const result = planEditorAction(initial, selection, { kind: 'replace', targetKind: kind });
        assert.deepEqual(decodeMap(encodeMap({ ...result.candidate, pigs: result.candidate.pigs.length ? result.candidate.pigs : [pig({ x: 7, y: 7, length: 1 })] })),
            normalizeLevel({ ...result.candidate, pigs: (result.candidate.pigs.length ? result.candidate.pigs : [pig({ x: 7, y: 7, length: 1 })]).map((item, i) => ({ ...item, id: i + 1 })) }));
        if (result.nextSelection.type === 'pig') {
            const item = result.candidate.pigs[result.nextSelection.index];
            assert.equal(item.id, 7); assert.equal(item.kind, kind);
            if (kind !== 'elephant') assert.equal(item.shape, undefined);
        }
    }
    assert.equal(planEditorAction(initial, selection, { kind: 'replace', targetKind: 'elephant' }).changed, false);
    const bomb = normalizeLevel(level([pig({ kind: 'bomb', bombCount: 9 })]));
    const timer = planEditorAction(bomb, selection, { kind: 'replace', targetKind: 'timer_bomb' }).candidate.pigs[0];
    assert.equal(timer.timerSeconds, 120); assert.equal(timer.bombCount, undefined);
});

test('铁笼逐格尺寸变化、允许覆盖动物、解锁数保留及非法候选拒绝', async () => {
    const { normalizeLevel } = await import('../web/pig-level/level-data.mjs');
    const { planEditorAction } = await import('../web/pig-level/editor-actions.mjs');
    const selected = { type: 'cage', index: 0 };
    const initial = normalizeLevel({ ...level([pig({ x: 2, y: 1, length: 1 })]), cages: [{ cells: [[1, 1]], unlockAfter: 19 }] });
    const wide = planEditorAction(initial, selected, { kind: 'resize', axis: 'width', delta: 1 }).candidate;
    assert.deepEqual(wide.cages[0], { cells: [[1, 1], [2, 1]], unlockAfter: 19 });
    const tall = planEditorAction(wide, selected, { kind: 'resize', axis: 'height', delta: 1 }).candidate;
    assert.equal(tall.cages[0].cells.length, 4);
    assert.throws(() => planEditorAction(initial, selected, { kind: 'resize', axis: 'width', delta: -1 }));
    const conflict = normalizeLevel({ ...initial, cages: [...initial.cages, { cells: [[2, 1]], unlockAfter: 3 }] });
    assert.throws(() => planEditorAction(conflict, selected, { kind: 'resize', axis: 'width', delta: 1 }), /重叠/);
    const edge = normalizeLevel({ ...level([]), cages: [{ cells: [[9, 9]], unlockAfter: 3 }] }, { allowEmpty: true });
    assert.throws(() => planEditorAction(edge, selected, { kind: 'resize', axis: 'height', delta: 1 }), /坐标/);
    assert.deepEqual(initial.cages[0].cells, [[1, 1]]);
});

test('非法旋转与替换不修改原图，删除引用清除，无朝向操作拒绝', async () => {
    const { normalizeLevel } = await import('../web/pig-level/level-data.mjs');
    const { planEditorAction } = await import('../web/pig-level/editor-actions.mjs');
    const initial = normalizeLevel(level([pig({ x: 9, y: 0, direction: 'north' })]));
    const before = structuredClone(initial);
    assert.throws(() => planEditorAction(initial, selection, { kind: 'rotate' }), /坐标/);
    assert.throws(() => planEditorAction(initial, selection, { kind: 'replace', targetKind: 'wrong' }));
    assert.deepEqual(initial, before);
    assert.equal(planEditorAction(initial, selection, { kind: 'delete' }).nextSelection, null);
    const duck = normalizeLevel({ ...level([]), ducks: [[1, 1]] }, { allowEmpty: true });
    assert.throws(() => planEditorAction(duck, { type: 'duck', index: 0 }, { kind: 'rotate' }), /朝向/);
});
