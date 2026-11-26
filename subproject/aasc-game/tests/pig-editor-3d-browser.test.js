'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');

test('三维地图编辑：实际模型点选、预览、手势、草稿分享和场景生命周期', { timeout: 420000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    let puppeteer;
    try { puppeteer = require('puppeteer-core'); } catch (_) { t.skip('需要 puppeteer-core'); return; }
    const port = 22500 + Math.floor(Math.random() * 500);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser, page;
    const errors = [];
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const origin = `http://127.0.0.1:${port}/?level=1&view=2d`;
        page = await browser.newPage(); await require('./pig-intro-fixture.cjs')(page);
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (/GL_INVALID|texSubImage|texStorage/i.test(message.text())) errors.push(message.text()); });
        await page.setViewport({ width: 1100, height: 900 });
        await page.goto(origin, { waitUntil: 'networkidle0' }); await page.waitForFunction(() => Boolean(window.__pigGame));
        async function action(name) { await page.$eval(`#mapEditor [data-action="${name}"]`, el => el.scrollIntoView({ block: 'nearest' })); await page.click(`#mapEditor [data-action="${name}"]`); }
        async function open() { await page.click('#workshopButton'); await page.click('[data-menu="editor"]'); await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 }); }
        async function field(id, value) { await page.$eval(`#${id}`, (el, next) => { el.value = next; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(value)); }
        async function state() { return page.evaluate(() => window.__pigEditor3d.getState()); }
        async function aim(x, y, click = true) {
            await page.$eval('#editorScene', el => el.scrollIntoView({ block: 'center' }));
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const p = await page.evaluate(([a, b]) => window.__pigEditor3d.projectCell(a, b), [x, y]);
            await page.mouse.move(p.x, p.y); if (click) await page.mouse.click(p.x, p.y);
        }
        async function entity(type, index) {
            await page.$eval('#editorScene', el => el.scrollIntoView({ block: 'center' }));
            const p = await page.evaluate(([kind, at]) => window.__pigEditor3d.projectEntity(kind, at), [type, index]);
            await page.mouse.click(p.x, p.y);
        }
        async function fits() {
            const dimensions = await page.$eval('#mapEditor', el => ({ width: el.getBoundingClientRect().width, viewport: innerWidth, overflow: el.scrollWidth - el.clientWidth }));
            assert.ok(dimensions.width <= dimensions.viewport && dimensions.overflow <= 1, JSON.stringify(dimensions));
        }
        await open();
        assert.equal(await page.$eval('#mapEditor', el => el.tagName), 'SECTION');
        assert.equal(await page.evaluate(() => document.querySelectorAll('#scene3d canvas').length), 1);
        assert.equal(await page.evaluate(() => document.querySelectorAll('#mapEditor canvas').length), 0);
        await page.evaluate(() => { window.__editorCanvas = document.querySelector('#scene3d canvas'); });
        assert.equal(await page.$eval('#editorGridScroll', el => el.hidden), true, '默认使用真实 3D 场景');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), true);
        assert.equal((await state()).counts.pigs, await page.evaluate(() => window.__pigGame.getState().level.pigs.length));
        await action('clear'); await field('mapColumns', 8); await field('mapRows', 6); await action('resize');
        await page.select('#mapTool', 'normal'); await page.select('#mapDirection', 'west');
        await aim(0, 0, false); assert.equal((await state()).preview.valid, true); await aim(0, 0);
        assert.equal((await state()).counts.pigs, 1);
        await aim(1, 0, false); assert.equal((await state()).preview.valid, false); await aim(1, 0);
        assert.equal((await state()).counts.pigs, 1, '重叠操作不改变草稿');
        await aim(7, 1, false); assert.equal((await state()).preview.valid, false); await aim(7, 1);
        assert.equal((await state()).counts.pigs, 1, '越界操作不改变草稿');
        await field('mapLength', 100000); await aim(3, 3, false); assert.equal((await state()).preview.valid, false, '先检查尺寸上限再构建预览'); await field('mapLength', 2);
        await page.select('#mapTool', 'spring'); await page.select('#mapDirection', 'north'); await aim(3, 1);
        assert.equal((await state()).counts.pigs, 2);
        await page.select('#mapTool', 'select'); await entity('pig', 1);
        assert.deepEqual((await state()).selection, { type: 'pig', index: 1 });
        const cachedBeforeMove = (await state()).cachedModels;
        await aim(5, 3); assert.equal((await state()).level.pigs[1].x, 5); assert.equal((await state()).level.pigs[1].y, 3);
        assert.equal((await state()).cachedModels, cachedBeforeMove, '移动复用已有模型及材质');
        await page.select('#mapDirection', 'east'); await field('mapLength', 3); await action('update');
        assert.equal((await state()).level.pigs[1].length, 3); assert.equal((await state()).level.pigs[1].direction, 'east');
        await action('undo'); assert.equal((await state()).level.pigs[1].direction, 'north');
        await action('undo'); assert.equal((await state()).level.pigs[1].x, 3);
        await page.select('#mapTool', 'cage'); await field('mapLength', 2); await aim(0, 0);
        assert.equal((await state()).counts.cages, 1);
        await page.select('#mapTool', 'select'); await entity('pig', 0);
        assert.equal((await state()).selection.type, 'pig', '普通选择优先选笼内动物');
        await page.select('#mapTool', 'select-cage'); await entity('cage', 0);
        assert.equal((await state()).selection.type, 'cage', '铁笼工具可选覆盖动物的笼子');
        await field('mapCount', 4); await action('update'); assert.equal((await state()).level.cages[0].unlockAfter, 4);
        await page.select('#mapTool', 'duck'); await aim(4, 4);
        await page.select('#mapTool', 'select'); await entity('duck', 0); assert.equal((await state()).selection.type, 'duck');
        await aim(6, 4); assert.deepEqual((await state()).level.ducks[0], [6, 4]);
        await page.select('#mapTool', 'erase'); await entity('duck', 0); assert.equal((await state()).counts.ducks, 0);
        await action('undo'); assert.equal((await state()).counts.ducks, 1);
        await field('mapTitle', '三维创作牧场'); await action('save');
        const panelCamera = (await state()).camera;
        await page.mouse.move(80, 450); await page.mouse.wheel({ deltaY: -200 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        assert.deepEqual((await state()).camera, panelCamera, '浮动工具的滚轮不传给地图相机');
        await page.screenshot({ path: '/tmp/pig-editor-3d-desktop.png' });

        // 相机拖动与多指操作不能变成一次地图点击。
        await action('camera-reset');
        const sceneRect = await page.$eval('#editorScene', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
        const cx = sceneRect.x + sceneRect.w / 2, cy = sceneRect.y + sceneRect.h / 2;
        await page.mouse.move(cx, cy); await page.mouse.down({ button: 'right' }); await page.mouse.move(cx + 45, cy + 10, { steps: 3 }); await page.mouse.up({ button: 'right' });
        assert.notEqual((await state()).camera.yaw, 0);
        const beforePan = (await state()).camera.panX;
        await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 35, cy, { steps: 3 }); await page.mouse.up();
        assert.notEqual((await state()).camera.panX, beforePan); assert.equal((await state()).counts.pigs, 2);
        await page.mouse.wheel({ deltaY: -100 });
        await page.waitForFunction(() => window.__pigEditor3d.getState().camera.zoom < 1);
        assert.ok((await state()).camera.zoom < 1);
        await action('camera-reset'); await action('camera');
        await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 30, cy, { steps: 3 }); await page.mouse.up();
        assert.notEqual((await state()).camera.yaw, 0); await action('camera'); await action('camera-reset');

        await action('view'); await page.waitForFunction(() => !window.__pigEditor3d);
        assert.match(await page.$eval('#editorGrid [data-x="6"][data-y="4"]', el => el.textContent), /🐥/);
        await action('view'); await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        assert.equal(await page.evaluate(() => document.querySelector('#scene3d canvas') === window.__editorCanvas), true);
        assert.equal((await state()).level.title, '三维创作牧场'); assert.equal((await state()).counts.ducks, 1);
        await action('clear'); await action('restore'); assert.equal((await state()).counts.cages, 1);
        await action('share');
        const url = await page.$eval('#shareUrl', el => el.value);
        const decoded = await page.evaluate(async value => { const { decodeMap } = await import('./share-codec.mjs?v=20261126a'); return decodeMap(new URL(value).hash.slice(5)); }, url);
        assert.equal(decoded.title, '三维创作牧场'); assert.equal(decoded.pigs.length, 2); assert.equal(decoded.ducks.length, 1); assert.equal(decoded.cages.length, 1); assert.ok(url.length < 450);

        await page.setViewport({ width: 390, height: 844 }); await fits();
        await action('camera-reset');
        await page.click('#workshopModeBar [data-mode="tools"]');
        assert.equal(await page.$eval('.editor-panel', el => getComputedStyle(el).display), 'none');
        await page.$eval('#editorScene', el => el.scrollIntoView({ block: 'center' }));
        const mobileRect = await page.$eval('#editorScene', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
        const touch = await page.createCDPSession(); await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
        const tx = mobileRect.x + mobileRect.w / 2, ty = mobileRect.y + mobileRect.h / 2;
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx - 35, y: ty, id: 1 }, { x: tx + 35, y: ty, id: 2 }] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tx - 55, y: ty + 8, id: 1 }, { x: tx + 55, y: ty + 8, id: 2 }] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForFunction(() => window.__pigEditor3d.getState().camera.zoom < 1);
        assert.ok((await state()).camera.zoom < 1); assert.equal((await state()).counts.pigs, 2); assert.equal((await state()).counts.ducks, 1);
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await touch.detach();
        await page.screenshot({ path: '/tmp/pig-editor-3d-mobile.png' });
        for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) { await page.setViewport(viewport); await fits(); }
        await page.click('#workshopModeBar [data-mode="tools"]');
        await action('close'); await page.waitForFunction(() => !window.__pigEditor3d && !window.__pigGame.getState().paused);
        await page.setViewport({ width: 1100, height: 900 }); await open(); assert.equal((await state()).counts.pigs, 2);
        await action('play'); await page.waitForFunction(() => window.__pigGame?.getState().customLevel);
        assert.equal(await page.evaluate(() => window.__pigGame.getState().level.title), '三维创作牧场');
        assert.equal(await page.evaluate(() => Boolean(window.__pigEditor3d)), false);

        // 真实地延迟动态模块请求，关闭窗口后才释放请求，过期初始化不能创建新场景。
        const race = await browser.newPage(); await require('./pig-intro-fixture.cjs')(race);
        await race.goto(origin, { waitUntil: 'networkidle0' }); await race.waitForFunction(() => Boolean(window.__pigGame));
        let delayed, raceTimeout;
        const intercepted = new Promise((resolve, reject) => {
            delayed = request => { clearTimeout(raceTimeout); resolve(request); };
            raceTimeout = setTimeout(() => reject(new Error('未捕获三维编辑器动态加载请求')), 15000);
        });
        await race.setRequestInterception(true);
        race.on('request', request => { if (request.url().includes('/3d/editor-view.mjs')) delayed(request); else request.continue(); });
        await race.click('#workshopButton'); await race.click('[data-menu="editor"]');
        const request = await intercepted;
        await race.click('#mapEditor [data-action="close"]'); await request.continue();
        await race.waitForNetworkIdle({ idleTime: 300 });
        assert.equal(await race.evaluate(() => Boolean(window.__pigEditor3d)), false);
        assert.equal(await race.evaluate(() => window.__pigGame.getState().paused), false); await race.close();

        const fallback = await browser.newPage(); await require('./pig-intro-fixture.cjs')(fallback);
        await fallback.evaluateOnNewDocument(() => {
            const original = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (name, ...args) { return /webgl/i.test(name) ? null : original.call(this, name, ...args); };
        });
        await fallback.goto(origin, { waitUntil: 'networkidle0' }); await fallback.waitForFunction(() => Boolean(window.__pigGame));
        await fallback.click('#workshopButton'); await fallback.click('[data-menu="editor"]');
        await fallback.waitForFunction(() => !document.querySelector('#editorGridScroll').hidden);
        assert.match(await fallback.$eval('#editorMessage', el => el.textContent), /已切换网格/);
        await fallback.click('#mapEditor [data-action="clear"]'); await fallback.select('#mapTool', 'duck');
        await fallback.click('#editorGrid [data-x="0"][data-y="0"]');
        assert.match(await fallback.$eval('#editorGrid [data-x="0"][data-y="0"]', el => el.textContent), /🐥/);
        await fallback.click('#workshopModeBar [data-mode="debug"]');
        await fallback.waitForFunction(() => document.querySelector('#workshopModeStatus').textContent.includes('暂不可用'));
        await fallback.click('#workshopModeBar [data-mode="exit"]');
        assert.equal(await fallback.evaluate(() => window.__pigGame.getState().paused), false);
        await fallback.close(); assert.deepEqual(errors, []);
    } catch (error) {
        await page?.screenshot({ path: '/tmp/pig-editor-3d-failure.png' }).catch(() => {});
        const editor = await page?.evaluate(() => ({ message: document.querySelector('#editorMessage')?.textContent,
            status: document.querySelector('[data-scene-status]')?.textContent, open: !document.querySelector('#mapEditor')?.hidden,
            ready: window.__pigEditor3d?.ready, state: window.__pigEditor3d?.getState(), point: window.__pigEditor3d?.projectCell(7, 1) })).catch(() => null);
        t.diagnostic(JSON.stringify({ url: page?.url(), errors, editor })); throw error;
    } finally { await browser?.close(); server.kill(); }
});
