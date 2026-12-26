'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');

// 小贴士和完整工坊流程各用独立浏览器，已读记录、关卡进度和自制地图不会互相影响。
async function withWorkshop(t, run) {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    let puppeteer;
    try { puppeteer = require('puppeteer-core'); } catch (_) { t.skip('需要 puppeteer-core'); return; }
    const port = 21500 + Math.floor(Math.random() * 500);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); server.once('exit', code => reject(new Error(`服务退出 ${code}`))); });
        browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const page = await browser.newPage();
        require('./pig-startup-fixture.cjs')(page);
        await page.setViewport({ width: 1100, height: 850 });
        const errors = [];
        const graphicsErrors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (/GL_INVALID|texSubImage|texStorage|immutable texture/i.test(message.text())) graphicsErrors.push(message.text()); });
        const origin = `http://127.0.0.1:${port}/`;
        async function visit(query) { await page.goto(origin + query, { waitUntil: 'networkidle0' }); await page.waitForFunction(() => Boolean(window.__pigGame)); }
        async function assertDialogFits(selector) {
            const dimensions = await page.$eval(selector, dialog => {
                const r = dialog.getBoundingClientRect();
                return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                    width: innerWidth, height: innerHeight, overflow: dialog.scrollWidth - dialog.clientWidth };
            });
            assert.ok(dimensions.left >= 0 && dimensions.right <= dimensions.width && dimensions.top >= 0 && dimensions.bottom <= dimensions.height, JSON.stringify(dimensions));
            assert.ok(dimensions.overflow <= 1, `${selector} 不应横向超框：${JSON.stringify(dimensions)}`);
            const panel = await page.$(`${selector} .floating-panel`);
            if (panel) {
                const bounds = await panel.evaluate(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: innerWidth, height: innerHeight, overflow: el.scrollWidth - el.clientWidth }; });
                assert.ok(bounds.left >= 0 && bounds.right <= bounds.width && bounds.top >= 0 && bounds.bottom <= bounds.height && bounds.overflow <= 1, `浮动面板不超框：${JSON.stringify(bounds)}`);
            }
        }

        await run({ page, visit, assertDialogFits });
        assert.deepEqual(errors, [], `无页面异常：${errors.join(', ')}`);
        assert.deepEqual(graphicsErrors, [], `无 GPU 纹理尺寸错误：${graphicsErrors.join(', ')}`);
    } finally { await browser?.close(); server.kill(); }
}

test('两套关卡小贴士显示四种羊，逐卡确认并释放三维预览', { timeout: 180000 }, t =>
    withWorkshop(t, async ({ page, visit, assertDialogFits }) => {
        await page.setViewport({ width: 320, height: 568 });
        async function confirmSheep(title) {
            const canvas = await page.waitForSelector('#levelIntro[open] #introPreview canvas');
            assert.equal(await page.$eval('#introTitle', el => el.textContent), title);
            assert.doesNotMatch(await page.$eval('#introText', el => el.textContent), /猪|🐷/u);
            await assertDialogFits('#levelIntro');
            await page.click('#introContinue');
            await page.waitForFunction(previous => !previous.isConnected && previous.getContext('webgl2').isContextLost(), {}, canvas);
            await canvas.dispose();
        }
        // 只简化背景棋盘，卡片仍使用真实 WebGL 模型。用同一会话验证两套已读记录互不影响。
        for (const campaign of ['original', 'variant']) {
            await visit(`?level=1&view=2d&campaign=${campaign}`);
            await confirmSheep('认识小羊');
            await page.waitForFunction(() => !window.__pigGame.getState().paused);
            await page.select('#levelSelect', '41');
            await confirmSheep('认识剪刀羊');
            assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), true);
            await confirmSheep('认识绳索羊');
            await page.waitForFunction(() => !window.__pigGame.getState().paused);
            await page.select('#levelSelect', '91');
            await confirmSheep('认识弹簧羊');
            await page.waitForFunction(() => !window.__pigGame.getState().paused);
        }
    }));

test('JSON 开场提示、双关卡切换、地图编辑压缩分享、计时暂停和四格环境', { timeout: 420000 }, t =>
    withWorkshop(t, async ({ page, visit, assertDialogFits }) => {
        async function dismissIntro() {
            while (await page.$('#levelIntro[open]')) await page.click('#introContinue');
            await page.waitForFunction(() => !window.__pigGame.getState().paused);
        }
        async function action(name) { await page.$eval(`#mapEditor [data-action="${name}"]`, el => el.scrollIntoView({ block: 'nearest' })); await page.click(`#mapEditor [data-action="${name}"]`); }
        async function field(id, value) { await page.$eval(`#${id}`, (element, next) => { element.value = next; element.dispatchEvent(new Event('input', { bubbles: true })); }, String(value)); }
        async function cell(x, y) { await page.click(`#editorGrid [data-x="${x}"][data-y="${y}"]`); }

        await visit('?level=2&view=2d');
        assert.equal(await page.$eval('#introTitle', el => el.textContent), '难度提升！');
        await page.setViewport({ width: 320, height: 568 });
        await assertDialogFits('#levelIntro');
        await page.setViewport({ width: 1100, height: 850 });
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), true);
        await page.keyboard.press('ArrowRight');
        assert.match(await page.$eval('#progressText', el => el.textContent), /^0 /);
        await dismissIntro();
        const reloaded = await page.reload({ waitUntil: 'networkidle0' });
        assert.equal(reloaded.status(), 200, '刷新应取得完整游戏页面');
        await page.waitForFunction(() => Boolean(window.__pigGame));
        assert.equal(await page.$('#levelIntro'), null, '已确认介绍不重复');
        await page.click('#workshopButton'); await page.click('#campaignToggle');
        await page.waitForFunction(() => window.__pigGame?.getState().campaign === 'original');
        await page.waitForSelector('#levelIntro[open]');
        assert.equal(await page.$eval('#introTitle', el => el.textContent), '难度提升！', '两套分别记录已读');
        await dismissIntro();
        await page.click('#nextLevelButton');
        await page.waitForFunction(() => window.__pigGame?.getState().level.id === 3);
        await dismissIntro();
        await page.click('#workshopButton'); await page.click('#campaignToggle');
        await page.waitForFunction(() => window.__pigGame?.getState().campaign === 'variant' && window.__pigGame.getState().level.id === 2);
        // 已读卡片不会再弹出，但地图数据先于入场动画更新，此时菜单仍被锁定。
        await page.waitForFunction(() => !window.__pigGame.getState().paused);

        await page.click('#workshopButton'); await page.click('[data-menu="editor"]');
        await action('view');
        await action('clear'); await field('mapColumns', 8); await field('mapRows', 6); await action('resize');
        await page.select('#mapTool', 'normal'); await page.select('#mapDirection', 'west'); await cell(0, 0);
        await cell(1, 0);
        assert.match(await page.$eval('#editorMessage', el => el.textContent), /重叠/);
        await page.select('#mapTool', 'spring'); await page.select('#mapDirection', 'north'); await cell(3, 1);
        await page.select('#mapTool', 'select'); await cell(3, 1); await cell(5, 3);
        assert.match(await page.$eval('[data-x="5"][data-y="3"]', el => el.textContent), /🌀/);
        await action('undo');
        assert.match(await page.$eval('[data-x="3"][data-y="1"]', el => el.textContent), /🌀/);
        await field('mapTitle', '玩家春日地图'); await action('save'); await action('clear'); await action('restore');
        assert.equal(await page.$eval('#mapTitle', el => el.value), '玩家春日地图');
        await page.screenshot({ path: '/tmp/pig-workshop-editor.png' });
        await page.setViewport({ width: 390, height: 844 });
        await assertDialogFits('#mapEditor');
        await page.screenshot({ path: '/tmp/pig-workshop-editor-mobile.png' });
        for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport);
            await assertDialogFits('#mapEditor');
            await page.$eval('#mapEditor [data-action="share"]', el => el.scrollIntoView({ block: 'nearest' }));
            assert.equal(await page.$eval('#mapEditor [data-action="share"]', el => {
                const r = el.getBoundingClientRect(), d = el.closest('.floating-panel').getBoundingClientRect();
                return r.left >= d.left && r.right <= d.right && r.top >= d.top && r.bottom <= d.bottom;
            }), true, '窄屏与矮横屏可滚动到分享按钮');
        }
        await page.setViewport({ width: 1100, height: 850 });
        await action('share');
        const shared = await page.$eval('#shareUrl', el => el.value);
        assert.match(shared, /#map=1\./); assert.ok(shared.length < 350);
        t.diagnostic(`双动物地图分享链接 ${shared.length} 字符`);
        await action('play'); await page.waitForFunction(() => window.__pigGame?.getState().customLevel);
        assert.equal(await page.evaluate(() => window.__pigGame.getState().level.title), '玩家春日地图');
        await page.click('[data-pig-id="1"]'); await page.waitForFunction(() => window.__pigGame.getState().state.pigs[0].gone);
        await page.click('[data-pig-id="2"]'); await page.waitForFunction(() => !document.querySelector('#win').hidden);
        await page.click('#winReset');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().state.pigs.some(p => p.gone)), false);

        const timerUrl = await page.evaluate(async () => {
            const { mapUrl } = await import('./share-codec.mjs');
            return mapUrl({ title: '计时检查', columns: 4, rows: 4, pigs: [{ id: 1, kind: 'timer_bomb', x: 0, y: 0, length: 2, direction: 'west', timerSeconds: 120 }] });
        });
        await page.goto(timerUrl, { waitUntil: 'networkidle0' }); await page.waitForFunction(() => window.__pigGame?.getState().level.title === '计时检查');
        await page.click('#workshopButton');
        const before = await page.evaluate(() => window.__pigGame.getState().state.pigs[0].timerSeconds);
        await new Promise(resolve => setTimeout(resolve, 2200));
        assert.equal(await page.evaluate(() => window.__pigGame.getState().state.pigs[0].timerSeconds), before, '模态期间计时暂停');
        await page.click('[data-menu="close"]');
        await page.waitForFunction(seconds => window.__pigGame.getState().state.pigs[0].timerSeconds < seconds, {}, before);

        // 在 2D 主游戏上也能打开实际 WebGL 调试窗口，使用一个上下文渲染四种时段。
        await page.click('#workshopButton'); await page.click('[data-menu="debug"]');
        await page.waitForFunction(() => window.__pigDebug?.ready, { timeout: 45000 });
        const initial = await page.evaluate(() => window.__pigDebug.getState());
        assert.deepEqual(initial.times, ['morning', 'noon', 'evening', 'night']);
        assert.deepEqual(initial.phases, [0, 0.25, 0.5, 0.75]);
        assert.deepEqual(initial.actorCounts, [8, 8, 8, 8]); assert.equal(initial.ducks, 2); assert.equal(initial.cages, 1); assert.equal(initial.contexts, 1);
        await page.screenshot({ path: '/tmp/pig-workshop-debug.png' });
        await page.click('[data-season="winter"]'); await page.click('[data-weather="rain"]');
        assert.equal(await page.evaluate(() => window.__pigDebug.getState().weather), 'rain');
        assert.equal(await page.evaluate(() => window.__pigDebug.getState().season), 'winter');
        const rect = await page.$eval('#debugViewport', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y }; });
        await page.mouse.move(rect.x + 180, rect.y + 140); await page.mouse.down(); await page.mouse.move(rect.x + 245, rect.y + 150); await page.mouse.up();
        assert.notEqual(await page.evaluate(() => window.__pigDebug.getState().camera.yaw), 0);
        await page.select('#debugMap', 'current');
        await page.waitForFunction(() => window.__pigDebug.getState().actorCounts.every(count => count === 1));
        await page.setViewport({ width: 390, height: 844 });
        for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport);
            await assertDialogFits('#environmentDebug');
            assert.ok(await page.$eval('#debugViewport', el => el.clientHeight) >= 200, '矮横屏保留四格场景高度');
            await page.$eval('#debugReset', el => el.scrollIntoView({ block: 'nearest' }));
        }
        await page.$eval('#debugClose', el => el.scrollIntoView({ block: 'nearest' }));
        await page.click('#debugClose'); await page.waitForFunction(() => !window.__pigDebug);
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), false);

        // HUD 已改为原生 DOM：验证交互与释放，不再用 GPU 像素断言网页控件。
        const domRegression = await page.evaluate(async () => {
            const { createHoloUI } = await import('./3d/holo-ui.mjs?v=20261126f');
            const baseline = document.querySelectorAll('.game-hud').length, canvases = document.querySelectorAll('canvas').length;
            const calls = [];
            const ui = createHoloUI({ levels: ['1', '2'], levelId: '1', onAction: (name, value) => calls.push([name, value ?? null]) });
            const root = Array.from(document.querySelectorAll('.game-hud')).at(-1);
            try {
                await ui.ready; ui.sync({ totalSteps: 6, cursor: 0, remaining: 2 });
                root.querySelector('[data-ui="pause"]').click();
                const slider = root.querySelector('[data-ui="slider"]'); slider.value = '2'; slider.dispatchEvent(new Event('input', { bubbles: true }));
                root.querySelector('[data-ui="settings-toggle"]').click();
                const opened = root.querySelector('[data-ui="settingsBg"]').open;
                const style = getComputedStyle(root.querySelector('[data-ui="settingsBg"]'));
                const surface = style.backgroundColor;
                const expected = 'rgb(' + style.getPropertyValue('--neo-surface').trim().slice(1).match(/../g).map(v => parseInt(v, 16)).join(', ') + ')';
                ui.setVisible(false);
                return { calls, opened, surface, expected, canvasDelta: document.querySelectorAll('canvas').length - canvases,
                    hidden: root.hidden, closed: !root.querySelector('[data-ui="settingsBg"]').open, baseline };
            } finally {
                ui.dispose();
                window.hudLifecycleClean = document.querySelectorAll('.game-hud').length === baseline;
            }
        });
        assert.equal(domRegression.opened, true);
        assert.deepEqual(domRegression.calls, [['pause', null], ['seek', 2]]);
        assert.equal(domRegression.surface, domRegression.expected);
        assert.equal(domRegression.canvasDelta, 0, 'HUD 不创建 UI canvas 或额外 renderer');
        assert.ok(domRegression.hidden && domRegression.closed && await page.evaluate(() => window.hudLifecycleClean));

        await page.setViewport({ width: 1100, height: 850 });
        await visit('?level=1');
        await page.waitForSelector('#levelIntro[open]');
        assert.equal(await page.$eval('#introTitle', el => el.textContent), '认识小羊');
        await page.waitForSelector('#introPreview canvas');
        await page.waitForFunction(() => window.__pig3d?.ready);
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), true);
        await page.screenshot({ path: '/tmp/pig-workshop-intro.png' });
        await dismissIntro();
        async function holo(name) {
            await page.waitForFunction(key => Boolean(window.__pig3d?.holoButton(key)), { timeout: 15000 }, name);
            const point = await page.evaluate(key => window.__pig3d.holoButton(key), name);
            assert.ok(point, `${name} 应可点击`);
            await page.mouse.click(point.x, point.y);
        }
        await page.evaluate(() => { window.__gameCanvas = document.querySelector('#scene3d canvas'); });
        const gameCamera = await page.evaluate(() => window.__pig3d.getCameraState());
        const gameRender = await page.evaluate(() => window.__pig3d.getRenderState());
        const gameState = await page.evaluate(() => window.__pigGame.getState().state);
        await holo('settings-toggle'); await holo('map-editor');
        await page.waitForSelector('#mapEditor:not([hidden])');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), true);
        await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        assert.equal(await page.evaluate(() => document.querySelector('#scene3d canvas') === window.__gameCanvas), true, '编辑直接使用主游戏 canvas');
        assert.equal(await page.$eval('#mapEditor', el => el.tagName), 'SECTION');
        assert.equal(await page.evaluate(() => window.__pig3d.getRenderState().borrowed), true);
        await page.mouse.move(850, 350); await page.mouse.wheel({ deltaY: -100 });
        await page.waitForFunction(() => window.__pigEditor3d.getState().camera.zoom < 1);
        assert.deepEqual(await page.evaluate(() => window.__pig3d.getCameraState()), gameCamera, '编辑缩放不能改变游戏相机');
        await page.click('#workshopModeBar [data-mode="debug"]');
        await page.waitForFunction(() => window.__pigDebug?.ready, { timeout: 90000 });
        assert.equal(await page.evaluate(() => document.querySelector('#scene3d canvas') === window.__gameCanvas), true, '四格直接使用同一主 canvas');
        assert.equal(await page.$eval('#environmentDebug', el => el.tagName), 'SECTION');
        assert.equal(await page.evaluate(() => Boolean(window.__pigEditor3d)), false, '模式互斥');
        // 右上角有可滚动的 UI 样板，沿用前面验证拖动时的画布空白区测试缩放。
        await page.mouse.move(180, 140); await page.mouse.wheel({ deltaY: -100 });
        await page.waitForFunction(() => window.__pigDebug.getState().camera.zoom < 1);
        await page.screenshot({ path: '/tmp/pig-workshop-shared-quad.png' });
        await page.click('#workshopModeBar [data-mode="exit"]');
        await page.waitForFunction(() => !window.__pigGame.getState().paused && !window.__pig3d.getRenderState().borrowed);
        assert.deepEqual(await page.evaluate(() => window.__pig3d.getCameraState()), gameCamera);
        assert.deepEqual(await page.evaluate(() => window.__pigGame.getState().state), gameState, '编辑与四格不改变主游戏状态');
        assert.deepEqual(await page.evaluate(() => window.__pig3d.getRenderState()), gameRender, '归还画布恢复渲染状态');
        assert.equal(await page.evaluate(() => document.querySelectorAll('#scene3d canvas').length), 1);
        await page.screenshot({ path: '/tmp/pig-workshop-return-game.png' });
        await holo('settings-toggle');
        for (const viewport of [{ width: 1280, height: 720 }, { width: 1100, height: 850 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }, { width: 540, height: 479 }, { width: 844, height: 390 }]) {
            await page.setViewport(viewport);
            await page.waitForFunction(() => {
                const p = window.__pig3d.getSettingsBounds().panel;
                return Math.abs(p.x + p.w / 2 - innerWidth / 2) < 1 && Math.abs(p.y + p.h / 2 - innerHeight / 2) < 3;
            });
            // 视口尺寸和 GPU 合成分开完成，等待稳定帧再检查悬停和截图，避免捕获切换中的画面。
            await new Promise(resolve => setTimeout(resolve, 360));
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const inspect = async () => {
                const bounds = await page.evaluate(() => window.__pig3d.getSettingsBounds());
                const inside = (a, b) => a.x >= b.x - .1 && a.y >= b.y - .1 && a.x + a.w <= b.x + b.w + .1 && a.y + a.h <= b.y + b.h + .1;
                assert.ok(inside(bounds.panel, { x: 0, y: 0, w: viewport.width, h: viewport.height }), '面板完整位于视口内');
                for (const widget of bounds.widgets) assert.ok(inside(widget, bounds.safe), `${viewport.width}×${viewport.height} ${widget.name} 必须位于内框：${JSON.stringify(bounds)}`);
                for (const widget of bounds.widgets.filter(w => w.name.startsWith('quality-'))) assert.ok(widget.baseW >= 46, '画质按钮应保留文字可读宽度');
                for (const [i, a] of bounds.widgets.entries()) for (const b of bounds.widgets.slice(i + 1)) {
                    assert.ok(a.x + a.w <= b.x + .1 || b.x + b.w <= a.x + .1 || a.y + a.h <= b.y + .1 || b.y + b.h <= a.y + .1, `${a.name} 与 ${b.name} 不应覆盖`);
                }
                assert.ok(inside(bounds.title, bounds.panel), '标题位于原生设置面板内');
            };
            await inspect();
            await page.mouse.move(1, 1);
            const hover = await page.evaluate(() => window.__pig3d.holoButton('music'));
            await page.mouse.move(hover.x, hover.y);
            await page.waitForFunction(() => { const b = window.__pig3d.getSettingsBounds().widgets.find(w => w.name === 'music'); return b.w === b.baseW; });
            await inspect();
            if (viewport.width === 1280 || viewport.width === 568) await page.screenshot({ path: `/tmp/pig-settings-fixed-${viewport.width}.png` });
        }
        await holo('settings-close');
        await page.setViewport({ width: 390, height: 844 });
        await holo('settings-toggle');
        await page.waitForFunction(() => {
            const p = window.__pig3d.getSettingsBounds().panel;
            return Math.abs(p.x + p.w / 2 - 195) < 1 && Math.abs(p.y + p.h / 2 - 422) < 3;
        });
        await page.waitForFunction(() => Boolean(window.__pig3d.holoButton('campaign-toggle')));
        const controls = await page.evaluate(() => ['campaign-toggle', 'environment-debug', 'map-editor'].map(name => window.__pig3d.holoButton(name)));
        assert.ok(controls.every(point => point && point.x >= 0 && point.x < 390 && point.y >= 0 && point.y < 844), JSON.stringify(controls));
        await page.screenshot({ path: '/tmp/pig-workshop-settings-mobile.png' });
        await holo('campaign-toggle');
        await page.waitForFunction(() => window.__pigGame?.getState().campaign === 'original');
        await dismissIntro();
    }));
