'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const cheerio = require('cheerio');
const puppeteer = require('puppeteer-core');
const { createMotionCoordinator } = require('../src/apps/server/modules/sub-ai/motion-coordinator');
const { STATIC_MMD_RELEASE } = require('../src/apps/server/modules/mmd/mmd-resource-service');
const root = path.resolve(__dirname, '../src/apps/web-mediacenter/ui/public');
const models = path.resolve(__dirname, '../3rd/mmd-ar-test/model-cache', STATIC_MMD_RELEASE.version, 'mmd');
const chrome = '/usr/bin/chromium';
const source = '@pose rest {\n head reset;\n}\n@pose nod {\n head bend forward 12;\n}\n@animation gesture {\n 0: rest;\n 0.5: nod;\n 1: rest;\n}\nmain {\n gesture;\n}';

test('正式PMX：IK面板、真实指针拖动、物理状态、自动动作门禁与关闭恢复', { timeout: 240000,
    skip: !fs.existsSync(chrome) || !fs.existsSync(path.join(models, 'miya/miya.pmx')) }, async () => {
    const $ = cheerio.load(fs.readFileSync(path.join(root, 'display.html'), 'utf8'));
    const scripts = new Set(['display-lipsync-audio.js', 'display-mmd-settings.js', 'display-mmd-human-bridge.js',
        'display-mmd.js', 'display-stage-panel-coordinator.js', 'display-mmd-panel-groups.js', 'display-mmd-lighting.js', 'display-mmd-production-controls.js',
        'display-mmd-physics-controls.js', 'display-mmd-performance.js', 'mmd-render-settings.mjs', 'mmd-screen-lighting-panel.mjs', 'mmd-actions-ui.mjs']);
    $('script').each((_i, node) => { if ($(node).attr('type') !== 'importmap' && !scripts.has(path.basename($(node).attr('src') || ''))) $(node).remove(); });
    const html = $.html();
    const server = http.createServer((req, res) => {
        const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1);
        if (!relative) { res.setHeader('Content-Type', 'text/html'); res.end(html); return; }
        if (relative === 'api/mmd/resources') {
            res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ status: 'success', resources: [{ resourceId: 'miya-default', modelType: 'pmx',
                modelUrl: '/models/mmd/miya/miya.pmx', motionUrl: '/models/mmd/motions/miya-default.vmd', motionResourceId: 'miya-default-motion' }] })); return;
        }
        const directory = relative.startsWith('models/mmd/') ? models : root;
        const file = path.resolve(directory, directory === models ? relative.slice(11) : relative);
        if (!file.startsWith(directory + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
        res.setHeader('Content-Type', { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
    });

    let browser; const errors = [];
    try {
        await new Promise(r => server.listen(0, '127.0.0.1', r));
        browser = await puppeteer.launch({ executablePath: chrome, headless: true, ignoreDefaultArgs: ['--disable-dev-shm-usage'], args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'] });
        const page = await browser.newPage(); await page.setViewport({ width: 640, height: 480 });
        page.on('console', m => { if (m.text().startsWith('[IK进度]')) console.error(m.text()); });
        page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
        console.error('[IK验收] 打开页面');
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
        // 本测试验证真实骨骼/物理和指针，降低软件渲染像素开销，保留人体与服饰物理。
        await page.evaluate(() => {
            // PMX 单帧最多推进 100ms。按实际动画时长等待缓动，避免慢机上只等到一帧。
            window.waitPmxMotion = async (ms = 1000) => {
                let previous = await new Promise(requestAnimationFrame);
                while (ms > 0) {
                    const now = await new Promise(requestAnimationFrame);
                    ms -= Math.min(100, now - previous);
                    previous = now;
                }
            };
            window.DisplayMmd.setLighting({ pmxAoEnabled: false, shadowSource: 'none', keyShadowEnabled: false });
            const groups = window.DisplayMmdLightingPresetGroups;
            groups?.lighting?.apply({ ...groups.lighting.read(), pmxAoEnabled: false, shadowSource: 'none', keyShadowEnabled: false });
            groups?.screenLighting?.apply({ ...groups.screenLighting.read(), giEnabled: false, contactEnabled: false });
            groups?.render?.apply({ ...groups.render.read(), aaMode: 'taa', taaEnabled: false, canvasScale: 0.25 });
        });
        console.error('[IK验收] 初始化角色');
        await page.evaluate(async () => {
            // 捕获正式 Helper 接收的真实 PMX 网格，以实际骨骼旋转验证注视。
            const { MMDAnimationHelper } = await import('/js/vendor/three/animation/MMDAnimationHelper.js');
            const add = MMDAnimationHelper.prototype.add;
            MMDAnimationHelper.prototype.add = function (object, ...args) {
                if (object.isSkinnedMesh) window.__gazeTestMesh = object;
                return add.call(this, object, ...args);
            };
        });
        await page.evaluate(() => { window.DisplayMmd.init({ canvas: document.getElementById('displayMmdCanvas'), onLoadProgress: p => console.log('[IK进度]', JSON.stringify(p)) }); window.DisplayMmd.setVisible(true); });
        console.error('[IK验收] 等待模型');
        await page.waitForFunction(() => window.DisplayMmd.getHumanInterface()?.getState().ready, { timeout: 120000 });
        assert.equal(await page.evaluate(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().enabled), false);
        const hologram = await page.evaluate(async () => {
            const pivot = window.__gazeTestMesh.parent;
            const before = pivot.quaternion.toArray();
            window.DisplayMmd.setHolographicTilt({ modelYaw: 0.12 });
            await window.waitPmxMotion();
            const tilted = pivot.quaternion.toArray();
            window.DisplayMmd.setHolographicTilt({});
            await window.waitPmxMotion();
            return { before, tilted, restored: pivot.quaternion.toArray() };
        });
        assert.ok(hologram.before.some((value, axis) => Math.abs(value - hologram.tilted[axis]) > 0.01), '全息偏移应实际旋转角色');
        assert.ok(hologram.before.every((value, axis) => Math.abs(value - hologram.restored[axis]) < 0.01), '关闭效果应恢复原角色方向');
        const cameraTilt = await page.evaluate(async () => {
            window.MmdArTestAframeMode = true;
            const sample = () => { const state = window.DisplayMmd.getArCameraState(); return { position: state.cameraPosition, quaternion: state.cameraQuaternion }; };
            const before = sample();
            window.DisplayMmd.setHolographicTilt({ cameraX: 0.12, cameraY: -0.1 });
            await window.waitPmxMotion();
            const moved = sample();
            window.DisplayMmd.setHolographicTilt({});
            await window.waitPmxMotion();
            const restored = sample(); delete window.MmdArTestAframeMode;
            return { before, moved, restored };
        });
        assert.ok(cameraTilt.before.position.some((value, axis) => Math.abs(value - cameraTilt.moved.position[axis]) > 0.01), '镜头效果应平移相机');
        assert.ok(cameraTilt.before.quaternion.every((value, axis) => Math.abs(value - cameraTilt.moved.quaternion[axis]) < 0.001), '平移时镜头朝向不变');
        assert.ok(cameraTilt.before.position.every((value, axis) => Math.abs(value - cameraTilt.restored.position[axis]) < 0.01), '关闭镜头效果应恢复原位置');
        const stable = await page.evaluate(async () => {
            const h = window.DisplayMmd.getHumanInterface();
            await h.gaze.set({ head: true, eyes: false, headMs: 0, holdSeconds: 30 });
            const name = h.getState().gazeStatus.head;
            const head = window.__gazeTestMesh.skeleton.bones.find(bone => bone.name === name);
            h.gaze.point(0.8, 0);
            await window.waitPmxMotion(100); const first = head.quaternion.toArray();
            await window.waitPmxMotion(100); const second = head.quaternion.toArray();
            return { first, second };
        });
        assert.ok(stable.first.every((value, axis) => Math.abs(value - stable.second[axis]) < 0.001), '初始关闭 IK 时注视角度不能逐帧累积');
        await page.evaluate(async () => { const h = window.DisplayMmd.getHumanInterface(); await h.setInteractiveIKMode('physics'); h.setInteractiveIKEnabled(true); h.setInteractiveMarkersVisible(false); });
        assert.equal(await page.evaluate(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().markersVisible), false);
        await page.evaluate(async () => {
            window.DisplayMmd.setMotionPlaybackEnabled(false);
            const h = window.DisplayMmd.getHumanInterface(); h.physiology.set({ breathing: false, blinking: false }); h.gaze.set({ head: false, eyes: false });
            const { createChatActionPlayer } = await import('/js/mmd-chat-actions.mjs');
            window.messages = []; window.player = createChatActionPlayer({ api: () => h, send: m => window.messages.push(m) });
            window.player.setConnected(true); await window.player.tick();
        });
        assert.equal(await page.evaluate(() => window.messages.at(-1).catalog.ready), true);
        await page.addScriptTag({ path: path.join(root, 'js/display-stage.js') });
        await page.evaluate(() => {
            window.DisplayStage.setMmdVisible(true);
            window.DisplayMmd.setLighting({ pmxAoEnabled: false, shadowSource: 'none', keyShadowEnabled: false });
        });
        console.error('[IK验收] 打开IK面板');
        // 无头软件渲染时自动滚动可能长期等不到合成帧。按钮走 DOM 点击，控制点仍用真实鼠标拖动。
        await page.evaluate(() => document.getElementById('displayMmdIKToggle').click());
        console.error('[IK验收] 确认手动启用IK');
        // 舞台初始化时可能先隐藏再恢复角色，隐藏时控制器按设计释放目标。
        await page.evaluate(() => {
            const state = window.DisplayMmd.getHumanInterface().getInteractiveIKState();
            if (!state.enabled) document.querySelector('#displayMmdIKPanel [data-ik-action="enable"]').click();
        });
        await page.waitForFunction(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().enabled,
            { timeout: 30000, polling: 100 });
        console.error('[IK验收] 读取IK状态');
        const state = await page.evaluate(async () => { await window.player.tick(); return window.DisplayMmd.getHumanInterface().getInteractiveIKState(); });
        assert.equal(state.markersVisible, true);
        assert.equal(state.physics.backend, 'wasm-simd');
        assert.equal(state.mode, 'physics'); assert.equal(state.targets, 11); assert.ok(state.physics.bodyCount >= 15);
        assert.equal(state.settings.gravity, false); assert.equal(state.settings.strength, 0.85);
        assert.equal(await page.evaluate(() => window.messages.at(-1).catalog.ready), true);
        console.error('[IK验收] 关闭面板');
        await page.evaluate(() => document.getElementById('displayMmdIKClose').click());
        const point = await page.evaluate(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().controls.find(c => c.key === 'leftHand').screen);
        assert.equal(point.visible, true);
        console.error('[IK验收] 实际拖点');
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await page.mouse.move(point.x + 35, point.y - 35, { steps: 8 });
        await page.mouse.up();
        const dragged = await page.evaluate(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState());
        assert.ok(dragged.activeTargets > 0); assert.equal(dragged.selected, 'leftHand');
        assert.ok(dragged.controls.every(c => [...c.achieved, ...c.rotation].every(Number.isFinite)));
        const settings = await page.evaluate(() => {
            const h = window.DisplayMmd.getHumanInterface();
            h.setInteractiveBodySettings({ dampingMultipliers: { wrist: 0.6 } });
            h.setInteractiveTargetState('leftHand', 'Hold', 'Hold');
            let rejected = false; try { h.setInteractiveTarget('leftHand', [0, 0, 0]); } catch { rejected = true; }
            h.setInteractiveTargetState('leftHand', 'Comply', 'Off');
            h.setInteractiveMarkerDiameter(40);
            return { rejected, state: h.getInteractiveIKState() };
        });
        assert.equal(settings.rejected, true); assert.equal(settings.state.settings.dampingMultipliers.wrist, 0.6); assert.equal(settings.state.markerDiameter, 40);
        console.error('[IK验收] 重置恢复');
        const reset = await page.evaluate(async () => {
            const h = window.DisplayMmd.getHumanInterface(); h.resetInteractiveIK(); const active = h.getInteractiveIKState().activeTargets;
            await window.player.tick(); const readyAfterReset = window.messages.at(-1).catalog.ready;
            h.setInteractiveIKEnabled(false); await window.player.tick();
            return { active, readyAfterReset, state: h.getInteractiveIKState(), ready: window.messages.at(-1).catalog.ready, candidates: h.candidates.list().length };
        });
        assert.equal(reset.active, 0); assert.equal(reset.state.targets, 0); assert.equal(reset.state.physics, null); assert.equal(reset.readyAfterReset, true); assert.equal(reset.ready, false); assert.equal(reset.candidates, 0);
        // IK 关闭后，用两个目标比较真正显示的头眼骨骼，而不是只检查开关状态。
        const gaze = await page.evaluate(async () => {
            const h = window.DisplayMmd.getHumanInterface();
            await h.gaze.set({ head: true, eyes: true, strength: 1, headMs: 0, eyeMs: 0, holdSeconds: 30 });
            const status = h.getState().gazeStatus;
            const names = [status.head, ...status.eyes, ...(status.shared ? ['左目', '右目'] : [])];
            const bones = names.map(name => window.__gazeTestMesh.skeleton.bones.find(bone => bone.name === name));
            const sample = () => bones.map(bone => bone.quaternion.toArray());
            // SwiftShader 在重负载下单帧可能长于 700ms，等实际渲染经过两个帧边界后再读骨骼。
            const wait = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            h.gaze.point(-0.8, 0); await wait(); const left = sample();
            h.gaze.point(0.8, 0); await wait(); const right = sample();
            // 头部朝向目标后眼睛可能无需水平转动，关闭头部以单独验证眼球。
            await h.gaze.set({ head: false });
            h.gaze.point(-0.8, 0); await wait(); const eyesLeft = sample();
            h.gaze.point(0.8, 0); await wait(); const eyesRight = sample();
            return { status, left, right, eyesLeft, eyesRight, enabled: h.getInteractiveIKState().enabled };
        });
        assert.equal(gaze.enabled, false);
        assert.ok(gaze.status.head && gaze.status.eyes.length, '模型需要可驱动的头部与眼球骨骼');
        assert.ok(gaze.left[0].some((value, axis) => Math.abs(value - gaze.right[0][axis]) > 0.001), '切换目标后头部应转动');
        for (let i = 1; i < gaze.eyesLeft.length; i++) {
            assert.ok(gaze.eyesLeft[i].some((value, axis) => Math.abs(value - gaze.eyesRight[i][axis]) > 0.001), '切换目标后眼球应转动');
        }
        await page.evaluate(async () => { const h = window.DisplayMmd.getHumanInterface(); await h.setInteractiveIKMode('physics'); h.setInteractiveIKEnabled(true); window.DisplayStage.setMmdVisible(false); });
        assert.equal(await page.evaluate(() => window.DisplayMmd.getHumanInterface().getInteractiveIKState().enabled), false);
        assert.deepEqual(errors, []);
    } catch (error) {
        console.error('[IK验收] 失败', error.message);
        throw error;
    } finally {
        server.closeAllConnections();
        // 软件渲染进程偶尔在退出时阻塞，只回收本测试启动的浏览器，保留原始断言结果。
        const timer = setTimeout(() => browser?.process()?.kill('SIGKILL'), 5000);
        try { await browser?.close(); } finally { clearTimeout(timer); }
        await new Promise(r => server.close(r));
    }
});
