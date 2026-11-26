// 编辑场景只展示草稿：复用游戏模型与环境，但不启动通关、开笼、逃出和倒计时规则。
import * as THREE from '../vendor/three.module.min.js';
import { createTextureLibrary } from './textures.mjs?v=20261126c';
import { createModelFactory, gridToWorldCenter } from './models.mjs?v=20261126c';
import { createScenery } from './scenery.mjs?v=20261126c';
import { createGrass } from './grass.mjs?v=20261126c';
import { createEnvironment } from './environment.mjs?v=20261126c';
import { isSoftwareWebGL } from './post.mjs?v=20261126c';
import { entityCells } from '../level-data.mjs?v=20261126c';

export function createEditorView({ host, surface, level: initialLevel, onActivate, getPreview, getTool, getCameraMode, onReady, onSelectionAnchor }) {
    const renderer = surface.renderer;
    let textures, models, environment, scenery, grass, observer;
    let level = null, selection = null, scene = new THREE.Scene(), disposed = false, frameId = 0;
    let yaw = 0, pitch = 1.0, zoom = 1, panX = 0, panZ = 0, width = 1, height = 1;
    let previousTime = performance.now(), elapsed = 0, ready = false, hover = null, preview = null;
    let actors = [], pickables = [], cageVolumes = [], positions = new Map(), gestures = new Map(), activeGesture = null;
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 600);
    const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2(), point = new THREE.Vector3();
    const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const actorGroup = new THREE.Group(), overlays = new THREE.Group();
    const selectedGroup = new THREE.Group(), hoverGroup = new THREE.Group();
    const tileGeometry = new THREE.PlaneGeometry(.92, .92).rotateX(-Math.PI / 2);
    const tileMaterials = Object.fromEntries(Object.entries({ selected: '#ffbf40', valid: '#55ce8a', invalid: '#ec665e' }).map(([key, color]) => [key,
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .5, depthWrite: false, depthTest: false, side: THREE.DoubleSide })]));
    overlays.add(selectedGroup, hoverGroup);
    let grid = null;
    const listeners = [];
    const modelCache = new Map();
    function listen(target, name, fn, options) { target.addEventListener(name, fn, options); listeners.push(() => target.removeEventListener(name, fn, options)); }
    function disposeWorld() { for (const item of [grass, scenery, environment]) item?.dispose(); grass = scenery = environment = null; }
    function dispose() {
        if (disposed) return;
        disposed = true; cancelAnimationFrame(frameId); observer?.disconnect(); listeners.forEach(remove => remove()); gestures.clear();
        modelCache.clear(); models?.dispose(); disposeWorld(); textures?.dispose();
        grid?.geometry.dispose(); grid?.material.dispose(); tileGeometry.dispose(); Object.values(tileMaterials).forEach(material => material.dispose());
        for (const group of [selectedGroup, hoverGroup]) group.children.forEach(mesh => mesh.dispose());
        if (window.__pigEditor3d?.host === host) delete window.__pigEditor3d;
    }
    function poseCamera() {
        camera.aspect = width / height;
        const safe = host.getBoundingClientRect(), canvas = renderer.domElement.getBoundingClientRect();
        const safeW = Math.max(80, safe.width), safeH = Math.max(80, safe.height);
        const cx = safe.left - canvas.left + safe.width / 2, cy = safe.top - canvas.top + safe.height / 2;
        // 全屏绘制场景，但将地图中心和取景范围对齐工具面板外的可用区域。
        camera.setViewOffset(width, height, width / 2 - cx, height / 2 - cy, width, height);
        const distance = Math.max((level.rows + 2) * height / safeH, (level.columns + 2) * width / safeW / camera.aspect) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.sin(pitch)) * zoom;
        camera.position.set(panX + Math.sin(yaw) * Math.cos(pitch) * distance, Math.sin(pitch) * distance, panZ + Math.cos(yaw) * Math.cos(pitch) * distance);
        camera.lookAt(panX, 0, panZ); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    }
    function resetCamera() { yaw = 0; pitch = 1; zoom = 1; panX = panZ = 0; if (level) poseCamera(); }
    function tiles(group, cells, material) {
        let tile = group.children[0];
        if (!tile) {
            tile = new THREE.InstancedMesh(tileGeometry, material, 1024);
            tile.instanceMatrix.setUsage(THREE.DynamicDrawUsage); tile.renderOrder = 20; tile.frustumCulled = false; group.add(tile);
        }
        tile.material = material; tile.count = cells.length;
        const matrix = new THREE.Matrix4();
        cells.forEach(([x, y], index) => { matrix.makeTranslation(x - level.columns / 2 + .5, .09, y - level.rows / 2 + .5); tile.setMatrixAt(index, matrix); });
        tile.instanceMatrix.needsUpdate = true;
    }
    function refreshPreview() {
        if (!hover) {
            preview = null; if (hoverGroup.children[0]) hoverGroup.children[0].count = 0;
            delete host.dataset.placement;
            host.querySelector('[data-scene-status]').textContent = ready ? '点击编辑 · 拖动平移 · 右键旋转' : '正在载入 3D 场景…';
            return;
        }
        preview = getPreview(hover.x, hover.y, hover.hit);
        tiles(hoverGroup, preview.cells || [[hover.x, hover.y]], preview.valid ? tileMaterials.valid : tileMaterials.invalid);
        host.dataset.placement = preview.valid ? 'valid' : 'invalid';
        host.querySelector('[data-scene-status]').textContent = preview.message || (preview.valid ? '点击确认落点' : '这里不能放置');
    }
    function buildWorld() {
        disposeWorld(); grid?.geometry.dispose(); grid?.material.dispose();
        scene = new THREE.Scene();
        environment = createEnvironment(scene, textures, 'low', () => {});
        environment.setTimeCycle(false); environment.setTimeSlot('noon'); environment.setPreset('spring', 'sunny', { cage: false }, true);
        scenery = createScenery(scene, textures, level, 'low');
        grass = createGrass(scene, textures, level, 'low', isSoftwareWebGL(renderer)); scenery.setInteractTexture(grass.getInteractTexture());
        const points = [];
        for (let x = 0; x <= level.columns; x++) points.push(x - level.columns / 2, .055, -level.rows / 2, x - level.columns / 2, .055, level.rows / 2);
        for (let y = 0; y <= level.rows; y++) points.push(-level.columns / 2, .055, y - level.rows / 2, level.columns / 2, .055, y - level.rows / 2);
        grid = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3)),
            new THREE.LineBasicMaterial({ color: '#5c7143', transparent: true, opacity: .48 }));
        scene.add(grid, actorGroup, overlays); resetCamera();
    }
    function register(root, type, index, cells, excluded = null) {
        const hit = { type, index, cells };
        root.traverse(object => {
            if (!object.isMesh || object === excluded) return;
            object.userData.editorHit = hit; pickables.push(object);
        });
        actorGroup.add(root);
    }
    function setMap(nextLevel, nextSelection = null) {
        if (disposed) return;
        const rebuild = level !== nextLevel;
        const resize = !level || level.columns !== nextLevel.columns || level.rows !== nextLevel.rows;
        level = nextLevel; selection = nextSelection;
        if (resize) buildWorld();
        if (rebuild) {
            hover = null;
            actorGroup.clear();
            // 移动、撤销和重复放置复用同一个工厂及模型，避免每次编辑都重新编译材质；缓存有明确上限。
            if (!models || modelCache.size > Math.max(512, (level.pigs.length + level.ducks.length + level.cages.length) * 2)) {
                models?.dispose(); modelCache.clear(); models = createModelFactory(textures);
            }
            const cached = (key, create) => { if (!modelCache.has(key)) modelCache.set(key, create()); return modelCache.get(key); };
            actors = []; pickables = []; cageVolumes = []; positions = new Map();
            level.pigs.forEach((pig, index) => {
                const cells = entityCells(pig), key = JSON.stringify({ ...pig, x: 0, y: 0 });
                const actor = cached(`pig:${key}`, () => models.createActor(pig));
                gridToWorldCenter(cells, level.columns, level.rows, actor.root.position);
                register(actor.root, 'pig', index, cells, actor.hitBox); actors.push({ actor, pig }); positions.set(pig.id, actor.root.position);
            });
            level.ducks.forEach(([x, y], index) => {
                const duck = cached(`duck:${index}`, () => models.createDuck()); duck.position.set(x - level.columns / 2 + .5, 0, y - level.rows / 2 + .5);
                register(duck, 'duck', index, [[x, y]]);
            });
            level.cages.forEach((cage, index) => {
                const minX = Math.min(...cage.cells.map(cell => cell[0])), minY = Math.min(...cage.cells.map(cell => cell[1]));
                const key = JSON.stringify([index, cage.unlockAfter, cage.cells.map(([x, y]) => [x - minX, y - minY])]);
                const model = cached(`cage:${key}`, () => models.createCage(cage)); gridToWorldCenter(cage.cells, level.columns, level.rows, model.group.position);
                register(model.group, 'cage', index, cage.cells);
                const xs = cage.cells.map(cell => cell[0] - level.columns / 2), zs = cage.cells.map(cell => cell[1] - level.rows / 2);
                cageVolumes.push({ hit: { type: 'cage', index, cells: cage.cells }, box: new THREE.Box3(
                    new THREE.Vector3(Math.min(...xs), 0, Math.min(...zs)), new THREE.Vector3(Math.max(...xs) + 1, 1.4, Math.max(...zs) + 1)) });
            });
        }
        const cells = !selection ? [] : ({ pig: () => entityCells(level.pigs[selection.index]), duck: () => [level.ducks[selection.index]], cage: () => level.cages[selection.index].cells }[selection.type])();
        tiles(selectedGroup, cells, tileMaterials.selected); refreshPreview();
    }
    function pick(clientX, clientY) {
        const rect = renderer.domElement.getBoundingClientRect();
        ndc.set((clientX - rect.left) / rect.width * 2 - 1, 1 - (clientY - rect.top) / rect.height * 2);
        poseCamera(); scene.updateMatrixWorld(true); raycaster.setFromCamera(ndc, camera);
        const hits = raycaster.intersectObjects(pickables.filter(object => getTool() === 'select-cage' ? object.userData.editorHit.type === 'cage' : getTool() === 'select' || object.userData.editorHit.type !== 'cage'), false);
        let hit = hits[0]?.object.userData.editorHit || null;
        if (getTool() === 'select-cage') {
            let nearest = Infinity;
            for (const cage of cageVolumes) {
                const intersection = raycaster.ray.intersectBox(cage.box, new THREE.Vector3());
                if (!intersection) continue;
                const distance = intersection.distanceTo(camera.position);
                if (distance < nearest) { nearest = distance; hit = cage.hit; }
            }
        }
        if (!raycaster.ray.intersectPlane(ground, point)) return null;
        const x = Math.floor(point.x + level.columns / 2), y = Math.floor(point.z + level.rows / 2);
        return { x, y, hit };
    }
    function getSelectionScreen() {
        if (!selection) return null;
        const cells = ({ pig: () => entityCells(level.pigs[selection.index]), duck: () => [level.ducks[selection.index]], cage: () => level.cages[selection.index].cells }[selection.type])();
        const x = cells.reduce((sum, cell) => sum + cell[0], 0) / cells.length, y = cells.reduce((sum, cell) => sum + cell[1], 0) / cells.length;
        return project(x, y, selection.type === 'duck' ? .35 : .65);
    }
    function project(x, y, height = 0) {
        poseCamera(); const v = new THREE.Vector3(x - level.columns / 2 + .5, height, y - level.rows / 2 + .5).project(camera);
        const r = renderer.domElement.getBoundingClientRect(); return { x: r.left + (v.x + 1) * r.width / 2, y: r.top + (1 - v.y) * r.height / 2 };
    }
    try {
        renderer.setPixelRatio(isSoftwareWebGL(renderer) ? .85 : Math.min(devicePixelRatio || 1, 1.5));
        renderer.shadowMap.enabled = false;
        const canvas = renderer.domElement;
        textures = createTextureLibrary('low'); setMap(initialLevel);
        const resize = () => { width = Math.max(2, surface.host.clientWidth); height = Math.max(2, surface.host.clientHeight); renderer.setSize(width, height, false); renderer.setViewport(0, 0, width, height); poseCamera(); };
        observer = new ResizeObserver(resize); observer.observe(host); observer.observe(surface.host); resize();
        const movePan = (dx, dy) => {
            const factor = Math.max(level.rows, level.columns) * zoom / Math.max(180, height) * 1.8;
            panX -= (dx * Math.cos(yaw) + dy * Math.sin(yaw)) * factor;
            panZ += (dx * Math.sin(yaw) - dy * Math.cos(yaw)) * factor;
            panX = THREE.MathUtils.clamp(panX, -level.columns, level.columns); panZ = THREE.MathUtils.clamp(panZ, -level.rows, level.rows);
        };
        listen(canvas, 'contextmenu', event => event.preventDefault());
        listen(canvas, 'pointerdown', event => {
            event.preventDefault(); canvas.setPointerCapture(event.pointerId);
            gestures.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (gestures.size === 1) activeGesture = { x: event.clientX, y: event.clientY, moved: false, multi: false, button: event.button };
            else if (activeGesture) activeGesture.multi = true;
        });
        listen(canvas, 'pointermove', event => {
            const before = gestures.get(event.pointerId), after = { x: event.clientX, y: event.clientY };
            if (!before) { hover = pick(event.clientX, event.clientY); refreshPreview(); return; }
            const dx = after.x - before.x, dy = after.y - before.y;
            if (gestures.size >= 2) {
                const other = [...gestures.entries()].find(([id]) => id !== event.pointerId)[1];
                const d0 = Math.hypot(before.x - other.x, before.y - other.y), d1 = Math.hypot(after.x - other.x, after.y - other.y);
                if (d0 > 1 && d1 > 1) zoom = THREE.MathUtils.clamp(zoom * d0 / d1, .4, 2.4);
                movePan(dx / 2, dy / 2);
            } else {
                if (Math.hypot(after.x - activeGesture.x, after.y - activeGesture.y) > 7) activeGesture.moved = true;
                if (activeGesture.moved) {
                    if (activeGesture.button === 2 || getCameraMode()) { yaw -= dx * .008; pitch = THREE.MathUtils.clamp(pitch + dy * .004, .5, 1.35); }
                    else movePan(dx, dy);
                }
            }
            gestures.set(event.pointerId, after); poseCamera();
        });
        listen(canvas, 'pointerup', event => {
            const tracked = gestures.has(event.pointerId), action = activeGesture;
            gestures.delete(event.pointerId);
            if (tracked && !gestures.size && action && !action.moved && !action.multi && action.button === 0 && !getCameraMode()) {
                hover = pick(event.clientX, event.clientY); if (hover) onActivate(hover.x, hover.y, hover.hit);
                refreshPreview();
            }
            if (!gestures.size) activeGesture = null;
        });
        for (const name of ['pointercancel', 'lostpointercapture']) listen(canvas, name, event => { gestures.delete(event.pointerId); if (activeGesture) activeGesture.multi = true; if (!gestures.size) activeGesture = null; });
        listen(canvas, 'pointerleave', () => { if (!gestures.size) { hover = null; refreshPreview(); } });
        listen(canvas, 'wheel', event => { event.preventDefault(); zoom = THREE.MathUtils.clamp(zoom + event.deltaY * .001, .4, 2.4); poseCamera(); }, { passive: false });
        window.__pigEditor3d = { host, get ready() { return ready; }, projectCell: project,
            projectEntity(type, index) {
                const cells = ({ pig: () => entityCells(level.pigs[index]), duck: () => [level.ducks[index]], cage: () => level.cages[index].cells }[type])();
                const x = cells.reduce((sum, cell) => sum + cell[0], 0) / cells.length, y = cells.reduce((sum, cell) => sum + cell[1], 0) / cells.length;
                return project(x, y, type === 'duck' ? .35 : .65);
            },
            getState: () => ({ level: structuredClone(level), selection: selection && { ...selection }, preview: preview && structuredClone(preview), camera: { yaw, pitch, zoom, panX, panZ }, cachedModels: modelCache.size, counts: { pigs: actors.length, ducks: level.ducks.length, cages: level.cages.length } }) };
        function frame(now) {
            if (disposed) return;
            frameId = requestAnimationFrame(frame);
            if (document.hidden) { previousTime = now; return; }
            const dt = Math.min(.05, (now - previousTime) / 1000); previousTime = now; elapsed += dt; poseCamera();
            const preset = environment.update(dt, elapsed), light = environment.getLightState(), horizon = environment.getHorizonColor();
            scenery.applyPreset(preset, 1, horizon, light); scenery.update(dt, elapsed, preset.wind);
            grass.update(dt, elapsed, null, positions, preset, environment.getShadowData(), horizon, light); models.setLightState(light);
            const state = { exitCount: 0, remainingScissors: Math.max(1, level.pigs.filter(pig => pig.kind === 'scissors').length) };
            actors.forEach(({ actor, pig }) => models.updateActorAccessory(actor, pig, state, elapsed));
            onSelectionAnchor?.(getSelectionScreen());
            renderer.render(scene, camera);
            if (!ready) { ready = true; host.querySelector('[data-scene-status]').textContent = '点击编辑 · 拖动平移 · 右键旋转'; onReady?.(); }
        }
        frameId = requestAnimationFrame(frame);
        return { setMap, refreshPreview, resetCamera, getSelectionScreen, dispose };
    } catch (error) { dispose(); throw error; }
}
