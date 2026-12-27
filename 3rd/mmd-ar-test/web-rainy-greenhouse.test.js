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
async function createFixture(t, waitForModel = false, withEnvironment = false) {
    const THREE = await import('three');
    const { createRainyGreenhouse } = await import('./web-rainy-greenhouse.mjs');
    const camera = new THREE.PerspectiveCamera(28, 1312 / 794, 1, 200);
    const scene = new THREE.Scene();
    const originalFog = new THREE.FogExp2(0x334455, 0.01);
    scene.fog = originalFog;
    const originalEnvironment = withEnvironment ? new THREE.Texture() : null;
    scene.environment = originalEnvironment;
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
    return { THREE, camera, scene, greenhouse, group, originalFog, originalEnvironment, toggle, ui };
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
    assert.equal(refs.length, 9);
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
        if (material.envMap) textures.add(material.envMap);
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
    // 原来的 12 张特效、花叶、地面和彩窗贴图之外，只增加一张共用的室内反射。
    const environment = [...textures].filter(map=>map.name==='GreenhouseWindowReflection');
    assert.equal(environment.length,1);
    assert.ok(count < 120 && triangles < 500000 && textures.size-environment.length <= 12);
    for (const texture of textures) assert.equal(texture.isRenderTargetTexture,false);
    greenhouse.dispose();
});

// 用当前安装的 Three.js 标准与物理着色器执行与 WebGLRenderer 相同的扩展入口。
// 真实编译、反射和投影响应仍由浏览器用例覆盖。
function preparePbr(THREE,material) {
    assert.ok(material.isMeshStandardMaterial,material.name);
    const library = THREE.ShaderLib[material.isMeshPhysicalMaterial?'physical':'standard'];
    const program = { ...library, uniforms:THREE.UniformsUtils.clone(library.uniforms) };
    material.onBeforeCompile(program);
    return program;
}

test('所有花房实体使用标准或物理材质，环境反射局限于布景且只释放一次', async t=>{
    const { THREE, group, greenhouse, scene, originalEnvironment } = await createFixture(t,false,true);
    const programs = new Map(), materials = new Set(), effects = [];
    const reflections = new Set();
    group.traverse(object=>{
        if (!object.material) return;
        const material = object.material;
        const plant = !!object.geometry?.userData.plantKind;
        assert.equal(object.renderOrder<0,plant,'只有花叶提前绘制 '+object.name);
        if (plant) assert.ok(material.depthWrite && material.depthTest && !material.transparent);
        if (!material.isMeshStandardMaterial) {
            const rain = object.isPoints && object.parent.name==='RainyGreenhouseRain';
            assert.ok(rain ? material.isPointsMaterial : material.isShaderMaterial,object.name);
            effects.push(rain ? object.parent.name : object.name);
            return;
        }
        if (materials.has(material)) return;
        materials.add(material);
        const program = preparePbr(THREE,material);
        const key = material.customProgramCacheKey();
        const code = program.vertexShader+program.fragmentShader;
        if (programs.has(key)) assert.equal(code,programs.get(key),'同名程序不能混用不同着色器');
        programs.set(key,code);
        assert.match(code,/#include <lights_physical_fragment>/u);
        assert.match(code,/#include <lights_fragment_maps>/u);
        if (material.clearcoat>0) assert.match(code,/clearcoatRadiance \*= roomLight/u);
        assert.equal(material.transmission || 0,0,'不增加全屏折射抓取');
        if (material.name==='GreenhouseGlow') {
            assert.ok(material.emissiveIntensity>1);
            return;
        }
        assert.ok(material.envMap && material.envMapIntensity>0,material.name);
        reflections.add(material.envMap);
    });
    assert.deepEqual(effects.sort(),['GreenhouseLampHalos',...Array(4).fill('GreenhouseWaterGarden'),'RainyGreenhouseRain']);
    assert.equal(reflections.size,1);
    const [env] = reflections;
    assert.ok(env.isDataTexture && env.type===THREE.HalfFloatType);
    assert.equal(env.mapping,THREE.EquirectangularReflectionMapping);
    assert.equal(env.colorSpace,THREE.LinearSRGBColorSpace);
    assert.ok(env.image.data.some(n=>THREE.DataUtils.fromHalfFloat(n)>1));
    assert.notEqual(env,originalEnvironment);
    let released = 0;
    env.addEventListener('dispose',()=>++released);
    originalEnvironment.addEventListener('dispose',()=>assert.fail('不能释放场景已有的环境贴图'));
    for (const visible of [true,false,true]) {
        greenhouse.setEnabled(visible);
        assert.equal(scene.environment,originalEnvironment);
        assert.equal(released,0);
        assert.equal(group.getObjectByName('GreenhouseCarvings').material.envMap,env);
    }
    greenhouse.dispose();
    greenhouse.dispose();
    assert.equal(released,1);
    assert.equal(scene.environment,originalEnvironment);
});

test('合批和实例化保留金属与釉面差异，布料、玻璃、水和灯芯按表面响应光照',async t=>{
    const { THREE,group,greenhouse } = await createFixture(t);
    const samples = new Map();
    let instanced = false, baked = false;
    group.traverse(item=>{
        const data = item.geometry?.attributes.surfaceData;
        if (!data) return;
        assert.ok(data.normalized && data.array instanceof Uint8Array);
        if (item.isInstancedMesh) {
            assert.ok(data.isInstancedBufferAttribute);
            assert.equal(data.count,item.count);
            instanced = true;
        } else {
            assert.equal(data.count,item.geometry.attributes.position.count);
            baked = true;
        }
        const name = item.material.name;
        if (!samples.has(name)) samples.set(name,new Set());
        const codes = samples.get(name);
        for (let i=0;i<data.count;++i) codes.add(data.array[i*3]*256+data.array[i*3+1]);
    });
    assert.ok(instanced && baked);
    const has = (family,metalness,roughness) => samples.get('Greenhouse'+family)
        .has(Math.round(metalness*255)*256+Math.round(roughness*255));
    assert.ok(has('Solid',.96,.18) && has('Solid',.82,.38),'黄铜与旧铜');
    assert.ok(has('Solid',0,.21) && has('Wood',0,.47) && has('Solid',0,.76),'瓷沿、木材与石材');
    assert.ok(has('Cloth',0,.55) && has('Cloth',0,.88),'浴袍和毛巾');
    const material = name=>group.getObjectByName('Greenhouse'+name).material;
    assert.ok(material('Textiles').sheen>0 && material('Flames').emissiveIntensity>1);
    const glass = material('CurvedGlass'), pool = material('WaterSurface'), jet = material('WaterStream');
    for (const surface of [glass,pool,jet]) {
        assert.ok(surface.isMeshPhysicalMaterial && surface.transparent && !surface.depthWrite);
        assert.equal(surface.uniforms.t,pool.uniforms.t);
    }
    assert.ok(glass.ior>pool.ior && pool.ior===jet.ior);
    assert.ok(material('MarbleFloor').isMeshPhysicalMaterial);
    const hard = preparePbr(THREE,material('Carvings'));
    assert.match(hard.vertexShader,/attribute vec3 surfaceData/u);
    assert.match(hard.fragmentShader,/metalnessFactor = vFinish\.r/u);
    assert.match(hard.fragmentShader,/roughnessFactor = vFinish\.g/u);
    greenhouse.dispose();
});

test('合批与实例木纹沿用板面或管线的 UV，毛巾在两根横杆表面连续覆盖', async t=>{
    const { THREE,group,greenhouse } = await createFixture(t);
    const batches = new Set();
    group.traverse(item=>{
        if (item.material?.name!=='GreenhouseWood') return;
        const { uv,position } = item.geometry.attributes;
        assert.ok(uv && uv.count===position.count && item.material.clearcoat>0);
        assert.ok(uv.array.every(Number.isFinite) && uv.array.some(value=>value>0));
        assert.ok(item.material.defines.USE_UV);
        batches.add(item.isInstancedMesh?'实例':'合批');
    });
    assert.deepEqual(batches,new Set(['实例','合批']));
    group.updateMatrixWorld(true);
    const stand = group.getObjectByName('GreenhouseLinenStand');
    const cloth = group.getObjectByName('GreenhouseTextiles');
    const direction = new THREE.Vector3(0,0,-1).transformDirection(stand.matrixWorld);
    for (const y of [1,1.43]) for (let i=0;i<=24;++i) {
        const origin = stand.localToWorld(new THREE.Vector3(.04+i*.0128,y,.10));
        // 杆半径为 .013，从杆前 .10 处向后投射 .087，只能命中横杆前方的织物。
        const ray = new THREE.Raycaster(origin,direction,0,.087);
        assert.ok(ray.intersectObject(cloth,false).length>0,'黄铜杆穿过毛巾 '+y+' / '+i);
    }
    greenhouse.dispose();
});

test('不同 PMX 比例下水柱、波纹和水花共享同一落点，水花与雨滴使用相同的水面材质', async t=>{
    const { THREE,group,greenhouse } = await createFixture(t);
    const stream = group.getObjectByName('GreenhouseWaterStream');
    const pool = group.getObjectByName('GreenhouseWaterSurface');
    const splash = group.getObjectByName('GreenhouseSplash');
    const rain = group.getObjectByName('RainyGreenhouseDrops').children[0];
    assert.ok(splash.isInstancedMesh && splash.count===52 && !splash.castShadow && splash.receiveShadow);
    assert.ok(splash.material.ior===pool.material.ior && splash.material.ior===rain.material.ior);
    assert.ok(splash.renderOrder>stream.renderOrder && stream.renderOrder>pool.renderOrder);
    const center = pool.material.uniforms.waveCenter.value;
    for (const scale of [.25,1,11.54,12]) {
        greenhouse.fitToModelHeight(scale*1.75);
        const wave = pool.localToWorld(new THREE.Vector3(center.x,center.y,0));
        const jet = stream.localToWorld(stream.geometry.parameters.path.getPoint(1));
        assert.ok(wave.distanceTo(jet)<1e-6);
        assert.ok(wave.distanceTo(splash.getWorldPosition(new THREE.Vector3()))<1e-6);
        const matrix = new THREE.Matrix4(), position = new THREE.Vector3();
        for (let i=0;i<splash.count;++i) {
            splash.getMatrixAt(i,matrix);
            splash.localToWorld(position.setFromMatrixPosition(matrix));
            assert.ok(position.distanceTo(wave)<.10*scale && position.y>=wave.y-1e-6);
        }
    }
    greenhouse.dispose();
});

test('花房实体受光和投影，水体、发光件和雨效不会投出不透明黑影', async t => {
    const { THREE, group, greenhouse } = await createFixture(t);
    for (const name of ['GreenhouseCarvings','GreenhousePeonies','GreenhouseLeaves','GreenhouseOrchids']) {
        const item = group.getObjectByName(name);
        assert.ok(item.castShadow && item.receiveShadow && item.material.isMeshStandardMaterial,name);
        const program = preparePbr(THREE,item.material);
        assert.ok(program.uniforms.directionalShadowMap && program.uniforms.pointLights);
        assert.match(program.vertexShader,/#include <shadowmap_vertex>/u);
        assert.match(program.fragmentShader,/getShadow\( directionalShadowMap/u);
        assert.match(program.fragmentShader,/if \(shareKeyShadow\) directLight.color \*= greenhouseVisibility/u);
        // 点光、聚光、方向光都先读 Three.js 的灯光范围标记，不按正背面裁掉透光。
        const lit = program.fragmentShader.match(/if \(directLight\.visible\) RE_Direct\( directLight,/gu);
        assert.equal(lit?.length,3);
    }
    for (const name of ['GreenhouseWaterSurface','GreenhouseCurvedGlass','GreenhouseMarbleFloor']) {
        const item = group.getObjectByName(name);
        assert.ok(!item.castShadow && item.receiveShadow && item.material.isMeshPhysicalMaterial,name);
    }
    for (const name of ['GreenhouseWaterGarden','GreenhouseLampHalos','GreenhouseFlames','RainyGreenhouseRain']) {
        group.getObjectByName(name).traverse(item=>assert.equal(item.castShadow,false,name));
    }
    greenhouse.dispose();
});

test('近中远照明按观察空间跟随人物，缩放、环绕与外部接管时入口光固定在花房', async t => {
    const { THREE, camera, group, greenhouse } = await createFixture(t);
    const { follow } = greenhouse;
    const pivot = new THREE.Group();
    follow.bind(pivot,null);
    const light = group.getObjectByName('GreenhouseEntryLight');
    assert.ok(light.isSpotLight && !light.castShadow && light.penumbra>0 && light.decay===2);
    assert.equal(light.target.parent,group);
    const position = light.position.clone(), aim = light.target.position.clone();
    const power = light.intensity, reach = light.distance;
    const shared = group.getObjectByName('GreenhouseCarvings').material.uniforms;
    const checkUniforms = uniforms => {
        assert.equal(uniforms.focusDepth,shared.focusDepth);
        assert.equal(uniforms.unit,shared.unit);
    };
    for (const name of ['GreenhouseLeaves','GreenhouseWaterGarden','GreenhouseWaterSurface',
        'GreenhouseMarbleFloor','GreenhouseCurvedGlass']) {
        checkUniforms(group.getObjectByName(name).material.uniforms);
    }
    const glass = group.getObjectByName('GreenhouseGallery').children[0].children[0].material;
    assert.ok(glass.isMeshPhysicalMaterial);
    const program = preparePbr(THREE,glass);
    checkUniforms(program.uniforms);
    assert.match(program.fragmentShader,/greenhouseDepth\(outgoingLight,vViewPosition\.z/u);
    const close = (a,b) => assert.ok(Math.abs(a-b)<1e-6,`${a} 与 ${b} 不符`);
    for (const unit of [.25,1,11.54269,12,1]) {
        greenhouse.fitToModelHeight(unit*1.75);
        close(shared.unit.value,unit);
        close(light.intensity,power*unit*unit);
        close(light.distance,reach*unit);
        pivot.position.set(.34,0,-.62).multiplyScalar(unit);
        follow.advance(.016);
        const view = greenhouse.getInteriorView();
        for (const [yaw,zoom] of [[0,1],[-Math.PI/2,1.45],[Math.PI,.8]]) {
            const {target,pitch} = follow.resolve(view,yaw,view.pitch,zoom);
            camera.position.copy(target).addScaledVector(new THREE.Vector3(
                Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)),view.distance/zoom);
            camera.lookAt(target);
            camera.updateMatrixWorld(true);
            // 与真实投影链路的矩阵变换比较，肩侧偏移令直线距离不能替代视深。
            for (const active of [true,false]) {
                greenhouse.update(0,.016,active);
                const origin = active ? pivot.position : group.position;
                const focus = new THREE.Vector3(0,.875*unit,0).add(origin);
                close(shared.focusDepth.value,-focus.applyMatrix4(camera.matrixWorldInverse).z);
            }
            assert.ok(light.position.equals(position) && light.target.position.equals(aim));
        }
    }
    greenhouse.dispose();
});

test('花瓣和叶片独立展开，复用两张透光纹理，调光不改变实体遮挡和资源回收', async t => {
    const { THREE, group, greenhouse } = await createFixture(t);
    const plants = [];
    group.traverse(item=>{
        if (item.material?.uniforms?.plantMap) plants.push(item);
    });
    const leaves = group.getObjectByName('GreenhouseLeaves').material;
    const petals = group.getObjectByName('GreenhousePeonies').material;
    const other = group.getObjectByName('GreenhouseCarvings').material;
    assert.notEqual(leaves,petals);
    assert.ok(!other.uniforms.plantMap && !other.defines.GREENHOUSE_PLANT);
    const foliage = ['GreenhouseLeaves','GreenhouseLeaflets','GreenhouseFern','GreenhouseBlades'];
    const blooms = ['GreenhousePeonies','GreenhouseRoses','GreenhouseOrchids','GreenhouseFlorets','GreenhouseCallas'];
    assert.deepEqual(new Set(plants.map(item=>item.name)),new Set([...foliage,...blooms]));
    assert.equal(plants.length,foliage.length+blooms.length,'同一植物原型只提交一批实例');
    for (const {geometry,material,name,isInstancedMesh,castShadow,receiveShadow} of plants) {
        assert.equal(material,foliage.includes(name)?leaves:petals,name);
        assert.ok(isInstancedMesh && castShadow && receiveShadow && material.isMeshStandardMaterial,name);
        assert.ok(material.depthTest && material.depthWrite && !material.transparent,name);
        assert.equal(material.side,THREE.DoubleSide);
        assert.equal(material.uniforms.focusDepth,other.uniforms.focusDepth);
        assert.equal(material.uniforms.shareKeyShadow,other.uniforms.shareKeyShadow);
        const data = geometry.getAttribute('plantData');
        assert.ok(data.itemSize===3 && data.count===geometry.getAttribute('position').count,name);
        assert.ok(data.array.every(v=>v>=0 && v<=1),name);
        // 按局部 UV 验证不等长的相邻两排。跨瓣串接、逆序和零面积都会破坏纹理。
        const index = geometry.index.array;
        for (let i=0;i<index.length;i+=3) {
            const a=index[i], b=index[i+1], c=index[i+2];
            const area = (data.getX(b)-data.getX(a))*(data.getY(c)-data.getY(a))
                -(data.getY(b)-data.getY(a))*(data.getX(c)-data.getX(a));
            assert.ok(area>0,name);
        }
    }
    const maps = new Set(plants.map(item=>item.material.uniforms.plantMap.value));
    assert.equal(maps.size,2);
    const disposed = [];
    for (const map of maps) {
        assert.ok(map.isDataTexture && map.generateMipmaps && map.minFilter===THREE.LinearMipmapLinearFilter);
        assert.equal(map.colorSpace,THREE.NoColorSpace);
        map.addEventListener('dispose',()=>disposed.push(map));
    }
    // 蓝通道记录局部色差，透明度通道存储薄壁透光量，不能让厚主脉比叶肉更透。
    const leaf = leaves.uniforms.plantMap.value.image;
    const flower = petals.uniforms.plantMap.value.image;
    const pick = (img,x,y,c) => img.data[4*(Math.floor(x*img.width)+Math.floor(y*img.height)*img.width)+c];
    assert.ok(pick(leaf,.5,.5,2)>pick(leaf,.72,.5,2));
    assert.ok(pick(leaf,.5,.5,3)<pick(leaf,.72,.5,3));
    assert.ok(pick(flower,.39,.95,3)>pick(flower,.39,.04,3)+60);
    const layers = group.getObjectByName('GreenhousePeonies').geometry.attributes.plantData;
    assert.ok(layers.getZ(0)>.95 && layers.getZ(layers.count-1)<.5,'花心应比外瓣更厚');
    greenhouse.dispose();
    assert.deepEqual(new Set(disposed),maps);
    assert.equal(disposed.length,2);
});

test('日光花冠保留原版瓣尖、颜料、折面方向和独立的不透光花心', async t => {
    const { group, greenhouse } = await createFixture(t);
    // 固定种子生成的首瓣尖端可以复现原版轮廓。只约束有视觉意义的少数样点，
    // 保留对花心其余采样、纹理分辨率和其他植株进行调整的空间。
    const samples = [
        ['GreenhousePeonies',45,8,5,[.416972,.927630,.178624],[1.168241,.953010,.975153]],
        ['GreenhouseRoses',18,4,3,[.427495,.917324,.178601],[1.170583,.954914,.977102]]
    ];
    for (const [name,count,cols,rows,tip,color] of samples) {
        const geometry = group.getObjectByName(name).geometry;
        const { position, color:pigment, plantData } = geometry.attributes;
        const width = cols+1;
        const corner = rows*width+cols/2;
        assert.deepEqual(Array.from(geometry.index.array.slice(0,6)),[0,1,width+1,0,width+1,width],name);
        for (const [attr,expected] of [[position,tip],[pigment,color]]) {
            const actual = [attr.getX(corner),attr.getY(corner),attr.getZ(corner)];
            assert.ok(actual.every((v,i)=>Math.abs(v-expected[i])<.00001),name);
        }
        const stride = width*(rows+1), core = count*stride;
        for (let start=0;start<core;start+=stride) {
            assert.equal(plantData.getY(start),0);
            assert.equal(plantData.getY(start+corner),1);
        }
        assert.ok(plantData.getZ(corner)>plantData.getZ(core-stride+corner));
        assert.ok(plantData.count>core,name);
        for (let i=core;i<plantData.count;++i) assert.equal(plantData.getZ(i),0,name);
    }
    greenhouse.dispose();
});

test('从正面观察各朵花冠时，中心和紧邻的四个位置都有花瓣或花蕊承接', async t => {
    const { THREE, group, greenhouse } = await createFixture(t);
    group.updateMatrixWorld(true);
    const matrix = new THREE.Matrix4();
    const ray = new THREE.Raycaster();
    // 从每朵花自己的正前方发射射线，避开花盆的空间分布和外部相机的影响。
    // 只匹配本朵花，避免穿过花心再碰到后方花朵时误判为封闭。
    for (const name of ['GreenhousePeonies','GreenhouseRoses']) {
        const batch = group.getObjectByName(name);
        for (let i=0;i<batch.count;++i) {
            batch.getMatrixAt(i,matrix);
            matrix.premultiply(batch.matrixWorld);
            ray.ray.direction.set(0,0,-1).transformDirection(matrix);
            for (const [x,y] of [[0,0],[.07,0],[-.07,0],[0,.07],[0,-.07]]) {
                ray.ray.origin.set(x,y,1.2).applyMatrix4(matrix);
                const hits = ray.intersectObject(batch,false);
                assert.ok(hits.some(hit=>hit.instanceId===i),`${name} #${i} (${x}, ${y})`);
            }
        }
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

test('环绕和切换视角保留屋面、窗柱、花叶、灯光晕及实体投影，允许自然遮挡', async t => {
    const { THREE, group, greenhouse, camera, scene } = await createFixture(t);
    const { follow } = greenhouse;
    const pivot = new THREE.Group();
    follow.bind(pivot,null);
    const view = greenhouse.getInteriorView();
    const staticObjects = [];
    group.traverse(object => {
        if (!object.isMesh || object.instanceMatrix?.usage === THREE.DynamicDrawUsage) return;
        // 合批实体、实例和光晕都不应保留根据物件编号移除顶点的分支。
        assert.equal(object.geometry.getAttribute('partId'),undefined,object.name);
        assert.equal(object.material.uniforms?.hiddenParts,undefined,object.name);
        assert.equal(object.material.depthTest,true,object.name);
        staticObjects.push([object,object.count,object.castShadow,object.receiveShadow]);
    });
    for (const name of ['GreenhouseCarvings','GreenhouseLeaves','GreenhouseLampHalos',
        'GreenhouseLeftRoof','GreenhouseRightRoof','GreenhouseSideTable','GreenhouseLinenStand']) {
        assert.ok(group.getObjectByName(name)?.visible,name);
    }
    const turn = yaw => {
        const {target,pitch} = follow.resolve(view,yaw,view.pitch,1);
        camera.position.copy(target).addScaledVector(new THREE.Vector3(
            Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)),view.distance);
        camera.lookAt(target);
        greenhouse.update(0,.016,true);
        scene.updateMatrixWorld(true);
        group.traverse(object=>assert.ok(object.visible,object.name));
        for (const [object,count,cast,receive] of staticObjects) {
            assert.ok(object.count===count && object.castShadow===cast && object.receiveShadow===receive,object.name);
        }
    };
    // 从相机向角色膝盖高度发射有限长度的射线。侧面要能碰到真实的花叶，正面通畅。
    const leaves = group.getObjectByName('GreenhouseLeaves');
    const blocked = () => {
        const direction = new THREE.Vector3(0,.5,0).sub(camera.position);
        const distance = direction.length();
        return new THREE.Raycaster(camera.position,direction.normalize(),0,distance).intersectObject(leaves).length>0;
    };
    turn(0);
    assert.ok(!blocked());
    turn(-Math.PI/2);
    assert.ok(blocked());
    turn(Math.PI);
    turn(Math.PI/2);
    turn(0);
    assert.ok(!blocked());
    pivot.position.set(1,0,-2);
    follow.advance(.016);
    greenhouse.update(0,.016,true);
    assert.ok(Math.abs(scene.fog.near-camera.position.distanceTo(pivot.position)-.46)<1e-6);
    greenhouse.update(0,.016,false);
    assert.ok(Math.abs(scene.fog.near-camera.position.distanceTo(group.position)-.46)<1e-6);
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
