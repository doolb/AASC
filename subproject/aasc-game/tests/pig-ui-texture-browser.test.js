'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');

test('水彩纹理像素可读、确定性缓存、模式所有权与无画布降级', { timeout: 120000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 25200 + Math.floor(Math.random() * 300), errors = [];
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const page = await browser.newPage(); page.on('pageerror', error => errors.push(error.message));
        await page.goto('http://127.0.0.1:' + port + '/?level=2&view=2d');
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready');
        const result = await page.evaluate(async () => {
            const theme = await import('./ui-theme.mjs?v=20261126g'), root = document.documentElement;
            const css = key => getComputedStyle(root).getPropertyValue(key).trim();
            const image = async key => { const img = new Image(); img.src = css(key).slice(5, -2); await img.decode(); return img; };
            const c = document.createElement('canvas'); c.width = 512; c.height = 384; const ctx = c.getContext('2d');
            const paper = await image('--paper-texture');
            const paperTile = document.createElement('canvas'); paperTile.width = paperTile.height = 96;
            paperTile.getContext('2d').drawImage(paper, 0, 0, 96, 96);
            const lum = rgb => rgb.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
            const ink = value => value.slice(1).match(/../g).map(v => parseInt(v, 16));
            let minimum = 100, changedPixels = 0, worst = null;
            theme.setGameTheme({ season: 'spring', weather: 'sunny', timeSlot: 'noon' });
            const original = css('--watercolor-texture');
            for (const season of ['spring', 'summer', 'autumn', 'winter']) for (const weather of ['sunny', 'cloudy', 'rain']) {
                theme.setGameTheme({ season, weather, timeSlot: 'noon' });
                const paint = await image('--watercolor-texture');
                for (const timeSlot of ['morning', 'noon', 'evening', 'night']) {
                    theme.setGameTheme({ season, weather, timeSlot });
                    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; ctx.fillStyle = css('--neo-surface'); ctx.fillRect(0, 0, 512, 384); ctx.drawImage(paint, 0, 0, 512, 384);
                    ctx.globalCompositeOperation = 'soft-light'; ctx.fillStyle = ctx.createPattern(paperTile, 'repeat'); ctx.fillRect(0, 0, 512, 384);
                    const pixels = ctx.getImageData(0, 0, 512, 384).data;
                    for (const key of ['--neo-text', '--neo-muted', '--neo-heading', '--neo-danger']) {
                        const a = lum(ink(css(key)));
                        for (let p = 0; p < pixels.length; p += 116) {
                            const b = lum([pixels[p], pixels[p + 1], pixels[p + 2]]);
                            const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
                            if (ratio < minimum) { minimum = ratio; worst = { season, weather, timeSlot, key }; }
                        }
                    }
                    const base = ink(css('--neo-surface'));
                    changedPixels += pixels.reduce((count, n, i) => count + (i % 4 < 3 && Math.abs(n - base[i % 4]) > 3 ? 1 : 0), 0);
                }
            }
            theme.setGameTheme({ season: 'spring', weather: 'sunny', timeSlot: 'noon' });
            const deterministic = original === css('--watercolor-texture'), cache = theme.getThemeState();
            const count = cache.generated;
            for (let i = 0; i < 48; i++) theme.setGameTheme({ season: 'spring', weather: 'sunny', dayPhase: i / 48 });
            const reused = count === theme.getThemeState().generated;
            const a = theme.acquireUiTheme({ season: 'winter', weather: 'rain', timeSlot: 'night' });
            const b = theme.acquireUiTheme({ season: 'summer', weather: 'sunny', timeSlot: 'noon' });
            a.update({ season: 'autumn', timeSlot: 'evening' }); a.release(); a.release();
            const topKept = root.dataset.themeSeason === 'summer';
            theme.setGameTheme({ season: 'autumn', weather: 'cloudy', timeSlot: 'evening' }); b.release();
            const restored = theme.getThemeState();
            const old = HTMLCanvasElement.prototype.getContext;
            let fallback;
            try {
                HTMLCanvasElement.prototype.getContext = () => null;
                const fresh = await import('./ui-theme.mjs?test-failure'); fresh.initializeUiTheme();
                fallback = fresh.getThemeState().failed && css('--watercolor-texture') === 'none' && css('--neo-text').startsWith('#');
            } finally { HTMLCanvasElement.prototype.getContext = old; }
            return { minimum, worst, changedPixels, deterministic, reused, cache, topKept, restored, fallback, canvases: document.querySelectorAll('canvas').length };
        });
        assert.ok(result.minimum >= 4.5, '合成纸纹与颜料后的最低文字对比：' + result.minimum + ' ' + JSON.stringify(result.worst));
        assert.ok(result.changedPixels > 10000, '实际生成可见颜料纹理');
        assert.ok(result.deterministic && result.reused, '缓存驱逐后重建相同，昼夜复用');
        assert.ok(result.cache.cachedTextures <= 8 && !result.cache.failed);
        assert.ok(result.topKept && result.restored.overrides === 0 && result.restored.key === result.restored.baseKey);
        assert.ok(result.fallback); assert.equal(result.canvases, 0); assert.deepEqual(errors, []);
        t.diagnostic(JSON.stringify({ minimumContrast: result.minimum, generated: result.cache.generated, cached: result.cache.cachedTextures, generationMs: result.cache.generationMs }));
    } finally { await browser?.close(); server.kill('SIGTERM'); }
});
