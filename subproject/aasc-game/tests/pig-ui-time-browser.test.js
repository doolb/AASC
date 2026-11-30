'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const closeBrowser = require('./pig-browser-cleanup.cjs');
// 保持用例进程直到异步浏览器启动/退出完成，兼容新版Node的测试隔离调度。
const keepAlive = setInterval(() => {}, 1000); test.after(() => clearInterval(keepAlive));
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises'), path = require('node:path');
const { PNG } = require('pngjs');

test('真实日夜混合像素连续、黄昏正文可读、缓存复用及无混合降级', { timeout: 180000 }, async t => {
    const out = '/home/as/.cache/pig-ui-time-20261127'; await fs.mkdir(out, { recursive: true });
    const port = 27200 + Math.floor(Math.random() * 200);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    t.after(() => server.kill());
    await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
    const browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true,
        env: { ...process.env, TMPDIR: '/home/as/.cache' }, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    t.after(() => closeBrowser(browser));
    const page = await browser.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewport({ width: 900, height: 700 }); await page.goto(`http://127.0.0.1:${port}/?view=2d`);
    await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready');
    const result = await page.evaluate(async () => {
        const module = await import('./ui-theme.mjs?v=20261127c');
        const { createWatercolorLibrary } = await import('./ui-watercolor.mjs?v=20261126i');
        const library = createWatercolorLibrary({ serialize: value => value });
        const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 72; const ctx = canvas.getContext('2d');
        const rgb = hex => hex.slice(1, 7).match(/../g).map(n => parseInt(n, 16));
        const lum = value => value.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((a, n, i) => a + n * [.2126, .7152, .0722][i], 0);
        let minimum = Infinity, worst = null;
        for (const season of ['spring', 'summer', 'autumn', 'winter']) for (const weather of ['sunny', 'cloudy', 'rain']) {
            const paper = library.get(season, weather), generated = library.stats().generated;
            // 密集覆盖整个日夜环，额外覆盖旧night>.55阈值附近。
            for (const phase of [...Array.from({ length: 97 }, (_, i) => i / 96), .6329, .633, .6331, .867]) {
                const theme = module.resolveTheme({ season, weather, dayPhase: phase }), tokens = theme.tokens;
                ctx.globalAlpha = 1; ctx.drawImage(paper.day, 0, 0, 96, 72);
                ctx.globalAlpha = theme.nightMix; ctx.drawImage(paper.night, 0, 0, 96, 72); ctx.globalAlpha = 1;
                ctx.fillStyle = tokens['--neo-paper-veil']; ctx.fillRect(0, 0, 96, 72);
                ctx.fillStyle = tokens['--neo-weather-wash']; ctx.fillRect(0, 0, 96, 72);
                const pixels = ctx.getImageData(0, 0, 96, 72).data;
                for (const key of ['--neo-text', '--neo-muted', '--neo-heading', '--neo-danger']) {
                    const a = lum(rgb(tokens[key]));
                    for (let i = 0; i < pixels.length; i += 116) {
                        const b = lum([pixels[i], pixels[i + 1], pixels[i + 2]]), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
                        if (ratio < minimum) { minimum = ratio; worst = { season, weather, phase, key }; }
                    }
                }
            }
            if (generated !== library.stats().generated) throw new Error('昼夜生成了新纹理');
        }
        const sample = document.createElement('section'); sample.id = 'timeSample'; sample.className = 'neo-surface';
        sample.style.cssText = 'position:fixed;left:0;top:0;width:192px;height:144px;border:0;border-radius:0;padding:0;box-shadow:none;z-index:99999';
        document.body.append(sample); document.body.style.overflow = 'hidden';
        window.sampleTheme = phase => module.paintLocalTheme(sample, { season: 'spring', weather: 'sunny', dayPhase: phase });
        window.samplePixel = async () => {
            const style = getComputedStyle(sample), image = async key => {
                const img = new Image(); img.src = style.getPropertyValue(key).trim().slice(5, -2); await img.decode(); return img;
            };
            const day = await image('--watercolor-texture'), night = await image('--watercolor-night-texture');
            const c = document.createElement('canvas'); c.width = 192; c.height = 144; const x = c.getContext('2d');
            x.drawImage(day, 0, 0, 192, 144); x.globalAlpha = Number(style.getPropertyValue('--neo-night-mix')); x.drawImage(night, 0, 0, 192, 144); x.globalAlpha = 1;
            x.fillStyle = style.getPropertyValue('--neo-paper-veil'); x.fillRect(0, 0, 192, 144);
            x.fillStyle = style.getPropertyValue('--neo-weather-wash'); x.fillRect(0, 0, 192, 144);
            return { pixel: [...x.getImageData(96, 72, 1, 1).data], blend: sample.dataset.paperBlend,
                day: style.getPropertyValue('--watercolor-texture'), night: style.getPropertyValue('--watercolor-night-texture') };
        };
        return { minimum, worst, materials: library.stats() };
    });
    await fs.writeFile(path.join(out, 'time-pixels.json'), JSON.stringify(result, null, 2));
    assert.ok(result.minimum >= 4.5, JSON.stringify(result));
    const pixels = []; let identity;
    for (const phase of [.5, .56, .6, .63, .66, .7, .75, .9, .9999, 0]) {
        await page.evaluate(phase => sampleTheme(phase), phase);
        const expected = await page.evaluate(() => samplePixel());
        if (!identity) identity = [expected.day, expected.night];
        assert.deepEqual([expected.day, expected.night], identity, '日夜过程只混合固定材质');
        assert.notEqual(expected.blend, 'solid');
        const png = PNG.sync.read(Buffer.from(await page.screenshot({ clip: { x: 0, y: 0, width: 192, height: 144 } })));
        const actual = [...png.data.subarray((72 * 192 + 96) * 4, (72 * 192 + 96) * 4 + 4)];
        assert.ok(actual.slice(0, 3).every((v, i) => Math.abs(v - expected.pixel[i]) <= 3), JSON.stringify({ phase, actual, expected: expected.pixel }));
        pixels.push({ phase, actual, expected: expected.pixel });
        if ([.5, .63, .75].includes(phase)) await fs.writeFile(path.join(out, `paper-${phase}.png`), PNG.sync.write(png));
    }
    const fallback = await page.evaluate(async () => {
        const supports = CSS.supports;
        try {
            CSS.supports = () => false;
            const module = await import('./ui-theme.mjs?no-image-blend');
            module.paintLocalTheme(document.querySelector('#timeSample'), { season: 'winter', weather: 'rain', dayPhase: .75 });
            return { mode: document.querySelector('#timeSample').dataset.paperBlend,
                contrast: module.contrast(getComputedStyle(timeSample).getPropertyValue('--neo-text').trim(), getComputedStyle(timeSample).getPropertyValue('--neo-surface').trim()) };
        } finally { CSS.supports = supports; }
    });
    assert.equal(fallback.mode, 'solid'); assert.ok(fallback.contrast >= 4.5); assert.deepEqual(errors, []);
    await fs.writeFile(path.join(out, 'time-css.json'), JSON.stringify({ pixels, fallback, errors }, null, 2));
});
