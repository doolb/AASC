'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = __dirname;
const sourcePath = path.join(root, 'web-rainy-greenhouse.mjs');
const buildPath = path.join(root, 'build.js');
const generatedPath = path.join(root, 'web-dist/js/web-rainy-greenhouse.mjs');
const generatedRuntimePath = path.join(root, 'web-dist/js/display-pmx-runtime.js');

// 用真实 Three.js 场景和最小的开关宿主验证数值，避免仅检查构建字符串就漏掉整屏雾色。
async function createFixture(t, waitForModel = false) {
    const THREE = await import('three');
    const { createRainyGreenhouse } = await import('./web-rainy-greenhouse.mjs');
    const camera = new THREE.PerspectiveCamera(28, 1312 / 794, 1, 200);
    const scene = new THREE.Scene();
    const originalFog = new THREE.FogExp2(0x334455, 0.01);
    scene.fog = originalFog;
    const toggle = new EventTarget();
    const ui = { style: {}, querySelector: () => toggle, remove() { this.removed = true; } };
    globalThis.document = { createElement: () => ui, getElementById: () => toggle, body: { append() {} } };
    globalThis.window = {};
    t.after(() => {
        delete globalThis.document;
        delete globalThis.window;
    });
    const greenhouse = createRainyGreenhouse({ THREE, scene, renderer: {}, camera, waitForModel });
    const group = scene.getObjectByName('MmdArRainyGreenhouse');
    return { THREE, camera, scene, greenhouse, group, originalFog, toggle, ui };
}

test('雨天花房模块保持独立页程序化实现', () => {
    const source = fs.readFileSync(sourcePath, 'utf8');
    assert.match(source, /createRainyGreenhouse/);
    assert.match(source, /MmdArRainyGreenhouse/);
    assert.match(source, /rainCount = 260/);
    assert.match(source, /mmdArRainyGreenhouseToggle/);
    assert.match(source, /fitToModelHeight/);
    for (const name of fs.readdirSync(root).filter(name => /^web-(?:rainy-greenhouse|greenhouse-\w+)\.mjs$/u.test(name))) {
        assert.doesNotMatch(fs.readFileSync(path.join(root, name), 'utf8'),
            /https?:\/\/|reference-greenhouse|\.glb\b|TextureLoader|new Image\(/u, name);
    }
});

test('构建脚本注入雨天模块并接入生命周期', () => {
    const main = fs.readFileSync(buildPath, 'utf8');
    assert.match(main, /injectGreenhouse\(runtimeSource, rainyGreenhouseUrl\)/);
    const build = fs.readFileSync(path.join(root, 'web-greenhouse-build.js'), 'utf8');
    assert.match(build, /web-rainy-greenhouse\.mjs/);
    assert.match(build, /rainyGreenhouse\.update/);
    assert.match(build, /rainyGreenhouse\.dispose/);
    assert.match(build, /rainyGreenhouse\.fitToModelHeight/);
    assert.match(build, /const cameraAnchor = '    const camera =/);
});

test('最近一次网页构建包含雨天模块和 runtime 引用', () => {
    assert.equal(fs.existsSync(generatedPath), true);
    assert.equal(fs.existsSync(generatedRuntimePath), true);
    const runtime = fs.readFileSync(generatedRuntimePath, 'utf8');
    assert.match(runtime, /web-rainy-greenhouse\.mjs\?v=/);
    assert.match(runtime, /rainyGreenhouse\.update/);
    assert.match(runtime, /rainyGreenhouse\.dispose/);
    const cameraIndex = runtime.indexOf('const camera = new THREE.PerspectiveCamera');
    assert.ok(cameraIndex >= 0 && cameraIndex < runtime.indexOf('createRainyGreenhouse({'));
    assert.match(runtime, /viewBounds\.union\(rainyGreenhouse\.getBounds\(\)\)/);
    assert.match(runtime, /calculatePmxCameraFrame\(viewBounds,/);
    assert.match(runtime, /cameraClip\.fit\(root, viewBounds, frame\.far\)/);
    assert.match(runtime, /applyAoRadius\(bounds\)/);
    assert.match(runtime, /includeRoom && !arCameraState.active/);
    assert.match(runtime, /!cameraMotion.isImageCameraOwned\(\) && !editorCameraControl.view/);
    assert.match(runtime, /frame.center.copy\(view.center\)/);

    // 验证源文件 → 场景模块 → PMX runtime → 页面入口的缓存指纹，防止浏览器继续加载旧副本。
    const version = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
    const entry = path.join(root, 'web-dist/js/display-mmd.js');
    const moduleText = fs.readFileSync(generatedPath, 'utf8');
    const refs = [...moduleText.matchAll(/from '\.\/(web-greenhouse-\w+\.mjs)\?v=([0-9a-f]{12})'/gu)];
    assert.equal(refs.length, 8);
    for (const [,file,hash] of refs) {
        assert.equal(version(path.join(root,file)),hash);
        assert.equal(version(path.join(path.dirname(generatedPath),file)),hash);
    }
    assert.equal(moduleText.replace(/\?v=[0-9a-f]{12}/gu,''), fs.readFileSync(sourcePath, 'utf8'));
    assert.ok(runtime.includes(`web-rainy-greenhouse.mjs?v=${version(generatedPath)}`));
    assert.ok(fs.readFileSync(entry, 'utf8').includes(`display-pmx-runtime.js?v=${version(generatedRuntimePath)}`));
    const controls = fs.readFileSync(entry,'utf8');
    assert.match(controls,/cameraControl: state\.runtime\?\.isGreenhouseFollowing/);
    assert.match(controls,/state\.runtime\.moveGreenhouseCharacter\(deltaX, deltaY\)/);
    assert.match(runtime,/followTestShadowRoot\(\);\s+syncJointShadowFitMode\(\);\s+syncGreenhouseShadows\(\);/);
    assert.match(runtime,/rainyGreenhouse\.follow\.advance\(delta\)/);
    assert.ok(fs.readFileSync(path.join(root, 'web-dist/index.html'), 'utf8').includes(`display-mmd.js?v=${version(entry)}`));
});

test('联合取景拉远及换角后，主体在清晰区，远窗有浅雾且局部灯光与雨粒按比例适配', async t => {
    const { THREE, camera, scene, group, greenhouse } = await createFixture(t);
    const fog = scene.fog;
    const lights = group.children.filter(child => child.isPointLight);
    const rain = group.getObjectByProperty('isPoints', true);
    assert.equal(lights.length, 3);
    const initialIntensity = lights[0].intensity;
    const initialDistance = lights[0].distance;
    const initialSize = rain.material.size;
    for (const expected of [1, 11.54269, 0.25, 12, 1]) {
        const scale = greenhouse.fitToModelHeight(1.75 * expected);
        assert.ok(Math.abs(scale - expected) < 1e-10);
        assert.equal(group.scale.x, scale);
        assert.equal(lights[0].distance, initialDistance * scale);
        assert.equal(lights[0].intensity, initialIntensity * scale * scale);
        assert.equal(rain.material.size, initialSize * scale);
        const wall = group.getObjectByName('GreenhouseGreatRose').getWorldPosition(new THREE.Vector3());
        for (const distance of [6.36, 9.64, 14, 40]) {
            camera.position.set(0, 2.05 * scale, distance * scale);
            greenhouse.update(100, 0.016);
            const rearWindowDepth = camera.position.z - wall.z;
            assert.equal(scene.fog, fog);
            assert.ok(fog.near >= camera.position.z, '角色和更靠前的浴缸不能被雾淹没');
            assert.ok(fog.near < rearWindowDepth && rearWindowDepth < fog.far, '后墙位于雾的过渡区');
            assert.equal(scene.overrideMaterial, null);
        }
    }
    assert.equal(greenhouse.fitToModelHeight(NaN), 1);
    greenhouse.dispose();
});

test('花房开关控制雨幕、水滴和涟漪，关闭和释放恢复原雾', async t => {
    const { scene, group, greenhouse, originalFog, toggle, ui } = await createFixture(t);
    const fog = scene.fog;
    const rain = group.getObjectByProperty('isPoints', true).geometry.getAttribute('position');
    const buffer = rain.array;
    const drop = group.getObjectByName('RainyGreenhouseDrops').children[0];
    const ripple = group.getObjectByName('RainyGreenhouseRipples').children[0];
    const water = group.getObjectByName('GreenhouseWaterSurface');
    const sample = () => [rain.getY(1), drop.instanceMatrix.array[13], ripple.instanceMatrix.array[0], water.material.uniforms.t.value];
    const start = sample();
    greenhouse.update(50, 0.05);
    assert.equal(rain.count, 260);
    assert.equal(rain.array, buffer);
    const moved = sample();
    assert.ok(moved.every((value, index) => value !== start[index]));
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    assert.equal(group.visible, false);
    assert.equal(scene.fog, originalFog);
    greenhouse.update(100, 0.05);
    assert.deepEqual(sample(), moved);
    greenhouse.setEnabled(true);
    assert.equal(toggle.checked, true);
    assert.equal(scene.fog, fog);
    const glass = group.getObjectByName('GreenhouseGallery').children[0].children[0].material;
    const sky = group.getObjectByName('GreenhouseWaterGarden').material.uniforms.sea.value;
    const resources = [drop, ripple.geometry, water.material, glass, glass.map, sky];
    const released = [];
    for (const item of resources) item.addEventListener('dispose', () => released.push(item));
    greenhouse.dispose();
    greenhouse.dispose();
    for (const item of resources) assert.equal(released.filter(entry => entry === item).length, 1);
    assert.equal(greenhouse.setEnabled(true), false);
    assert.equal(scene.fog, originalFog);
    assert.equal(group.parent, null);
    assert.equal(ui.removed, true);
    assert.equal(window.MmdArRainyGreenhouse, undefined);
});

test('下载期间不绘制尚未定标的布景，加载中取消勾选不会被角色就绪覆盖', async t => {
    const { group, greenhouse, scene, originalFog } = await createFixture(t, true);
    const rain = group.getObjectByProperty('isPoints', true).geometry.getAttribute('position');
    const version = rain.version;
    assert.equal(greenhouse.enabled, true);
    assert.equal(group.visible, false);
    greenhouse.update(1,.05);
    assert.equal(rain.version, version);
    assert.equal(scene.fog, originalFog);
    greenhouse.setEnabled(false);
    greenhouse.fitToModelHeight(19);
    assert.equal(group.visible, false);
    greenhouse.setEnabled(true);
    assert.equal(group.visible, true);
    greenhouse.dispose();
});

test('室内取景随宽高比变化，人物全身和浴缸入画，窗、植物和浴缸各有独立纵深', async t => {
    const { THREE, camera, greenhouse, group } = await createFixture(t);
    const rose = group.getObjectByName('GreenhouseGreatRose');
    const tub = group.getObjectByName('RainyGreenhouseTub');
    assert.ok(group.getObjectByName('GreenhousePeonies').isInstancedMesh);
    assert.ok(group.getObjectByName('GreenhouseChandelier'));
    assert.ok(group.getObjectByName('GreenhouseMarbleFloor'));
    assert.ok(group.getObjectByName('GreenhouseCurvedGlass').material.transparent);
    const v = () => new THREE.Vector3();
    for (const scale of [1,11.54269]) {
        greenhouse.fitToModelHeight(1.75 * scale);
        const bounds = greenhouse.getBounds();
        const windowPosition = rose.getWorldPosition(v());
        const tubPosition = tub.getWorldPosition(v());
        const tablePosition = group.getObjectByName('GreenhouseSideTable').getWorldPosition(v());
        assert.ok(bounds.containsPoint(windowPosition) && bounds.containsPoint(tubPosition));
        assert.ok(windowPosition.z < tubPosition.z && tubPosition.z < 0 && tablePosition.z > 0);
        for (const aspect of [16/9,1312/794,1,420/822]) {
            camera.aspect = aspect;
            camera.updateProjectionMatrix();
            const {center,distance,pitch} = greenhouse.getInteriorView();
            camera.position.set(center.x,center.y+distance*Math.sin(pitch),center.z+distance*Math.cos(pitch));
            camera.lookAt(center);
            camera.updateMatrixWorld();
            const head = v().set(0,1.75*scale,0).project(camera);
            const feet = v().project(camera);
            const bath = tubPosition.clone().project(camera);
            assert.ok(feet.y > -.96 && head.y < .86);
            assert.ok(feet.x > -.55 && feet.x < -.16);
            if (aspect >= 1.5) {
                const height = (head.y - feet.y) * .5;
                assert.ok(height > .52 && height < .58);
                assert.ok(bath.x > .10 && bath.x < .55);
                const rear = rose.localToWorld(v().set(0,2.565,0)).project(camera);
                assert.ok(rear.x < -.12 && rear.x > -.47 && rear.y > .44 && rear.y < .75);
            }
        }
    }
    greenhouse.dispose();
});

test('重复花叶复用实例，场景不引入额外的全屏渲染通道', async t => {
    const { group, greenhouse } = await createFixture(t);
    let count = 0, triangles = 0;
    const textures = new Set();
    group.traverse(node => {
        if (!node.isMesh && !node.isPoints) return;
        ++count;
        const { geometry, material } = node;
        const vertices = geometry.index?.count ?? geometry.attributes.position.count;
        if (node.isMesh) triangles += vertices/3 * (node.count || 1);
        if (material.map) textures.add(material.map);
        for (const uniform of Object.values(material.uniforms || {})) {
            if (uniform.value?.isTexture) textures.add(uniform.value);
        }
        assert.ok(geometry.attributes.position.array.every(Number.isFinite), node.name);
    });
    t.diagnostic('花房可绘制对象 '+count+'，三角形 '+triangles+'，纹理 '+textures.size);
    const leaves = group.getObjectByName('GreenhouseLeaves');
    const leaflets = group.getObjectByName('GreenhouseLeaflets');
    assert.ok(leaves.isInstancedMesh && leaflets.isInstancedMesh);
    assert.ok(leaves.count + leaflets.count > 2000);
    assert.ok(leaflets.geometry.index.count < leaves.geometry.index.count, '短叶应使用低细分原型');
    assert.ok(count < 120 && triangles < 500000 && textures.size <= 12);
    for (const texture of textures) assert.equal(texture.isRenderTargetTexture,false);
    greenhouse.dispose();
});

test('花房实体受光和投影，水体、发光件和雨效不会投出不透明黑影', async t => {
    const { group, greenhouse } = await createFixture(t);
    for (const name of ['GreenhouseCarvings','GreenhousePeonies','GreenhouseLeaves','GreenhouseOrchids']) {
        const item = group.getObjectByName(name);
        assert.ok(item.castShadow && item.receiveShadow && item.material.lights,name);
        assert.ok(item.material.uniforms.directionalShadowMap && item.material.uniforms.pointLights);
        assert.match(item.material.vertexShader,/#include <shadowmap_vertex>/u);
        assert.match(item.material.fragmentShader,/getShadow\(directionalShadowMap/u);
    }
    for (const name of ['GreenhouseWaterSurface','GreenhouseCurvedGlass','GreenhouseMarbleFloor']) {
        const item = group.getObjectByName(name);
        assert.ok(!item.castShadow && item.receiveShadow && item.material.lights,name);
    }
    for (const name of ['GreenhouseWaterGarden','GreenhouseLampHalos','GreenhouseFlames','RainyGreenhouseRain']) {
        group.getObjectByName(name).traverse(item=>assert.equal(item.castShadow,false,name));
    }
    greenhouse.dispose();
});

test('主光和补光覆盖布景，方向不漂移，恢复原承接面与人物拟合', async t => {
    const { THREE, group, greenhouse, scene } = await createFixture(t);
    const keyLight = new THREE.DirectionalLight();
    const fillLight = new THREE.DirectionalLight();
    const model = new THREE.Group(), plane = new THREE.Object3D();
    scene.add(model,keyLight,keyLight.target,fillLight,fillLight.target);
    keyLight.position.set(-2.3,2.9,1);
    fillLight.position.set(.9,2.4,-3);
    keyLight.castShadow = fillLight.castShadow = true;
    const direction = light => light.position.clone().sub(light.target.position).normalize();
    const directions = [direction(keyLight),direction(fillLight)];
    let restored = 0;
    const sync = () => greenhouse.syncShadows({
        model,keyLight,fillLight,plane,enabled:true,share:false,multiplier:1,
        restore: item => { assert.equal(item,model);++restored; }
    });
    for (const unit of [1,11.54,1]) {
        greenhouse.fitToModelHeight(1.75*unit);
        model.position.set(-.41*unit,.875*unit,.098*unit);
        for (let i=0;i<5;++i) sync();
        assert.equal(plane.visible,false);
        scene.updateMatrixWorld(true);
        for (const [index,light] of [keyLight,fillLight].entries()) {
            assert.ok(direction(light).distanceTo(directions[index])<1e-8);
            light.shadow.updateMatrices(light);
            const camera = light.shadow.camera;
            for (const name of ['GreenhouseChandelier','GreenhouseSideTable','RainyGreenhouseTub','GreenhouseGreatRose']) {
                const v = group.getObjectByName(name).getWorldPosition(new THREE.Vector3()).project(camera);
                assert.ok(v.toArray().every(n=>Math.abs(n)<1), name);
            }
            assert.ok(camera.near > 0 && camera.far > camera.near);
        }
    }
    greenhouse.setEnabled(false);
    sync();
    sync();
    assert.equal(plane.visible,true);
    assert.equal(restored,1);
    greenhouse.dispose();
});

test('第三人称肩侧偏移随视角旋转，人物平移和中心骨动画只跟随一次，换人重置', async t => {
    const { THREE, group, greenhouse, camera } = await createFixture(t);
    const { follow } = greenhouse;
    const pivot = new THREE.Group(), center = new THREE.Bone();
    center.name = 'センター';
    pivot.add(center);
    pivot.position.set(.02,.86,.03);
    follow.bind(pivot,{skeleton:{bones:[center]}});
    const view = greenhouse.getInteriorView();
    const get = (yaw=0,zoom=1) => follow.resolve(view,yaw,view.pitch,zoom).target.clone();
    assert.ok(get().equals(view.center),'正面初始取景保持不变');
    pivot.position.add(new THREE.Vector3(1,0,-.5));
    follow.advance(.016);
    const next = get();
    assert.ok(next.distanceTo(view.center.clone().add(new THREE.Vector3(1,0,-.5)))<1e-8);
    assert.ok(group.position.length()<1e-8,'角色移动时不搬动布景');
    const rotated = get(Math.PI/2);
    assert.ok(Math.abs(rotated.x-1)<1e-8 && Math.abs(rotated.z+.5+view.center.x)<1e-8);
    assert.ok(Math.abs(get(0,2).x-1-view.center.x/2)<1e-8);
    center.position.set(.42,1,.01);
    follow.advance(.02);
    assert.ok(get().x>next.x && get().x<next.x+.42);
    for (let i=0;i<40;++i) follow.advance(.1);
    assert.ok(Math.abs(get().x-next.x-.42)<1e-6);
    assert.equal(get().y,next.y);
    assert.equal(follow.groundDelta(10,20,camera,6,360,1.5).y,0);
    assert.equal(follow.groundDelta(10,20,camera,6,0,1.5),null);
    follow.bind(new THREE.Group(),null);
    assert.ok(get().equals(view.center));
    greenhouse.dispose();
});

test('环绕时窗墙、花丛和同组灯光完整退让，离开跟随后恢复全部物件', async t => {
    const { THREE, group, greenhouse, camera, scene } = await createFixture(t);
    const { follow } = greenhouse;
    const pivot = new THREE.Group();
    follow.bind(pivot,null);
    const view = greenhouse.getInteriorView();
    const carvings = group.getObjectByName('GreenhouseCarvings');
    const leaves = group.getObjectByName('GreenhouseLeaflets');
    const flares = group.getObjectByName('GreenhouseLampHalos');
    const leftRoof = group.getObjectByName('GreenhouseLeftRoof');
    const rightRoof = group.getObjectByName('GreenhouseRightRoof');
    const hidden = carvings.material.uniforms.hiddenParts.value;
    assert.equal(flares.material.uniforms.hiddenParts.value,hidden);
    const affected = mesh => mesh.geometry.attributes.partId.array.some(id=>hidden[id]===1);
    for (const yaw of [0, Math.PI/2,Math.PI,-Math.PI/2]) {
        const target = follow.resolve(view,yaw,view.pitch,1).target;
        camera.position.copy(target).add(new THREE.Vector3(Math.sin(yaw),0,Math.cos(yaw)).multiplyScalar(view.distance));
        camera.lookAt(target);
        follow.setCutaway(camera,true);
        assert.equal(affected(carvings),yaw!==0);
        assert.equal(affected(flares),yaw!==0);
        assert.equal(leftRoof.visible,yaw!==-Math.PI/2);
        assert.equal(rightRoof.visible,yaw!==Math.PI/2);
        if (yaw === -Math.PI/2) assert.ok(affected(leaves),'左侧大花丛遮住人物');
        assert.equal(carvings.castShadow,true);
        follow.setCutaway(camera,false);
        assert.ok(leftRoof.visible && rightRoof.visible);
        assert.ok(hidden.every(value=>value===0));
    }
    pivot.position.set(1,0,-2);
    follow.advance(.016);
    follow.setCutaway(camera,true);
    greenhouse.syncFog();
    assert.ok(Math.abs(scene.fog.near-camera.position.distanceTo(pivot.position)-.46)<1e-6);
    greenhouse.dispose();
});

test('实际生成的跟随分支让出 AR、编辑器、匹配视图和 VMD 控制，跨半圈退出不回旋', async () => {
    const THREE = await import('three');
    const runtime = fs.readFileSync(generatedRuntimePath,'utf8');
    // 直接运行独立生成页里的闭包，模拟尚未接通摄像头或 VMD 的控制权切换。
    const slice = (begin,end) => {
        const from = runtime.indexOf('const '+begin+' =');
        const to = runtime.indexOf('const '+end+' =',from);
        assert.ok(from >= 0 && to > from,begin);
        return runtime.slice(from,to);
    };
    const cameraViewState = {
        targetYaw:-Math.PI+.02, currentYaw:Math.PI-.02,
        targetPitch:0,currentPitch:0,currentOffsetX:0,currentOffsetY:0
    };
    const center = new THREE.Vector3(.804,1.237,0);
    let playing = false, originalFrames = 0;
    const state = {
        currentRotationPivot:new THREE.Group(), cameraTarget:center.clone(), cameraDistance:6,
        rainyGreenhouse:{ enabled:true }, greenhouseView:{center,distance:6},
        arCameraState:{ active:false }, editorCameraControl:{ view:null },
        cameraMotion:{ isImageCameraOwned:()=>playing },
        cameraViewState, holographicTilt:{cameraX:0,cameraY:0},
        ROTATION_EASING_PER_SECOND:12, ROTATION_SETTLE_EPSILON:.0001,
        applyCameraView:()=>{ ++originalFrames; }
    };
    const { follows, advance } = vm.runInNewContext([
        slice('manualGreenhouseView','syncGreenhouseShadows'),
        slice('updateCameraView','setCameraViewRotation'),
        '({follows:isGreenhouseFollowing,advance:updateCameraView})'
    ].join('\n'),state);
    assert.ok(follows());
    state.arCameraState.active = true;
    assert.ok(!follows());
    state.arCameraState.active = false;
    state.editorCameraControl.view = {};
    assert.ok(!follows());
    state.editorCameraControl.view = null;
    playing = true;
    assert.ok(!follows());
    playing = false;
    state.cameraTarget.x += 1;
    assert.ok(!follows());
    state.cameraTarget.copy(center);
    state.cameraDistance += 1;
    assert.ok(!follows());
    state.cameraDistance = 6;
    assert.ok(follows());
    advance(.016);
    assert.equal(originalFrames,0);
    state.rainyGreenhouse.enabled = false;
    assert.ok(!follows());
    advance(.016);
    assert.equal(originalFrames,1);
    assert.ok(Math.abs(cameraViewState.currentYaw-cameraViewState.targetYaw)<.04);
});
