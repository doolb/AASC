'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const closeBrowser = require('./pig-browser-cleanup.cjs');

test('加载首帧、三入口、精确继续、链接优先级、编辑返回及降级重试', { timeout: 360000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const puppeteer = require('puppeteer-core');
    const port = 22600 + Math.floor(Math.random() * 300);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const page = await browser.newPage(), origin = `http://127.0.0.1:${port}/`, errors = [];
        // 软件 WebGL 下工坊重新加载需要等待渲染进程，与下面的场景就绪检查采用相同上限。
        page.setDefaultNavigationTimeout(90000);
        page.on('pageerror', error => errors.push(error.message));
        await page.setViewport({ width: 1280, height: 800 });
        await page.evaluateOnNewDocument(() => {
            for (const campaign of ['variant', 'original']) for (const key of ['difficulty-2', ...['normal', 'elephant', 'duck', 'spring', 'scissors', 'rope', 'lock', 'bomb', 'timer_bomb', 'cage'].map(kind => `meet-${kind}`)]) localStorage.setItem(`pig3d.intro.${campaign}.${key}`, '1');
        });
        async function ready() { await page.waitForFunction(() => document.getElementById('startupScreen')?.dataset.phase === 'ready', { timeout: 90000 }); }
        async function hidden() { await page.waitForFunction(() => document.getElementById('startupScreen')?.hidden && window.__pigGame?.getState().playing, { timeout: 90000 }); }
        async function visit(query = '?view=2d') { await page.goto(origin + query); await ready(); }
        async function get() { return page.evaluate(() => window.__pigGame.getState()); }
        async function pause(ms) { await new Promise(resolve => setTimeout(resolve, ms)); }

        // 故意扣住主脚本和两张样式表：关键隐藏规则必须在模块执行前生效。
        const delayed = [];
        let hold = true;
        await page.setRequestInterception(true);
        function holdStartup(request) {
            if (hold && /\/(app\.mjs|style\.css|startup\.css)\?/.test(request.url())) delayed.push(request);
            else request.continue();
        }
        page.on('request', holdStartup);
        const loading = page.goto(origin + '?view=2d');
        await page.waitForSelector('#startupScreen');
        assert.deepEqual(await page.evaluate(() => ({ phase: document.getElementById('startupScreen').dataset.phase,
            app: getComputedStyle(document.querySelector('.app')).visibility, scene: getComputedStyle(document.getElementById('scene3d')).visibility,
            disabled: [...document.querySelectorAll('[data-start]')].every(button => button.disabled) })),
        { phase: 'loading', app: 'hidden', scene: 'hidden', disabled: true });
        hold = false; for (const request of delayed) await request.continue();
        await loading; await ready();
        await page.setRequestInterception(false);
        page.off('request', holdStartup);
        assert.equal(await page.$eval('#startupContinue', el => el.disabled), true);
        assert.deepEqual(await page.$$eval('[data-start]', buttons => buttons.map(el => el.textContent)), ['开启旅途', '继续旅途', '迷途工坊']);
        assert.match(await page.title(), /迷途咩/);
        assert.deepEqual(await page.$eval('img.startup-art', image => [image.complete, image.naturalWidth, image.naturalHeight]),
            [true, 1344, 756], '静态首帧使用当前小羊少女立绘，和动画的画幅相同');
        await page.waitForSelector('canvas.startup-spine:not([hidden])');
        assert.deepEqual(await page.$eval('.startup-spine', canvas => [canvas.width, canvas.height,
            getComputedStyle(canvas).pointerEvents, canvas.getAttribute('aria-hidden')]), [1344, 756, 'none', 'true']);
        assert.equal(await page.$('#levelIntro'), null, '选择入口前不创建介绍卡');
        assert.equal(await page.evaluate(() => localStorage.getItem('pig3d.checkpoint.v1')), null, '预加载不写存档');
        for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
            await page.setViewport(viewport);
            const outside = await page.$$eval('.startup-brand,.startup-message,[data-start]', elements => elements.filter(el => {
                const r = el.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1 || el.scrollWidth > el.clientWidth + 1;
            }).map(el => el.id || el.className));
            assert.deepEqual(outside, [], JSON.stringify(viewport));
            const layout = await page.evaluate(() => {
                const [image, canvas] = [...document.querySelectorAll('.startup-art')].map(element => {
                    const { x, y, width, height } = element.getBoundingClientRect();
                    const { objectFit, objectPosition } = getComputedStyle(element);
                    return [x, y, width, height, objectFit, objectPosition];
                });
                // 把原稿上眼睛与挥手的活动范围投影到当前视口，检查矮横屏标题。
                const s = Math.max(innerWidth / 1344, innerHeight / 756);
                const wide = innerWidth / innerHeight >= 1.5;
                const x = (innerWidth - 1344 * s) * (wide ? 0.86 : 0.45), y = (innerHeight - 756 * s) * 0.14;
                const title = document.querySelector('.startup-brand').getBoundingClientRect();
                const clear = title.bottom < y + 190 * s || title.right < x + 512 * s || title.left > x + 727 * s;
                const mill = !wide || x + 1307 * s <= innerWidth;
                return { image, canvas, clear, mill };
            });
            assert.deepEqual(layout.canvas, layout.image);
            assert.deepEqual(layout.canvas.slice(-2), ['cover', viewport.width / viewport.height >= 1.5 ? '86% 14%' : '45% 14%']);
            assert.ok(layout.clear, '标题避开脸和手 ' + JSON.stringify(viewport));
            assert.ok(layout.mill, '宽横屏完整显示叶轮 ' + JSON.stringify(viewport));
            if (viewport.width === 1280 || viewport.width === 390) await page.screenshot({ path: `/tmp/mitu-startup-${viewport.width}.png` });
        }
        await page.setViewport({ width: 1100, height: 850 });
        await page.click('#startupNew'); await hidden();
        assert.equal(await page.$eval('.startup-spine', canvas => canvas.hidden), true);
        await page.click('#next'); await page.waitForFunction(() => window.__pigGame.getState().cursor === 1);
        const committed = await get();
        await page.reload(); await ready();
        assert.deepEqual((await get()).state, committed.state);
        assert.equal((await get()).cursor, 1);
        assert.equal((await get()).playing, false);
        await page.keyboard.press('ArrowRight'); assert.equal((await get()).cursor, 1);
        await page.click('#startupContinue'); await hidden();
        assert.deepEqual((await get()).state, committed.state);
        const checkpoint = await page.evaluate(() => localStorage.getItem('pig3d.checkpoint.v1'));
        await visit('?level=2&view=2d');
        assert.equal((await get()).level.id, 2);
        assert.equal((await get()).cursor, 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('pig3d.checkpoint.v1')), checkpoint, '打开其他目标未选择前不覆盖进度');
        await page.click('#startupNew'); await hidden();
        assert.equal((await get()).level.id, 1, '开启旅途回到本套第一关');
        assert.equal((await get()).cursor, 0);
        await page.click('#nextLevelButton'); await page.waitForFunction(() => window.__pigGame?.getState().level.id === 2); await hidden();
        await page.reload(); await ready();

        // 菜单直接进入编辑，空白起步，退出仍保持游戏暂停；之后恢复草稿。
        await page.evaluate(() => { localStorage.removeItem('pig3d.mapDraft.v1'); });
        await page.click('#startupEditor');
        await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        assert.equal(await page.$eval('.startup-spine', canvas => canvas.hidden), true);
        assert.equal(await page.evaluate(() => window.__pigEditor3d.getState().level.pigs.length), 0);
        assert.equal(await page.$eval('[data-mode="exit"]', el => el.textContent), '返回菜单');
        assert.equal((await get()).playing, false);
        await page.click('[data-mode="exit"]'); await ready();
        await page.waitForSelector('canvas.startup-spine:not([hidden])');
        const custom = { columns: 8, rows: 8, title: '迷途草稿', pigs: [{ id: 1, x: 0, y: 0, length: 2, direction: 'west', kind: 'normal' }], ducks: [], cages: [] };
        await page.evaluate(map => localStorage.setItem('pig3d.mapDraft.v1', JSON.stringify(map)), custom);
        await page.reload(); await ready(); await page.click('#startupEditor');
        await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        assert.equal(await page.$eval('#mapTitle', el => el.value), '迷途草稿');
        await page.click('#mapEditor [data-action="play"]'); await hidden();
        assert.equal((await get()).customLevel, true);
        assert.equal((await get()).level.title, '迷途草稿');
        assert.match(page.url(), /#map=1\./);
        await page.click('#workshopButton'); await page.click('[data-menu="editor"]');
        await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        await Promise.all([page.waitForNavigation(), page.click('#mapEditor [data-action="play"]')]);
        await hidden();
        assert.equal(await page.$('#mapEditor:not([hidden])'), null, '相同分享地址再次试玩也要退出编辑并重新初始化');
        assert.equal((await get()).level.title, '迷途草稿');
        await visit('?view=2d');
        assert.equal((await get()).customLevel, true, '普通地址继续自定义旅途');
        await page.click('#startupContinue'); await hidden();
        assert.match(page.url(), /#map=1\./, '恢复自定义目标时补回分享地址');
        await visit('?level=1&campaign=original&view=2d');
        assert.equal((await get()).campaign, 'original'); assert.equal((await get()).customLevel, false);

        // 菜单期间计时炸弹不倒数，进入后才运行；刷新精确恢复剩余秒数。
        const timerMap = { ...custom, title: '计时测试', pigs: [{ ...custom.pigs[0], kind: 'timer_bomb', timerSeconds: 100 }] };
        const timerUrl = await page.evaluate(async map => (await import('./share-codec.mjs?v=20261126c')).mapUrl(map), timerMap);
        await page.goto(timerUrl); await ready();
        await pause(2200); assert.equal((await get()).state.pigs[0].timerSeconds, 100);
        await page.click('#startupContinue'); await hidden();
        await page.waitForFunction(() => window.__pigGame.getState().state.pigs[0].timerSeconds < 100);
        await page.reload(); await ready(); const seconds = (await get()).state.pigs[0].timerSeconds;
        assert.ok(seconds < 100 && seconds > 90);
        await pause(1200); assert.equal((await get()).state.pigs[0].timerSeconds, seconds);

        // 损坏记录安全退回关卡起点。
        await page.evaluate(() => localStorage.setItem('pig3d.checkpoint.v1', '{'));
        await visit('?level=2&view=2d'); assert.match(await page.$eval('#startupMessage', el => el.textContent), /无法恢复/);
        await page.click('#startupContinue'); await hidden(); assert.equal((await get()).cursor, 0);
        assert.deepEqual(errors, []);

        const fallback = await browser.newPage();
        await fallback.bringToFront();
        await fallback.evaluateOnNewDocument(() => {
            Storage.prototype.getItem = () => { throw new Error('storage disabled'); };
            Storage.prototype.setItem = () => { throw new Error('storage disabled'); };
            const get = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(type, ...args) { return /webgl/.test(type) ? null : get.call(this, type, ...args); };
        });
        await fallback.goto(origin);
        await fallback.waitForFunction(() => document.getElementById('startupScreen')?.dataset.phase === 'ready');
        assert.equal(await fallback.$eval('#startupContinue', el => el.disabled), true);
        await fallback.click('#startupNew');
        await fallback.waitForFunction(() => document.getElementById('startupScreen').hidden);
        assert.equal(await fallback.evaluate(() => document.body.classList.contains('mode-3d')), false);
        await fallback.close();

        let abortData = true;
        const failure = await browser.newPage();
        await failure.bringToFront();
        await failure.setRequestInterception(true);
        failure.on('request', request => { if (abortData && /level-1\.json/.test(request.url())) request.abort(); else request.continue(); });
        await failure.goto(origin + '?level=1&view=2d');
        await failure.waitForFunction(() => document.getElementById('startupScreen')?.dataset.phase === 'error');
        assert.equal(await failure.$eval('.app', el => getComputedStyle(el).visibility), 'hidden');
        abortData = false;
        await Promise.all([failure.waitForNavigation(), failure.click('#startupRetry')]);
        await failure.waitForFunction(() => document.getElementById('startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        await failure.close();
    } finally { await closeBrowser(browser); server.kill('SIGTERM'); }
});

test('Spine 默认播放与系统偏好独立，支持延迟到达、返回菜单、页面隐藏和图集失败', { timeout: 120000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const puppeteer = require('puppeteer-core');
    const port = 22600 + Math.floor(Math.random() * 300);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
        browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
        const page = await browser.newPage(), errors = [], requests = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.evaluateOnNewDocument(() => {
            localStorage.setItem('pig3d.intro.variant.meet-normal', '1');
            const warn = console.warn;
            console.warn = (...args) => {
                if (String(args[0]).includes('启动动画不可用')) window.artFallback = true;
                warn(...args);
            };
            // 只数装饰画布的整幅背景绘制，不把游戏和 UI 纹理算进来。
            window.artFrames = 0;
            const draw = CanvasRenderingContext2D.prototype.drawImage;
            CanvasRenderingContext2D.prototype.drawImage = function(...args) {
                if (this.canvas.matches('.startup-spine') && args[3] === 1344 && args[4] === 756) window.artFrames++;
                return draw.apply(this, args);
            };
        });
        const ready = () => page.waitForSelector('#startupScreen[data-phase="ready"] #startupNew:enabled');
        const entered = () => page.waitForFunction(() => document.getElementById('startupScreen').hidden && window.__pigGame?.getState().playing);
        const motion = value => page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value }]);
        const frames = () => page.evaluate(() => window.artFrames);
        async function stopped() {
            await page.waitForSelector('canvas.startup-spine[hidden]');
            const count = await frames();
            await new Promise(resolve => setTimeout(resolve, 180));
            assert.equal(await frames(), count, '隐藏后不得继续绘制');
            return count;
        }
        let delay = true, broken = false;
        await page.setRequestInterception(true);
        page.on('request', request => {
            const path = new URL(request.url()).pathname;
            if (/startup-spine\.mjs|pasture-v1\./.test(path)) requests.push(path);
            if (delay && path.endsWith('pasture-v1.webp')) return;
            if (broken && path.endsWith('pasture-v1.atlas')) return request.respond({ status: 503 });
            return request.continue();
        });
        await motion('reduce');
        const texture = page.waitForRequest(request => request.url().endsWith('pasture-v1.webp'));
        await page.goto(`http://127.0.0.1:${port}/?view=2d`, { waitUntil: 'domcontentloaded' });
        await ready();
        await page.waitForSelector('img.startup-art', { visible: true });
        await page.click('#startupNew'); await entered();
        delay = false;
        await (await texture).continue();
        await page.waitForFunction(() => document.querySelector('.startup-spine').width === 1344);
        assert.equal(await stopped(), 0, '迟到的资源不能在游戏中开启动画');
        await page.click('#pauseButton'); await page.click('[data-game="menu"]'); await ready();
        await page.waitForFunction(() => window.artFrames > 1);
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        const beforeShow = await stopped();
        await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
        await page.waitForFunction(count => window.artFrames > count, {}, beforeShow);
        for (const preference of ['no-preference', 'reduce']) {
            await motion(preference);
            await page.waitForFunction(count => window.artFrames > count + 1 &&
                !document.querySelector('.startup-spine').hidden, {}, await frames());
        }
        assert.equal(requests.length, 4, '返回菜单和切换偏好应复用模块及三份资源');

        // 系统已开启“减少动态效果”时，刷新仍自动播放。缺失图集则回退原图。
        await page.reload(); await ready();
        await page.waitForFunction(() => window.artFrames > 1 && !document.querySelector('.startup-spine').hidden);
        broken = true;
        await page.reload(); await ready();
        await page.waitForFunction(() => window.artFallback);
        await page.waitForSelector('img.startup-art', { visible: true });
        assert.equal(await stopped(), 0);
        await page.click('#startupContinue'); await entered();
        assert.deepEqual(errors, []);
    } finally { await closeBrowser(browser); server.kill('SIGTERM'); }
});

test('默认三维首帧就绪后显示菜单，编辑复用主画布，退出后再开始', { timeout: 180000 }, async t => {
    if (!existsSync('/usr/bin/chromium')) { t.skip('需要 Chromium'); return; }
    const puppeteer = require('puppeteer-core'), port = 23000 + Math.floor(Math.random() * 300);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    let browser;
    try {
        await new Promise(resolve => server.stdout.once('data', resolve));
        browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
        const page = await browser.newPage(); await page.setViewport({ width: 1000, height: 760 });
        await page.goto(`http://127.0.0.1:${port}/`);
        await page.waitForFunction(() => document.getElementById('startupScreen')?.dataset.phase === 'ready', { timeout: 90000 });
        assert.equal(await page.evaluate(() => window.__pig3d.ready), true);
        const phase = await page.evaluate(() => { window.startupCanvas = document.querySelector('#scene3d canvas'); return window.__pig3d.dayPhase; });
        await new Promise(resolve => setTimeout(resolve, 1300));
        assert.equal(await page.evaluate(() => window.__pig3d.dayPhase), phase, '菜单期间三维环境暂停');
        await page.click('#startupEditor'); await page.waitForFunction(() => window.__pigEditor3d?.ready, { timeout: 90000 });
        assert.equal(await page.evaluate(() => document.querySelector('#scene3d canvas') === window.startupCanvas), true);
        await page.click('[data-mode="exit"]');
        await page.waitForFunction(() => document.getElementById('startupScreen').dataset.phase === 'ready');
        assert.equal(await page.evaluate(() => window.__pigGame.getState().playing), false);
        await page.click('#startupNew'); await page.waitForFunction(() => document.getElementById('startupScreen').hidden);
        assert.equal(await page.evaluate(() => document.querySelector('#scene3d canvas') === window.startupCanvas && window.__pigGame.getState().playing), true);
        // 首次进入第 1 关时介绍弹窗优先，关闭后才在三维教学提示旁显示半身像。
        await page.waitForSelector('#levelIntro[open]');
        assert.equal(await page.$('.guide-portrait:not([hidden])'), null);
        await page.click('#introContinue');
        await page.waitForSelector('.guide-portrait:not([hidden])', { visible: true });
        assert.equal(await page.evaluate(() => document.querySelector('.startup-spine').hidden &&
            document.querySelector('[data-ui="guide-banner"]').textContent.includes('高亮小羊') &&
            document.querySelectorAll('#scene3d canvas').length === 1), true);
        // 竖屏教学羊靠近暂停区，整组改在羊下方显示。人物始终从框外左上方探出。
        await page.setViewport({ width: 390, height: 844 });
        await page.waitForFunction(() => {
            const guide = document.querySelector('.hud-guide[data-side="below"]');
            if (!guide) return false;
            const point = window.__pig3d.screenOf(window.__pigGame.getState().level.steps[0].id);
            const art = guide.querySelector('.guide-portrait').getBoundingClientRect();
            const label = guide.querySelector('[data-ui="guide-text"]').getBoundingClientRect();
            return art.top > point.y && Math.abs(art.left + art.width * 0.6 - point.x) < 2 &&
                Math.abs(art.bottom - label.top) < 2 && art.left >= label.left && art.left - label.left < 9;
        }, { timeout: 45000 });
    } finally { await closeBrowser(browser); server.kill('SIGTERM'); }
});
