'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdir, mkdtemp, writeFile } = require('node:fs/promises');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

test('真实 HUD 无滚动条、物件/粒子过渡、两阶段取消和低动态偏好', { timeout: 420000 }, async t => {
    const out = '/home/as/.cache/pig-transition-20261127'; await mkdir(out, { recursive: true });
    const profile = await mkdtemp(path.join(out, 'chromium-'));
    const port = 23600 + Math.floor(Math.random() * 400);
    const server = spawn(process.execPath, ['scripts/serve-pig-level.js'], { env: { ...process.env, PIG_LEVEL_PORT: String(port) }, stdio: 'pipe' });
    t.after(() => server.kill());
    await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); });
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true,
        userDataDir: profile, env: { ...process.env, TMPDIR: profile }, protocolTimeout: 90000,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    t.after(() => browser.close());
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await require('./pig-intro-fixture.cjs')(page);
    await page.setViewport({ width: 1100, height: 850 });
    await page.goto(`http://127.0.0.1:${port}/?level=1&campaign=variant`);
    await page.waitForFunction(() => window.__pig3d?.ready && __pigGame.getState().playing && !__pigGame.getState().paused, { timeout: 90000 });
    const url = page.url(), identity = await page.evaluate(() => __pig3d.getSceneIdentity());
    const at = id => page.waitForFunction(id => __pigGame.getState().level.id === id && !__pigGame.getState().paused && __pig3d.getTransitionState().phase === 'idle', { timeout: 90000 }, id);
    async function select(id) { await page.select('#levelSelect', String(id)); await at(id); }
    // 每帧采样确认实际有中间比例、错峰和粒子，而不只检查最终关号。
    await page.evaluate(() => {
        window.transitionFrames = [];
        function probe() {
            const state = __pig3d.getTransitionState();
            if (state.phase !== 'idle') transitionFrames.push({ ...state, paused: __pigGame.getState().paused });
            window.transitionProbe = requestAnimationFrame(probe);
        }
        probe();
    });
    await select(2);
    const frames = await page.evaluate(() => transitionFrames);
    assert.ok(frames.some(frame => frame.phase === 'out' && frame.scales.some(scale => scale > 0 && scale < 1)));
    assert.ok(frames.some(frame => frame.phase === 'in' && frame.scales.some(scale => scale > 0 && scale < 1)));
    assert.ok(frames.some(frame => frame.phase === 'in' && frame.particles > 0));
    assert.ok(frames.every(frame => frame.paused && frame.backgroundScale.every(scale => scale === 1)));
    await page.evaluate(() => cancelAnimationFrame(transitionProbe));

    // 预热后不依赖网络时延，在真实 out/in 帧内直接触发另一次选关。
    for (const phase of ['out', 'in']) {
        await page.evaluate(phase => {
            window.cancelTriggered = false;
            function probe() {
                if (__pig3d.getTransitionState().phase === phase) {
                    const select = document.getElementById('levelSelect'); select.value = '4';
                    cancelTriggered = true; select.dispatchEvent(new Event('change')); return;
                }
                requestAnimationFrame(probe);
            }
            probe();
        }, phase);
        await page.select('#levelSelect', '3');
        await page.waitForFunction(() => cancelTriggered, { timeout: 30000 }); await at(4);
        const state = await page.evaluate(() => __pig3d.getTransitionState());
        assert.ok(state.scales.every(scale => scale === 1));
        await select(2);
    }
    assert.equal(page.url(), url);
    assert.deepEqual(await page.evaluate(() => __pig3d.getSceneIdentity()), identity);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await select(5);
    const reduced = await page.evaluate(() => __pig3d.getTransitionState());
    assert.equal(reduced.particles, 0); assert.ok(reduced.scales.every(scale => scale === 1));

    const bounds = [];
    for (const [width, height] of [[320, 568], [390, 844], [568, 320], [844, 390], [1280, 800]]) {
        await page.setViewport({ width, height });
        const value = await page.evaluate(() => {
            const top = document.querySelector('.hud-top'), title = document.querySelector('.hud-level-title');
            const r = top.getBoundingClientRect();
            return { width: innerWidth, height: innerHeight, scrollbar: getComputedStyle(top).scrollbarWidth,
                titleOverflow: getComputedStyle(title).overflowY,
                inside: [...top.querySelectorAll('button')].every(button => {
                    const b = button.getBoundingClientRect(); return b.left >= r.left && b.right <= r.right + 1 && b.top >= r.top && b.bottom <= r.bottom + 1;
                }) };
        });
        assert.equal(value.scrollbar, 'none'); assert.equal(value.titleOverflow, 'hidden'); assert.ok(value.inside, JSON.stringify(value)); bounds.push(value);
        await page.screenshot({ path: path.join(out, `hud-${width}x${height}.png`) });
    }
    // 自定义长标题仍保留完整文本可访问，矮横屏不产生标题滚动条。
    await page.evaluate(() => {
        const title = document.querySelector('.hud-level-title'); title.textContent = title.title = '春日迷路的小猪和伙伴们一起寻找回家的方向'.repeat(3);
    });
    await page.setViewport({ width: 568, height: 320 });
    assert.equal(await page.$eval('.hud-level-title', el => getComputedStyle(el).overflowY), 'hidden');
    assert.deepEqual(errors, []);
    await writeFile(path.join(out, 'result.json'), JSON.stringify({ frames, reduced, bounds, errors }, null, 2));
});
