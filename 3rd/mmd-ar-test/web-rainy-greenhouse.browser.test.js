'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const puppeteer = require('puppeteer');

const output = path.join(__dirname, 'output/glasshouse');
const previewKey = 'aasc.mmdArTest.aoNormalPreview.v1';
const libraryKey = 'aasc.mmdArTest.lightingPresets.v1';

// 在同一个浏览器任务里操作复选框并绘制第一帧，避免等待多帧后才读到恢复的颜色。
// 只读取公开编辑器上下文，不替换模型、材质、着色器或相机。
function readFrame(click) {
    const { THREE, camera, scene, renderer, ambientOcclusion } = window.DisplayMmd.getEditorBridge().context;
    const house = scene.getObjectByName('MmdArRainyGreenhouse');
    const tub = house.getObjectByName('RainyGreenhouseTub');
    const rain = house.getObjectByProperty('isPoints', true).geometry.getAttribute('position');
    const toggle = document.querySelector('.mmd-ar-normal-preview input');
    if (click) toggle.click();
    ambientOcclusion.render();
    const gl = renderer.getContext();
    // 取局部平均色，避免把 TAA 的亚像素抖动或偶尔飘过的一片花瓣当成材质变化。
    const sample = point => {
        const p = point.clone().project(camera);
        const x = Math.floor((p.x+1)*gl.drawingBufferWidth/2);
        const y = Math.floor((p.y+1)*gl.drawingBufferHeight/2);
        const pixels = new Uint8Array(9*9*4);
        gl.readPixels(x-4,y-4,9,9,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const rgb = [0,0,0];
        for (let i=0;i<pixels.length;i+=4) {
            for (let c=0;c<3;c++) rgb[c] += pixels[i+c];
        }
        return rgb.map(value => Math.round(value / 81));
    };
    const point = (x,y,z) => new THREE.Vector3(x,y,z).applyMatrix4(house.matrixWorld);
    const back = house.getObjectByName('GreenhouseGreatRose').localToWorld(new THREE.Vector3(0,2.565,0));
    const head = point(0,1.75,0).project(camera);
    const shoes = point(0,0,0).project(camera);
    return {
        preview: window.MmdArTestNormalPreview, checked: toggle.checked,
        // 以默认米娅的归一化身高定位，保留足够的区域以容纳待机姿态和抗锯齿抖动。
        hair: sample(point(0,1.594,0)), bow: sample(point(0,1.214,0)), dress: sample(point(-.157,.821,0)),
        tub: sample(tub.getWorldPosition(new THREE.Vector3())),
        floor: sample(point(.685,0,-.18)), glError: gl.getError(), override: scene.overrideMaterial?.type ?? null,
        figure: [(head.x+1)*.5,(head.y-shoes.y)*.5,(1-shoes.y)*.5],
        far: camera.far, backDepth: -back.applyMatrix4(camera.matrixWorldInverse).z,
        modelDepth: -point(0,.85,0).applyMatrix4(camera.matrixWorldInverse).z,
        fog: [scene.fog.near, scene.fog.far], rain: [rain.count, rain.version, rain.getY(1)],
        gi: window.MmdArScreenLighting.giEnabled, history: ambientOcclusion.getTemporalState().historyValid,
        png: renderer.domElement.toDataURL('image/png').split(',')[1],
        renderer: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
    };
}

function checkMaterial(frame) {
    assert.equal(frame.preview, false);
    assert.equal(frame.checked, false);
    assert.equal(frame.glError, 0);
    assert.equal(frame.override, null);
    assert.ok(frame.far > frame.backDepth, '彩窗被相机远裁面截掉');
    assert.ok(frame.fog[0] < frame.backDepth && frame.backDepth < frame.fog[1]);
    assert.ok(frame.modelDepth < frame.fog[0],'角色不应处于雾内');
    const [x,height,foot] = frame.figure;
    assert.ok(x>.32 && x<.4 && height>.52 && height<.58 && foot>.81 && foot<.94,'未按室内参考图取景');
    assert.ok(frame.hair[0] > frame.hair[2]+12, '米娅金发缺少暖色');
    assert.ok(frame.bow[0] > frame.bow[1]+15 && frame.bow[0] > frame.bow[2]+15, '蝴蝶结未恢复红色');
    assert.ok(frame.dress[2] > frame.dress[0]+12, '裙摆未恢复浅蓝色');
    const [red, green, blue] = frame.tub;
    assert.ok(Math.min(red, green, blue) > 110 && green > red && blue > red,
        `玻璃缸内应呈明亮的水蓝色，实际 RGB 为 ${frame.tub}`);
    assert.ok(frame.floor[0] > frame.floor[2], '暖色地砖出现偏蓝');
}

async function openPage(t, width, height) {
    const app = express();
    app.get('/favicon.ico', (_req, res) => res.sendStatus(204));
    app.use('/mnt/mmd-ar', express.static(path.join(__dirname, 'web-dist')));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
    t.after(() => server.close());
    fs.mkdirSync(output, { recursive: true });
    const browser = await puppeteer.launch({
        headless: true, timeout: 150000, protocolTimeout: 900000,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(600000);
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error' || /WebGL.*(?:INVALID_|CONTEXT_LOST|shader error)/iu.test(message.text())) errors.push(message.text());
    });
    const ready = async () => {
        await page.waitForFunction(() => window.DisplayMmd?.getState().modelReady
            && window.DisplayMmd.getEditorBridge().context.currentPivot.visible
            && window.MmdArLightingPresetGroups?.aoPreview, { polling: 250 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        console.info('实拍页面就绪',width,height);
    };
    return { page, errors, ready, url: `http://127.0.0.1:${server.address().port}/mnt/mmd-ar/` };
}

test('SwiftShader 真实 PMX 页面隔离旧诊断值，取消预览首帧恢复玻璃缸、地砖、SSGI 和 TAA', { timeout: 2400000 }, async t => {
    const { page, errors, ready, url } = await openPage(t,820,496);
    const capture = async (name, click = false) => {
        const { png, ...frame } = await page.evaluate(readFrame, click);
        console.info(name,JSON.stringify(frame));
        fs.writeFileSync(path.join(output, name + '.png'),Buffer.from(png,'base64'));
        return frame;
    };
    // 同时模拟已保存的单项和旧 v1 命名预设，并保留一个非默认的渲染偏好。
    const legacy = JSON.parse(fs.readFileSync(path.join(__dirname, 'web-lighting-default-preset.json'), 'utf8'));
    legacy.presets[0].settings.aoPreview.enabled = true;
    legacy.presets[0].settings.render.taaEnabled = true;
    const seed = await page.evaluateOnNewDocument((key, library, file) => {
        localStorage.setItem(key, JSON.stringify({ enabled: true }));
        localStorage.setItem(library, JSON.stringify(file));
        localStorage.setItem('aasc.mmdArTest.render.v1', JSON.stringify(file.presets[0].settings.render));
    }, previewKey, libraryKey, legacy);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.removeScriptToEvaluateOnNewDocument(seed.identifier);
    await ready();
    const initial = await capture('legacy');
    assert.match(initial.renderer, /SwiftShader/iu);
    checkMaterial(initial);
    assert.equal(initial.rain[0], 260);
    assert.ok(initial.gi && initial.history);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), previewKey), null);
    await page.select('#displayMmdLightingPreset', legacy.presets[0].id);
    assert.equal(await page.evaluate(() => window.MmdArTestNormalPreview), false);
    const diagnostic = await capture('normals', true);
    assert.ok(diagnostic.preview && diagnostic.checked);
    assert.equal(diagnostic.history, false);
    assert.equal(diagnostic.glError, 0);
    assert.ok(diagnostic.floor[1] - diagnostic.floor[0] > 50, '水平地面应显示朝上的法线颜色');
    const saved = await page.evaluate((key, library) => {
        document.querySelector('[data-preset-name]').value = '手动预览期间保存';
        document.querySelector('[data-preset-action="save"]').click();
        return [localStorage.getItem(key), JSON.parse(localStorage.getItem(library)).presets.at(-1)];
    }, previewKey, libraryKey);
    assert.equal(saved[0], null);
    assert.equal(saved[1].name, '手动预览期间保存');
    assert.equal(saved[1].settings.aoPreview.enabled, false);
    const restored = await capture('restored', true);
    checkMaterial(restored);
    assert.ok(restored.floor.every((value,i)=>Math.abs(value-initial.floor[i])<24),'取消首帧应恢复地面原色');
    assert.ok(restored.gi && restored.history);
    assert.ok(restored.rain[1] > initial.rain[1]);
    assert.notEqual(restored.rain[2], initial.rain[2]);
    await page.$eval('.mmd-ar-normal-preview input', input => input.click());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready();
    checkMaterial(await capture('reloaded'));
    // 走实际页面的复选框事件，保证花房和诊断预览互不干扰，且反复切换不会丢失原雾。
    const toggles = await page.evaluate(() => {
        const { scene } = window.DisplayMmd.getEditorBridge().context;
        const room = scene.getObjectByName('MmdArRainyGreenhouse');
        const checkbox = document.getElementById('mmdArRainyGreenhouseToggle');
        const fog = scene.fog;
        const read = () => [checkbox.checked, window.MmdArRainyGreenhouse.enabled,
            room.visible, scene.fog === fog, window.MmdArTestNormalPreview];
        checkbox.click();
        const off = read();
        checkbox.click();
        return [off, read()];
    });
    assert.deepEqual(toggles, [[false, false, false, false, false], [true, true, true, true, false]]);
    assert.deepEqual(errors, []);
});

// 在同一帧内切换面板可写的光照配置，PMX、雨滴、相机与水纹不会在两次取样之间移动。
// 用完整像素区域检查阴影和受光效果，不能仅凭 castShadow 标志断言材质已经接上光照。
function compareLights() {
    const display = window.DisplayMmd;
    const { scene, renderer, ambientOcclusion, currentPivot } = display.getEditorBridge().context;
    const gl = renderer.getContext();
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    const previous = display.getLighting();
    const pictures = {};
    const take = name => {
        // 对比的是同一帧的直接光、阴影与空气透视，排除上一张图的时域残影。
        ambientOcclusion.render({ bypassTemporal:true });
        const pixels = new Uint8Array(width*height*4);
        gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        pictures[name] = renderer.domElement.toDataURL().split(',')[1];
        return pixels;
    };
    const compare = (first,second,rect) => {
        let sum = 0, lighter = 0, n = 0;
        for (let y = Math.floor(rect[1]*height); y < rect[3]*height; ++y) {
            for (let x = Math.floor(rect[0]*width); x < rect[2]*width; ++x) {
                const i = ((height-1-y)*width+x)*4;
                let delta = 0;
                for (let k = 0; k < 3; ++k) {
                    sum += Math.abs(second[i+k]-first[i+k]);
                    delta += second[i+k]-first[i+k];
                }
                if (delta > 30) ++lighter;
                ++n;
            }
        }
        return { average: sum/(3*n), brighter: lighter/n };
    };
    const entryLight = scene.getObjectByName('GreenhouseEntryLight');
    const power = entryLight.intensity;
    const { unit } = scene.getObjectByName('GreenhouseCarvings').material.uniforms;
    const scale = unit.value;
    const house = scene.getObjectByName('MmdArRainyGreenhouse');
    const environment = house.getObjectByName('GreenhouseCarvings').material.envMap;
    const reflections = new Map();
    let pbrMeshes = 0, actorMaterials = 0, leaked = false;
    house.traverse(node=>{
        if (!node.isMesh || !node.material.isMeshStandardMaterial) return;
        ++pbrMeshes;
        if (node.material.envMap===environment) reflections.set(node.material,node.material.envMapIntensity);
    });
    currentPivot.traverse(node=>{
        if (!node.isMesh) return;
        for (const material of [node.material].flat()) {
            ++actorMaterials;
            if (material.envMap===environment) leaked = true;
        }
    });
    const restore = ()=>{
        for (const [material,intensity] of reflections) material.envMapIntensity = intensity;
    };
    try {
        const lights = scene.children.filter(item => item.isDirectionalLight && item.castShadow);
        const receiver = scene.children.find(item => item.material?.isShadowMaterial);
        const floor = scene.getObjectByName('GreenhouseMarbleFloor');
        const shadow = take('lit-default');
        // 同一帧只关掉布景的环境反射。不能让窗光贴图改变 PMX，也不能只挂上贴图却不出反射。
        for (const material of reflections.keys()) material.envMapIntensity = 0;
        const matte = take('lit-no-reflection');
        restore();
        const reflected = take('lit-reflection');
        const span = lights.map(light => light.shadow.camera.right-light.shadow.camera.left);
        const plane = receiver.visible;
        // 独立关掉柔光，再把片元深度差压到近似零，使所有布景都使用中景权重。
        // 两张对照只改变各自的参数，不移动相机、光源、布景或角色。
        entryLight.intensity = 0;
        const noEntry = take('lit-no-entry');
        entryLight.intensity = power;
        unit.value = scale*1e5;
        const flat = take('lit-no-depth');
        unit.value = scale;
        // 两盏方向光各自投影时，Three.js 将重新编译使用两张贴图的材质。
        // 把补光转到另一边，验证真实纹素随灯位变化，且原有单灯阴影也继续覆盖花房。
        display.setLighting({shadowSource:'fill',fillDirection:{longitude:76,latitude:37}});
        const dual = take('lit-dual-shadow');
        const maps = scene.children.filter(item => item.isDirectionalLight && item.castShadow && item.shadow.map)
            .map(item => item.shadow.camera.right-item.shadow.camera.left);
        display.setLighting(previous);
        display.setLighting({keyShadowEnabled:false,shadowSource:'none'});
        const unshadowed = take('lit-no-shadow');
        const disabled = !renderer.shadowMap.enabled;
        display.setLighting({keyIntensity: .12, fillEnabled:false, ambientColor:'#73a1e5', ambientIntensity:.42});
        const dimmed = take('lit-low-light');
        return {
            pictures, span, maps, plane, disabled, receives:floor.receiveShadow,
            pbrMeshes, actorMaterials, reflectedMaterials:reflections.size,
            isolated:environment?.isTexture && scene.environment!==environment && !leaked,
            brass:compare(matte,reflected,[.583,.545,.632,.617]),
            wet:compare(matte,reflected,[.404,.820,.672,.960]),
            actor:compare(matte,reflected,[.343,.408,.374,.435]),
            restored:compare(shadow,reflected,[.583,.545,.632,.617]),
            entry:compare(noEntry,shadow,[.333,.405,.378,.578]),
            near:compare(shadow,flat,[.01,.69,.18,.98]),
            middle:compare(shadow,flat,[.333,.405,.378,.578]),
            far:compare(shadow,flat,[.283,.10,.403,.30]),
            fill:compare(shadow,dual,[.025,.36,.29,.978]),
            floor:compare(shadow,unshadowed,[.397,.812,.705,.976]),
            props:compare(unshadowed,dimmed,[.732,.421,.91,.937]),
            flowers:compare(unshadowed,dimmed,[.03,.52,.214,.885]),
            glError:gl.getError()
        };
    } finally {
        restore();
        entryLight.intensity = power;
        unit.value = scale;
        display.setLighting(previous);
    }
}

function readPose() {
    const { camera, currentPivot, scene } = window.DisplayMmd.getEditorBridge().context;
    const greenhouse = scene.getObjectByName('MmdArRainyGreenhouse');
    const plane = scene.children.find(item => item.material?.isShadowMaterial);
    const key = scene.children.find(item => item.isDirectionalLight && item.castShadow);
    return {
        eye: camera.position.toArray(), actor: currentPivot.position.toArray(), direction: currentPivot.quaternion.toArray(),
        room: greenhouse.position.toArray(), visible: greenhouse.visible, plane: plane.visible,
        shadowWidth: key ? key.shadow.camera.right-key.shadow.camera.left : 0,
        distance: camera.position.distanceTo(currentPivot.position)
    };
}

test('SwiftShader 实景光照、主光阴影、第三人称鼠标和触摸环绕、移动跟随、缩放及关闭恢复', { timeout: 2400000 }, async t => {
    const { page, errors, ready, url } = await openPage(t,640,360);
    const advance = async () => page.evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const record = async name => {
        const pose = await page.evaluate(readPose);
        console.info(name,JSON.stringify(pose));
        return pose;
    };
    const drag = async (button,x,y) => {
        await page.mouse.move(320,180);
        await page.mouse.down({button});
        await page.mouse.move(320+x,180+y);
        await page.mouse.up({button});
        await advance();
    };
    const length = (a,b) => Math.hypot(...a.map((v,i)=>v-b[i]));
    const subtract = (a,b) => a.map((v,i)=>v-b[i]);
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await ready();
    const { pictures,...light } = await page.evaluate(compareLights);
    for (const [name,data] of Object.entries(pictures)) {
        fs.writeFileSync(path.join(output,name+'.png'),Buffer.from(data,'base64'));
    }
    console.info('光影对比',JSON.stringify(light));
    assert.equal(light.glError,0);
    assert.ok(light.span.length && light.receives && !light.plane && light.disabled);
    assert.equal(light.maps.length,2);
    assert.ok(light.pbrMeshes>0 && light.reflectedMaterials>1 && light.actorMaterials>0 && light.isolated,
        '环境贴图须由花房共享，不能写到场景或 PMX');
    assert.ok(light.brass.average>3 && light.wet.average>2,'黄铜和湿地应能反射窗格与暖灯');
    assert.ok(light.actor.average<2 && light.restored.average<1,'PMX 保持原色，重新启用环境反射应立即恢复');
    assert.ok(light.entry.average>3 && light.entry.brighter>.15,'入口柔光应提亮人物');
    assert.ok(light.near.average>5 && light.far.average>5 && light.middle.average<3,
        '景深方向的明暗过渡应作用于近处花叶和远窗，保留 PMX 自身材质');
    assert.ok(light.maps.every(size=>size>light.span[0]*.5) && light.fill.average>1,
        '独立补光阴影应覆盖花房，转动灯位后前景明暗应变化');
    assert.ok(light.floor.brighter>.015, '关阴影后部分地砖应明显变亮');
    assert.ok(light.props.average>5 && light.flowers.average>5, '家具与前景花叶应跟随灯光面板');
    await advance();
    const start = await record('初始');
    // 先平移再环绕，防止把正在缓动的镜头角度误认为跟随位移。
    await drag('right',40,5);
    const moved = await record('右键移动角色');
    assert.ok(length(moved.actor,start.actor)>1 && Math.abs(moved.actor[1]-start.actor[1])<.001);
    assert.deepEqual(moved.room,start.room);
    assert.ok(length(subtract(moved.eye,start.eye),subtract(moved.actor,start.actor))<.45,
        '机位应随人物同步移动，允许待机动作的中心骨偏移');
    await drag('left',-45,7);
    const orbit = await record('左键环绕');
    assert.ok(length(orbit.eye,moved.eye)>2);
    assert.ok(length(orbit.direction,start.direction)<.0001,'环绕不应转动人物');
    assert.ok(length(orbit.actor,moved.actor)<.001);
    await page.mouse.wheel({deltaY:-150});
    await advance();
    const zoom = await record('滚轮拉近');
    assert.ok(zoom.distance<orbit.distance*.95);
    // 使用 Chromium 触摸输入，让浏览器分发真实 pointer 事件。双指中心也向右平移，
    // 验证此时只有缩放生效，不会碰到原有的双指平移角色或平移相机分支。
    const input = await page.createCDPSession();
    const touch = async (from,to) => {
        const dispatch = async (type,xs) => input.send('Input.dispatchTouchEvent',{
            type, touchPoints:xs.map((x,index)=>({x,y:180,id:index+1}))
        });
        await dispatch('touchStart',from);
        await dispatch('touchMove',to);
        await dispatch('touchEnd',[]);
        await advance();
    };
    await input.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    await touch([320],[387]);
    const swipe = await record('单指反向环绕');
    assert.ok(swipe.eye[0]<zoom.eye[0]-2);
    assert.ok(length(swipe.direction,start.direction)<.0001);
    await touch([260,380],[247,423]);
    const pinch = await record('双指拉近');
    assert.ok(pinch.distance<swipe.distance*.8);
    assert.ok(length(pinch.actor,moved.actor)<.001);
    await input.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await input.detach();
    await page.evaluate(() => document.getElementById('mmdArRainyGreenhouseToggle').click());
    await advance();
    const off = await record('关闭花房');
    assert.ok(!off.visible && off.plane && off.shadowWidth < start.shadowWidth);
    await drag('left',24,0);
    const model = await record('原角色旋转');
    assert.ok(length(model.direction,off.direction)>.005);
    assert.deepEqual(errors,[]);
});

// 在生成网页上使用真实编辑器和 AR 接口。跟随一旦错误抢回机位，下一帧就会出现明显坐标差。
async function verifyCameraOwners() {
    const display = window.DisplayMmd;
    const editor = display.getEditorBridge();
    const { camera, currentPivot, THREE } = editor.context;
    const actor = currentPivot.position.clone();
    const original = camera.position.clone();
    const wait = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    const supplied = [17,24,63];
    const view = editor.cameraView();
    const arFlag = window.MmdArTestAframeMode;
    const result = {};
    try {
        editor.setCameraView({ ...view, position:supplied });
        await wait();
        result.editorError = camera.position.distanceTo(new THREE.Vector3(...supplied));
        editor.resetCameraView();
        await wait();
        result.editorReleased = camera.position.distanceTo(original)<3;

        window.MmdArTestAframeMode = true;
        result.applied = display.setArCameraPose({
            anchorMatrix:new THREE.Matrix4().makeTranslation(0,0,-3).toArray(),
            projectionMatrix:new THREE.PerspectiveCamera(55,innerWidth/innerHeight,.1,200).projectionMatrix.toArray(),
            targetAspect:1
        });
        const arPosition = camera.position.clone();
        const arRotation = camera.quaternion.clone();
        result.arMoved = arPosition.distanceTo(original)>5;
        await wait();
        result.arError = camera.position.distanceTo(arPosition);
        result.arAngle = camera.quaternion.angleTo(arRotation);
    } finally {
        editor.resetCameraView();
        if (result.applied) display.resetArCameraPose();
        if (arFlag === undefined) delete window.MmdArTestAframeMode;
        else window.MmdArTestAframeMode = arFlag;
    }
    await wait();
    result.actorDelta = currentPivot.position.distanceTo(actor);
    result.backToOrbit = camera.position.distanceTo(original)<3;
    return result;
}

// 大图实拍单独运行，避免每次功能回归都在软件光栅器上等待全分辨率渲染。
// 每个视口使用全新的空配置，截取的 PNG 直接来自 WebGL 画布或 Chromium 整页。
const shot = process.env.MMD_AR_GREENHOUSE_SHOT;

// 只在自动测试页内改变单个入射方向。先拍正常的近景，再用原渲染器直接读回材质，
// 避免屏幕光照、时域历史和动态雨粒让本来不透光的物体也出现跨帧差值。
function comparePlantLighting() {
    const { THREE, scene, renderer, camera, ambientOcclusion } = window.DisplayMmd.getEditorBridge().context;
    const root = scene.getObjectByName('MmdArRainyGreenhouse');
    const strength = name=>root.getObjectByName(name).material.uniforms.transmissionStrength;
    const leaf = strength('GreenhouseLeaves'), petal = strength('GreenhousePeonies');
    const gl = renderer.getContext();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const pictures = {};
    const capture = name=>{
        ambientOcclusion.render({bypassTemporal:true});
        pictures[name] = renderer.domElement.toDataURL().split(',')[1];
    };
    // 花床机位固定为 16:9。按 1344×756 实拍的圆心和半径换算到当前画布，
    // 只取花瓣或叶面内部，避开会随雨效和景深改变的背景与边缘。
    const samplePlant = (x0,y0,radius0)=>{
        const cx = Math.round(x0*w/1344), cy = Math.round(y0*h/756), radius = Math.floor(radius0*h/756);
        const width = radius*2+1, pixels = new Uint8Array(width*width*4);
        gl.readPixels(cx-radius,h-1-cy-radius,width,width,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        let saturation=0, luma=0, count=0;
        for (let y=-radius;y<=radius;++y) for (let x=-radius;x<=radius;++x) {
            if (x*x+y*y>radius*radius) continue;
            const i = 4*((y+radius)*width+x+radius);
            const r = pixels[i], g = pixels[i+1], b = pixels[i+2];
            const value = Math.max(r,g,b);
            saturation += value ? 1-Math.min(r,g,b)/value : 0;
            luma += .2126*r+.7152*g+.0722*b;
            ++count;
        }
        return {saturation:100*saturation/count,luma:luma/count};
    };
    const lights = new Map();
    scene.traverse(item=>{ if (item.isLight) lights.set(item,item.intensity); });
    const ambient = scene.children.find(item=>item.isAmbientLight);
    const key = scene.children.find(item=>item.isDirectionalLight && item.castShadow);
    const position = key.position.clone(), shadow = renderer.shadowMap.enabled;
    const oldLeaf = leaf.value, oldPetal = petal.value;
    const lightDistance = position.distanceTo(key.target.position);
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const draw = (green,pink)=>{
        leaf.value = green;
        petal.value = pink;
        renderer.render(scene,camera);
    };
    const read = (green,pink)=>{
        draw(green,pink);
        const pixels = new Uint8Array(w*h*4);
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        return pixels;
    };
    // 换灯位或投影状态的首幅图中，即使透光一直关闭，远处的花心也可能变化。
    // 同一动画帧内先绘制一次，再采集固定光照下的基线，雨效和角色不向前推进。
    const baseline = ()=>{
        draw(0,0);
        return read(0,0);
    };
    const gain = (before,after)=>{
        let total = 0;
        for (let i=0; i<before.length; i+=4) {
            for (let c=0;c<3;++c) total += Math.max(0,after[i+c]-before[i+c]);
        }
        return total/(w*h*3);
    };
    // 没有透射光的对照组同时检查变亮和变暗，避免只统计正增量时漏掉偏差。
    const difference = (a,b)=>gain(a,b)+gain(b,a);
    try {
        capture('plant-daylight');
        const bloom = samplePlant(673,488,120);
        const leafLuma = { shade:samplePlant(380,448,34).luma, sun:samplePlant(221,521,23).luma };
        leaf.value = petal.value = 0;
        capture('plant-no-transmission');
        // 同一个相机、同一帧。单独测量外界光穿过叶片和花瓣的贡献。
        for (const lamp of lights.keys()) lamp.intensity = 0;
        const black = baseline(), dark = difference(black,read(1,1));
        // 确认环境光确实照亮了场景，同时不会被重复算入花叶背光。
        ambient.intensity = lights.get(ambient);
        const diffuse = baseline(), ambientLift = gain(black,diffuse), ambientThrough = difference(diffuse,read(1,1));
        ambient.intensity = 0;
        key.intensity = lights.get(key);
        key.position.copy(key.target.position).addScaledVector(forward,lightDistance);
        renderer.shadowMap.enabled = false;
        const unlit = baseline(), leaves = read(1,0), all = read(1,1);
        const foliage = gain(unlit,leaves), flowers = gain(leaves,all);
        renderer.shadowMap.enabled = true;
        const covered = gain(baseline(),read(1,1));
        key.position.copy(key.target.position).addScaledVector(forward,-lightDistance);
        renderer.shadowMap.enabled = false;
        const front = baseline(), direct = difference(front,read(1,1));
        const repeat = difference(front,read(0,0));
        return { pictures, bloom, leafLuma, foliage, flowers, covered, direct, repeat, dark, ambientLift, ambientThrough, glError:gl.getError(),
            renderer:gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL) };
    } finally {
        for (const [lamp,intensity] of lights) lamp.intensity = intensity;
        key.position.copy(position);
        renderer.shadowMap.enabled = shadow;
        leaf.value = oldLeaf;
        petal.value = oldPetal;
        ambientOcclusion.invalidateTemporal();
    }
}

if (shot==='flowers') test('SwiftShader 花瓣和叶片近景透光随入射方向与投影改变', { timeout:2400000 }, async t=>{
    const { page,errors,ready,url } = await openPage(t,704,396);
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await ready();
    await page.evaluate(async ()=>{
        const editor = window.DisplayMmd.getEditorBridge();
        const { THREE,scene,camera } = editor.context;
        const room = scene.getObjectByName('MmdArRainyGreenhouse');
        const shot = camera.clone();
        shot.position.copy(room.localToWorld(new THREE.Vector3(-.60,.983,3.18)));
        shot.lookAt(room.localToWorld(new THREE.Vector3(-.741,.565,2.142)));
        editor.setCameraView({position:shot.position.toArray(),quaternion:shot.quaternion.toArray()});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    const { pictures,...result } = await page.evaluate(comparePlantLighting);
    for (const [name,data] of Object.entries(pictures)) {
        fs.writeFileSync(path.join(output,name+'.png'),Buffer.from(data,'base64'));
    }
    console.info('花叶透光',JSON.stringify(result));
    assert.match(result.renderer,/SwiftShader/iu);
    assert.equal(result.glError,0);
    // 原版在核显同机位实拍约为 60% 和 65，允许光栅化及后处理分辨率带来的差异。
    assert.ok(Math.abs(result.bloom.saturation-60)<5 && Math.abs(result.bloom.luma-65)<7,
        '日光下中央粉花应保持原来的饱和度和明暗');
    // 第一轮实拍约为 24 和 74。漫反射翻倍后仍经过色调映射，按实际画布取值检查两处明暗。
    assert.ok(Math.abs(result.leafLuma.shade-43)<5,'花丛阴面的叶片应提亮并保留暗部');
    assert.ok(Math.abs(result.leafLuma.sun-119)<9,'向阳叶片也应提亮并保留受光层次');
    assert.ok(result.ambientLift>1 && result.ambientThrough<.01,'环境光只能改变反射，不能造成整片透光');
    assert.ok(result.foliage>1 && result.flowers>2,'逆光时叶肉和花瓣都应产生透光');
    const back = result.foliage+result.flowers;
    assert.ok(result.repeat<.01,'固定灯位下两次关闭透光的画面应一致');
    assert.ok(result.direct<.01,'正面顺光不应点亮花瓣背部');
    assert.ok(result.covered<back*.95 && result.covered>0,'阴影应衰减部分透光');
    assert.ok(result.dark<.01,'没有入射光时花叶不能自行发光');
    assert.deepEqual(errors,[]);
});

if (shot && shot!=='flowers') test('SwiftShader 空存储实拍室内取景和环绕视角', { timeout: 3600000 }, async t => {
    const sizes = { landscape:[1344,756], portrait:[420,822], orbit:[768,432] };
    assert.ok(Object.hasOwn(sizes,shot),'实拍模式可选 landscape、portrait、orbit');
    const [width,height] = sizes[shot];
    const { page, errors, ready, url } = await openPage(t,width,height);
    const capture = async name => {
        const { png,...frame } = await page.evaluate(() => {
            const { THREE,camera,scene,renderer,ambientOcclusion } = window.DisplayMmd.getEditorBridge().context;
            const root = scene.getObjectByName('MmdArRainyGreenhouse');
            const gl = renderer.getContext();
            const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
            const project = (target,y) => {
                const p = target.localToWorld(new THREE.Vector3(0,y,0)).project(camera);
                return [Math.round((1+p.x)*w/2),Math.round((1-p.y)*h/2)];
            };
            ambientOcclusion.render();
            // 头脚坐标只用来核对取景。转到窗外时，前景遮住人物也是正确结果。
            // 屋顶曾经直接关闭 visible，实体、花叶和灯光晕则在合批后的着色器中隐藏。
            const hidden = [], masked = [];
            let meshes = 0, instances = 0, casters = 0, receivers = 0, lights = 0;
            root.traverse(object => {
                if (!object.visible) hidden.push(object.name || object.type);
                if (object.isLight) ++lights;
                if (!object.isMesh) return;
                ++meshes;
                if (object.isInstancedMesh) instances += object.count;
                if (object.castShadow) ++casters;
                if (object.receiveShadow) ++receivers;
                if (object.material.uniforms?.hiddenParts) masked.push(object.name || object.type);
            });
            const edge = root.getObjectByName('GreenhousePorcelainRim').getWorldPosition(new THREE.Vector3()).project(camera);
            const x = Math.floor((1+edge.x)*w/2), y = Math.floor((1+edge.y)*h/2);
            const rim = new Uint8Array(4);
            if (x>=0 && x<w && y>=0 && y<h) gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rim);
            const { focusDepth, unit } = root.getObjectByName('GreenhouseCarvings').material.uniforms;
            const actor = root.localToWorld(new THREE.Vector3(0,.875,0)).applyMatrix4(camera.matrixWorldInverse);
            return {
                size:[w,h], scale:root.scale.x, head:project(root,1.75), feet:project(root,0),
                focusError:Math.abs(focusDepth.value+actor.z)/unit.value,
                hidden, masked, inventory:{ meshes, instances, casters, receivers, lights },
                rose:project(root.getObjectByName('GreenhouseGreatRose'),2.565), rim:[...rim],
                eye:camera.position.toArray(), far:camera.far, fog:[scene.fog.near,scene.fog.far],
                preview:window.MmdArTestNormalPreview, override:scene.overrideMaterial?.type ?? null,
                renderer:gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
                glError:gl.getError(), png:renderer.domElement.toDataURL().split(',')[1]
            };
        });
        fs.writeFileSync(path.join(output,name+'.png'),Buffer.from(png,'base64'));
        console.info(name,JSON.stringify(frame));
        assert.match(frame.renderer,/SwiftShader/iu);
        assert.equal(frame.preview,false);
        assert.equal(frame.override,null);
        assert.equal(frame.glError,0);
        assert.deepEqual(frame.size,[width,height]);
        assert.ok(frame.focusError<.1,'镜头切换后光照参考应留在人物中段，允许待机动作的中心骨偏移');
        assert.deepEqual(frame.hidden,[],'切换镜头时不应关闭花房节点');
        assert.deepEqual(frame.masked,[],'合批物件和灯光晕不应使用按镜头隐藏的着色器');
        for (const [x,y] of [frame.head,frame.feet]) {
            assert.ok(x>0 && x<width && y>0 && y<height,'人物基准点的投影应在画幅内');
        }
        return frame;
    };
    const turn = async (yaw,pitch,name) => {
        await page.evaluate((y,p)=>window.DisplayMmd.setCameraViewRotation(y,p),yaw,pitch);
        await page.waitForFunction(target=>{
            const { THREE,camera } = window.DisplayMmd.getEditorBridge().context;
            const forward = camera.getWorldDirection(new THREE.Vector3());
            const diff = Math.atan2(-forward.x,-forward.z)-target;
            return Math.cos(diff)>Math.cos(.025);
        },{ polling:'raf' },yaw);
        return capture(name);
    };
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await ready();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
    if (shot === 'orbit') {
        const front = await capture('sunlit-front');
        for (const [yaw,name] of [[-Math.PI/2,'side'],[-Math.PI,'back'],[Math.PI/2,'right'],[0,'return']]) {
            const frame = await turn(yaw,.074,'sunlit-'+name);
            assert.deepEqual(frame.inventory,front.inventory,'环绕期间布景、光源和阴影数量应稳定');
        }
        const owners = await page.evaluate(verifyCameraOwners);
        console.info('相机接管',JSON.stringify(owners));
        assert.ok(owners.editorError<.001 && owners.editorReleased);
        assert.ok(owners.applied && owners.arMoved && owners.arError<.001 && owners.arAngle<.001);
        assert.ok(owners.actorDelta<.001 && owners.backToOrbit);
    } else {
        const frame = await capture(shot==='portrait'?'sunlit-portrait':'sunlit-final');
        assert.ok(frame.head[0]>.31*width && frame.head[0]<.40*width);
        if (shot === 'landscape') {
            assert.ok(frame.feet[1]-frame.head[1]>height*.52);
            assert.ok(frame.rim.slice(0,3).every(value=>value>140),'瓷沿应保留明亮的浅色');
            await page.screenshot({path:path.join(output,'sunlit-final-page.png')});
            await turn(.159,.124,'sunlit-final-angle');
        }
    }
    assert.deepEqual(errors,[]);
});
