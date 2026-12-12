const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'src/apps/web-mediacenter/ui/public');

function readPublic(relativePath) {
    return fs.readFileSync(path.join(PUBLIC_DIR, relativePath), 'utf8');
}

test('display.html 使用同页舞台模块，不为聊天或 MMD 创建 iframe', () => {
    const html = readPublic('display.html');
    assert.match(html, /id="displayStageLayers"/u);
    assert.match(html, /id="displayChatLayer"/u);
    assert.match(html, /id="displayMmdCanvas"/u);
    assert.match(html, /js\/display-stage\.js/u);
    assert.match(html, /js\/display-chat\.js/u);
    assert.match(html, /js\/display-mmd\.js/u);
    assert.match(html, /js\/display-mmd-command-adapter\.js/u);
    assert.match(html, /type="importmap"/u);
    assert.match(html, /@pixiv\/three-vrm/u);
    assert.match(html, /css\/display-chat\.css/u);
    assert.match(html, /css\/display-mmd\.css/u);
    assert.doesNotMatch(html, /display(?:Chat|Mmd)[^<]*<iframe/iu);
});

test('显示端提供右下角灯光按钮和详细设置面板', () => {
    const html = readPublic('display.html');
    const css = readPublic('css/display-mmd.css');
    const lighting = readPublic('js/display-mmd-lighting.js');
    assert.match(html, /id="displayMmdLightingToggle"/u);
    assert.match(html, /id="displayMmdLightingPanel"/u);
    assert.match(html, /id="displayMmdAmbientIntensity"/u);
    assert.match(html, /id="displayMmdKeyDirectionLongitude"/u);
    assert.match(html, /id="displayMmdKeyDirectionLatitude"/u);
    assert.doesNotMatch(html, /displayMmdKeyPosition[XYZ]/u);
    assert.match(html, /js\/display-mmd-lighting\.js/u);
    assert.match(css, /\.display-stage-lighting-control\s*\{[\s\S]*bottom:/u);
    assert.match(css, /\.display-stage-lighting-control\s*\{[\s\S]*right:/u);
    assert.match(css, /\.display-mmd-lighting-panel\s*\{/u);
    assert.match(lighting, /localStorage/u);
    assert.match(html, /id="displayMmdLightingReset"[\s\S]*恢复默认/u);
});

test('正式显示端灯光面板展示 Canvas 实际渲染分辨率', () => {
    const html = readPublic('display.html');
    const lighting = readPublic('js/display-mmd-lighting.js');
    const mmd = readPublic('js/display-mmd.js');
    assert.match(html, /灯光设置\s*<small id="displayMmdRenderResolution"/u);
    assert.match(lighting, /canvas\.width.*canvas\.height/u);
    assert.match(lighting, /attributeFilter:\s*\['width', 'height'\]/u);
    assert.match(mmd, /state\.runtime\.resize\(state\.width, state\.height, state\.devicePixelRatio\)/u);
});

test('灯光按钮位于右下角并提供默认主光源的阴影来源选择', () => {
    const html = readPublic('display.html');
    const css = readPublic('css/display-mmd.css');
    const lighting = readPublic('js/display-mmd-lighting.js');
    assert.match(html, /id="displayMmdShadowSource"[\s\S]*value="none"[\s\S]*value="key" selected[\s\S]*value="fill"/u);
    assert.match(css, /\.display-stage-lighting-control\s*\{[\s\S]*bottom:\s*calc\(/u);
    const control = css.match(/\.display-stage-lighting-control\s*\{([^}]+)\}/u)?.[1];
    assert.match(control, /var\(--display-keyboard-inset-bottom\)/u);
    assert.doesNotMatch(control, /58px/u);
    assert.match(lighting, /shadowSource/u);
});

test('显示端定位入口位于右下角灯光按钮下方，不新增 AI 模式按钮', () => {
    const html = readPublic('display.html');
    const css = readPublic('css/display-mmd.css');
    const ar = readPublic('js/display-mmd-ar.js');
    assert.match(html, /id="displayMmdLightingToggle"[\s\S]*id="displayArTargetToggle"[\s\S]*id="displayMmdLightingPanel"/u);
    assert.match(html, /id="displayArTargetPanel"[\s\S]*id="displayArCalibration"/u);
    assert.match(html, /js\/display-mmd-ar\.js/u);
    assert.match(css, /\.display-stage-lighting-control\s*\{[\s\S]*flex-direction:\s*column/u);
    assert.match(css, /\.display-mmd-ar-panel\s*\{/u);
    assert.doesNotMatch(html, /displayAiModeToggle/u);
    assert.match(ar, /aasc-mmd-ar/u);
    assert.match(ar, /displayArTargetToggle/u);
});

test('AR 第一阶段只在显示端本地管理目标并释放摄像头', () => {
    const ar = readPublic('js/display-mmd-ar.js');
    assert.match(ar, /indexedDB\.open/u);
    assert.match(ar, /getUserMedia/u);
    assert.match(ar, /selectedQuad/u);
    assert.match(ar, /requestVideoFrameCallback/u);
    assert.match(ar, /DisplayMmdImageTargetTracker/u);
    assert.match(ar, /pagehide/u);
    assert.match(ar, /track\.stop\(\)/u);
    assert.doesNotMatch(ar, /new\s+WebSocket/u);
    assert.doesNotMatch(ar, /fetch\(/u);
});

test('AR 体感观察只控制虚拟相机，不覆盖屏幕拖动的角色旋转', () => {
    const html = readPublic('display.html');
    const ar = readPublic('js/display-mmd-ar.js');
    const mmd = readPublic('js/display-mmd.js');
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(html, /id="displayArMotionEnabled"[\s\S]*独立体感环绕（固定距离）/u);
    assert.match(html, /id="displayArMotionSensitivity"/u);
    assert.match(html, /id="displayArMotionRecenter"/u);
    assert.match(ar, /deviceorientation/u);
    assert.match(ar, /DisplayMmd\?\.setCameraViewRotation/u);
    assert.match(ar, /不调用 rotateModelBy/u);
    assert.match(ar, /resetCameraViewRotation/u);
    assert.match(mmd, /setCameraViewRotation/u);
    assert.match(mmd, /resetCameraViewRotation/u);
    assert.match(pmx, /setCameraViewRotation/u);
    assert.match(pmx, /updateCameraView/u);
    assert.match(vrm, /setCameraViewRotation/u);
    assert.match(vrm, /updateCameraView/u);
});

test('AR 独立体感环绕不依赖定位图和摄像头，并保持固定距离', () => {
    const ar = readPublic('js/display-mmd-ar.js');
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(ar, /MOTION_ORBIT_MODE\s*=\s*['"]sensor-orbit-only['"]/u);
    assert.match(ar, /motionMode:\s*['"]off['"]/u);
    assert.match(ar, /state\.motionMode\s*=\s*MOTION_ORBIT_MODE/u);
    assert.match(ar, /不要求目标、摄像头或识别会话/u);
    assert.match(pmx, /let cameraDistance\s*=\s*TARGET_MODEL_HEIGHT\s*\*\s*2\.8/u);
    assert.match(pmx, /cameraDistance\s*=\s*frame\.distance/u);
    assert.match(vrm, /const cameraDistance\s*=\s*TARGET_MODEL_HEIGHT\s*\*\s*2\.8/u);
    assert.match(pmx, /camera\.position\.set\([\s\S]*cameraDistance/u);
    assert.match(vrm, /camera\.position\.set\([\s\S]*cameraDistance/u);
    assert.doesNotMatch(ar, /setCameraDistance/u);
});

test('显示端模块通过现有 WebSocket 注入，不创建第二条连接', () => {
    const stage = readPublic('js/display-stage.js');
    const chat = readPublic('js/display-chat.js');
    const mmd = readPublic('js/display-mmd.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(stage, /setTransport/u);
    assert.match(stage, /requestInitialSnapshot/u);
    assert.doesNotMatch(stage, /new\s+WebSocket/iu);
    assert.doesNotMatch(chat, /new\s+WebSocket/iu);
    assert.doesNotMatch(mmd, /new\s+WebSocket/iu);
    assert.match(mmd, /display-vrm-runtime\.js/u);
    assert.match(vrm, /GLTFLoader/u);
    assert.match(vrm, /KTX2Loader/u);
    assert.match(vrm, /VRMLoaderPlugin/u);
    assert.match(chat, /source:\s*'displayChat'/u);
});

test('MMD 显示模块保存规范化灯光并在 runtime 创建后应用', () => {
    const mmd = readPublic('js/display-mmd.js');
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(mmd, /DEFAULT_MMD_LIGHTING/u);
    assert.match(mmd, /setLighting/u);
    assert.match(mmd, /state\.runtime\.setLighting/u);
    assert.match(pmx, /new THREE\.AmbientLight\(0xffffff, 1\.8\)/u);
    assert.match(pmx, /new THREE\.DirectionalLight\(0xffffff, 2\.3\)/u);
    assert.match(pmx, /setLighting/u);
    assert.match(vrm, /setLighting/u);
});

test('角色灯光主方向使用经纬度并保持固定光源距离', () => {
    const html = readPublic('display.html');
    const lighting = readPublic('js/display-mmd-lighting.js');
    const mmd = readPublic('js/display-mmd.js');
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(html, /主光方向[\s\S]*经度[\s\S]*纬度/u);
    assert.match(lighting, /keyDirection/u);
    assert.match(lighting, /keyPosition/u);
    assert.match(mmd, /keyDirection/u);
    assert.match(mmd, /directionFromLegacyPosition/u);
    assert.match(pmx, /KEY_LIGHT_DISTANCE/u);
    assert.match(pmx, /lightDirectionToPosition/u);
    assert.match(vrm, /KEY_LIGHT_DISTANCE/u);
    assert.match(vrm, /lightDirectionToPosition/u);
    assert.doesNotMatch(mmd, /keyPosition:\s*\{/u);
    assert.doesNotMatch(pmx, /lighting\.keyPosition/u);
    assert.doesNotMatch(vrm, /lighting\.keyPosition/u);
});

test('PMX 和 VRM runtime 提供默认开启的实时阴影', () => {
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(pmx, /renderer\.shadowMap\.enabled/u);
    assert.match(pmx, /THREE\.PCFSoftShadowMap/u);
    assert.match(pmx, /new THREE\.ShadowMaterial/u);
    assert.match(pmx, /keyLight\.castShadow\s*=\s*shadowEnabled && shadowSource === 'key'/u);
    assert.match(pmx, /fillLight\.castShadow\s*=\s*shadowEnabled && shadowSource === 'fill'/u);
    assert.match(pmx, /receiveShadow\s*=\s*shadowEnabled/u);
    assert.match(pmx, /shadowEnabled/u);
    assert.match(vrm, /renderer\.shadowMap\.enabled/u);
    assert.match(vrm, /THREE\.PCFSoftShadowMap/u);
    assert.match(vrm, /new THREE\.ShadowMaterial/u);
    assert.match(vrm, /castShadow\s*=\s*shadowEnabled/u);
    assert.match(vrm, /receiveShadow\s*=\s*shadowEnabled/u);
    assert.match(vrm, /shadowEnabled/u);
});

test('PMX 明暗模式开关在灯光面板中可见', () => {
    const html = readPublic('display.html');
    assert.match(html, /id="displayMmdPmxToonEnabled"/u);
});

test('补光默认关闭，输入规范化后保留独立方向且不影响主光阴影', () => {
    const window = {};
    vm.runInNewContext(readPublic('js/display-mmd.js'), { window, console });
    const initial = window.DisplayMmd.getLighting();
    assert.equal(initial.fillEnabled, false);
    assert.equal(initial.fillIntensity, 1);
    assert.equal(initial.fillDirection.longitude, -45);
    const result = window.DisplayMmd.setLighting({
        fillEnabled: true,
        fillColor: '#123abc',
        fillIntensity: 99,
        fillDirection: { longitude: -240, latitude: 120 }
    });
    assert.equal(result.fillEnabled, true);
    assert.equal(result.fillColor, '#123abc');
    assert.equal(result.fillIntensity, 5);
    assert.deepEqual({ ...result.fillDirection }, { longitude: -180, latitude: 90 });
    assert.equal(result.shadowEnabled, true);
});

test('阴影来源三选一迁移旧布尔设置并保留补光关闭时的选择', () => {
    const window = {};
    vm.runInNewContext(readPublic('js/display-mmd.js'), { window, console });
    const display = window.DisplayMmd;
    assert.equal(display.getLighting().shadowSource, 'key');
    assert.equal(display.setLighting({ shadowEnabled: false }).shadowSource, 'none');
    assert.equal(display.setLighting({ shadowEnabled: true }).shadowSource, 'key');
    const fillOff = display.setLighting({ shadowSource: 'fill', fillEnabled: false });
    assert.equal(fillOff.shadowSource, 'fill');
    assert.equal(fillOff.shadowEnabled, false);
    const fillOn = display.setLighting({ fillEnabled: true });
    assert.equal(fillOn.shadowSource, 'fill');
    assert.equal(fillOn.shadowEnabled, true);
    assert.equal(display.setLighting({ shadowSource: 'none' }).shadowEnabled, false);
});

test('补光面板与 PMX 阴影来源及 VRM 独立方向光', () => {
    const html = readPublic('display.html');
    const lighting = readPublic('js/display-mmd-lighting.js');
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    for (const id of ['FillEnabled', 'FillColor', 'FillIntensity', 'FillDirectionLongitude', 'FillDirectionLatitude']) {
        assert.match(html, new RegExp(`id="displayMmd${id}"`, 'u'));
    }
    assert.match(lighting, /fillDirection/u);
    for (const source of [pmx, vrm]) {
        assert.match(source, /const fillLight = new THREE\.DirectionalLight/u);
        assert.match(source, /fillLight\.castShadow = false/u);
        assert.match(source, /fillLight\.intensity = .*fillEnabled/u);
    }
});

test('PMX 和 VRM runtime 按模型范围定位高质量阴影相机', () => {
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(pmx, /SHADOW_MAP_SIZE\s*=\s*1024/u);
    assert.match(pmx, /shadow\.mapSize\.set\(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE\)/u);
    assert.match(pmx, /fitShadowCamera/u);
    assert.match(pmx, /light\.target\.position\.copy/u);
    assert.match(pmx, /shadowCamera\.updateProjectionMatrix/u);
    assert.match(vrm, /SHADOW_MAP_SIZE\s*=\s*1024/u);
    assert.match(vrm, /shadow\.mapSize\.set\(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE\)/u);
    assert.match(vrm, /fitShadowCamera/u);
    assert.match(vrm, /keyLight\.target\.position\.copy/u);
    assert.match(vrm, /shadowCamera\.updateProjectionMatrix/u);
});

test('舞台等待 DOMContentLoaded 后初始化，避免 defer 模块尚未注册', () => {
    const stage = readPublic('js/display-stage.js');
    assert.match(stage, /readyState === 'loading' \|\| document\.readyState === 'interactive'/u);
    assert.match(stage, /addEventListener\('DOMContentLoaded', initialize/u);
    assert.match(stage, /DisplayChat\/DisplayMmd 已经暴露 init 方法/u);
});

test('聊天隐藏后才允许 MMD Canvas 接收点击，并展示 think 内容', () => {
    const stage = readPublic('js/display-stage.js');
    const chat = readPublic('js/display-chat.js');
    const mmd = readPublic('js/display-mmd.js');
    assert.match(stage, /setPointerEnabled\(state\.mmdVisible && !state\.chatVisible\)/u);
    assert.match(mmd, /mmd\.interaction/u);
    assert.match(mmd, /fallbackHitTest/u);
    assert.match(mmd, /default-vroid\.vrm\.zst/u);
    assert.match(mmd, /\/api\/vrm\/model\/static/u);
    assert.match(chat, /display-chat-think/u);
    assert.match(chat, /<think>/u);
});

test('MMD 指针拖动旋转本地角色并保留点击互动', () => {
    const mmd = readPublic('js/display-mmd.js');
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(mmd, /POINTER_DRAG_THRESHOLD/u);
    assert.match(mmd, /addEventListener\('wheel', handleWheel, \{ passive: false \}\)/u);
    assert.match(mmd, /addEventListener\('contextmenu', handleContextMenu\)/u);
    assert.match(mmd, /function handlePointerMove\(event\)[\s\S]*rotateModelBy/u);
    assert.match(pmx, /const rotateModelBy = \(yawRadians, pitchRadians = 0\)[\s\S]*rotationState\.targetYaw \+= yawDelta/u);
    assert.match(pmx, /const finishModelRotation = \(\)[\s\S]*fitShadowWhenSettled/u);
    assert.match(vrm, /function rotateModelBy\(yawRadians, pitchRadians = 0\)[\s\S]*rotationState\.targetYaw \+= yawDelta/u);
    assert.match(vrm, /function finishModelRotation\(\)[\s\S]*fitShadowWhenSettled/u);
    assert.match(pmx, /translateModelByPixels: arFootAnchor\.translateByPixels[\s\S]*zoomCameraBy/u);
    assert.match(vrm, /translateModelByPixels: arFootAnchor\.translateByPixels[\s\S]*zoomCameraBy/u);
});

function createMmdPointerHarness(hitPart) {
    const source = readPublic('js/display-mmd.js');
    const marker = '    root.DisplayMmd = Object.freeze({';
    assert.ok(source.includes(marker));
    const instrumented = source.replace(marker,
        '    root.__pointerTest = { state, handlePointerDown, handlePointerMove, handlePointerUp, handlePointerCancel, cancelPointerInteraction, handleWheel: typeof handleWheel === "function" ? handleWheel : null, handleContextMenu: typeof handleContextMenu === "function" ? handleContextMenu : null };\n' + marker);
    const window = {};
    // 按正式页面顺序加载设置模块，截去独立的口型面板动态导入。
    vm.runInNewContext(readPublic('js/display-mmd-settings.js'), { window, console });
    vm.runInNewContext(instrumented.split("import('./mmd-lipsync-ui.mjs')")[0], { window, console });
    const { state, handlePointerDown, handlePointerMove, handlePointerUp, handlePointerCancel, cancelPointerInteraction, handleWheel, handleContextMenu } = window.__pointerTest;
    const events = [];
    const captures = new Set();
    state.canvas = {
        getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 300 }; },
        setPointerCapture(pointerId) { captures.add(pointerId); },
        hasPointerCapture(pointerId) { return captures.has(pointerId); },
        releasePointerCapture(pointerId) { captures.delete(pointerId); },
        classList: { add(name) { events.push(`class:${name}`); }, remove() {} }
    };
    state.status = { textContent: '', classList: { toggle() {} } };
    state.bus = { publish(type, payload) { events.push({ type, payload }); } };
    state.runtime = {
        raycast() { return hitPart; },
        rotateModelBy(yaw, pitch) { events.push({ yaw, pitch }); },
        translateModelByPixels(dx, dy) { events.push({ type: 'translate', dx, dy }); },
        zoomCameraBy(factor) { events.push({ type: 'zoom', factor }); },
        finishModelRotation() { events.push('finish'); }
    };
    state.pointerEnabled = true;
    state.visible = true;
    return { state, events, captures, handlePointerDown, handlePointerMove, handlePointerUp, handlePointerCancel, cancelPointerInteraction, handleWheel, handleContextMenu };
}


test('MMD 连续拖动只读一次布局，只有轻点抬起才检测网格', () => {
    const h = createMmdPointerHarness('body');
    let reads = 0;
    let hits = 0;
    const rect = h.state.canvas.getBoundingClientRect;
    h.state.canvas.getBoundingClientRect = () => { reads++; return rect(); };
    h.state.runtime.raycast = () => { hits++; return 'body'; };
    const point = x => ({ pointerId: 5, pointerType: 'touch', button: 0, clientX: x, clientY: 90 });
    h.handlePointerMove(point(0));
    h.handlePointerDown(point(10));
    for (let x = 11; x <= 210; x++) h.handlePointerMove(point(x));
    h.handlePointerUp(point(210));
    assert.equal(reads, 1);
    assert.equal(h.events.filter(item => item === 'class:is-dragging').length, 1);
    h.handlePointerDown(point(10));
    h.handlePointerCancel(point(10));
    h.handlePointerDown(point(10));
    h.handlePointerUp(point(18));
    h.handlePointerDown(point(10));
    assert.equal(hits, 0);
    h.handlePointerUp(point(12));
    assert.equal(hits, 1);
    assert.equal(h.events.filter(item => item.type === 'mmd.interaction').length, 1);
});

test('MMD 右键拖动平移角色，不旋转或触发角色互动', () => {
    const harness = createMmdPointerHarness('body');
    const point = (x, y) => ({ pointerId: 3, pointerType: 'mouse', button: 2, clientX: x, clientY: y });
    harness.handlePointerDown(point(20, 20));
    harness.handlePointerMove(point(40, 30));
    harness.handlePointerUp(point(40, 30));
    const contextMenu = { prevented: false, preventDefault() { this.prevented = true; } };
    assert.equal(harness.handleContextMenu(contextMenu), true);
    assert.equal(contextMenu.prevented, true, '拖动角色时应阻止浏览器右键菜单');
    assert.deepEqual(harness.events.filter((event) => event.type === 'translate'), [{ type: 'translate', dx: 20, dy: 10 }]);
    assert.equal(harness.events.filter((event) => typeof event === 'object' && 'yaw' in event).length, 0);
    assert.equal(harness.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 0);
});

test('MMD 滚轮连续缩放相机并阻止浏览器滚动', () => {
    const harness = createMmdPointerHarness(null);
    assert.equal(typeof harness.handleWheel, 'function');
    const event = { deltaY: 120, prevented: false, preventDefault() { this.prevented = true; } };
    harness.handleWheel(event);
    assert.equal(event.prevented, true);
    assert.equal(harness.events.filter((item) => item.type === 'zoom').length, 1);
    assert.ok(Math.abs(harness.events.find((item) => item.type === 'zoom').factor - 0.8869204367) < 1e-9);
});

test('MMD 两指移动同时平移角色和连续缩放相机，不旋转或触发点击', () => {
    const harness = createMmdPointerHarness('body');
    const touch = (pointerId, x, y) => ({ pointerId, pointerType: 'touch', button: 0, clientX: x, clientY: y });
    harness.handlePointerDown(touch(10, 100, 100));
    harness.handlePointerDown(touch(11, 200, 100));
    harness.handlePointerMove(touch(10, 90, 100));
    harness.handlePointerMove(touch(11, 210, 100));
    harness.handlePointerUp(touch(11, 210, 100));
    harness.handlePointerUp(touch(10, 90, 100));
    const moves = harness.events.filter((event) => event.type === 'translate');
    const zooms = harness.events.filter((event) => event.type === 'zoom');
    assert.equal(moves.length, 2);
    assert.deepEqual(moves.map(({ dx, dy }) => [dx, dy]), [[-5, 0], [5, 0]]);
    assert.deepEqual(zooms.map(({ factor }) => factor), [1.1, 120 / 110]);
    assert.equal(harness.events.filter((event) => typeof event === 'object' && 'yaw' in event).length, 0);
    assert.equal(harness.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 0);
});
test('MMD 双指中断后剩余手指不会误旋转或触发点击', () => {
    const harness = createMmdPointerHarness('body');
    const touch = (pointerId, x, y) => ({ pointerId, pointerType: 'touch', button: 0, clientX: x, clientY: y });
    harness.handlePointerDown(touch(20, 100, 100));
    harness.handlePointerDown(touch(21, 200, 100));
    harness.handlePointerMove(touch(20, 90, 100));
    harness.handlePointerCancel(touch(21, 200, 100));
    harness.handlePointerMove(touch(20, 130, 100));
    harness.handlePointerUp(touch(20, 130, 100));
    assert.equal(harness.state.touchGesture, null);
    assert.equal(harness.captures.size, 0);
    assert.equal(harness.events.filter((event) => typeof event === 'object' && 'yaw' in event).length, 0);
    assert.equal(harness.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 0);
});

test('MMD 从角色身上拖动会旋转，抬起不触发触摸', () => {
    const harness = createMmdPointerHarness('body');
    const point = (x, y) => ({ pointerId: 1, clientX: x, clientY: y });
    harness.handlePointerDown(point(100, 100));
    assert.equal(harness.captures.has(1), true);
    harness.handlePointerMove(point(120, 110));
    harness.handlePointerUp(point(120, 110));
    assert.equal(harness.events.filter((event) => typeof event === 'object' && 'yaw' in event).length, 1);
    assert.equal(harness.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 0);
    assert.equal(harness.events.includes('finish'), true);
    assert.equal(harness.captures.has(1), false);
});

test('MMD 角色轻点触发触摸，取消和空白拖动不触发', () => {
    const tap = createMmdPointerHarness('head');
    const point = (x, y) => ({ pointerId: 2, clientX: x, clientY: y });
    tap.handlePointerDown(point(100, 100));
    tap.handlePointerMove(point(103, 102));
    tap.handlePointerUp(point(103, 102));
    assert.equal(tap.events.filter((event) => typeof event === 'object' && 'yaw' in event).length, 0);
    assert.equal(tap.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 1);
    assert.equal(tap.captures.has(2), false);

    const movedWithoutMove = createMmdPointerHarness('body');
    movedWithoutMove.handlePointerDown(point(100, 100));
    movedWithoutMove.handlePointerUp(point(112, 100));
    assert.equal(movedWithoutMove.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 0);

    const cancelled = createMmdPointerHarness('body');
    cancelled.handlePointerDown(point(100, 100));
    cancelled.handlePointerMove(point(130, 100));
    cancelled.cancelPointerInteraction();
    assert.equal(cancelled.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 0);
    assert.equal(cancelled.events.includes('finish'), true);
    assert.equal(cancelled.captures.has(2), false);

    const blank = createMmdPointerHarness(null);
    blank.handlePointerDown(point(100, 100));
    blank.handlePointerMove(point(130, 100));
    blank.handlePointerUp(point(130, 100));
    assert.equal(blank.events.filter((event) => typeof event === 'object' && 'yaw' in event).length, 1);
    assert.equal(blank.events.filter((event) => typeof event === 'object' && event.type === 'mmd.interaction').length, 0);
});

test('MMD 空白区域上下拖动以受限俯仰角旋转 PMX 和 VRM 角色', () => {
    const mmd = readPublic('js/display-mmd.js');
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(mmd, /const deltaY = point\.y - drag\.lastPoint\.y/u);
    assert.match(mmd, /rotateModelBy\?\.\(deltaX \* ROTATION_RADIANS_PER_PIXEL, deltaY \* ROTATION_RADIANS_PER_PIXEL\)/u);
    assert.match(pmx, /MAX_MODEL_PITCH_RADIANS\s*=\s*Math\.PI \/ 4/u);
    assert.match(pmx, /rotationState\.targetPitch\s*=\s*Math\.max\(\s*-MAX_MODEL_PITCH_RADIANS,[\s\S]*rotationState\.targetPitch \+ pitchDelta/u);
    assert.match(vrm, /MAX_MODEL_PITCH_RADIANS\s*=\s*Math\.PI \/ 4/u);
    assert.match(vrm, /rotationState\.targetPitch\s*=\s*Math\.max\(\s*-MAX_MODEL_PITCH_RADIANS,[\s\S]*rotationState\.targetPitch \+ pitchDelta/u);
});

test('PMX 和 VRM 以模型中心枢轴缓动旋转，并在静止后更新阴影范围', () => {
    const pmx = readPublic('js/display-pmx-runtime.js');
    const vrm = readPublic('js/display-vrm-runtime.js');
    assert.match(readPublic('js/mmd-runtime-utils.mjs'), /function createModelRotationPivot\(model\)[\s\S]*bounds\.getCenter[\s\S]*pivot\.attach\(model\)/u);
    assert.match(pmx, /ROTATION_EASING_PER_SECOND/u);
    assert.match(pmx, /function updateModelRotation\(delta\)[\s\S]*Math\.exp\(-ROTATION_EASING_PER_SECOND \* delta\)/u);
    const rotation = pmx.split('function updateModelRotation(delta) {')[1].split('return moved;')[0];
    assert.match(rotation, /currentRotationPivot\.quaternion\.copy\(worldGravity\.multiply\(manualQuaternion\)\)/u);
    assert.doesNotMatch(rotation, /new THREE\.(Euler|Quaternion)|\.clone\(/u);
    assert.match(pmx, /finishModelRotation[\s\S]*fitShadowWhenSettled/u);
    assert.match(vrm, /function createModelRotationPivot\(model\)[\s\S]*bounds\.getCenter[\s\S]*pivot\.attach\(model\)/u);
    assert.match(vrm, /ROTATION_EASING_PER_SECOND/u);
    assert.match(vrm, /function updateModelRotation\(delta\)[\s\S]*Math\.exp\(-ROTATION_EASING_PER_SECOND \* delta\)/u);
    assert.match(vrm, /currentRotationPivot\.rotation\.x/u);
    assert.match(vrm, /finishModelRotation[\s\S]*fitShadowWhenSettled/u);
});

test('聊天打开时隐藏播报文字但不改变 TTS 播放链路', () => {
    const stage = readPublic('js/display-stage.js');
    const displayCss = readPublic('css/display.css');
    const displayHtml = readPublic('display.html');
    assert.match(stage, /classList\.toggle\('display-chat-open', state\.chatVisible\)/u);
    assert.match(stage, /dataset\.chatSuppressed = String\(state\.chatVisible\)/u);
    assert.match(displayCss, /body\.display-chat-open #voiceTextDisplay\s*\{[\s\S]*display:\s*none !important/u);
    assert.match(displayCss, /#voiceTextDisplay\[data-chat-suppressed="true"\][\s\S]*display:\s*none !important/u);
    assert.match(displayHtml, /function showTtsText\(text\)[\s\S]*?ttsSubtitles\.prepare\(text\)/u);
    assert.match(displayHtml, /ttsAudio\.play\(\)/u);
    assert.match(stage, /refreshVoiceTextVisibility/u);
    assert.match(displayHtml, /DisplayStage\?\.refreshVoiceTextVisibility/u);
});

test('天气详情位于 MMD 上方、聊天层下方，并在聊天关闭后按原计时恢复', () => {
    const html = readPublic('display.html');
    const mmdCss = readPublic('css/display-mmd.css');
    const displayCss = readPublic('css/display.css');
    assert.match(html, /id="displayMmdLayer"[\s\S]*id="displayBroadcastLayer"[\s\S]*id="displayChatLayer"/u);
    assert.match(mmdCss, /\.display-mmd-layer\s*\{[\s\S]*?z-index:\s*10/u);
    assert.match(mmdCss, /\.display-stage-broadcast-layer\s*\{[\s\S]*?z-index:\s*15/u);
    assert.match(readPublic('css/display-chat.css'), /\.display-chat-layer\s*\{[\s\S]*?z-index:\s*20/u);
    assert.match(displayCss, /body\.display-chat-open \.display-chat-suppressible\s*\{[\s\S]*display:\s*none !important/u);
    assert.match(html, /data\.action === 'weatherResult'[\s\S]*suppressWhenChatVisible:\s*true/u);
    assert.match(html, /setTimeout\(\(\) => \{[\s\S]*popup\.remove\(\)/u);
});

test('聊天层隐藏和重新显示时保留当前角色与会话选择', () => {
    const chat = readPublic('js/display-chat.js');
    assert.match(chat, /hiddenSelection/u);
    assert.match(chat, /state\.hiddenSelection = cloneSelection\(\)/u);
    assert.match(chat, /restoreHiddenSelection\(\)/u);
    assert.match(chat, /roleTarget: state\.session\.roleTarget/u);
});

test('聊天层打开时同步当前监听对象并暂停当前显示端服务器倒计时', () => {
    const stage = readPublic('js/display-stage.js');
    const chat = readPublic('js/display-chat.js');
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    assert.match(chat, /getVoiceConversationContext/u);
    assert.match(chat, /state\.bus\.publish\('chat\.selection'/u);
    assert.match(stage, /type: 'displayChatVisibility'/u);
    assert.match(stage, /syncDisplayChatVoiceContext\(state\.chatVisible\)/u);
    assert.match(server, /displayTypes: \[[\s\S]*'displayChatVisibility'/u);
    assert.match(server, /function handleDisplayChatVisibility\(displayId, data\)/u);
    assert.match(server, /chatLayerPauseRemainingMs/u);
    assert.match(server, /preserveRemaining: true/u);
});

test('显示端接收语音聊天输入并按 requestId 渲染流式回复', () => {
    const stage = readPublic('js/display-stage.js');
    const chat = readPublic('js/display-chat.js');
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    assert.match(stage, /'chatInput'/u);
    assert.match(chat, /message\.type === 'chatInput'/u);
    assert.match(chat, /state\.streaming\.has\(requestId\)/u);
    assert.match(server, /const sendVoiceChatUpdate =/u);
    assert.match(server, /sendToDisplay\(targetDisplayId, msg\)/u);
});

test('聊天层语音输入绕过普通确认并把聊天流回传来源显示端', () => {
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    assert.match(server, /const isDisplayChatVoiceInput = isDisplayVoiceInput[\s\S]*chatLayerVisible === true/u);
    assert.match(server, /if \(isDisplayVoiceInput[\s\S]*!isDisplayChatVoiceInput[\s\S]*conversationConfirmationMode/u);
    assert.match(server, /result\.type === 'chat'[\s\S]*sendToControl: sendVoiceChatUpdate/u);
});

test('聊天输入框独占一行，清空、附件、发送在下一行等宽横排', () => {
    const chat = readPublic('js/display-chat.js');
    const css = readPublic('css/display-chat.css');
    assert.match(chat, /<textarea data-role="input"[\s\S]*<div class="display-chat-compose-actions">[\s\S]*data-action="clear"[\s\S]*data-action="attach"[\s\S]*display-chat-send/u);
    assert.match(css, /\.display-chat-compose\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/u);
    assert.match(css, /\.display-chat-compose-actions\s*\{[^}]*flex-direction:\s*row[^}]*flex-wrap:\s*nowrap/u);
    assert.match(css, /\.display-chat-compose-actions button\s*\{[\s\S]*flex:\s*1 1 0/u);
});

test('控制端通过单按钮控制 MMD，显示端手动操作同步到服务端', () => {
    const controls = readPublic('js/controls.js');
    const websocket = readPublic('js/websocket.js');
    const stage = readPublic('js/display-stage.js');
    const display = readPublic('display.html');
    const upload = readPublic('upload.html');
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    const config = fs.readFileSync(path.join(ROOT, 'src/apps/server/modules/config/config-app-service.js'), 'utf8');
    assert.match(upload, /id="mmdVisibilityToggle"[\s\S]*MMD 状态同步中/u);
    assert.doesNotMatch(upload, /data-mmd-visibility=/u);
    assert.match(controls, /toggleMmdVisibility()/u);
    assert.match(controls, /sendControl\('mmdVisibility', visible\)/u);
    assert.match(controls, /button\.textContent = visible \? '隐藏 MMD' : '显示 MMD'/u);
    assert.match(websocket, /extraData\.mmdVisible/u);
    assert.match(websocket, /mmdVisibilityChanged/u);
    assert.match(stage, /mmdVisibilityRequest/u);
    assert.match(display, /case 'mmdVisibility'/u);
    assert.match(display, /ackExtra = \{ mmdVisible: data\.value === true \}/u);
    assert.match(server, /mmdVisibilityRequest/u);
    assert.match(server, /mmdVisible: true/u);
    assert.match(server, /persistDisplayState\(displayData, \{ mmdVisible: normalizedVisible \}, \{ requireSave: true \}\)/u);
    assert.match(config, /mmdVisible: true/u);
});

test('MMD权威状态可跨舞台初始化时序恢复，Offline模型入口位于左上安全区', () => {
    const display = readPublic('display.html');
    const stage = readPublic('js/display-stage.js');
    const css = readPublic('css/display-mmd.css');
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    const visibilityHandler = server.match(/function updateDisplayMmdVisibility\([\s\S]*?\n\}\n\nfunction sendMmdVisibilityError/u)?.[0] || '';
    assert.match(display, /__pendingDisplayMmdVisibility = data\.value === true/u);
    assert.match(stage, /consumePendingMmdVisibility\(\)[\s\S]*delete root\.__pendingDisplayMmdVisibility/u);
    assert.match(stage, /mmdVisible: consumePendingMmdVisibility\(\)/u);
    assert.match(server, /savedState\?\.mmdVisible/u);
    assert.match(server, /action: 'mmdVisibility',[\s\S]*normalizeMmdVisibility\(displayClients\.get\(displayId\)\?\.state\.mmdVisible\)/u);
    assert.match(visibilityHandler, /persistDisplayState\(displayData, \{ mmdVisible: normalizedVisible \}, \{ requireSave: true \}\)/u);
    assert.ok(visibilityHandler.indexOf('requireSave: true') < visibilityHandler.indexOf('displayData.state.mmdVisible = normalizedVisible'));
    assert.ok(visibilityHandler.indexOf('displayData.state.mmdVisible = normalizedVisible') < visibilityHandler.indexOf('sendToDisplay('));
    assert.match(visibilityHandler, /catch \(error\)[\s\S]*MMD 状态保存失败/u);
    assert.match(css, /#displayOfflineModels\s*\{[\s\S]*position:\s*absolute[\s\S]*top:\s*max\(12px,[\s\S]*left:\s*max\(12px,/u);
    assert.match(css, /var\(--display-safe-inset-top\)[\s\S]*var\(--display-keyboard-inset-top\)/u);
    assert.match(css, /var\(--display-safe-inset-left\)[\s\S]*var\(--display-keyboard-inset-left\)/u);
    assert.match(display, /offlineModelsButton\.hidden = false[\s\S]*offlineShowModels\(\)/u);
});

test('DisplayStage加载时消费初始化前收到的MMD隐藏状态', () => {
    const stageSource = readPublic('js/display-stage.js');
    const listeners = new Map();
    const root = {
        __pendingDisplayMmdVisibility: false,
        addEventListener: () => {},
        dispatchEvent: () => true
    };
    const document = {
        readyState: 'loading',
        addEventListener: (type, handler) => listeners.set(type, handler)
    };

    vm.runInNewContext(stageSource, { window: root, document });

    assert.equal(root.DisplayStage.getState().mmdVisible, false);
    assert.equal(Object.hasOwn(root, '__pendingDisplayMmdVisibility'), false);
    assert.equal(typeof listeners.get('DOMContentLoaded'), 'function');
});

test('显示端聊天和 MMD 开关固定在左下角并避让安全区', () => {
    const css = readPublic('css/display-mmd.css');
    assert.match(css, /\.display-interaction-layer\s*\{[\s\S]*align-items:\s*flex-end/u);
    assert.match(css, /safe-area-inset-bottom/u);
    assert.match(css, /--display-keyboard-inset/u);
});

test('render-display 只位于媒体层之上，聊天舞台位于 render-display 之上', () => {
    const displayCss = readPublic('css/display.css');
    const mmdCss = readPublic('css/display-mmd.css');
    assert.match(displayCss, /\.render-task-overlay\s*\{[\s\S]*z-index:\s*100/u);
    assert.match(mmdCss, /\.display-stage-layers\s*\{[\s\S]*z-index:\s*3000/u);
});

test('显示端聊天对象和会话使用 HTML 下拉菜单并复用主题变量', () => {
    const chat = readPublic('js/display-chat.js');
    const css = readPublic('css/display-chat.css');
    assert.doesNotMatch(chat, /<select[\s>]/u);
    assert.match(chat, /display-chat-dropdown-menu/u);
    assert.match(css, /var\(--bg-secondary\)/u);
    assert.match(css, /var\(--text-primary\)/u);
    assert.match(css, /var\(--accent-color\)/u);
});

test('聊天对象下拉只显示群聊或助手名称并保留内部目标路由', () => {
    const chat = readPublic('js/display-chat.js');
    assert.match(chat, /const targets = \[\{ value: 'group', title: '群聊', kind: 'group' \}\]/u);
    assert.match(chat, /for \(const assistantName of state\.assistantNames\)/u);
    assert.match(chat, /value: `private:\$\{assistantName\}`,\s*title: assistantName,\s*kind: 'assistant'/u);
    assert.match(chat, /targets\.push\(\{ value: `role:\$\{name\}`, title: name, kind: 'assistant' \}\)/u);
    assert.match(chat, /label: target\.title,\s*kind: target\.kind/u);
    assert.match(chat, /option\.dataset\.targetKind = item\.kind/u);
    assert.doesNotMatch(chat, /target\.title\} · \$\{target\.hint\}/u);
    assert.doesNotMatch(chat, /hint: '(?:所有角色|私聊|角色)'/u);
});

test('显示端多助手和群聊历史通过服务器范围接口切换', () => {
    const chat = readPublic('js/display-chat.js');
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    const llm = fs.readFileSync(path.join(ROOT, 'src/external/llm/llm-service.js'), 'utf8');
    assert.match(chat, /config\.defaultName[\s\S]*\.\.\.configuredNames/u);
    assert.match(chat, /type: 'chatHistory',[\s\S]*source: 'displayChat',[\s\S]*mode: state\.session\.mode/u);
    assert.match(chat, /if \(isRole\)[\s\S]*type: 'roleHistory'/u);
    assert.match(chat, /message\.type === 'roleHistory'/u);
    assert.match(readPublic('js/display-stage.js'), /'roleHistory'/u);
    assert.match(chat, /state\.history = filterHistoryForCurrentSession\(message\.history\)/u);
    assert.match(chat, /state\.history = \[\];[\s\S]*renderHistory\(\);[\s\S]*type: 'setChatSession'/u);
    assert.match(server, /const historyOptions = isDisplayChatSource[\s\S]*mode: data\.mode \|\| 'group'/u);
    assert.match(server, /chat\.getHistory\(historyOptions\)/u);
    assert.match(llm, /function filterHistoryByScope\(messages, options = \{\}\)/u);
    assert.match(llm, /messageMode === 'private'[\s\S]*message\.target/u);
});

test('控制端收到会话广播后重新渲染当前历史', () => {
    const chat = readPublic('js/chat.js');
    assert.match(chat, /handleSession\(data\)[\s\S]*this\.renderSessionSelector\(\);[\s\S]*this\.renderHistory\(\);/u);
});

test('HTML 下拉菜单在浅色主题通用按钮皮肤下仍保留状态底色', () => {
    const chat = readPublic('js/display-chat.js');
    const css = readPublic('css/display-chat.css');
    const theme = readPublic('css/theme.css');
    assert.match(chat, /const isSelected = item\.value === selected\?\.value/u);
    assert.match(chat, /option\.dataset\.selected = String\(isSelected\)/u);
    assert.match(chat, /display-chat-dropdown-option.*is-selected/u);
    assert.match(chat, /function renderTargetOptions\(\)[\s\S]*renderDropdown/u);
    assert.match(chat, /function renderSessionOptions\(\)[\s\S]*renderDropdown/u);
    assert.match(css, /\.display-chat-dropdown-option:hover,[\s\S]*color-mix\(in srgb, var\(--card-background\) 78%, var\(--accent-color\)\)/u);
    assert.match(css, /\.display-chat-dropdown-option\s*\{[\s\S]*background:\s*var\(--card-background\)/u);
    assert.match(css, /\.display-chat-dropdown-option\[aria-selected="true"\],[\s\S]*\.display-chat-dropdown-option\.is-selected\s*\{[\s\S]*background:\s*var\(--dropdown-option-selected-background\)[\s\S]*border-left-color:\s*var\(--accent-secondary\)[\s\S]*color:\s*var\(--text-primary\)/u);
    assert.match(css, /\.display-chat-dropdown-option\[aria-selected="true"\]::after,[\s\S]*content:\s*'✓'/u);
    assert.match(css, /\.display-chat-dropdown-option\.is-selected:hover,[\s\S]*background:\s*var\(--dropdown-option-selected-hover-background\)/u);
    assert.match(css, /\.display-chat-dropdown-option\[data-target-kind="group"\][\s\S]*--dropdown-option-selected-background/u);
    assert.match(css, /\.display-chat-dropdown-option\[data-target-kind="assistant"\][\s\S]*--dropdown-option-selected-background/u);
    assert.match(css, /--dropdown-option-background:\s*var\(--card-background\)/u);
    assert.doesNotMatch(css, /\.display-chat-dropdown-option\[data-target-kind="(?:group|assistant)"\][\s\S]*--dropdown-option-background/u);
    assert.match(theme, /:root\[data-theme-mode="light"\]\s+button:not\(\.file-label\)[\s\S]*background:\s*linear-gradient\([^;]+\)\s*!important/u);
    assert.match(css, /:root\[data-theme-mode="light"\]\s+button\.display-chat-dropdown-option\s*\{[\s\S]*background:\s*var\(--card-background\)\s*!important/u);
    assert.match(css, /:root\[data-theme-mode="light"\]\s+button\.display-chat-dropdown-option:hover,[\s\S]*background:\s*var\(--dropdown-option-hover-background\)\s*!important/u);
    assert.match(css, /:root\[data-theme-mode="light"\]\s+button\.display-chat-dropdown-option\.is-selected\s*\{[\s\S]*background:\s*var\(--dropdown-option-selected-background\)\s*!important/u);
});

test('Android 控制端收起入口保持边缘吸附', () => {
    const activity = fs.readFileSync(
        path.join(ROOT, 'src/apps/android-display/app/src/main/java/com/aasc/display/MainActivity.kt'),
        'utf8'
    );
    assert.match(activity, /layoutParams\.leftMargin = if \(collapsed\) -dp\(21\) else dp\(12\)/u);
    assert.match(activity, /layoutParams\.topMargin = if \(collapsed\) 0 else dp\(12\)/u);
});

test('显示端聊天全屏同位，外层背景透明而聊天控件使用实色主题背景', () => {
    const css = readPublic('css/display-chat.css');
    assert.match(css, /\.display-chat-layer\s*\{[\s\S]*padding:\s*0/u);
    assert.match(css, /\.display-chat-window\s*\{[\s\S]*width:\s*100%[\s\S]*height:\s*100%[\s\S]*background:\s*transparent/u);
    assert.match(css, /\.display-chat-header\s*\{[\s\S]*background:\s*var\(--bg-secondary\)/u);
    assert.match(css, /\.display-chat-status\s*\{[\s\S]*background:\s*var\(--bg-secondary\)/u);
    assert.match(css, /\.display-chat-compose\s*\{[\s\S]*background:\s*var\(--bg-secondary\)/u);
    assert.match(css, /\.display-chat-messages\s*\{[\s\S]*background:\s*transparent/u);
});

test('MMD 动作适配器只允许固定低级命令并限制计划步数', () => {
    const adapter = readPublic('js/display-mmd-command-adapter.js');
    assert.match(adapter, /MOTION_ADD/u);
    assert.match(adapter, /MOTION_DELETE/u);
    assert.match(adapter, /MODEL_BINDFACE/u);
    assert.match(adapter, /MODEL_BINDBONE/u);
    assert.match(adapter, /MAX_PLAN_STEPS = 32/u);
    assert.match(adapter, /不支持的 MMD 命令/u);
});

test('服务端区分显示端聊天同步和控制端 think 历史', () => {
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    const llm = fs.readFileSync(path.join(ROOT, 'src/external/llm/llm-service.js'), 'utf8');
    assert.match(server, /isDisplayChatSource/u);
    assert.match(server, /broadcastToControls\(\{[\s\S]{0,180}displayId/u);
    assert.match(server, /preserveThink:\s*data\.source === 'displayChat'/u);
    assert.match(server, /if \(data\.source === 'displayChat'\)/u);
    assert.match(llm, /function getHistory\(\)/u);
    assert.match(llm, /preserveThink/u);
    assert.match(llm, /filterHistoryByScope/u);
});

test('服务端提供 VRoid profile 和同源 VRM 代理', () => {
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    const service = fs.readFileSync(path.join(ROOT, 'src/apps/server/modules/vrm/vroid-model-service.js'), 'utf8');
    assert.match(server, /app\.get\('\/api\/vrm\/model'/u);
    assert.match(server, /app\.get\('\/api\/vrm\/model\/file'/u);
    assert.match(server, /app\.get\('\/api\/vrm\/model\/static'/u);
    assert.match(server, /createStaticMmdModelProfile/u);
    assert.match(service, /X-Api-Version/u);
    assert.match(service, /cloudfront\.net/u);
    assert.match(service, /http:\/\/c\.aasc\.us\/mnt\/mmd\//u);
    assert.match(service, /resolveStaticMmdAssetUrl/u);
    assert.match(service, /MAX_MODEL_BYTES/u);
});

test('显示端默认请求本地 PMX/VMD 清单且不把资源加入 Offline APK', () => {
    const mmd = readPublic('js/display-mmd.js');
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    assert.match(mmd, /\/api\/mmd\/resources/u);
    assert.match(mmd, /\/models\/mmd\//u);
    assert.match(server, /modelRoot:\s*path\.join\(PROJECT_ROOT, 'res', 'models'\)/u);
    assert.doesNotMatch(mmd, /release\/apkbuild|build:apk/u);
});

test('服务端为 Offline MMD 注册固定同源静态路径代理且保留 VRM 静态路由', () => {
    const server = fs.readFileSync(path.join(ROOT, 'src/apps/server/boot/server-app.js'), 'utf8');
    assert.match(server, /loadPreferredMmdResources/u);
    assert.match(server, /requestStaticMmdAsset/u);
    assert.ok(server.includes('app.get(/^\\/api\\/mmd\\/static\\/'));
    assert.match(server, /MMD 静态资源不接受查询参数/u);
    assert.match(server, /app\.get\('\/api\/vrm\/model\/static'/u);
});
