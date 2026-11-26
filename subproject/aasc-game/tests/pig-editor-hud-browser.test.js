'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('真实物件 HUD、替换撤销、笼子尺寸、网格与独立暂停多视口', { timeout: 300000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 24100 + Math.floor(Math.random() * 300), errors = [];
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const page = await browser.newPage(), origin = `http://127.0.0.1:${port}/`;
        await page.setViewport({ width: 1100, height: 850 });
        page.on('pageerror', error => errors.push(error.message));
        await page.evaluateOnNewDocument(() => {
            localStorage.setItem('pig3d.mapDraft.v1', JSON.stringify({ title: '快捷编辑验收', columns: 8, rows: 8,
                pigs: [{ id: 11, kind: 'normal', x: 1, y: 1, direction: 'east', length: 2 },
                    { id: 12, kind: 'elephant', x: 4, y: 4, direction: 'north', length: 2, width: 2, shape: [[0, 0], [1, 0], [0, 1]] },
                    { id: 13, kind: 'normal', x: 1, y: 4, direction: 'east', length: 2 }],
                ducks: [[6, 1]], cages: [{ unlockAfter: 7, cells: [[1, 4], [2, 4], [1, 5], [2, 5]] }] }));
            for (const campaign of ['variant', 'original']) for (const key of ['difficulty-2', ...['normal', 'elephant', 'duck', 'spring', 'scissors', 'rope', 'lock', 'bomb', 'timer_bomb', 'cage'].map(k => `meet-${k}`)]) localStorage.setItem(`pig3d.intro.${campaign}.${key}`, '1');
        });
        const ready = () => page.waitForFunction(() => document.querySelector('#startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        const get = () => page.evaluate(() => window.__pigWorkshop.getState());
        async function action(name) {
            const selector = `#mapEditor [data-action="${name}"]`;
            await page.$eval(selector, el => el.scrollIntoView({ block: 'nearest' })); await page.click(selector);
        }
        async function entity(type, index) {
            await wait(150); const p = await page.evaluate((type, index) => window.__pigEditor3d.projectEntity(type, index), type, index);
            await page.mouse.click(p.x, p.y); await page.waitForSelector('#editorObjectHud:not([hidden])');
        }
        await page.goto(origin + '?view=2d'); await ready(); await page.click('#startupEditor');
        await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        const initial = (await get()).level;
        await page.evaluate(() => window.hudTestCanvas = document.querySelector('#scene3d canvas'));
        await page.click('[data-mode="tools"]'); await entity('pig', 0);
        assert.deepEqual((await get()).selection, { type: 'pig', index: 0 });
        assert.match(await page.$eval('[data-hud-title]', el => el.textContent), /小猪/);
        for (let i = 0; i < 4; i++) await page.click('[data-hud="rotate"]');
        assert.deepEqual((await get()).level, initial);
        await page.screenshot({ path: '/tmp/mitu-editor-object-hud.png' });
        const oldHud = await page.$eval('#editorObjectHud', el => ({ x: el.offsetLeft, y: el.offsetTop }));
        await page.mouse.move(800, 650); await page.mouse.down(); await page.mouse.move(850, 675, { steps: 5 }); await page.mouse.up();
        await wait(200);
        const nextHud = await page.$eval('#editorObjectHud', el => ({ x: el.offsetLeft, y: el.offsetTop }));
        assert.notDeepEqual(nextHud, oldHud, '相机平移后工具条跟随物件');
        assert.deepEqual((await get()).level, initial, '拖动不产生编辑');
        await page.click('[data-hud="palette"]'); await page.click('[data-replace="duck"]');
        assert.equal((await get()).selection.type, 'duck');
        assert.equal(await page.$eval('[data-hud="rotate"]', el => el.hidden), true);
        await page.click('[data-mode="tools"]'); await action('undo');
        assert.deepEqual((await get()).level, initial);
        await action('camera-reset');
        await page.select('#mapTool', 'select-cage'); await page.click('[data-mode="tools"]'); await entity('cage', 0);
        await page.click('[data-axis="width"][data-delta="1"]');
        await page.click('[data-axis="height"][data-delta="1"]');
        assert.equal((await get()).level.cages[0].cells.length, 9);
        assert.equal((await get()).level.cages[0].unlockAfter, 7);
        for (let i = 0; i < 4; i++) await page.click('[data-axis="width"][data-delta="1"]');
        const beforeInvalid = await get();
        await page.click('[data-axis="width"][data-delta="1"]');
        assert.deepEqual((await get()).level, beforeInvalid.level);
        assert.equal((await get()).historyLength, beforeInvalid.historyLength);
        assert.match(await page.$eval('[data-hud-message]', el => el.textContent), /坐标/);
        await page.click('[data-hud="palette"]'); await page.click('[data-replace="normal"]');
        assert.deepEqual((await get()).level, beforeInvalid.level, '笼子替换若挤占动物则保留原笼');
        assert.match(await page.$eval('[data-hud-message]', el => el.textContent), /重叠/);
        await page.keyboard.press('Escape'); assert.equal(await page.$eval('.object-hud-palette', el => el.hidden), true);
        assert.equal((await get()).mode, 'editor');
        await page.click('[data-mode="tools"]'); await action('view'); await page.select('#mapTool', 'select');
        await page.click('#editorGrid [data-x="6"][data-y="1"]');
        await page.click('[data-hud="palette"]'); await page.click('[data-replace="normal"]');
        assert.equal((await get()).selection.type, 'pig'); assert.equal((await get()).level.ducks.length, 0);
        for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport); await wait(200);
            await page.click('[data-hud="palette"]'); await wait(100);
            const bounds = await page.$eval('#editorObjectHud', el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, overflow: el.scrollWidth - el.clientWidth }; });
            assert.ok(bounds.left >= 0 && bounds.right <= viewport.width + 1 && bounds.top >= 0 && bounds.bottom <= viewport.height + 1 && bounds.overflow <= 1, JSON.stringify(bounds));
            if (viewport.width === 390) await page.screenshot({ path: '/tmp/mitu-editor-object-hud-mobile.png' });
            await page.keyboard.press('Escape');
        }
        await page.setViewport({ width: 390, height: 844 });
        await page.evaluate(() => { const style = document.documentElement.style; style.setProperty('--game-safe-left', '44px'); style.setProperty('--game-safe-right', '44px'); style.setProperty('--game-safe-top', '44px'); style.setProperty('--game-safe-bottom', '34px'); });
        await wait(200);
        const safeBounds = await page.$eval('#editorObjectHud', el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
        assert.ok(safeBounds.left >= 56 && safeBounds.right <= 334 && safeBounds.top >= 56 && safeBounds.bottom <= 798, JSON.stringify(safeBounds));
        await page.evaluate(() => { for (const name of ['top', 'left', 'right', 'bottom']) document.documentElement.style.removeProperty(`--game-safe-${name}`); });
        await page.click('[data-mode="exit"]'); await ready();
        assert.equal(await page.evaluate(() => window.__pigGame.getState().dialog), null);
        await page.click('#startupNew'); await page.waitForFunction(() => window.__pigGame.getState().playing);
        await page.waitForFunction(() => document.querySelector('#pauseButton').getBoundingClientRect().height >= 48);
        const pauseLayout = await page.evaluate(() => {
            const r = document.querySelector('#pauseButton').getBoundingClientRect();
            return { x: r.x, y: r.y, height: r.height, levelBottom: document.querySelector('.topbar').getBoundingClientRect().bottom, classes: document.body.className, viewport: [innerWidth, innerHeight] };
        });
        assert.ok(pauseLayout.x < 30 && pauseLayout.y >= pauseLayout.levelBottom && pauseLayout.height >= 48, '竖屏暂停位于关卡信息下方 ' + JSON.stringify(pauseLayout));
        await page.click('#pauseButton'); await page.waitForFunction(() => window.__pigGame.getState().dialog === 'pause');
        await page.keyboard.press('p');
        await page.goto(origin + '?level=1'); await ready(); await page.click('#startupContinue');
        await page.waitForFunction(() => window.__pigGame.getState().playing && window.__pig3d?.ready, { timeout: 90000 });
        for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }, { width: 1280, height: 800 }]) {
            await page.setViewport(viewport); await wait(300);
            const point = await page.evaluate(() => window.__pig3d.holoButton('pause'));
            const infoBottom = await page.$eval('.hud-top', el => el.getBoundingClientRect().bottom);
            assert.ok(point.x < 100 && (viewport.width < viewport.height ? point.y >= infoBottom + 24 : point.y < 65), JSON.stringify(point));
            // 点击中心外 20px 处，证明新的纵向触区明显大于旧版 24px 高的小按钮。
            await page.mouse.click(point.x + 30, point.y + 20);
            await page.waitForFunction(() => window.__pigGame.getState().dialog === 'pause');
            await page.keyboard.press('Escape');
        }
        await page.screenshot({ path: '/tmp/mitu-independent-pause.png' });
        assert.deepEqual(errors, []);
    } finally { await browser?.close(); server.kill('SIGTERM'); }
});
