'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

test('网页 2D/3D 原地切关、请求竞争、失败保留、刷新继续与地图资源释放', { timeout: 420000 }, async t => {
    const evidence = '/home/as/.cache/pig-web-navigation-20261127';
    await mkdir(evidence, { recursive: true });
    const profile = await mkdtemp(path.join(evidence, 'chromium-'));
    const port = 23000 + Math.floor(Math.random() * 500);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], {
        env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe'
    });
    t.after(() => server.kill());
    await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true,
        userDataDir: profile, env: { ...process.env, TMPDIR: profile }, protocolTimeout: 120000,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    t.after(() => browser.close());
    const page = await browser.newPage(), origin = `http://127.0.0.1:${port}/`, errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewport({ width: 1100, height: 850 });
    // 导航/存档/资源回归与动效帧采样分开，普通缩放及中途取消由 pig-transition-browser 覆盖。
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.evaluateOnNewDocument(() => {
        for (const campaign of ['variant', 'original']) for (const key of ['difficulty-2',
            ...['normal', 'elephant', 'duck', 'spring', 'scissors', 'rope', 'lock', 'bomb', 'timer_bomb', 'cage'].map(kind => `meet-${kind}`)]) {
            localStorage.setItem(`pig3d.intro.${campaign}.${key}`, '1');
        }
        const interval = window.setInterval;
        window.gameIntervals = 0;
        window.setInterval = function (fn, delay, ...args) {
            if (delay === 250) window.gameIntervals++;
            return interval(fn, delay, ...args);
        };
    });
    const get = () => page.evaluate(() => __pigGame.getState());
    const ready = () => page.waitForFunction(() => document.getElementById('startupScreen').dataset.phase === 'ready', { timeout: 90000 });
    const at = id => page.waitForFunction(id => window.__pigGame?.getState().level.id === id && !__pigGame.getState().paused, { timeout: 90000 }, id);
    const select = async id => { await page.select('#levelSelect', String(id)); await at(id); };
    // 时钟扇区共用外框，落点必须取扇区文字，不能点击外框中心。
    const clickHud = name => page.click(`[data-ui="${name}"]` + (/^(season|weather|time)-/.test(name) ? ' .dial-label' : ''));
    const report = {};

    await t.test('二维导航、真实介绍、最后请求优先与失败恢复', async () => {
        const url = origin + '?level=1&campaign=variant&view=2d';
        await page.goto(url); await ready(); await page.click('#startupContinue'); await at(1);
        await page.evaluate(() => { window.navigationSentinel = {}; window.savedSentinel = navigationSentinel; localStorage.removeItem('pig3d.intro.variant.difficulty-2'); });
        let navigations = 0;
        const onNavigation = frame => { if (frame === page.mainFrame()) navigations++; };
        page.on('framenavigated', onNavigation);
        await page.click('#nextLevelButton'); await page.waitForSelector('#levelIntro[open]');
        assert.equal((await get()).level.id, 2);
        assert.match(await page.$eval('#introTitle', el => el.textContent), /难度提升/);
        await page.click('#introContinue'); await at(2);
        await page.click('#nextLevelButton'); await at(3);
        await page.click('#prevLevelButton'); await at(2);
        await select(118); assert.equal((await get()).cursor, null);
        assert.equal(await page.$eval('#nextLevelButton', el => el.disabled), true);
        await page.click('#prevLevelButton'); await at(117);
        await select(2); await page.click('#next');
        await select(3);
        await new Promise(resolve => setTimeout(resolve, 800));
        assert.equal((await get()).cursor, 0, '切图取消前关未提交动画');
        assert.equal(await page.$eval('#undo', el => el.disabled), true);
        // 让旧请求忽略 AbortSignal 并延迟返回，验证代次检查能挡住真正迟到的结果。
        await page.evaluate(() => {
            window.savedFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (String(url).includes('level-6.json')) return new Response('', { status: 503 });
                if (!String(url).includes('level-4.json')) return savedFetch(url, options);
                const response = await savedFetch(url);
                await new Promise(resolve => { window.releaseOldLevel = resolve; });
                return response;
            };
        });
        await page.select('#levelSelect', '4'); await page.waitForFunction(() => typeof releaseOldLevel === 'function');
        assert.equal((await get()).paused, true);
        await select(5); await page.evaluate(() => releaseOldLevel());
        await new Promise(resolve => setTimeout(resolve, 200)); assert.equal((await get()).level.id, 5);
        const oldState = (await get()).state;
        await page.select('#levelSelect', '6');
        await page.waitForFunction(() => !__pigGame.getState().paused && document.getElementById('status').textContent.includes('加载失败'));
        assert.deepEqual((await get()).state, oldState);
        assert.equal(await page.$eval('#levelSelect', el => el.value), '5');
        await page.evaluate(() => { window.fetch = savedFetch; });
        await select(2); await page.click('#next');
        await page.waitForFunction(() => __pigGame.getState().cursor === 1);
        const checkpoint = await get();
        assert.deepEqual(await page.evaluate(() => [location.href, navigationSentinel === savedSentinel, gameIntervals]), [url, true, 1]);
        assert.equal(navigations, 0); page.off('framenavigated', onNavigation);
        await page.reload(); await ready();
        assert.equal((await get()).level.id, 2, '旧 URL level=1 不覆盖本标签页最近内部目标');
        assert.deepEqual((await get()).state, checkpoint.state);
        assert.equal((await get()).playing, false);
        await page.click('#startupContinue'); await at(2);
        // 新开外链仍以明确目标为准，即使目标与上一个入口 URL 完全一致。
        await page.goto(url); await ready(); assert.equal((await get()).level.id, 1);
        report.twoD = { navigations, reloadLevel: 2, externalLevel: 1 };
    });

    await t.test('三维复用渲染对象、环境、通关入口、版本切换及资源稳定', async () => {
        const url = origin + '?level=1&campaign=variant';
        await page.goto(url); await ready(); await page.click('#startupContinue'); await at(1);
        await page.waitForFunction(() => window.__pig3d?.ready, { timeout: 90000 });
        await page.evaluate(() => { window.savedCanvas = document.querySelector('#scene3d canvas'); window.savedHud = document.querySelector('.game-hud'); });
        const identity = await page.evaluate(() => __pig3d.getSceneIdentity());
        await clickHud('settings-toggle'); await clickHud('quality-low');
        await clickHud('season-winter'); await clickHud('weather-rain'); await clickHud('time-night'); await clickHud('clock-cycle');
        await clickHud('settings-close');
        assert.deepEqual(await page.evaluate(() => [__pig3d.preset.season, __pig3d.preset.weather, __pig3d.timeSlot]), ['winter', 'rain', 'night']);
        await page.evaluate(() => localStorage.removeItem('pig3d.intro.variant.difficulty-2'));
        await clickHud('level-next');
        await page.waitForSelector('#levelIntro[open]');
        await page.waitForFunction(() => __pig3d.getMapResources().renderedLevelId === 2, { timeout: 30000 });
        assert.equal((await get()).paused, true, '介绍期间绘制新关但保持暂停');
        await page.click('#introContinue'); await at(2);
        await clickHud('level-next'); await at(3);
        await clickHud('level-prev'); await at(2);
        await clickHud('level-picker'); await clickHud('pick-47'); await at(48);
        assert.equal(await page.evaluate(() => __pig3d.getActorCount()), (await get()).state.pigs.length);
        await clickHud('settings-toggle'); await clickHud('campaign-toggle');
        await page.waitForFunction(() => __pigGame.getState().campaign === 'original' && !__pigGame.getState().paused, { timeout: 90000 });
        await clickHud('settings-toggle'); await clickHud('campaign-toggle'); await at(48);
        assert.equal((await get()).campaign, 'variant');
        assert.deepEqual(await page.evaluate(() => [__pig3d.preset.season, __pig3d.preset.weather, __pig3d.timeSlot]), ['winter', 'rain', 'night']);
        // 反复切换包含鸭/笼/同编号不同模型的地图，在实际渲染后统计资源。
        const samples = [];
        for (const id of [61, 48, 61, 48, 61, 48]) {
            await select(id);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const data = await page.evaluate(() => __pig3d.getMapResources());
            assert.equal(data.cages, (await get()).level.cages?.length || 0);
            assert.equal(data.ducks, (await get()).state.ducks.length);
            if (id === 48) samples.push(data);
        }
        assert.ok(samples.at(-1).geometries <= samples[0].geometries + 2, JSON.stringify(samples));
        assert.ok(samples.at(-1).textures <= samples[0].textures + 2, JSON.stringify(samples));
        await select(1);
        // 通过真实步骤滑条触发结算，再点结算页的下一关。
        await page.$eval('[data-ui="slider"]', el => { el.value = el.max; el.dispatchEvent(new Event('input', { bubbles: true })); });
        await page.waitForSelector('[data-ui="modalBg"][open]');
        await clickHud('modal-btn2'); await at(2);
        await clickHud('pause'); await page.click('[data-game="menu"]'); await ready();
        await page.click('#startupNew'); await at(1);
        assert.equal((await get()).cursor, 0);
        assert.deepEqual(await page.evaluate(() => __pig3d.getSceneIdentity()), identity);
        assert.deepEqual(await page.evaluate(() => [location.href, savedCanvas === document.querySelector('#scene3d canvas'),
            savedHud === document.querySelector('.game-hud'), document.querySelectorAll('#scene3d canvas').length, gameIntervals]), [url, true, true, 1, 1]);
        await page.setViewport({ width: 390, height: 844 });
        await clickHud('level-next'); await at(2);
        await page.screenshot({ path: path.join(evidence, 'portrait.png') });
        report.threeD = { identity, samples, url };
    });
    assert.deepEqual(errors, []);
    await writeFile(path.join(evidence, 'result.json'), JSON.stringify({ ...report, errors }, null, 2));
});
