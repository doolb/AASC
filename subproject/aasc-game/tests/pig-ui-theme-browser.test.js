'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const closeBrowser = require('./pig-browser-cleanup.cjs');
const { spawn } = require('node:child_process');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const evidenceRoot = process.env.PIG_TEST_EVIDENCE_DIR || require('node:os').tmpdir();
mkdirSync(evidenceRoot, { recursive: true });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('统一新拟态覆盖全部界面，原生焦点、滚动、场景隔离与生命周期', { timeout: 600000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 24800 + Math.floor(Math.random() * 300), errors = [];
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    // 保活属于当前异步用例，完成浏览器清理后释放，不依赖文件级after的调度顺序。
    const keepAlive = setInterval(() => {}, 1000);
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        // 本机/dev/shm充足；不要把共享内存强制写入有用户配额的/tmp。
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true,
            args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const page = await browser.newPage(); page.on('pageerror', error => errors.push(error.message));
        page.on('response', response => { if (response.status() >= 400) errors.push(response.status() + ' ' + response.url()); });
        await page.setViewport({ width: 1100, height: 850 });
        const surface = async selector => page.$eval(selector, el => getComputedStyle(el).backgroundColor);
        const themed = async (selector = '.hud-top', token = '--neo-surface') => page.$eval(selector, (el, name) => {
            const h = getComputedStyle(el).getPropertyValue(name).trim();
            return 'rgb(' + h.slice(1).match(/../g).map(v => parseInt(v, 16)).join(', ') + ')';
        }, token);
        async function holo(name) { const p = await page.evaluate(key => window.__pig3d.holoButton(key), name); assert.ok(p, name); await page.mouse.click(p.x, p.y); }
        await page.goto('http://127.0.0.1:' + port + '/?level=2');
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        assert.equal(await surface('#startupContinue'), await themed('#startupContinue', '--neo-control-surface')); assert.equal(await surface('#startupNew'), await themed('#startupNew', '--neo-accent'));
        await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-startup.png') });
        await page.click('#startupContinue');
        while (await page.$('#levelIntro[open]')) { assert.equal(await surface('#levelIntro'), await themed('#levelIntro')); await page.click('#introContinue'); }
        await page.waitForFunction(() => window.__pig3d?.ready && window.__pigGame.getState().playing && !window.__pigGame.getState().paused, { timeout: 90000 });
        assert.equal(await surface('.hud-top'), await themed('.hud-top'));
        assert.equal(await page.evaluate(() => window.__pig3d.getUiSkinKey()), 'soft-neumorphism');
        assert.ok(await page.$$eval('.game-hud button', nodes => nodes.filter(el => el.getClientRects().length).every(el => el.getBoundingClientRect().height >= 44)), '可见控件至少 44px 高');
        await page.evaluate(() => { window.neoMainCanvas = document.querySelector('#scene3d canvas'); });
        await wait(200); await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-game.png') });
        // 文字和主要动作均有明确对比，不能仅靠低对比阴影区分状态。
        const contrasts = await page.evaluate(() => {
            const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
            return ['.hud-top', '[data-ui="level-picker"]'].map(selector => { const s = getComputedStyle(document.querySelector(selector)), a = luminance(s.color), b = luminance(s.backgroundColor); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); });
        });
        assert.ok(contrasts.every(value => value >= 4.5), JSON.stringify(contrasts));
        await page.focus('[data-ui="pause"]'); await page.keyboard.press('Enter');
        await page.waitForSelector('#gameDialog[open]'); assert.equal(await surface('#gameDialog'), await themed('#gameDialog'));
        await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.closest('#gameDialog') !== null), true);
        await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-pause.png') });
        const frozen = await page.evaluate(() => [document.documentElement.dataset.themeKey, window.__pig3d.dayPhase]);
        await wait(1100);
        assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.themeKey, window.__pig3d.dayPhase]), frozen, '暂停冻结水彩昼夜主题');
        await page.keyboard.press('Escape');
        await holo('settings-toggle'); await page.keyboard.press('p');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().dialog), null);
        assert.equal(await surface('[data-ui="settingsBg"]'), await themed('[data-ui="settingsBg"]'));
        for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport); await wait(150);
            const layout = await page.evaluate(() => {
                const top = document.querySelector('.hud-top').getBoundingClientRect(), pause = document.querySelector('.hud-pause').getBoundingClientRect();
                return { bottom: top.bottom, pauseTop: pause.top, pauseHeight: pause.height,
                    fonts: [...document.querySelectorAll('.hud-navigation button,.hud-actions button')].map(el => parseFloat(getComputedStyle(el).fontSize)),
                    rings: document.querySelectorAll('.environment-dial .dial-sector').length };
            });
            assert.equal(layout.rings, 11, '时段、天气、季节恢复三圈可操作扇区');
            assert.ok(layout.fonts.every(size => size >= 16), '主操作至少 16px');
            if (viewport.width < viewport.height) assert.ok(layout.pauseTop >= layout.bottom + 8 && layout.pauseHeight >= 48, '竖屏暂停位于关卡信息下方');
            const geometry = await page.$eval('[data-ui="settingsBg"]', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, overflow: el.scrollWidth - el.clientWidth }; });
            assert.ok(geometry.x >= 0 && geometry.y >= 0 && geometry.right <= viewport.width + 1 && geometry.bottom <= viewport.height + 1 && geometry.overflow <= 1, JSON.stringify(geometry));
            for (const name of ['season-winter', 'weather-rain', 'time-night', 'quality-low', 'music', 'cam-reset']) {
                const p = await page.evaluate(key => window.__pig3d.holoButton(key), name);
                assert.ok(p.x > 0 && p.y > 0 && p.x < viewport.width && p.y < viewport.height, name);
                await page.mouse.click(p.x, p.y);
            }
            assert.equal(await page.evaluate(() => window.__pig3d.getUiSkinKey()), 'soft-neumorphism');
            if (viewport.width === 390) await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-settings-mobile.png') });
        }
        // 实际环境接口驱动 48 组组合；全站 DOM 变量跟随，纹理只因季节/天气改变。
        const matrix = await page.evaluate(async () => {
            const theme = await import('./ui-theme.mjs?v=20261127c');
            const rows = [];
            for (const season of ['spring', 'summer', 'autumn', 'winter']) for (const weather of ['sunny', 'cloudy', 'rain']) {
                window.__pig3d.setSeasonWeather(season, weather);
                for (const time of ['morning', 'noon', 'evening', 'night']) {
                    window.__pig3d.setTimeSlot(time);
                    const root = document.documentElement, panel = getComputedStyle(document.querySelector('.hud-top'));
                    rows.push({ season, weather, time, actual: [root.dataset.themeSeason, root.dataset.themeWeather, root.dataset.themeTime],
                        surface: panel.backgroundColor, image: panel.backgroundImage.includes('data:image/png'), key: root.dataset.themeKey });
                }
            }
            const before = theme.getThemeState();
            for (const time of ['morning', 'noon', 'evening', 'night']) window.__pig3d.setTimeSlot(time);
            return { rows, before, after: theme.getThemeState() };
        });
        assert.equal(matrix.rows.length, 48);
        assert.equal(new Set(matrix.rows.map(row => row.surface)).size, 48, '季节、天气和时段都参与合成');
        for (const row of matrix.rows) { assert.deepEqual(row.actual, [row.season, row.weather, row.time]); assert.ok(row.image); }
        assert.ok(matrix.after.cachedTextures <= 8 && !matrix.after.failed);
        assert.equal(matrix.after.generated, matrix.before.generated, '昼夜不重建颜料纹理');
        await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-winter-night.png') });
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.ui), 'settings-toggle');
        await page.setViewport({ width: 1100, height: 850 });
        await holo('level-picker'); await page.waitForSelector('[data-ui="pickerBg"][open]');
        await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.closest('[data-ui="pickerBg"]') !== null), true);
        await page.keyboard.press('Escape');
        await holo('settings-toggle'); await holo('map-editor');
        await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        assert.equal(await page.evaluate(() => [document.documentElement.dataset.themeSeason, document.documentElement.dataset.themeWeather, document.documentElement.dataset.themeTime].join(':')), 'spring:sunny:noon');
        assert.equal(await page.$eval('.game-hud', el => el.hidden), true); assert.equal(await surface('.editor-panel'), await themed('.editor-panel'));
        assert.equal(await page.evaluate(() => window.neoMainCanvas === document.querySelector('#scene3d canvas')), true);
        await page.click('[data-mode="tools"]');
        const entity = await page.evaluate(() => window.__pigEditor3d.projectEntity('pig', 0)); await page.mouse.click(entity.x, entity.y);
        await page.waitForSelector('#editorObjectHud:not([hidden])'); assert.equal(await surface('#editorObjectHud'), await themed('#editorObjectHud'));
        await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-editor.png') });
        await page.click('[data-mode="debug"]'); await page.waitForFunction(() => window.__pigDebug?.ready, { timeout: 90000 });
        if (await page.$eval('.debug-panel', el => getComputedStyle(el).display === 'none')) await page.click('[data-mode="tools"]');
        assert.equal(await surface('.debug-panel'), await themed('.debug-panel')); assert.equal(await surface('.debug-labels b'), await themed('.debug-labels b'));
        await page.click('#debugSeasons [data-season="autumn"]'); await page.click('#debugWeathers [data-weather="rain"]');
        const debugThemes = await page.$$eval('.debug-labels b', nodes => nodes.map(el => ({ season: el.dataset.themeSeason, weather: el.dataset.themeWeather, time: el.dataset.themeTime, color: getComputedStyle(el).backgroundColor })));
        assert.deepEqual(debugThemes.map(t => t.time), ['morning', 'noon', 'evening', 'night']);
        assert.ok(debugThemes.every(t => t.season === 'autumn' && t.weather === 'rain'));
        assert.equal(new Set(debugThemes.map(t => t.color)).size, 4);
        assert.equal(await page.$$eval('.debug-ui-sample', nodes => nodes.length), 4);
        const previewTheme = await page.$$eval('.debug-ui-sample', nodes => nodes.map(el => [el.dataset.themeSeason, el.dataset.themeWeather, el.dataset.themeTime]));
        assert.deepEqual(previewTheme, ['morning', 'noon', 'evening', 'night'].map(time => ['autumn', 'rain', time]));
        const previewContrast = await page.$$eval('.debug-labels b, .debug-ui-sample', nodes => nodes.map(el => {
            const lum = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((a, n, i) => a + n * [.2126, .7152, .0722][i], 0);
            const s = getComputedStyle(el), a = lum(s.color), b = lum(s.backgroundColor);
            return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        }));
        assert.ok(previewContrast.every(c => c >= 4.5), '标签和卡片都应用自身的局部文字色');
        const cameraBefore = await page.evaluate(() => window.__pigDebug.getState().camera);
        await page.click('.debug-ui-sample[data-time="morning"] [data-sample-button]');
        assert.equal(await page.$eval('.debug-ui-sample[data-time="morning"] [data-sample-button]', el => el.getAttribute('aria-pressed')), 'true');
        assert.equal(await page.$eval('.debug-ui-sample[data-time="noon"] [data-sample-button]', el => el.getAttribute('aria-pressed')), 'false');
        await page.click('.debug-ui-sample[data-time="morning"] .sample-toggle');
        assert.equal(await page.$eval('.debug-ui-sample[data-time="morning"] [type="checkbox"]', el => el.checked), false);
        const field = '.debug-ui-sample[data-time="morning"] [type="text"]';
        await page.click(field); await page.$eval(field, el => el.select()); await page.type(field, '我的地图');
        const file = await page.$('.debug-ui-sample[data-time="morning"] [type="file"]');
        await file.uploadFile(require('node:path').resolve('web/pig-level/level-2.json'));
        assert.equal(await page.$eval('.debug-ui-sample[data-time="morning"] [data-sample-filename]', el => el.textContent), 'level-2.json');
        await page.click('#debugWeathers [data-weather="sunny"]');
        assert.equal(await page.$eval(field, el => el.value), '我的地图', '换肤保留演示输入');
        assert.deepEqual(await page.evaluate(() => window.__pigDebug.getState().camera), cameraBefore, '控件操作不移动场景');
        await page.click('#debugUiToggle');
        assert.equal(await page.$eval('#debugUiSamples', el => el.hidden), true);
        await page.click('#debugUiToggle');
        assert.equal(await page.$eval('#debugUiSamples', el => el.hidden), false);
        for (const viewport of [{ width: 1100, height: 850 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport); await wait(150);
            const bounds = await page.$$eval('.debug-ui-sample', nodes => nodes.map(el => {
                const c = el.getBoundingClientRect(), a = el.parentElement.getBoundingClientRect();
                return { inside: c.left >= a.left && c.right <= a.right + 1 && c.top >= a.top && c.bottom <= a.bottom + 1, overflow: el.scrollWidth - el.clientWidth };
            }));
            assert.ok(bounds.every(b => b.inside && b.overflow <= 1), JSON.stringify({ viewport, bounds }));
            if (viewport.width === 390) await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-debug-mobile.png') });
        }
        await page.setViewport({ width: 1100, height: 850 }); await wait(150);
        await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-debug.png') });
        await page.click('[data-mode="tools"]'); await wait(150);
        await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-debug-ui.png') });
        await page.click('[data-mode="exit"]'); await page.waitForFunction(() => !window.__pigWorkshop.getState().mode);
        const restoredTheme = await page.evaluate(async () => (await import('./ui-theme.mjs?v=20261127c')).getThemeState());
        assert.equal(restoredTheme.overrides, 0); assert.equal(restoredTheme.key, restoredTheme.baseKey);
        assert.equal(await page.$$eval('.game-hud', nodes => nodes.length), 1);
        assert.equal(await page.$eval('.game-hud', el => el.hidden), false);
        assert.equal(await page.$$eval('#scene3d canvas', nodes => nodes.length), 1);
        assert.deepEqual(errors, []);
    } finally { try { await closeBrowser(browser); } finally { server.kill('SIGTERM'); clearInterval(keepAlive); } }
});

// 二维布局独立检查，避免一次小屏样式回归必须重跑全部软件 3D 场景。
test('二维后备大字号、竖屏暂停与棋盘最小空间', { timeout:90000 }, async t=>{
    if(!existsSync('/usr/bin/chromium')) {t.skip('需要 Chromium');return;}
    const port=26400+Math.floor(Math.random()*200),errors=[];
    const server=spawn(process.execPath,['scripts/serve-pig-level.js'],{env:{...process.env,PIG_LEVEL_PORT:String(port)},stdio:'pipe'});let browser;
    const keepAlive = setInterval(() => {}, 1000);
    try {
        await new Promise((resolve,reject)=>{server.stdout.once('data',resolve);server.once('error',reject);});
        browser=await require('puppeteer-core').launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
        const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));
        const surface=selector=>page.$eval(selector,el=>getComputedStyle(el).backgroundColor);
        const themed=(selector,token='--neo-surface')=>page.$eval(selector,(el,name)=>{const value=getComputedStyle(el).getPropertyValue(name).trim();return 'rgb('+value.slice(1).match(/../g).map(v=>parseInt(v,16)).join(', ')+')';},token);
        await page.goto('http://127.0.0.1:' + port + '/?level=2&view=2d');
        await page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        await page.click('#startupContinue');
        assert.equal(await surface('.game-card'), await themed('.game-card')); assert.equal(await surface('#resetButton'), await themed('#resetButton', '--neo-control-surface'));
        assert.equal(await surface('#pauseButton'), await themed('#pauseButton', '--neo-control-surface'));
        for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport);
            assert.ok(await page.$eval('.app', el => el.scrollWidth <= el.clientWidth + 1));
            if (viewport.width < viewport.height) {
                assert.ok(await page.evaluate(() => document.querySelector('#pauseButton').getBoundingClientRect().top >= document.querySelector('.topbar').getBoundingClientRect().bottom), '2D 竖屏暂停在关卡信息之后');
                assert.ok(await page.$eval('.board-stage', el => el.getBoundingClientRect().height >= 200), '字号放大后棋盘仍有有效高度');
                if (viewport.height <= 700) {
                    assert.ok(await page.$eval('.app', el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto'), '矮竖屏通过滚动访问全部操作');
                }
            }
            if (viewport.width === 568) assert.equal(await page.$eval('.controls', el => getComputedStyle(el).overflowY), 'auto');
        }
        await page.setViewport({ width: 390, height: 844 });
        await page.screenshot({ path: path.join(evidenceRoot, 'mitu-watercolor-2d-mobile.png') });
        assert.deepEqual(errors,[]);
    } finally {try {await closeBrowser(browser);} finally {server.kill('SIGTERM');clearInterval(keepAlive);}}
});
