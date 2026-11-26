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
