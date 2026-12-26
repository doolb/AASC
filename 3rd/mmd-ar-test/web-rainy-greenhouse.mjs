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

export function createRainyGreenhouse({ THREE, scene, renderer, camera, startRendering = () => {} } = {}) {
    if (!THREE || !scene || !renderer || !camera) throw new Error('雨天花房缺少 Three.js 场景上下文');
    const root = new THREE.Group();
    root.name = 'MmdArRainyGreenhouse';
    const offset = new THREE.Vector3(1.05, 0, -1.65);
    const rainGroup = new THREE.Group();
    const dropletGroup = new THREE.Group();
    const rippleGroup = new THREE.Group();
    rainGroup.name = 'RainyGreenhouseRain';
    dropletGroup.name = 'RainyGreenhouseDrops';
    rippleGroup.name = 'RainyGreenhouseRipples';
    root.add(rainGroup, dropletGroup, rippleGroup);
    const animated = [];
    const disposables = [];
    const originalFog = scene.fog;
    const greenhouseFog = new THREE.Fog(0x4f8998);
    // Three.js 的雾距使用相机空间深度，缩放 Group 不会同步缩放雾。
    // 以花房地面中心到相机的距离为清晰区边界，拉远和切换 PMX 单位时仍只轻雾化远窗。
    const syncFog = () => {
        greenhouseFog.near = camera.position.distanceTo(root.position);
        greenhouseFog.far = greenhouseFog.near + 9 * root.scale.x;
    };
    const lamps = [];
    const blueEnvironment = new THREE.HemisphereLight(0x8fd7e6, 0x24322c, 0.65);
    blueEnvironment.name = 'RainyGreenhouseBlueEnvironment';
    root.add(blueEnvironment);

    const material = (options) => {
        const value = new THREE.MeshStandardMaterial(options);
        disposables.push(value);
        return value;
    };
    const glassMaterial = material({ color: 0x9dc8cf, roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.14, side: THREE.DoubleSide });
    const frameMaterial = material({ color: 0x4a3a38, roughness: 0.3, metalness: 0.52 });
    const goldMaterial = material({ color: 0xc99b58, roughness: 0.26, metalness: 0.72 });
    const floorMaterial = material({ color: 0x8d9793, roughness: 0.18, metalness: 0.08 });
    const tileAccentMaterial = material({ color: 0x6e6a75, roughness: 0.24, metalness: 0.12 });
    const woodMaterial = material({ color: 0x765044, roughness: 0.52, metalness: 0.02 });
    const ceramicMaterial = material({ color: 0xe5e7df, roughness: 0.18, metalness: 0.04 });
    const waterMaterial = material({ color: 0x5c9ca1, roughness: 0.08, metalness: 0.18, transparent: true, opacity: 0.78 });
    const leafMaterial = material({ color: 0x285c4b, roughness: 0.72, metalness: 0 });
    const leafLightMaterial = material({ color: 0x78a37b, roughness: 0.64, metalness: 0 });
    const flowerMaterial = material({ color: 0xe6a6b4, roughness: 0.58, metalness: 0 });
    const flowerLightMaterial = material({ color: 0xf4d1c8, roughness: 0.56, metalness: 0 });
    const flowerCenterMaterial = material({ color: 0xe7bd69, roughness: 0.48, metalness: 0 });
    const rainSize = 0.28;
    const rainMaterial = new THREE.PointsMaterial({ map: createRainTexture(THREE), color: 0xccecff, size: rainSize, transparent: true, opacity: 0.58, depthWrite: false, blending: THREE.AdditiveBlending });
    const dropletMaterial = material({ color: 0xc7f0f2, roughness: 0.04, metalness: 0.06, transparent: true, opacity: 0.42 });
    const rippleMaterial = material({ color: 0xa8e4e5, roughness: 0.12, metalness: 0.02, transparent: true, opacity: 0.24, side: THREE.DoubleSide });
    disposables.push(rainMaterial.map, rainMaterial);

    const addMesh = (geometry, meshMaterial, position, scale, parent = root) => {
        const mesh = new THREE.Mesh(geometry, meshMaterial);
        if (position) mesh.position.set(...position);
        if (scale) mesh.scale.set(...scale);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        parent.add(mesh);
        disposables.push(geometry);
        return mesh;
    };
    const addBox = (size, position, meshMaterial, parent = root) => addMesh(new THREE.BoxGeometry(...size), meshMaterial, position, null, parent);
    const addCylinder = (radiusTop, radiusBottom, height, position, meshMaterial, parent = root) =>
        addMesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, 16), meshMaterial, position, null, parent);

    // 湿润拼花地面和蓝绿色远景板：不修改 renderer 的透明清屏语义。
    addBox([7.4, 0.08, 5.6], [0, -0.04, 0], floorMaterial);
    for (const x of [-2.4, 0, 2.4]) addBox([0.045, 0.012, 5.35], [x, 0.01, 0], tileAccentMaterial);
    for (const z of [-1.8, 0, 1.8]) addBox([7.25, 0.012, 0.045], [0, 0.01, z], tileAccentMaterial);
    addBox([7.2, 4.2, 0.08], [0, 2.05, -2.75], glassMaterial);
    addBox([0.08, 4.2, 5.5], [-3.55, 2.05, 0], glassMaterial);
    addBox([0.08, 4.2, 5.5], [3.55, 2.05, 0], glassMaterial);
    addBox([7.2, 0.08, 5.5], [0, 4.1, 0], glassMaterial);
    addBox([7.0, 3.8, 0.04], [0, 1.9, -2.72], new THREE.MeshBasicMaterial({ color: 0x16738d, transparent: true, opacity: 0.7 }), root);
    disposables.push(root.children.at(-1).material);

    // 尖拱花窗：用二维拱形几何叠加玫瑰窗，形成教堂式玻璃花房轮廓。
    const archShape = (width, height) => {
        const shape = new THREE.Shape();
        shape.moveTo(-width / 2, 0);
        shape.lineTo(-width / 2, height * 0.62);
        shape.quadraticCurveTo(0, height, width / 2, height * 0.62);
        shape.lineTo(width / 2, 0);
        shape.closePath();
        return shape;
    };
    const addArchWindow = (x, color) => {
        const pane = addMesh(new THREE.ShapeGeometry(archShape(1.45, 2.45)), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.62, side: THREE.DoubleSide }), [x, 0.52, -2.69]);
        disposables.push(pane.material);
        addBox([0.06, 2.8, 0.06], [x - 0.76, 1.92, -2.67], goldMaterial);
        addBox([0.06, 2.8, 0.06], [x + 0.76, 1.92, -2.67], goldMaterial);
        const rose = addMesh(new THREE.CircleGeometry(0.32, 12), new THREE.MeshBasicMaterial({ color: 0xf3c4d1, transparent: true, opacity: 0.66, side: THREE.DoubleSide }), [x, 3.02, -2.66]);
        disposables.push(rose.material);
        addMesh(new THREE.TorusGeometry(0.34, 0.035, 6, 16), goldMaterial, [x, 3.02, -2.64]);
    };
    addArchWindow(-2.4, 0xd693b5);
    addArchWindow(0, 0x92cfe0);
    addArchWindow(2.4, 0xb5d88d);

    // 立柱、尖拱横梁与屋顶脊线。
    for (const x of [-3.55, -2.4, 0, 2.4, 3.55]) addBox([0.13, 4.2, 0.13], [x, 2.05, -2.72], frameMaterial);
    // 墙面中央横梁全部移除，避免从角色胸口横穿画面；立柱和顶部檐线已足够表达花房结构。
    for (const x of [-3.55, 3.55]) addBox([0.13, 0.13, 5.45], [x, 4.1, 0], frameMaterial);
    addBox([7.1, 0.1, 0.1], [0, 4.1, -2.72], goldMaterial);
    addBox([7.1, 0.1, 0.1], [0, 4.1, 2.72], goldMaterial);
    addBox([0.1, 0.1, 5.45], [0, 4.1, 0], goldMaterial);

    // 右侧大型独立浴缸：用多层几何表现白瓷边沿、蓝色水面与金色底座。
    const tub = addMesh(new THREE.CylinderGeometry(0.59, 0.48, 0.64, 40), ceramicMaterial, [1.28, 0.46, 0.48], [2.1, 1, 1]);
    tub.name = 'RainyGreenhouseTub';
    // TorusGeometry 和 CircleGeometry 默认竖在 XY 平面。转至 XZ，水面才能落在瓷沿内侧。
    const rim = addMesh(new THREE.TorusGeometry(0.59, 0.05, 8, 40), ceramicMaterial, [1.28, 0.8, 0.48], [2.1, 1, 1]);
    const water = addMesh(new THREE.CircleGeometry(0.55, 40), waterMaterial, [1.28, 0.795, 0.48], [2.1, 1, 1]);
    rim.rotation.x = water.rotation.x = -Math.PI / 2;
    for (const x of [0.52, 2.04]) addBox([0.08, 0.58, 0.08], [x, 0.2, 0.48], goldMaterial);
    addBox([0.85, 0.08, 0.58], [1.28, 0.12, 0.48], goldMaterial);
    addCylinder(0.035, 0.035, 0.72, [2.18, 1.2, 0.48], goldMaterial);
    addMesh(new THREE.TorusGeometry(0.18, 0.025, 6, 16), goldMaterial, [2.18, 1.55, 0.48], [1, 0.8, 1]);

    // 木凳与花架。
    addBox([0.95, 0.1, 0.38], [-0.9, 0.5, 0.8], woodMaterial);
    for (const x of [-1.25, -0.55]) addBox([0.07, 0.48, 0.07], [x, 0.25, 0.8], frameMaterial);
    addBox([0.72, 1.65, 0.08], [-2.2, 0.83, -1.35], woodMaterial);
    addBox([0.72, 0.08, 1.55], [-2.2, 0.12, -1.35], woodMaterial);

    // 暖色吊灯和壁灯，配合蓝绿色彩窗形成冷暖对比。
    const addLamp = (x, y, z, scale = 1) => {
        const light = new THREE.PointLight(0xffd59a, 1.1 * scale, 3.8, 2);
        lamps.push({ light, intensity: light.intensity, distance: light.distance });
        light.position.set(x, y, z);
        root.add(light);
        const shade = addMesh(new THREE.SphereGeometry(0.11, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffb95d }), [x, y, z]);
        disposables.push(shade.material);
        addBox([0.025, 0.45, 0.025], [x, y + 0.25, z], goldMaterial);
    };
    addLamp(-1.25, 3.65, -1.05, 1.1);
    addLamp(1.05, 3.72, -1.25, 1.25);
    addLamp(2.9, 2.35, -1.9, 0.65);

    const addFlower = (parent, x, y, z, size, light = false) => {
        const petals = light ? flowerLightMaterial : flowerMaterial;
        for (let index = 0; index < 5; index += 1) {
            const angle = index * Math.PI * 0.4;
            addMesh(new THREE.SphereGeometry(size * 0.55, 7, 5), petals,
                [x + Math.cos(angle) * size * 0.48, y, z + Math.sin(angle) * size * 0.48],
                [1, 0.55, 0.72], parent);
        }
        addMesh(new THREE.SphereGeometry(size * 0.24, 7, 5), flowerCenterMaterial, [x, y + size * 0.04, z], null, parent);
    };
    const addPlant = (x, z, height, light = false, flowers = 2) => {
        const plant = new THREE.Group();
        plant.position.set(x, 0, z);
        const stem = addCylinder(0.025, 0.035, height, [0, height / 2, 0], frameMaterial, plant);
        stem.castShadow = false;
        for (let index = 0; index < 6; index += 1) {
            const angle = index * 1.047;
            const leaf = addMesh(new THREE.SphereGeometry(0.18, 8, 6), light ? leafLightMaterial : leafMaterial,
                [Math.cos(angle) * 0.16, height * (0.42 + index * 0.07), Math.sin(angle) * 0.16],
                [1.7, 0.45, 0.8], plant);
            leaf.rotation.y = angle;
        }
        for (let index = 0; index < flowers; index += 1) {
            addFlower(plant, (index - (flowers - 1) / 2) * 0.2, height * (0.66 + index * 0.08), 0, 0.14, light);
        }
        root.add(plant);
    };
    addPlant(-2.25, -1.35, 1.3, true, 4);
    addPlant(2.7, -1.95, 1.7, false, 3);
    addPlant(2.55, 1.95, 1.05, true, 3);
    addPlant(-2.75, 1.85, 0.8, false, 2);
    addPlant(-1.2, -2.15, 0.7, true, 3);
    addPlant(0.15, 2.1, 1.1, false, 2);
    const addVine = (x, z, materialValue) => {
        const points = [
            new THREE.Vector3(x, 3.8, z),
            new THREE.Vector3(x + 0.18, 3.25, z + 0.04),
            new THREE.Vector3(x - 0.12, 2.7, z + 0.02),
            new THREE.Vector3(x + 0.1, 2.18, z - 0.03)
        ];
        const vine = addMesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 12, 0.025, 6, false), frameMaterial);
        vine.castShadow = false;
        for (let index = 1; index < points.length; index += 1) {
            const point = points[index];
            addMesh(new THREE.SphereGeometry(0.11, 7, 5), materialValue, [point.x + 0.08, point.y, point.z], [1.5, 0.35, 0.8]);
        }
    };
    addVine(-2.8, -2.45, leafMaterial);
    addVine(2.6, -2.45, leafLightMaterial);

    // 远近两层雨粒子，位置固定后只更新高度，避免每帧重新分配 TypedArray。
    const rainCount = 260;
    const rainPositions = new Float32Array(rainCount * 3);
    const rainSpeeds = new Float32Array(rainCount);
    for (let index = 0; index < rainCount; index += 1) {
        const offset = index * 3;
        rainPositions[offset] = (index * 37 % 701) / 100 - 3.5;
        rainPositions[offset + 1] = (index * 67 % 420) / 100 + 0.2;
        rainPositions[offset + 2] = (index * 53 % 540) / 100 - 2.7;
        rainSpeeds[index] = 1.8 + (index % 9) * 0.14;
    }
    const rainGeometry = new THREE.BufferGeometry();
    rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    rainGroup.add(new THREE.Points(rainGeometry, rainMaterial));
    disposables.push(rainGeometry);

    // 玻璃上的水滴与少量地面涟漪，数量保持很小以控制透明绘制成本。
    for (let index = 0; index < 18; index += 1) {
        const drop = addMesh(new THREE.SphereGeometry(0.035 + (index % 3) * 0.012, 8, 6), dropletMaterial,
            [-3.25 + (index % 6) * 1.3, 0.8 + (index % 5) * 0.58, -2.68], [0.7, 2.6, 0.35], dropletGroup);
        animated.push({ object: drop, speed: 0.08 + (index % 4) * 0.025, min: 0.35, max: 3.85, kind: 'drop' });
    }
    for (let index = 0; index < 10; index += 1) {
        const ripple = addMesh(new THREE.RingGeometry(0.035, 0.06, 16), rippleMaterial,
            [-3 + (index % 5) * 1.4, 0.006, -2.2 + Math.floor(index / 5) * 1.8], [1, 1, 1], rippleGroup);
        ripple.rotation.x = -Math.PI / 2;
        animated.push({ object: ripple, age: (index * 0.17) % 1, kind: 'ripple' });
    }

    scene.add(root);
    let enabled = true;
    let disposed = false;
    const updateUi = () => {
        const checkbox = document.getElementById('mmdArRainyGreenhouseToggle');
        if (checkbox) checkbox.checked = enabled;
    };
    const setEnabled = (value) => {
        if (disposed) return false;
        enabled = value === true;
        root.visible = enabled;
        if (enabled) syncFog();
        scene.fog = enabled ? greenhouseFog : originalFog;
        updateUi();
        startRendering();
        return enabled;
    };
    const fitToModelHeight = (modelHeight) => {
        const height = Number(modelHeight);
        if (!Number.isFinite(height) || height <= 0) return root.scale.x;
        const scale = Math.max(0.25, Math.min(12, height / 1.75));
        root.scale.setScalar(scale);
        // 只移动布景，让角色位于左中且站在凳子前方。半球光的世界方向仍然朝上。
        root.position.copy(offset).multiplyScalar(scale);
        blueEnvironment.position.set(-offset.x, 1, -offset.z);
        // 点光源按距离平方衰减，点精灵大小也独立于根节点比例。始终从原始值换算，避免多次切换时累乘。
        for (const { light, intensity, distance } of lamps) {
            light.distance = distance * scale;
            light.intensity = intensity * scale * scale;
        }
        rainMaterial.size = rainSize * scale;
        syncFog();
        return scale;
    };
    const getBounds = () => new THREE.Box3().setFromObject(root);
    const ui = document.createElement('label');
    ui.id = 'mmdArRainyGreenhouseControl';
    ui.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:30;padding:8px 10px;border:1px solid #b9e4e466;border-radius:10px;background:#172830d9;color:#e2f6f3;font:12px system-ui,sans-serif;backdrop-filter:blur(6px);';
    ui.innerHTML = '<input id="mmdArRainyGreenhouseToggle" type="checkbox" checked style="vertical-align:middle;margin-right:6px">雨天花房';
    document.body.append(ui);
    ui.querySelector('input').addEventListener('change', (event) => setEnabled(event.currentTarget.checked));
    root.visible = enabled;
    syncFog();
    scene.fog = greenhouseFog;
    window.MmdArRainyGreenhouse = Object.freeze({ setEnabled, get enabled() { return enabled; } });

    const update = (_now, delta) => {
        if (disposed || !enabled) return;
        syncFog();
        const step = Math.min(0.05, Math.max(0, Number(delta) || 0));
        const positions = rainGeometry.getAttribute('position').array;
        for (let index = 0; index < rainCount; index += 1) {
            const yOffset = index * 3 + 1;
            positions[yOffset] -= rainSpeeds[index] * step;
            if (positions[yOffset] < 0.08) positions[yOffset] = 4.2;
        }
        rainGeometry.getAttribute('position').needsUpdate = true;
        for (const item of animated) {
            if (item.kind === 'drop') {
                item.object.position.y -= item.speed * step;
                if (item.object.position.y < item.min) item.object.position.y = item.max;
            } else {
                item.age = (item.age + step * 0.7) % 1;
                item.object.scale.setScalar(0.35 + item.age * 1.6);
                item.object.material.opacity = 0.25 * (1 - item.age);
            }
        }
    };
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        ui.remove();
        if (window.MmdArRainyGreenhouse?.setEnabled === setEnabled) delete window.MmdArRainyGreenhouse;
        scene.remove(root);
        scene.fog = originalFog;
        for (const item of disposables) item.dispose?.();
    };
    return Object.freeze({ update, setEnabled, fitToModelHeight, getBounds, dispose, get enabled() { return enabled; } });
}
