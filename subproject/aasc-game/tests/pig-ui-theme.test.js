'use strict';
const test = require('node:test'), assert = require('node:assert/strict');

test('水彩配色在所有昼夜采样点保持可读，四季天气时段独立生效', async () => {
    const { resolveTheme, contrast, normalizeEnvironment } = await import('../web/pig-level/ui-theme.mjs');
    const surfaces = new Set(), inks = new Set();
    for (const season of ['spring', 'summer', 'autumn', 'winter']) for (const weather of ['sunny', 'cloudy', 'rain']) {
        for (let phase = 0; phase < 48; phase++) {
            const theme = resolveTheme({ season, weather, dayPhase: phase / 48 }), t = theme.tokens;
            inks.add(t['--neo-text']);
            assert.notEqual(t['--neo-text'], t['--neo-muted'], '正文与次级彩墨有层次');
            for (const [fg, bg] of [['--neo-text', '--neo-surface'], ['--neo-muted', '--neo-surface'], ['--neo-heading', '--neo-surface'], ['--neo-danger', '--neo-surface'], ['--neo-on-accent', '--neo-accent'], ['--neo-on-accent', '--neo-accent-hover']]) {
                assert.ok(contrast(t[fg], t[bg]) >= (fg === '--neo-on-accent' ? 3 : 4.5), `${theme.key} ${fg} ${bg}`);
            }
            if (phase % 12 === 0) surfaces.add(t['--neo-surface']);
        }
    }
    assert.equal(surfaces.size, 48, '48 个环境组合有不同表面色');
    assert.ok(inks.size >= 8, '至少四季日夜八种彩墨，不再只有黑白');
    assert.deepEqual(normalizeEnvironment({ season: 'unknown', weather: 'snow', dayPhase: NaN }), { season: 'spring', weather: 'sunny', timeSlot: 'noon', dayPhase: .25 });
    assert.equal(normalizeEnvironment({ dayPhase: -.25 }).timeSlot, 'night');
    assert.equal(resolveTheme({ timeSlot: 'night' }).textureKey, resolveTheme({ timeSlot: 'noon' }).textureKey, '时段复用同一颜料纹理');
});

test('连续相位不再分48档，日夜纸面权重和背景色跨旧阈值及午夜连续', async () => {
    const { resolveTheme, normalizeEnvironment, contrast } = await import('../web/pig-level/ui-theme.mjs');
    const color = value => value.slice(1).match(/../g).map(v => parseInt(v, 16));
    for (const season of ['spring', 'summer', 'autumn', 'winter']) for (const weather of ['sunny', 'cloudy', 'rain']) {
        let previous = resolveTheme({ season, weather, dayPhase: 0 });
        for (let step = 1; step <= 2048; step++) {
            const next = resolveTheme({ season, weather, dayPhase: step / 2048 });
            assert.ok(Math.abs(next.nightMix - previous.nightMix) < .007);
            for (const key of ['--neo-surface', '--neo-control-surface', '--neo-dial-a']) {
                const a = color(previous.tokens[key]), b = color(next.tokens[key]);
                assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= 2), `${next.key} ${key}`);
            }
            for (const key of ['--neo-text', '--neo-muted', '--neo-heading', '--neo-danger']) {
                assert.ok(contrast(next.tokens[key], next.tokens['--neo-surface']) >= 4.5, `${next.key} ${key}`);
            }
            previous = next;
        }
        const a = resolveTheme({ season, weather, dayPhase: .6329 }), b = resolveTheme({ season, weather, dayPhase: .6331 });
        assert.equal(a.textureKey, b.textureKey); assert.ok(Math.abs(a.nightMix - b.nightMix) < .002);
    }
    assert.ok(Math.abs(normalizeEnvironment({ dayPhase: .50321 }).dayPhase - .50321) < 1e-12);
    assert.notEqual(resolveTheme({ dayPhase: .50321 }).nightMix, resolveTheme({ dayPhase: .50421 }).nightMix);
});
