'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const web = path.join(__dirname, '../web/pig-level');
const modules = Promise.all([import('../web/pig-level/level-data.mjs'), import('../web/pig-level/share-codec.mjs'), import('../web/pig-level/engine.mjs')]);

test('两套各 108 关可独立重放，介绍来自 JSON 且新机制只声明一次', async () => {
    const [{ levelSubjects, normalizeLevel, SUBJECTS }, , { verifyPlan }] = await modules;
    const files = fs.readdirSync(web).filter(name => /^level-\d+\.json$/.test(name)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
    assert.equal(files.length, 108);
    for (const campaign of ['', 'original']) {
        const seen = new Set();
        for (const file of files) {
            const data = JSON.parse(fs.readFileSync(path.join(web, campaign, file)));
            assert.equal(verifyPlan(data), true, `${campaign}/${file}`);
            assert.equal(normalizeLevel(data).pigs.length, data.pigs.length, `${campaign}/${file} 应可载入编辑器`);
            assert.ok(Array.isArray(data.intro));
            for (const subject of levelSubjects(data)) {
                const card = data.intro.find(card => card.subject === subject);
                assert.equal(Boolean(card), !seen.has(subject), `${campaign}/${file}/${subject}`);
                if (card) {
                    // 图鉴修改后，两套已经生成的 JSON 也必须同步，且沿用原有已读键。
                    const [, name, text] = SUBJECTS[subject];
                    const location = `${campaign}/${file}/${subject}`;
                    assert.equal(card.key, `meet-${subject}`, location);
                    assert.equal(card.title, `认识${name}`, location);
                    assert.equal(card.text, text, location);
                    assert.doesNotMatch(card.title + card.text, /猪|🐷/u, location);
                    assert.ok(card.text.length > 10);
                    assert.equal(card.once, true);
                }
                seen.add(subject);
            }
            if (data.id === 2) assert.equal(data.intro[0].key, 'difficulty-2');
            if (campaign && data.id < 118) assert.equal(data.evidence?.variant, undefined);
        }
        assert.equal(seen.size, 10);
    }
    const original = JSON.parse(fs.readFileSync(path.join(web, 'original/level-1.json')));
    const variant = JSON.parse(fs.readFileSync(path.join(web, 'level-1.json')));
    assert.notDeepEqual(original.pigs, variant.pigs);
});

test('全部动物/机关与不规则小象压缩往返，标题、参数与地图一致', async () => {
    const [{ showcaseLevel, normalizeLevel }, { encodeMap, decodeMap, mapUrl }] = await modules;
    const level = showcaseLevel();
    level.title = '春日牧场 🐷 <script>不可执行</script>';
    const elephant = level.pigs.find(p => p.kind === 'elephant');
    elephant.shape = [[0, 0], [0, 1], [1, 1]];
    const decoded = decodeMap(encodeMap(level));
    assert.deepEqual(decoded, normalizeLevel(level));
    assert.equal(new URL(mapUrl(level, 'https://example.test/pig/?level=2&campaign=original&view=2d')).search, '?view=2d');
    assert.match(mapUrl(level, 'https://example.test/pig/'), /#map=1\./);
    assert.equal(decoded.steps.length, 0);
    assert.equal(decoded.evidence, undefined);
});

test('大地图压缩比例与耗时，100 轮随机合法地图往返', async t => {
    const [{ normalizeLevel }, { encodeMap, decodeMap }] = await modules;
    const start = performance.now();
    const level = normalizeLevel({ title: '大地图', columns: 32, rows: 32, pigs: Array.from({ length: 400 }, (_, i) => ({ id: i + 1, x: i % 32, y: Math.floor(i / 32), length: 1, direction: ['north', 'east', 'south', 'west'][i % 4], kind: 'normal' })) });
    const code = encodeMap(level), decoded = decodeMap(code);
    assert.deepEqual(decoded, level);
    const raw = new TextEncoder().encode(JSON.stringify(level)).length;
    assert.ok(code.length < raw * 0.2, `${code.length}/${raw}`);
    for (let size = 1; size <= 100; size++) {
        const board = { ...level, title: `自定义 ${size}`, pigs: level.pigs.slice(0, size).map((p, i) => ({ ...p, direction: ['north', 'east', 'south', 'west'][(size + i) % 4] })) };
        assert.deepEqual(decodeMap(encodeMap(board)), normalizeLevel(board));
    }
    t.diagnostic(`400 只地图：JSON ${raw} 字节 → 压缩 URL 数据 ${code.length} 字符；101 次往返 ${Math.round(performance.now() - start)}ms`);
});

test('拒绝无效分享、超限压缩、字典与截断数据，防止无界解压', async () => {
    const [, { decodeMap, MAX_SHARE_LENGTH }] = await modules;
    for (const code of ['', '2.abc', '1.%20', '1.a', '1.AA', '1.gA', '1.__8', `1.${'A'.repeat(MAX_SHARE_LENGTH)}`]) assert.throws(() => decodeMap(code));
    // 连续递增 LZW 码会产生越来越长的重复串，达到预算时必须停止解压。
    const bytes = [65];
    for (let code = 256; code < 800; code++) bytes.push((code & 127) | 128, code >>> 7);
    const bomb = `1.${Buffer.from(bytes).toString('base64url')}`;
    assert.throws(() => decodeMap(bomb), /展开后过大/);
});

test('编辑数据拒绝越界、占格冲突、非法类型、重复编号与机关参数，允许铁笼覆盖动物', async () => {
    const [{ normalizeLevel }] = await modules;
    const base = { columns: 4, rows: 4, pigs: [{ id: 1, kind: 'normal', x: 0, y: 0, length: 2, direction: 'east' }] };
    assert.throws(() => normalizeLevel({ ...base, columns: Infinity }));
    assert.throws(() => normalizeLevel({ ...base, pigs: [] }));
    assert.equal(normalizeLevel({ ...base, pigs: [] }, { allowEmpty: true }).pigs.length, 0);
    for (const change of [{ x: 3 }, { x: -1 }, { direction: 'up' }, { kind: 'unknown' }, { length: 0 }, { x: 0.5 }, { kind: 'bomb', bombCount: 0 }, { kind: 'timer_bomb', timerSeconds: 3601 }, { kind: 'lock', unlockAfter: '3' }]) {
        assert.throws(() => normalizeLevel({ ...base, pigs: [{ ...base.pigs[0], ...change }] }));
    }
    assert.throws(() => normalizeLevel({ ...base, pigs: [base.pigs[0], { ...base.pigs[0], id: 2 }] }), /重叠/);
    assert.throws(() => normalizeLevel({ ...base, pigs: [base.pigs[0], { ...base.pigs[0], x: 2 }] }), /编号/);
    assert.throws(() => normalizeLevel({ ...base, ducks: [[0, 0]] }), /重叠/);
    assert.throws(() => normalizeLevel({ ...base, cages: [{ unlockAfter: 1, cells: [[0, 0], [0, 0]] }] }), /铁笼/);
    assert.equal(normalizeLevel({ ...base, cages: [{ unlockAfter: 1, cells: [[0, 0]] }] }).cages.length, 1);
});
