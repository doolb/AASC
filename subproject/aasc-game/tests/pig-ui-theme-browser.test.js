'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('统一新拟态覆盖全部界面，原生焦点、滚动、场景隔离与生命周期', { timeout: 300000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 24800 + Math.floor(Math.random() * 300), errors = [];
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const page = await browser.newPage(); page.on('pageerror', error => errors.push(error.message));
        page.on('response', response => { if (response.status() >= 400) errors.push(response.status() + ' ' + response.url()); });
        await page.setViewport({ width: 1100, height: 850 });
        const surface = async selector => page.$eval(selector, el => getComputedStyle(el).backgroundColor);
        const neutral = 'rgb(237, 240, 235)', primary = 'rgb(65, 107, 87)';
        async function holo(name) { const p = await page.evaluate(key => window.__pig3d.holoButton(key), name); assert.ok(p, name); await page.mouse.click(p.x, p.y); }
        await page.goto('http://127.0.0.1:' + port + '/?level=2');
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        assert.equal(await surface('#startupContinue'), neutral); assert.equal(await surface('#startupNew'), primary);
        await page.screenshot({ path: '/tmp/mitu-neo-startup.png' });
        await page.click('#startupContinue');
        while (await page.$('#levelIntro[open]')) { assert.equal(await surface('#levelIntro'), neutral); await page.click('#introContinue'); }
        await page.waitForFunction(() => window.__pig3d?.ready && window.__pigGame.getState().playing && !window.__pigGame.getState().paused, { timeout: 90000 });
        assert.equal(await surface('.hud-top'), neutral);
        assert.equal(await page.evaluate(() => window.__pig3d.getUiSkinKey()), 'soft-neumorphism');
        assert.ok(await page.$$eval('.game-hud button', nodes => nodes.filter(el => el.getClientRects().length).every(el => el.getBoundingClientRect().height >= 44)), '可见控件至少 44px 高');
        await page.evaluate(() => { window.neoMainCanvas = document.querySelector('#scene3d canvas'); });
        await wait(200); await page.screenshot({ path: '/tmp/mitu-neo-game.png' });
        // 文字和主要动作均有明确对比，不能仅靠低对比阴影区分状态。
        const contrasts = await page.evaluate(() => {
            const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
            return ['.hud-top', '[data-ui="level-picker"]'].map(selector => { const s = getComputedStyle(document.querySelector(selector)), a = luminance(s.color), b = luminance(s.backgroundColor); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); });
        });
        assert.ok(contrasts.every(value => value >= 4.5), JSON.stringify(contrasts));
        await page.focus('[data-ui="pause"]'); await page.keyboard.press('Enter');
        await page.waitForSelector('#gameDialog[open]'); assert.equal(await surface('#gameDialog'), neutral);
        await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.closest('#gameDialog') !== null), true);
        await page.screenshot({ path: '/tmp/mitu-neo-pause.png' }); await page.keyboard.press('Escape');
        await holo('settings-toggle'); await page.keyboard.press('p');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().dialog), null);
        assert.equal(await surface('[data-ui="settingsBg"]'), neutral);
        for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport); await wait(150);
            const geometry = await page.$eval('[data-ui="settingsBg"]', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, overflow: el.scrollWidth - el.clientWidth }; });
            assert.ok(geometry.x >= 0 && geometry.y >= 0 && geometry.right <= viewport.width + 1 && geometry.bottom <= viewport.height + 1 && geometry.overflow <= 1, JSON.stringify(geometry));
            for (const name of ['season-winter', 'weather-rain', 'time-night', 'quality-low', 'music', 'cam-reset']) {
                const p = await page.evaluate(key => window.__pig3d.holoButton(key), name);
                assert.ok(p.x > 0 && p.y > 0 && p.x < viewport.width && p.y < viewport.height, name);
                await page.mouse.click(p.x, p.y);
            }
            assert.equal(await page.evaluate(() => window.__pig3d.getUiSkinKey()), 'soft-neumorphism');
            if (viewport.width === 390) await page.screenshot({ path: '/tmp/mitu-neo-settings-mobile.png' });
        }
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.ui), 'settings-toggle');
        await page.setViewport({ width: 1100, height: 850 });
        await holo('level-picker'); await page.waitForSelector('[data-ui="pickerBg"][open]');
        await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.closest('[data-ui="pickerBg"]') !== null), true);
        await page.keyboard.press('Escape');
        await holo('settings-toggle'); await holo('map-editor');
        await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        assert.equal(await page.$eval('.game-hud', el => el.hidden), true); assert.equal(await surface('.editor-panel'), neutral);
        assert.equal(await page.evaluate(() => window.neoMainCanvas === document.querySelector('#scene3d canvas')), true);
        await page.click('[data-mode="tools"]');
        const entity = await page.evaluate(() => window.__pigEditor3d.projectEntity('pig', 0)); await page.mouse.click(entity.x, entity.y);
        await page.waitForSelector('#editorObjectHud:not([hidden])'); assert.equal(await surface('#editorObjectHud'), neutral);
        await page.screenshot({ path: '/tmp/mitu-neo-editor.png' });
        await page.click('[data-mode="debug"]'); await page.waitForFunction(() => window.__pigDebug?.ready, { timeout: 90000 });
        if (await page.$eval('.debug-panel', el => getComputedStyle(el).display === 'none')) await page.click('[data-mode="tools"]');
        assert.equal(await surface('.debug-panel'), neutral); assert.equal(await surface('.debug-labels b'), neutral);
        await page.screenshot({ path: '/tmp/mitu-neo-debug.png' });
        await page.click('[data-mode="exit"]'); await page.waitForFunction(() => !window.__pigWorkshop.getState().mode);
        assert.equal(await page.$$eval('.game-hud', nodes => nodes.length), 1);
        assert.equal(await page.$eval('.game-hud', el => el.hidden), false);
        assert.equal(await page.$$eval('#scene3d canvas', nodes => nodes.length), 1);
        await page.goto('http://127.0.0.1:' + port + '/?level=2&view=2d');
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        await page.click('#startupContinue');
        assert.equal(await surface('.game-card'), neutral); assert.equal(await surface('#resetButton'), neutral);
        assert.equal(await surface('#pauseButton'), neutral);
        for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport);
            assert.ok(await page.$eval('.app', el => el.scrollWidth <= el.clientWidth + 1));
            if (viewport.width === 568) assert.equal(await page.$eval('.controls', el => getComputedStyle(el).overflowY), 'auto');
        }
        await page.setViewport({ width: 390, height: 844 });
        await page.screenshot({ path: '/tmp/mitu-neo-2d-mobile.png' });
        assert.deepEqual(errors, []);
    } finally { await browser?.close(); server.kill('SIGTERM'); }
});
