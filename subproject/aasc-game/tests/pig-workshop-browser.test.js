'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');

test('JSON 开场提示、双关卡切换、地图编辑压缩分享、计时暂停和四格环境', { timeout: 240000 }, async t => {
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
        await page.setViewport({ width: 1100, height: 850 });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const origin = `http://127.0.0.1:${port}/`;
        async function visit(query) { await page.goto(origin + query, { waitUntil: 'networkidle0' }); await page.waitForFunction(() => Boolean(window.__pigGame)); }
        async function dismissIntro() {
            while (await page.$('#levelIntro[open]')) await page.click('#introContinue');
            await page.waitForFunction(() => !window.__pigGame.getState().paused);
        }
        async function action(name) { await page.click(`#mapEditor [data-action="${name}"]`); }
        async function field(id, value) { await page.$eval(`#${id}`, (element, next) => { element.value = next; element.dispatchEvent(new Event('input', { bubbles: true })); }, String(value)); }
        async function cell(x, y) { await page.click(`#editorGrid [data-x="${x}"][data-y="${y}"]`); }

        await visit('?level=2&view=2d');
        assert.equal(await page.$eval('#introTitle', el => el.textContent), '难度提升！');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), true);
        await page.keyboard.press('ArrowRight');
        assert.match(await page.$eval('#progressText', el => el.textContent), /^0 /);
        await dismissIntro();
        await page.reload({ waitUntil: 'networkidle0' });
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

        await page.click('#workshopButton'); await page.click('[data-menu="editor"]');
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
        assert.equal(await page.$eval('#mapEditor', el => el.getBoundingClientRect().width <= innerWidth), true);
        await page.screenshot({ path: '/tmp/pig-workshop-editor-mobile.png' });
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
        assert.equal(await page.$eval('#environmentDebug', el => el.getBoundingClientRect().width <= innerWidth), true);
        await page.click('#debugClose'); await page.waitForFunction(() => !window.__pigDebug);
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), false);

        await page.setViewport({ width: 1100, height: 850 });
        await visit('?level=1');
        await page.waitForSelector('#levelIntro[open]');
        assert.equal(await page.$eval('#introTitle', el => el.textContent), '认识小猪');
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
        await holo('settings-toggle'); await holo('map-editor');
        await page.waitForSelector('#mapEditor[open]');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().paused), true);
        await page.click('#mapEditor [data-action="close"]');
        await page.waitForFunction(() => !window.__pigGame.getState().paused);
        await page.setViewport({ width: 390, height: 844 });
        await page.waitForFunction(() => window.__pig3d.getClockDialSize().w < 390);
        await holo('settings-toggle');
        await page.waitForFunction(() => Boolean(window.__pig3d.holoButton('campaign-toggle')));
        const controls = await page.evaluate(() => ['campaign-toggle', 'environment-debug', 'map-editor'].map(name => window.__pig3d.holoButton(name)));
        assert.ok(controls.every(point => point && point.x >= 0 && point.x < 390 && point.y >= 0 && point.y < 844), JSON.stringify(controls));
        await page.screenshot({ path: '/tmp/pig-workshop-settings-mobile.png' });
        await holo('campaign-toggle');
        await page.waitForFunction(() => window.__pigGame?.getState().campaign === 'original');
        await dismissIntro();
        assert.deepEqual(errors, [], `无页面异常：${errors.join(', ')}`);
    } finally { await browser?.close(); server.kill(); }
});
