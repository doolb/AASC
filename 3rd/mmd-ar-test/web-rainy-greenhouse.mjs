import { createGreenhousePbr } from './web-greenhouse-pbr.mjs';
import { createGreenhouseKit } from './web-greenhouse-kit.mjs';
import { createGreenhouseLighting, createGreenhouseShadows } from './web-greenhouse-lighting.mjs';
import { createGreenhouseFollow } from './web-greenhouse-follow.mjs';
import { buildGlasshouse } from './web-greenhouse-glass.mjs';
import { buildFloor } from './web-greenhouse-floor.mjs';
import { buildBath } from './web-greenhouse-bath.mjs';
import { buildLights } from './web-greenhouse-lights.mjs';
import { buildGarden } from './web-greenhouse-garden.mjs';

// 独立 MMD AR 测试页的程序化雨天花房场景；不依赖外部图片或 3D 模型。
// 远景下原来的小圆点容易与静止噪点混淆。用一张共享的透明蒙版画出有方向的细雨。
function createRainTexture(THREE) {
    const size = 16;
    const pixels = new Uint8Array(size * size * 4).fill(255);
    for (let y = 0; y < size; y += 1) {
        const t = (y + 0.5) / size;
        const center = size / 2 + (t - 0.5) * 2;
        for (let x = 0; x < size; x += 1) {
            const falloff = Math.max(0, 1 - Math.abs(x + 0.5 - center) / 2.5);
            pixels[(y * size + x) * 4 + 3] = Math.round(255 * falloff * (1 - t));
        }
    }
    const texture = new THREE.DataTexture(pixels, size, size);
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
}

// 雨幕集中在窗边。水滴和地面涟漪分别共用几何与实例缓冲，每帧只更新小量矩阵。
function createRain(kit, hall) {
    const { T, root, group, random } = kit;
    const rand = random(107);
    const rainGroup = group(hall,'RainyGreenhouseRain');
    const rainCount = 260;
    const rainPositions = new Float32Array(rainCount*3);
    const rainSpeeds = new Float32Array(rainCount);
    const rainSize = .235;
    const material = new T.PointsMaterial({
        map:createRainTexture(T), color:0xe4f6ff, size:rainSize, transparent:true,
        opacity:.5, depthWrite:false, blending:T.AdditiveBlending
    });
    for (let i=0;i<rainCount;++i) {
        const side = i%3;
        rainPositions[i*3] = side ? (side===1 ? -1 : 1)*(1.88+rand()*.65) : (rand()-.5)*5;
        rainPositions[i*3+1] = .1+rand()*2.81;
        rainPositions[i*3+2] = side ? rand()*6.66-4.95 : -4.68+rand()*.72;
        rainSpeeds[i] = 1.48+rand()*1.28;
    }
    const rainGeometry = new T.BufferGeometry();
    const positions = new T.BufferAttribute(rainPositions,3).setUsage(T.DynamicDrawUsage);
    rainGeometry.setAttribute('position',positions);
    const rain = new T.Points(rainGeometry,material);
    rain.renderOrder = 7;
    rainGroup.add(rain);

    function makeInstances(parent,name,geometry,count,opacity) {
        const bucket = group(parent,name);
        // 有几何表面的玻璃水滴与涟漪也接收窗光，只有空中的细雨使用点精灵。
        const batch = new T.InstancedMesh(geometry,kit.pbr.droplets(opacity),count);
        batch.receiveShadow = true;
        batch.instanceMatrix.setUsage(T.DynamicDrawUsage);
        batch.renderOrder = 6;
        batch.frustumCulled = false;
        bucket.add(batch);
        return batch;
    }
    const drops = makeInstances(hall,'RainyGreenhouseDrops',new T.SphereGeometry(1,6,5),36,.29);
    const ripples = makeInstances(root,'RainyGreenhouseRipples',new T.RingGeometry(.064,.068,24),10,.23);
    const streams = Array.from({length:drops.count},(_,i)=>({
        x: i%2 ? 2.533 : rand()*4.86-2.43, y:.21+rand()*1.4, z:i%2 ? rand()*6.3-4.88 : -4.958,
        r:.004+rand()*.006, speed:.046+rand()*.094
    }));
    const temp = new T.Object3D();
    const advance = (step) => {
        for (let i=0;i<rainCount;++i) {
            const k = 3*i+1;
            rainPositions[k] -= rainSpeeds[i]*step;
            if (rainPositions[k] < .11) rainPositions[k] += 2.81;
        }
        positions.needsUpdate = true;
        temp.rotation.set(0,0,0);
        for (const [index,drop] of streams.entries()) {
            drop.y -= drop.speed*step;
            if (drop.y<.19) drop.y = 1.678;
            temp.position.set(drop.x,drop.y,drop.z);
            temp.scale.set(drop.r,drop.r*2.54,drop.r);
            temp.updateMatrix();
            drops.setMatrixAt(index,temp.matrix);
        }
        drops.instanceMatrix.needsUpdate = true;

        temp.rotation.x = -Math.PI/2;
        for (let i=0;i<ripples.count;++i) {
            const age = (i*.17 + kit.clock.value*.66)%1;
            temp.position.set(-.9+(i%5)*.58,.001,-.85+Math.floor(i/5)*1.47);
            temp.scale.setScalar(.29+1.39*age);
            temp.updateMatrix();
            ripples.setMatrixAt(i,temp.matrix);
        }
        ripples.instanceMatrix.needsUpdate = true;
    };
    advance(0);
    return { advance, resize(factor) { material.size = rainSize*factor; } };
}

// 一个材质、网格和纹理可能被多个窗格或实例共享。只释放本根节点拥有的资源。
function releaseGarden(root) {
    const resources = new Set();
    root.traverse(object => {
        if (object.isInstancedMesh) resources.add(object);
        if (object.geometry) resources.add(object.geometry);
        const material = object.material;
        if (!material || resources.has(material)) return;
        resources.add(material);
        // 环境贴图的 dispose 事件会通知 Three.js 释放为它预过滤的立方体 UV 缓存。
        for (const map of [material.map,material.emissiveMap,material.envMap]) {
            if (map) resources.add(map);
        }
        for (const uniform of Object.values(material.uniforms || {})) {
            if (uniform.value?.isTexture) resources.add(uniform.value);
        }
    });
    for (const item of resources) item.dispose();
}

export function createRainyGreenhouse({ THREE, scene, renderer, camera, waitForModel = false,
    startRendering = () => {}, onToggle = () => {} } = {}) {
    if (!THREE || !scene || !renderer || !camera) throw new Error('雨天花房缺少 Three.js 场景上下文');
    const root = new THREE.Group();
    root.name = 'MmdArRainyGreenhouse';
    const lighting = createGreenhouseLighting(THREE);
    const kit = createGreenhouseKit(THREE,root,lighting,createGreenhousePbr);
    const hall = buildGlasshouse(kit);
    buildFloor(kit);
    buildBath(kit);
    const lamps = buildLights(kit,hall);
    buildGarden(kit);
    const rain = createRain(kit,hall);
    kit.finish();
    const shadows = createGreenhouseShadows(THREE,root,lighting);
    const follow = createGreenhouseFollow(THREE,root);
    scene.add(root);
    let enabled = true;
    let disposed = false;
    let ready = !waitForModel;
    const originalFog = scene.fog;
    const greenhouseFog = new THREE.Fog(0x8eafb3);
    const forward = new THREE.Vector3(), offset = new THREE.Vector3();
    const syncFog = (followsActor = false) => {
        // 场景雾沿用到脚下的保守距离，让 PMX 头部和四肢保持清晰。
        const origin = follow.focusOrigin(followsActor);
        greenhouseFog.near = camera.position.distanceTo(origin)+.46*root.scale.x;
        greenhouseFog.far = greenhouseFog.near + 10*root.scale.x;
        // 花房材质使用相机朝向上的投影距离，与着色器中的观察空间深度一致。
        // 相机位于人物肩侧或高处时，直接使用直线距离会让近景阴影越过主体。
        offset.subVectors(origin,camera.position);
        offset.y += .875*root.scale.x;
        camera.getWorldDirection(forward);
        lighting.depthUniforms.focusDepth.value = offset.dot(forward);
    };
    const syncVisibility = () => {
        // PMX 和 VMD 下载期间不反复绘制未定比例的整座花房。控件仍然记录用户意愿。
        root.visible = ready && enabled;
        if (root.visible) syncFog();
        scene.fog = root.visible ? greenhouseFog : originalFog;
    };
    const setEnabled = (value) => {
        if (disposed) return false;
        const previous = enabled;
        enabled = value === true;
        syncVisibility();
        const checkbox = document.getElementById('mmdArRainyGreenhouseToggle');
        if (checkbox) checkbox.checked = enabled;
        if (previous !== enabled) onToggle(enabled);
        startRendering();
        return enabled;
    };
    const fitToModelHeight = (modelHeight) => {
        const height = Number(modelHeight);
        if (disposed || !Number.isFinite(height) || height <= 0) return root.scale.x;
        const scale = Math.max(.25,Math.min(12,height/1.75));
        root.scale.setScalar(scale);
        lighting.depthUniforms.unit.value = scale;
        // 点光源按距离平方衰减，点精灵大小独立于根节点比例。每次从原始值换算。
        for (const { light, intensity, distance } of lamps) {
            light.distance = distance*scale;
            light.intensity = intensity*scale*scale;
        }
        rain.resize(scale);
        ready = true;
        syncVisibility();
        return scale;
    };
    const getBounds = () => new THREE.Box3().setFromObject(root);
    const getInteriorView = () => {
        // 参考图中人物约占画高 54%，中心落在画宽 36%。窄屏收回水平偏移，
        // 保持足够的脚下留白。这里只计算预览参数，AR 与编辑器继续各自控制相机。
        const aspect = Math.max(.1,camera.aspect);
        const height = Math.max(3.17,Math.min(4.42,3.86/aspect));
        const distance = height*root.scale.x/(2*Math.tan(camera.fov*Math.PI/360));
        const x = Math.min(.804,height*aspect*.153);
        const center = new THREE.Vector3(x,1.237,0).multiplyScalar(root.scale.x);
        return { center, distance, pitch:.074 };
    };
    const ui = document.createElement('label');
    ui.id = 'mmdArRainyGreenhouseControl';
    ui.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:30;padding:8px 10px;border:1px solid #b9e4e466;border-radius:10px;background:#172830d9;color:#e2f6f3;font:12px system-ui,sans-serif;backdrop-filter:blur(6px);';
    ui.innerHTML = '<input id="mmdArRainyGreenhouseToggle" type="checkbox" checked style="vertical-align:middle;margin-right:6px">雨天花房';
    document.body.append(ui);
    ui.querySelector('input').addEventListener('change', (event) => setEnabled(event.currentTarget.checked));
    syncVisibility();
    window.MmdArRainyGreenhouse = Object.freeze({ setEnabled, get enabled() { return enabled; } });

    const update = (_now, delta, followsActor = false) => {
        if (disposed || !root.visible) return;
        syncFog(followsActor);
        const step = Math.min(.05,Math.max(0,Number(delta)||0));
        kit.clock.value += step;
        rain.advance(step);
    };
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        ui.remove();
        follow.bind(null,null);
        if (window.MmdArRainyGreenhouse?.setEnabled === setEnabled) delete window.MmdArRainyGreenhouse;
        scene.remove(root);
        scene.fog = originalFog;
        releaseGarden(root);
    };
    return Object.freeze({ update, setEnabled, fitToModelHeight, getBounds, getInteriorView, syncFog,
        follow, syncShadows: shadows.sync, dispose, get enabled() { return enabled; } });
}
