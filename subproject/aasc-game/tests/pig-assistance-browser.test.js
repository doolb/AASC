'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const closeBrowser = require('./pig-browser-cleanup.cjs');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const animal = (id, x, y, direction = 'east', extra = {}) => ({ id, x, y, direction, kind: 'normal', length: 2, ...extra });
const map = pigs => ({ columns: 6, rows: 4, title: '辅助验证', pigs, ducks: [], cages: [] });

// 以真实屏幕投影核对气泡朝向、尖角和人物位置。调整窗口后等待镜头重新取景。
async function checkPortrait(page, id) {
    await page.waitForFunction(target => {
        const banner = document.querySelector('.hud-guide[data-side]');
        const point = window.__pig3d.screenOf(target);
        if (!point || !banner?.querySelector('.guide-portrait:not([hidden])')) return false;
        const box = banner.getBoundingClientRect();
        if (banner.dataset.side === 'below') {
            const art = banner.querySelector('.guide-portrait').getBoundingClientRect();
            return Math.abs(art.left + art.width * 0.6 - point.x) < 2 && art.top > point.y;
        }
        const tip = box.left + parseFloat(banner.style.getPropertyValue('--guide-tip'));
        return Math.abs(tip - point.x) < 2 && box.bottom < point.y;
    }, { timeout: 45000 }, id);
    const result = await page.evaluate(() => {
        const guide = document.querySelector('.hud-guide');
        const canvas = guide.querySelector('.guide-portrait');
        const box = canvas.getBoundingClientRect(), label = guide.getBoundingClientRect();
        const text = guide.querySelector('[data-ui="guide-text"]').getBoundingClientRect();
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        return {
            aligned: Math.abs(box.bottom - text.top) < 2 && box.left >= text.left &&
                box.left - text.left <= 8 && box.right <= text.right,
            visible: getComputedStyle(guide).visibility === 'visible' && box.height > 40 && box.top >= 0 &&
                label.left >= 0 && label.right <= innerWidth && label.bottom <= innerHeight,
            transparent: pixels[3] === 0 && pixels.some((v, i) => i % 4 === 3 && v > 240),
            passive: canvas.getAttribute('aria-hidden') === 'true' && getComputedStyle(canvas).pointerEvents === 'none' &&
                getComputedStyle(guide).pointerEvents === 'none' &&
                !guide.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
            readable: text.width > 0 && text.right <= label.right && text.bottom <= label.bottom
        };
    });
    assert.deepEqual(result, { aligned: true, visible: true, transparent: true, passive: true, readable: true });
}
async function fixture(t, run) {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const port = 23400 + Math.floor(Math.random() * 300);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await require('puppeteer-core').launch({ executablePath: '/usr/bin/chromium', headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const page = await browser.newPage(), errors = [], origin = `http://127.0.0.1:${port}/`;
        page.setDefaultNavigationTimeout(90000);
        page.on('pageerror', error => errors.push(error.message));
        await page.setViewport({ width: 1000, height: 760 });
        await page.evaluateOnNewDocument(() => {
            // 记录实际音频时钟，用于验证暂停确实挂起声音，而非只修改按钮状态。
            const NativeAudioContext = window.AudioContext;
            if (NativeAudioContext) window.AudioContext = class extends NativeAudioContext {
                constructor(...args) { super(...args); window.testAudioContext = this; }
            };
            for (const campaign of ['variant', 'original']) for (const key of ['difficulty-2', ...['normal', 'elephant', 'duck', 'spring', 'scissors', 'rope', 'lock', 'bomb', 'timer_bomb', 'cage'].map(kind => `meet-${kind}`)]) localStorage.setItem(`pig3d.intro.${campaign}.${key}`, '1');
        });
        const ready = () => page.waitForFunction(() => document.getElementById('startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        const playing = () => page.waitForFunction(() => document.getElementById('startupScreen')?.hidden && window.__pigGame?.getState().playing, { timeout: 90000 });
        const get = () => page.evaluate(() => window.__pigGame.getState());
        const helper = () => page.evaluate(() => window.__pigGame.getAssistance());
        async function visit(query) { await page.goto(origin + query); await ready(); }
        async function custom(level, mode = '2d') {
            const url = await page.evaluate(async (value, view) => {
                const url = new URL((await import('./share-codec.mjs?v=20261126c')).mapUrl(value));
                url.searchParams.set('view', view); return url.href;
            }, level, mode);
            // 两张自定义地图只有 fragment 不同，也要等待应用完成重新初始化。
            await page.goto(url); await ready(); await page.click('#startupContinue'); await playing();
            await page.waitForFunction(() => !window.__pigGame.getAssistance().pending);
        }
        async function waitForAutoHint(minElapsed = 14000) {
            // 软件渲染下跨进程读取可能耗时数秒，空白点击和测时起点应在页面内同步完成。
            const start = await page.evaluate(() => {
                document.getElementById(document.body.classList.contains('mode-3d') ? 'scene3d' : 'board').click();
                return { time: performance.now(), idle: window.__pigGame.getAssistance().idle };
            });
            assert.equal(start.idle, 0, '空白点击应重新开始空闲计时');
            const observed = await page.waitForFunction(time => {
                const info = window.__pigGame.getAssistance();
                return info.hintId !== null && { elapsed: performance.now() - time, idle: info.idle };
            }, { timeout: 20000, polling: 100 }, start.time);
            const timing = await observed.jsonValue(); await observed.dispose();
            const info = await helper();
            assert.ok(timing.elapsed >= minElapsed && timing.idle >= 15000, '必须真实等待空闲阈值 ' + JSON.stringify(timing));
            assert.ok(info.idle >= 15000 && info.analysis.directExits.includes(info.hintId));
            assert.match(info.message, /直接离场/);
            return info;
        }
        await run({ page, browser, origin, ready, playing, get, helper, visit, custom, waitForAutoHint });
        assert.deepEqual(errors, []);
    } finally { await closeBrowser(browser); server.kill('SIGTERM'); }
}

test('三维提示在窄屏换行时方向稳定，目标移出和返回画面后仍对齐', { timeout: 120000 }, async t => fixture(t, async ({ page, visit }) => {
    await page.setViewport({ width: 568, height: 320 });
    await visit('?view=2d');
    // 单独挂载真实 HUD，固定投影到曾因换行反复上下跳动的位置，排除相机动画干扰。
    const result = await page.evaluate(async () => {
        document.body.classList.remove('startup-active');
        document.body.classList.add('mode-3d');
        document.getElementById('startupScreen').hidden = true;
        const { createHoloUI } = await import('./3d/holo-ui.mjs');
        const hud = createHoloUI({ levels: ['1', '2'], levelId: '2' });
        const guide = hud.guideBanner, art = document.createElement('canvas');
        art.width = 316; art.height = 304; art.className = 'guide-portrait'; guide.prepend(art);
        hud.sync({ playing: true, guideTarget: 3, guideText: '这只动物现在可以直接离场，试着点一下。' });
        await document.fonts.ready;
        const sides = [];
        for (const [x, y] of [[269, 88], [269, 180], [230, 170], [-50, 88], [269, 88]]) {
            const frames = new Set();
            for (let i = 0; i < 5; i++) {
                await new Promise(requestAnimationFrame);
                hud.placeGuide(x, y, y - 14, y + 9);
                const box = guide.getBoundingClientRect(), face = art.getBoundingClientRect();
                const side = guide.dataset.side;
                if (!side) { frames.add(getComputedStyle(guide).visibility); continue; }
                const anchor = side === 'below' ? face.left + face.width * 0.6 :
                    box.left + parseFloat(guide.style.getPropertyValue('--guide-tip'));
                const clear = side === 'below' ? face.top > y + 9 : box.bottom < y - 14;
                frames.add(clear && Math.abs(anchor - x) < 2 ? side : '错位');
            }
            sides.push([...frames]);
        }
        hud.sync({ guideTarget: null, guideText: '试着先调整位置。' });
        const detached = !guide.dataset.side && !guide.style.transform && !guide.style.maxWidth;
        hud.dispose();
        return { sides, detached, removed: !guide.isConnected };
    });
    assert.deepEqual(result, { sides: [['below'], ['above'], ['above'], ['hidden'], ['below']], detached: true, removed: true });
}));

test('普通关卡参考提示开关、仍符合路线、二维三维与强制教学的真实 15 秒提示', { timeout: 420000 }, async t => fixture(t, async f => {
    const { page, visit, playing, get, helper, waitForAutoHint } = f;
    for (const [view, campaign, reference] of [['2d', 'variant', false], ['2d', 'original', true], ['3d', 'variant', false], ['3d', 'original', true]]) {
        await visit(`?level=2&view=${view}&campaign=${campaign}`);
        await page.click('#startupContinue'); await playing();
        if (view === '3d') await page.waitForFunction(() => window.__pig3d?.ready, { timeout: 90000 });
        // 通过真实 UI 切换，重现关闭步骤提示但仍有有效参考游标的普通关卡。
        if (!reference) {
            if (view === '2d') await page.click('#hintToggle');
            else { const p = await page.evaluate(() => window.__pig3d.holoButton('hint')); await page.mouse.click(p.x, p.y); }
        }
        assert.equal(await page.$eval('#hintToggle', el => el.checked), reference);
        const initial = await get();
        assert.ok(initial.level.steps.length > 0); assert.equal(initial.cursor, 0);
        const info = await waitForAutoHint();
        assert.deepEqual((await get()).state, initial.state, '自动提示不代替玩家走子');
        assert.equal((await get()).cursor, 0);
        if (view === '2d') {
            assert.equal(await page.$('.guide-portrait'), null, '二维提示不创建立绘');
            assert.deepEqual(await page.$$eval('.pig.hinted', nodes => nodes.map(el => Number(el.dataset.pigId))), [info.hintId]);
            if (reference) assert.notEqual(info.hintId, initial.level.steps[0].id, '此地图验证参考与自动目标不同也只能高亮一个');
            await page.$eval('#board', el => el.click());
            assert.equal((await helper()).hintId, null); assert.ok((await helper()).idle < 500);
            if (reference) {
                await page.click(`[data-pig-id="${initial.level.steps[0].id}"]`);
                await page.waitForFunction(() => window.__pigGame.getState().cursor === 1 && !window.__pigGame.getState().moving);
                await waitForAutoHint();
                assert.equal((await get()).cursor, 1, '手动走子碰巧符合参考路线也仍可自动提示');
            }
        } else {
            await page.waitForFunction(() => window.__pig3d.hasGuideHand());
            assert.match(await page.evaluate(() => window.__pig3d.getGuideText()), /直接离场/);
            await checkPortrait(page, info.hintId);
            await page.screenshot({ path: `/tmp/mitu-normal-idle-${campaign}.png` });
            // 摄像机平移的松手会产生 click，不能误清除气泡或触发走子。
            const origin = await page.evaluate(id => window.__pig3d.screenOf(id), info.hintId);
            await page.mouse.move(410, 350);
            await page.mouse.down();
            await page.mouse.move(380, 336, { steps: 3 });
            await page.mouse.up();
            await page.waitForFunction((id, x) => Math.abs(window.__pig3d.screenOf(id).x - x) > 5, {}, info.hintId, origin.x);
            assert.equal((await helper()).hintId, info.hintId);
            await checkPortrait(page, info.hintId);
            assert.deepEqual((await get()).state, initial.state);
            if (reference) {
                await page.setViewport({ width: 568, height: 320 });
                await checkPortrait(page, info.hintId);
                await page.setViewport({ width: 390, height: 844 });
                await checkPortrait(page, info.hintId);
                await page.$eval('#scene3d', el => el.click());
                await page.waitForSelector('.guide-portrait[hidden]');
                assert.notEqual(await page.$eval('.hud-status', el => getComputedStyle(el).display), 'none');
                await page.setViewport({ width: 1000, height: 760 });
            }
        }
    }
    await visit('?level=1&view=2d&campaign=variant'); await page.click('#startupContinue'); await playing();
    const tutorial = await get();
    await wait(15500);
    assert.equal((await helper()).idle, 0); assert.equal((await helper()).hintId, null);
    assert.deepEqual(await page.$$eval('.pig.hinted', nodes => nodes.map(el => Number(el.dataset.pigId))), [tutorial.level.steps[0].id]);
    for (let cursor = 1; cursor <= 2; cursor++) {
        await page.click('#next');
        await page.waitForFunction(value => window.__pigGame.getState().cursor === value && !window.__pigGame.getState().moving, {}, cursor);
    }
    await waitForAutoHint();
    assert.equal((await get()).cursor, 2, '强制教学结束后恢复普通空闲提示');
}));

test('真实 15 秒提示、误点重计时、场内挪位、卡死回退及重开', { timeout: 180000 }, async t => fixture(t, async f => {
    const { page, visit, custom, get, helper, waitForAutoHint } = f;
    await visit('?view=2d');
    await custom(map([animal(1, 0, 0), animal(2, 0, 2)]));
    assert.equal((await waitForAutoHint(14500)).hintId, 1);
    assert.equal(await page.$$eval('.pig.hinted', nodes => nodes.length), 1);
    assert.match(await page.$eval('#status', el => el.textContent), /直接离场/);
    await page.$eval('#board', el => el.click());
    assert.equal((await helper()).hintId, null);
    assert.ok((await helper()).idle < 500);
    await page.click('[data-pig-id="1"]');
    await page.waitForFunction(() => window.__pigGame.getState().state.pigs[0].gone);
    assert.equal((await helper()).hintId, null, '走子后不保留旧提示');

    await custom(map([animal(1, 0, 0), animal(2, 4, 0, 'west')]));
    await wait(700);
    assert.equal((await get()).dialog, null, '有安全位移时不能误报卡死');
    assert.deepEqual((await helper()).analysis.directExits, []);
    const initial = (await get()).state;
    await page.click('[data-pig-id="1"]');
    await page.waitForFunction(() => window.__pigGame.getState().dialog === 'stuck');
    assert.equal(await page.$eval('[data-game="undo"]', el => el.disabled), false);
    await page.click('[data-game="undo"]');
    assert.deepEqual((await get()).state, initial);
    await page.click('[data-pig-id="1"]');
    await page.waitForFunction(() => window.__pigGame.getState().dialog === 'stuck');
    await page.click('[data-game="restart"]');
    assert.deepEqual((await get()).state, initial);

    await custom(map([animal(1, 1, 0), animal(2, 3, 0, 'west')]));
    await page.waitForFunction(() => window.__pigGame.getState().dialog === 'stuck');
    assert.equal(await page.$eval('[data-game="undo"]', el => el.disabled), true);
    await page.keyboard.press('Escape');
    assert.equal((await get()).dialog, 'stuck', '卡死提示保留恢复入口');
    await page.click('[data-game="restart"]');
    await wait(700);
    assert.equal((await get()).dialog, null, '重开相同初始死局不连续弹窗');
}));

test('暂停冻结倒计时与二维动画，恢复、重开和菜单继续保持状态', { timeout: 180000 }, async t => fixture(t, async f => {
    const { page, browser, visit, custom, get, helper, ready, playing } = f;
    await visit('?view=2d');
    await custom(map([animal(1, 0, 0, 'east', { kind: 'timer_bomb', timerSeconds: 100 }), animal(2, 0, 2)]));
    await page.waitForFunction(() => window.__pigGame.getState().state.pigs[0].timerSeconds < 100);
    const background = await browser.newPage(); await background.bringToFront();
    await page.waitForFunction(() => document.hidden, { polling: 100 });
    const backgroundState = (await get()).state;
    await wait(1200);
    assert.deepEqual((await get()).state, backgroundState, '后台不扣炸弹时间');
    assert.equal((await helper()).idle, 0);
    await background.close(); await page.bringToFront();
    await page.click('#pauseButton');
    assert.equal((await get()).dialog, 'pause');
    const stopped = (await get()).state;
    await wait(1500); await page.keyboard.press('ArrowRight');
    assert.deepEqual((await get()).state, stopped);
    assert.equal((await helper()).idle, 0);
    for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
        await page.setViewport(viewport);
        const outside = await page.$$eval('#pauseButton,#gameDialog,#gameDialog h2,#gameDialog p,#gameDialog button:not([hidden])', nodes => nodes.filter(el => {
            const r = el.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1 || el.scrollWidth > el.clientWidth + 1;
        }).map(el => el.id || el.textContent));
        assert.deepEqual(outside, [], JSON.stringify(viewport));
        if (viewport.width === 390) await page.screenshot({ path: '/tmp/mitu-pause-390.png' });
    }
    await page.keyboard.press('Escape'); assert.equal((await get()).paused, false);
    await page.waitForFunction(seconds => window.__pigGame.getState().state.pigs[0].timerSeconds < seconds, {}, stopped.pigs[0].timerSeconds);
    await page.keyboard.press('p'); assert.equal((await get()).dialog, 'pause');
    await page.click('[data-game="restart"]');
    assert.equal((await get()).state.pigs[0].timerSeconds, 100);

    // 同一次事件循环中走子并暂停，确保捕捉到未提交的 WAAPI 离场动画。
    await page.evaluate(() => { document.querySelector('[data-pig-id="2"]').click(); document.getElementById('pauseButton').click(); });
    assert.equal((await get()).moving, true);
    const animation = await page.evaluate(() => document.querySelector('[data-pig-id="2"]').getAnimations()[0]?.currentTime);
    await wait(1000);
    assert.equal(await page.evaluate(() => document.querySelector('[data-pig-id="2"]').getAnimations()[0]?.currentTime), animation);
    assert.equal((await get()).state.pigs[1].gone, false);
    await page.click('[data-game="resume"]');
    await page.waitForFunction(() => window.__pigGame.getState().state.pigs[1].gone);
    await page.keyboard.press('p');
    const committed = (await get()).state;
    await page.click('[data-game="menu"]'); await ready();
    assert.equal((await get()).playing, false);
    await wait(1200); assert.deepEqual((await get()).state, committed);
    await page.click('#startupContinue'); await playing();
    assert.deepEqual((await get()).state, committed);
    await page.click('#undo'); assert.equal((await get()).state.pigs[1].gone, false, '菜单往返保留撤回栈');
    await page.evaluate(() => { document.querySelector('[data-pig-id="2"]').click(); document.getElementById('pauseButton').click(); });
    assert.equal((await get()).moving, true);
    await page.click('[data-game="menu"]'); await ready();
    await wait(1000);
    assert.equal((await get()).state.pigs[1].gone, false, '返回菜单取消未提交动画，不迟到提交旧动作');
    assert.equal((await get()).moving, false);
    await page.click('#startupContinue'); await playing();

    // 在普通第一关玩过后回菜单，“开启旅途”也必须创建起点。
    await visit('?level=1&view=2d'); await page.click('#startupContinue'); await playing();
    await page.click('#next'); await page.waitForFunction(() => window.__pigGame.getState().cursor === 1);
    await page.keyboard.press('p'); await page.click('[data-game="menu"]'); await ready();
    await page.click('#startupNew'); await playing();
    assert.equal((await get()).level.id, 1); assert.equal((await get()).cursor, 0);
    assert.equal((await get()).dialog, null);
}));

test('三维 HUD 暂停复用画布，冻结环境与视角，自动提示可见且设置优先', { timeout: 240000 }, async t => fixture(t, async f => {
    const { page, visit, custom, get, helper } = f;
    await visit('?view=2d');
    await custom(map([animal(1, 0, 0), animal(2, 0, 2)]), '3d');
    await page.waitForFunction(() => window.__pig3d?.ready, { timeout: 90000 });
    await page.waitForFunction(() => window.__pigGame.getAssistance().hintId !== null, { timeout: 20000 });
    await page.waitForFunction(() => window.__pig3d.hasGuideHand());
    assert.match(await page.evaluate(() => window.__pig3d.getGuideText()), /直接离场/);
    await checkPortrait(page, (await helper()).hintId);
    await page.evaluate(() => { window.testCanvas = document.querySelector('#scene3d canvas'); });
    const point = await page.evaluate(() => window.__pig3d.holoButton('pause'));
    assert.ok(point && point.x > 0 && point.y > 0);
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => window.__pigGame.getState().dialog === 'pause');
    assert.equal(await page.$eval('.guide-portrait', canvas => canvas.hidden), true);
    const phase = await page.evaluate(() => window.__pig3d.dayPhase), camera = await page.evaluate(() => window.__pig3d.getCameraState());
    await page.waitForFunction(() => window.testAudioContext?.state === 'suspended');
    const audioTime = await page.evaluate(() => window.testAudioContext.currentTime);
    await wait(1400);
    assert.equal(await page.evaluate(() => window.testAudioContext.currentTime), audioTime, '暂停期间真实音频时钟停止');
    assert.equal(await page.evaluate(() => window.__pig3d.dayPhase), phase);
    assert.deepEqual(await page.evaluate(() => window.__pig3d.getCameraState()), camera);
    assert.equal((await helper()).hintId, null);
    assert.equal(await page.evaluate(() => window.testCanvas === document.querySelector('#scene3d canvas') && document.querySelectorAll('#scene3d canvas').length === 1), true);
    await page.screenshot({ path: '/tmp/mitu-pause-3d.png' });
    await page.click('[data-game="resume"]');
    await page.waitForFunction(value => window.__pig3d.dayPhase !== value, {}, phase);
    await page.waitForFunction(value => window.testAudioContext.currentTime > value, {}, audioTime);
    await page.setViewport({ width: 390, height: 844 });
    await wait(700);
    const mobilePause = await page.evaluate(() => window.__pig3d.holoButton('pause'));
    assert.ok(mobilePause.x > 0 && mobilePause.x < 390 && mobilePause.y > 0 && mobilePause.y < 844);
    await page.mouse.click(mobilePause.x, mobilePause.y);
    await page.waitForFunction(() => window.__pigGame.getState().dialog === 'pause');
    await page.keyboard.press('p');
    const settings = await page.evaluate(() => window.__pig3d.holoButton('settings-toggle'));
    await page.mouse.click(settings.x, settings.y);
    await page.keyboard.press('p');
    assert.equal((await get()).dialog, null, '设置界面优先处理快捷键');
    assert.equal((await helper()).hintId, null);
    const editor = await page.evaluate(() => window.__pig3d.holoButton('map-editor'));
    await page.mouse.click(editor.x, editor.y);
    await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
    await page.focus('#mapTitle'); await page.keyboard.press('p');
    assert.equal((await get()).dialog, null, '编辑输入框中的 P 不打开暂停');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__pigEditor3d);
    assert.equal((await get()).dialog, null, '编辑器消费 Escape 后，同一按键不能再次暂停游戏');
    assert.equal((await get()).paused, false);
}));
