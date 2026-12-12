'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('puppeteer-core');
const root = process.env.AASC_MMD_TEST_WEB_ROOT || path.resolve(__dirname, '../3rd/mmd-ar-test/web-dist');

test('MMD-AR真实米娅同一内置IK模板，抬手/重心切换/屈膝及脚锚定、暂停与取消', {
    timeout: 210000, skip: !fs.existsSync('/usr/bin/chromium') || !fs.existsSync(path.join(root, 'index.html'))
}, async () => {
    const errors = [];
    const server = http.createServer((request, response) => {
        const relative = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).slice(1) || 'index.html';
        // 只提供独立页原始文件，防止测试替换正式模块后掩盖实际装配错误。
        const directory = root, file = path.resolve(directory, relative);
        if (!file.startsWith(directory + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            response.writeHead(404).end(); return;
        }
        response.setHeader('Content-Type', { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html',
            '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' }[path.extname(file)] || 'application/octet-stream');
        fs.createReadStream(file).pipe(response);
    });
    let browser;
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true,
            ignoreDefaultArgs: ['--disable-dev-shm-usage'], args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'] });
        const page = await browser.newPage(); await page.setViewport({ width: 540, height: 640 });
        page.on('pageerror', error => errors.push(error.message));
        await page.evaluateOnNewDocument(() => {
            localStorage.setItem('aasc.mmdArTest.render.v1', JSON.stringify({ canvasScale: 0.25, taaEnabled: false }));
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.DisplayMmd?.setLighting);
        await page.evaluate(() => window.DisplayMmd.setLighting({ pmxAoEnabled: false, keyShadowEnabled: false, shadowSource: 'none' }));
        await page.waitForFunction(() => window.DisplayMmd?.getHumanInterface()?.getState().ready, { timeout: 125000 });
        // 从实际按钮启动，覆盖独立页目录、回复播放器和按需加载路径。
        const templates = await page.evaluate(() => {
            const h = window.DisplayMmd.getHumanInterface();
            const buttons = [...document.querySelectorAll('[data-builtin-actions] [data-advanced]')];
            return buttons.map(button => JSON.parse(h.mpl.advancedSource({ name: button.dataset.advanced })).format);
        });
        assert.deepEqual(templates, Array(28).fill('ik-targets'));
        await page.evaluate(() => document.querySelector('[data-advanced="挥手"]').click());
        await page.waitForFunction(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().physics?.backend === 'wasm-simd');
        await page.waitForFunction(() => document.querySelector('#mmdArMplSource').value.trimStart().startsWith('{'));
        await page.evaluate(() => window.MmdArReplyPreview.stop());
        const initial = await page.evaluate(async () => {
            const h = window.DisplayMmd.getHumanInterface();
            window.DisplayMmd.setMotionPlaybackEnabled(false);
            const hand = h.getInteractiveIKState().controls.find(c => c.key === 'leftHand');
            const controls = h.getInteractiveIKState().controls.map(c => ({ key: c.key, position: c.achieved }));
            window.builtinClock = 0;
            const request = await h.perform({ action: '比心', duration: 4, strength: 0.7, owner: 'test:builtin',
                clock: () => window.builtinClock });
            return { y: hand.achieved[1], id: request.id, controls,
                source: JSON.parse(h.mpl.advancedSource({ name: '比心' })).format };
        });
        assert.equal(initial.source, 'ik-targets');
        await page.evaluate(() => { window.builtinClock = 1.52; });
        await page.waitForFunction(y => window.DisplayMmd.getHumanInterface().getInteractiveIKState().controls
            .find(c => c.key === 'leftHand').achieved[1] > y + 0.4, { timeout: 30000 }, initial.y);
        const held = await page.evaluate(id => window.DisplayMmd.getHumanInterface().getRequest(id).time, initial.id);
        await new Promise(resolve => setTimeout(resolve, 150));
        assert.equal(await page.evaluate(id => window.DisplayMmd.getHumanInterface().getRequest(id).time, initial.id), held);
        const baseline = Object.fromEntries(initial.controls.map(c => [c.key, c.position]));
        const height = baseline.head[1] - Math.min(baseline.leftFoot[1], baseline.rightFoot[1]);
        const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index])) * 1.6 / height;
        await page.waitForFunction(({ baseline, height }) => {
            const pelvis = window.DisplayMmd.getHumanInterface().getInteractiveIKState().controls.find(c => c.key === 'pelvis').achieved;
            return Math.hypot(...pelvis.map((value, index) => value - baseline[index])) * 1.6 / height > 0.002;
        }, { timeout: 30000 }, { baseline: baseline.pelvis, height });
        const sway = await page.evaluate(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().controls.map(c => ({ key: c.key, position: c.achieved })));
        for (const c of sway.filter(c => /Foot$/u.test(c.key))) assert.ok(distance(c.position, baseline[c.key]) < 0.012, c.key + '重心切换时滑动过大');
        await page.screenshot({ path: '/tmp/aasc-mmd-ar-builtin-ik.png' });
        assert.equal(await page.evaluate(id => {
            const h = window.DisplayMmd.getHumanInterface(); h.stop('test:builtin'); return h.getRequest(id).active;
        }, initial.id), false);
        const bounceId = await page.evaluate(async () => {
            const h = window.DisplayMmd.getHumanInterface(); window.builtinClock = 0;
            return (await h.perform({ action: '庆祝', duration: 4, strength: 0.7, owner: 'test:lower',
                clock: () => window.builtinClock })).id;
        });
        await page.evaluate(() => { window.builtinClock = 1.52; });
        await page.waitForFunction(({ baseline, height }) => {
            const knee = window.DisplayMmd.getHumanInterface().getInteractiveIKState().controls.find(c => c.key === 'leftKnee').achieved;
            return Math.hypot(...knee.map((value, index) => value - baseline[index])) * 1.6 / height > 0.003;
        }, { timeout: 30000 }, { baseline: baseline.leftKnee, height });
        const bounce = await page.evaluate(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().controls.map(c => ({ key: c.key, position: c.achieved })));
        for (const c of bounce.filter(c => /Foot$/u.test(c.key))) assert.ok(distance(c.position, baseline[c.key]) < 0.012, c.key + '屈膝时滑动过大');
        await page.screenshot({ path: '/tmp/aasc-mmd-ar-lowerbody-ik.png' });
        fs.writeFileSync('/tmp/aasc-mmd-ar-lowerbody-ik.json', JSON.stringify({ baseline, sway, bounce, height }, null, 2));
        assert.equal(await page.evaluate(id => {
            const h = window.DisplayMmd.getHumanInterface(); h.stop('test:lower'); return h.getRequest(id).active;
        }, bounceId), false);
        assert.deepEqual(await page.evaluate(async () => {
            const api = window.DisplayMmd.getHumanInterface();
            const panel = document.querySelector('#mmdArIKPanel');
            let rejected = false;
            try { await api.setInteractiveIKMode('ammo'); } catch { rejected = true; }
            return [panel.querySelector('[data-body="mode"]') === null,
                panel.querySelector('[data-body="backend"]').textContent, api.getInteractiveIKState().physics.backend, rejected];
        }), [true, 'WASM SIMD 全身 IK', 'wasm-simd', true]);
        assert.deepEqual(errors, []);
    } finally {
        server.closeAllConnections();
        // 避免软件渲染进程在所有断言结束后卡住，超时仅回收当前测试实例。
        const timer = setTimeout(() => browser?.process()?.kill('SIGKILL'), 5000);
        try { await browser?.close(); } finally { clearTimeout(timer); }
        await new Promise(resolve => server.close(resolve));
    }
});

test('独立页构建使用正式 IK 模块和同一份 WASM，所有共享依赖的指纹对应文件内容', async () => {
    const { stageSharedIK } = require('../3rd/mmd-ar-test/web-shared-ik-build');
    const { createHash } = require('node:crypto');
    const temp = await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(), 'mmd-shared-ik-'));
    const folder = path.join(temp, 'shared-ik');
    const digest = data => createHash('sha256').update(data).digest('hex').slice(0, 12);
    try {
        const adapt = await stageSharedIK(temp);
        const entry = ['web-human-interface.mjs', 'web-human-ik.mjs'].map(file =>
            adapt(fs.readFileSync(path.join(__dirname, '../3rd/mmd-ar-test', file), 'utf8'))).join('\n');
        assert.doesNotMatch(entry, /\.\.\/\.\.\/src\//u);
        for (const file of ['mmd-human-ik.mjs', 'mmd-reply-ik-gestures.mjs', 'mmd-ik-plan.mjs', 'mmd-human-mixer.mjs']) {
            assert.ok(entry.includes('./shared-ik/' + file + '?v=' + digest(fs.readFileSync(path.join(folder, file)))));
        }
        for (const file of fs.readdirSync(folder).filter(name => name.endsWith('.mjs'))) {
            const code = fs.readFileSync(path.join(folder, file), 'utf8');
            for (const [, dependency, hash] of code.matchAll(/['"]\.\/([\w/-]+\.(?:mjs|wasm))(?:\?v=(\w+))?['"]/gu)) {
                assert.equal(hash, digest(fs.readFileSync(path.join(folder, dependency))), dependency);
            }
        }
        const binary = 'vendor/human-ik/human-ik-simd.wasm';
        assert.deepEqual(fs.readFileSync(path.join(folder, binary)),
            fs.readFileSync(path.join(__dirname, '../src/apps/web-mediacenter/ui/public/js', binary)));
        for (const name of fs.readdirSync(folder).filter(name => name.endsWith('.mjs'))) {
            assert.doesNotMatch(fs.readFileSync(path.join(folder, name), 'utf8'), /mmd-ammo-physics|human-physics-drive|human-ik-pbd/u);
        }
    } finally {
        await fs.promises.rm(temp, { recursive: true, force: true });
    }
});
