const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'dist/pig-minigame');

test('真实 WebGL 小游戏自动继续、切关过渡/取消、环境、暂停与小屏布局', { timeout: 420000 }, async t => {
    await promisify(execFile)(process.execPath, ['scripts/build-pig-minigame.mjs'], { cwd: root });
    const server = http.createServer(async (req, res) => {
        try { const name = new URL(req.url, 'http://localhost').pathname; const file = path.join(output, name === '/' ? 'index.html' : name.slice(1));
            const bytes = await fs.readFile(file); res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream'); res.end(bytes);
        } catch (_) { res.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
    const evidence = process.env.PIG_TEST_EVIDENCE_DIR || '/home/as/.cache/pig-minigame-transition-20261127'; await fs.mkdir(evidence, { recursive: true });
    const userDataDir = await fs.mkdtemp(path.join(evidence, 'chromium-'));
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, protocolTimeout: 180000, userDataDir, env: { ...process.env, TMPDIR: '/home/as/.cache' },
        args: ['--no-sandbox', '--disable-http2', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    t.after(async () => {
        // 本机SwiftShader偶尔在关闭GPU进程时挂起，限定本测试浏览器的退出时间。
        const shutdown = setTimeout(() => browser.process()?.kill('SIGKILL'), 5000);
        try { await browser.close(); } finally { clearTimeout(shutdown); }
    });
    const page = await browser.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(60000);
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    const url = `http://127.0.0.1:${server.address().port}/`;
    await page.goto(url, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__mituMini, { timeout: 120000 });
    async function click(label) {
        const b = await page.evaluate(label => window.__mituMini.controls().find(b => b.label === label && b.enabled), label);
        assert.ok(b, '可点击控件：' + label); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    }
    await click('出发吧');
    // 正午附近RGB可能连续多帧相同，等待一次实际配色更新，不强迫重复上传同色纹理。
    const automatic = await page.evaluate(() => __mituMini.diagnostics().uiTheme);
    await page.waitForFunction(count => __mituMini.diagnostics().uiTheme.renders > count, { timeout: 90000 }, automatic.renders);
    const progressed = await page.evaluate(() => __mituMini.diagnostics());
    await fs.writeFile(path.join(evidence, 'time-progress.json'), JSON.stringify({ automatic, progressed: { ui: progressed.uiTheme, environment: progressed.environment } }, null, 2));
    assert.ok(progressed.uiTheme.phase > automatic.phase);
    assert.equal(progressed.uiTheme.generated, automatic.generated, '时间变化不重算水彩材质');
    assert.ok(Math.abs(progressed.uiTheme.phase - progressed.environment.dayPhase) < .003, 'UI与实际场景时间同步');
    assert.ok(Math.abs(progressed.uiTheme.phase * 48 - Math.round(progressed.uiTheme.phase * 48)) > 1e-6, 'UI不采用48档量化');
    const point = await page.evaluate(() => window.__mituMini.project(1)); await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => window.__mituMini.getState().steps === 1);
    await page.reload({ waitUntil: 'load', timeout: 120000 }); await page.waitForFunction(() => window.__mituMini, { timeout: 120000 });
    assert.equal(await page.evaluate(() => window.__mituMini.getState().steps), 1);
    assert.equal(await page.evaluate(() => window.__mituMini.getState().overlay), null);
    await page.evaluate(() => { window.savedRenderer = window.__mituMini.renderer; window.savedCamera = window.__mituMini.camera; window.savedCanvas = document.querySelector('canvas'); });
    await page.evaluate(() => {
        window.motionFrames = []; window.freezeCheck = null;
        function sample() {
            const state = __mituMini.getState(), transition = __mituMini.diagnostics().transition;
            if (transition.phase !== 'idle') motionFrames.push({ ...transition, paused: state.paused, intro: Boolean(state.intro) });
            if (!freezeCheck && transition.phase === 'out') {
                freezeCheck = { before: transition.elapsed };
                Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange'));
                setTimeout(() => {
                    freezeCheck.after = __mituMini.diagnostics().transition.elapsed;
                    Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange'));
                }, 220);
            }
            window.motionProbe = requestAnimationFrame(sample);
        }
        sample();
    });
    await click('关卡'); await click('2');
    await page.waitForFunction(() => __mituMini.getState().level.id === 2 && !__mituMini.getState().transitioning && __mituMini.getState().intro);
    const motion = await page.evaluate(() => { cancelAnimationFrame(motionProbe); return { frames: motionFrames, frozen: freezeCheck }; });
    assert.ok(motion.frames.some(frame => frame.phase === 'out' && frame.scales.some(scale => scale > 0 && scale < 1)));
    assert.ok(motion.frames.some(frame => frame.phase === 'in' && frame.scales.some(scale => scale > 0 && scale < 1) && frame.particles > 0));
    assert.ok(motion.frames.some(frame => frame.phase === 'in' && frame.hud.opacity > 0 && frame.hud.opacity < 1));
    assert.ok(motion.frames.every(frame => frame.paused && !frame.intro && frame.particles <= 10 && frame.backgroundScale.every(scale => scale === 1)));
    assert.equal(motion.frozen.before, motion.frozen.after); await click('出发吧');

    // 从真实Canvas控件触发，在实际out/in帧内改选，验证旧finally不会重置新流程。
    for (const phase of ['out', 'in']) {
        await page.evaluate(phase => {
            window.cancelledPhase = null;
            function tap(label) {
                const b = __mituMini.controls().find(b => b.label === label && b.enabled);
                document.querySelector('canvas').dispatchEvent(new MouseEvent('click', { clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 }));
            }
            function probe() {
                if (__mituMini.diagnostics().transition.phase === phase) { tap('关卡'); tap('4'); cancelledPhase = phase; return; }
                requestAnimationFrame(probe);
            }
            probe();
        }, phase);
        await click('关卡'); await click('3');
        await page.waitForFunction(() => cancelledPhase && __mituMini.getState().level.id === 4 && !__mituMini.getState().transitioning);
        if (await page.evaluate(() => Boolean(__mituMini.getState().intro))) await click('出发吧');
        assert.ok(await page.evaluate(() => __mituMini.diagnostics().transition.scales.every(scale => scale === 1)));
    }
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await click('关卡'); await click('2'); await page.waitForFunction(() => __mituMini.getState().level.id === 2 && !__mituMini.getState().transitioning);
    const reduced = await page.evaluate(() => __mituMini.diagnostics().transition);
    assert.equal(reduced.particles, 0); assert.ok(reduced.scales.every(scale => scale === 1));
    await fs.writeFile(path.join(evidence, 'motion.json'), JSON.stringify({ motion, reduced, errors }, null, 2));
    assert.deepEqual(await page.evaluate(() => [location.href, savedRenderer === __mituMini.renderer, savedCamera === __mituMini.camera, savedCanvas === document.querySelector('canvas'), document.querySelectorAll('canvas').length]), [url, true, true, true, 1]);
    await click('看广告 · 解锁答案'); assert.equal(await page.evaluate(() => __mituMini.getState().answerUnlocked), false);
    await click('Ⅱ 暂停'); assert.equal(await page.evaluate(() => __mituMini.getState().paused), true);
    const pausedTheme = await page.evaluate(() => ({ phase: __mituMini.diagnostics().environment.dayPhase, renders: __mituMini.diagnostics().uiTheme.renders }));
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 800)));
    assert.deepEqual(await page.evaluate(() => ({ phase: __mituMini.diagnostics().environment.dayPhase, renders: __mituMini.diagnostics().uiTheme.renders })), pausedTheme, '暂停时相位与HUD纹理上传同时停止');
    await click('继续旅途');
    await click('环境'); await click('冬'); await click('雨'); await click('夜'); await click('返回牧场');
    assert.deepEqual(await page.evaluate(() => { const e = __mituMini.diagnostics().environment; return [e.season, e.weather, e.timeSlot]; }), ['winter', 'rain', 'night']);
    for (const [width, height] of [[390, 844], [320, 568], [844, 390], [1280, 900]]) {
        await page.setViewport({ width, height });
        // 软件 WebGL 的 resize 在繁忙帧之后提交，等待真正的画布尺寸，不能只固定睡眠。
        await page.waitForFunction((width, height) => {
            const canvas = document.querySelector('canvas');
            return canvas.width === width && canvas.height === height && __mituMini.controls().every(b => b.x + b.width <= width + 1 && b.y + b.height <= height + 1);
        }, { timeout: 30000 }, width, height);
        const controls = await page.evaluate(() => __mituMini.controls());
        for (const b of controls) { assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= width + 1 && b.y + b.height <= height + 1, JSON.stringify(b)); }
        await page.screenshot({ path: path.join(evidence, `${width}x${height}.png`) });
    }
    const manifest = JSON.parse(await fs.readFile(path.join(output, 'build-manifest.json')));
    assert.equal(manifest.levels.length, 108); assert.deepEqual(manifest.answerUnavailable, [118]); assert.ok(manifest.mainBytes < 4 * 1024 * 1024);
    assert.deepEqual(errors, []);
    const resources = [];
    await page.setViewport({ width: 390, height: 844 });
    // 等待小游戏resize回调更新Canvas和触区，避免使用上一视口的按钮坐标。
    await page.waitForFunction(() => document.querySelector('canvas').width === 390 && document.querySelector('canvas').height === 844);
    for (const id of [3, 2, 3, 2, 3, 2]) {
        await click('关卡'); await click(String(id)); await page.waitForFunction(id => __mituMini.getState().level.id === id && !__mituMini.getState().transitioning, {}, id);
        if (await page.evaluate(() => Boolean(__mituMini.getState().intro))) await click('出发吧');
        if (id === 2) resources.push(await page.evaluate(() => __mituMini.diagnostics()));
        await fs.writeFile(path.join(evidence, 'resources.json'), JSON.stringify(resources, null, 2));
    }
    assert.equal(new Set(resources.map(item => item.geometries)).size, 1); assert.equal(new Set(resources.map(item => item.textures)).size, 1);
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(evidence, 'browser.json'), JSON.stringify({ manifest, motion, reduced, resources, errors, diagnostics: await page.evaluate(() => __mituMini.diagnostics()) }, null, 2));
});
