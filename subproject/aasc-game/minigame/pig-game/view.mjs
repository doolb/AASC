import * as THREE from '../../web/pig-level/vendor/three.module.min.js';
import { createTextureLibrary } from '../../web/pig-level/3d/textures.mjs';
import { createModelFactory, entityCells, gridToWorldCenter } from '../../web/pig-level/3d/models.mjs';
import { createScenery } from '../../web/pig-level/3d/scenery.mjs';
import { createEnvironment } from '../../web/pig-level/3d/environment.mjs';
import { createParticles } from '../../web/pig-level/3d/particles.mjs';
import { seasonForLevel, randomWeather } from '../../web/pig-level/3d/presets.mjs';
import { createObjectTransition } from '../../web/pig-level/3d/level-transition.mjs';
import { resolveTheme } from '../../web/pig-level/ui-theme.mjs';

// 一个 renderer 与相机贯穿整个小游戏；换关只释放地图资源和物件。
export function createView({ platform, hud }) {
    const renderer = new THREE.WebGLRenderer({ canvas: platform.canvas, antialias: true, alpha: false, powerPreference: 'low-power' });
    renderer.autoClear = false; renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.04;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, .4, 300);
    const textures = createTextureLibrary('low', platform.createCanvas);
    const environment = createEnvironment(scene, textures, 'low'), particles = createParticles(scene, textures, 'low');
    const overlay = new THREE.Scene(), uiCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const uiTexture = new THREE.CanvasTexture(hud.canvas); uiTexture.colorSpace = THREE.SRGBColorSpace;
    uiTexture.minFilter = THREE.LinearFilter; uiTexture.generateMipmaps = false;
    const uiMaterial = new THREE.MeshBasicMaterial({ map: uiTexture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
    const uiGeometry = new THREE.PlaneGeometry(2, 2); overlay.add(new THREE.Mesh(uiGeometry, uiMaterial));
    let uiWidth = 0, uiHeight = 0;
    const ray = new THREE.Raycaster(), point = new THREE.Vector2(), center = new THREE.Vector3();
    let map = null, models = null, scenery = null, actors = new Map(), ducks = [], cages = [], time = 0, snapshot;
    let season = 'spring', weather = 'sunny', dimensions, changeCount = 0;
    let mapResource = null, timeline = null, transitionPhase = 'idle', transitionParticles = 0;
    let hudMotion = { opacity: 1, offset: 0 }, hudElapsed = 0, hudDuration = 0, completeHud = null, cancelActive = null, disposed = false;
    const hint = new THREE.Mesh(new THREE.TorusGeometry(.65, .06, 8, 40), new THREE.MeshBasicMaterial({ color: '#ff4768', depthTest: false }));
    hint.rotation.x = -Math.PI / 2; hint.visible = false; scene.add(hint);
    function resize() {
        dimensions = platform.metrics(); const { width, height, dpr } = dimensions;
        renderer.setPixelRatio(dpr); renderer.setSize(width, height, false); camera.aspect = width / height;
        fit();
    }
    function fit() {
        if (!map) return;
        const { width, height } = dimensions, safe = hud.bounds();
        camera.setViewOffset(width, height, 0, (safe.bottom - safe.top) / 2, width, height);
        const points = [];
        for (const x of [-map.columns / 2 - .7, map.columns / 2 + .7]) for (const z of [-map.rows / 2 - .7, map.rows / 2 + .7]) for (const y of [0, 1.8]) points.push(new THREE.Vector3(x, y, z));
        let low = 2, high = 180;
        for (let i = 0; i < 24; i++) {
            const distance = (low + high) / 2;
            camera.position.set(0, Math.sin(.95) * distance, Math.cos(.95) * distance); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
            const inside = points.every(value => { const p = value.clone().project(camera), x = (p.x + 1) * width / 2, y = (1 - p.y) * height / 2; return x >= 16 && x <= width - 16 && y >= safe.top && y <= height - safe.bottom; });
            if (inside) high = distance; else low = distance;
        }
        camera.position.set(0, Math.sin(.95) * high, Math.cos(.95) * high); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    }
    function clearMap() {
        mapResource?.dispose(); mapResource = null; actors = new Map(); ducks = []; cages = [];
    }
    function prepareMap(level) {
        const root = new THREE.Group(), resources = [], items = new Map(), pens = [];
        const dispose = () => { root.removeFromParent(); for (const resource of resources.reverse()) resource.dispose(); resources.length = 0; root.clear(); };
        try {
            const landscape = createScenery(root, textures, level, 'low'); resources.push(landscape);
            const factory = createModelFactory(textures); resources.push(factory);
            for (const pig of level.pigs) {
                const actor = factory.createActor(pig); actor.root.userData.pigId = pig.id; root.add(actor.root); items.set(pig.id, actor);
            }
            for (const cage of level.cages || []) {
                const object = factory.createCage(cage); gridToWorldCenter(cage.cells, level.columns, level.rows, object.group.position); root.add(object.group); pens.push({ cage, object });
            }
            return { root, models: factory, scenery: landscape, actors: items, cages: pens, dispose };
        } catch (error) { dispose(); throw error; }
    }
    function changeMap(level, prepared = null) {
        const candidate = prepared || prepareMap(level);
        clearMap(); map = level; changeCount++; mapResource = candidate;
        ({ models, scenery, actors, cages } = candidate); scene.add(candidate.root);
        season = seasonForLevel(level.id); weather = randomWeather(season, level.id);
        environment.setPreset(season, weather, { cage: Boolean(level.cages?.length) }, true);
        environment.setTimeSlot('noon'); environment.setTimeCycle(true);
        fit();
    }
    const gameObjects = () => [...actors.values()].map(actor => actor.root).concat(ducks, cages.map(item => item.object.group)).filter(object => object.visible);
    async function transitionLevel(level, { signal, onSwap }) {
        const candidate = prepareMap(level), reduced = platform.reducedMotion();
        let installed = false;
        const check = () => { if (disposed || signal.aborted) throw new DOMException('切关已取消', 'AbortError'); };
        // 先还原旧比例，用所属标记阻止旧finally重置新流程的HUD/比例。
        cancelActive?.();
        const owner = {};
        const cancel = () => { timeline?.dispose(); completeHud?.(); };
        cancel.owner = owner; cancelActive = cancel;
        try {
            check(); transitionPhase = 'out'; transitionParticles = 0; hint.visible = false;
            timeline = createObjectTransition(gameObjects(), { phase: 'out', signal, reduced });
            await timeline.finished; check(); timeline.dispose(); timeline = null;
            changeMap(level, candidate); installed = true; onSwap(); check();
            transitionPhase = 'in';
            const objects = gameObjects();
            transitionParticles = reduced ? 0 : particles.burstTransition(objects.map(object => object.position), season, weather);
            hudElapsed = 0; hudDuration = reduced ? 80 : 260; hudMotion = { opacity: 0, offset: reduced ? 0 : 6 };
            const hudFinished = new Promise(resolve => { completeHud = resolve; });
            timeline = createObjectTransition(objects, { phase: 'in', signal, reduced });
            const abortHud = () => completeHud?.();
            signal.addEventListener('abort', abortHud, { once: true });
            try { await Promise.all([timeline.finished, hudFinished]); check(); }
            finally { signal.removeEventListener('abort', abortHud); }
        } finally {
            if (!installed) candidate.dispose();
            if (cancelActive?.owner === owner) {
                timeline?.dispose(); timeline = null; completeHud = null; cancelActive = null;
                transitionPhase = 'idle'; hudMotion = { opacity: 1, offset: 0 }; if (!disposed) redraw();
            }
        }
    }
    function sync(value) {
        snapshot = value;
        const changed = map !== value.level;
        if (changed) { hud.render(value, getEnvironment()); changeMap(value.level); }
        const state = value.displayState;
        for (const pig of state.pigs) {
            const actor = actors.get(pig.id); actor.root.visible = !pig.gone;
            gridToWorldCenter(entityCells(pig), map.columns, map.rows, center);
            actor.root.position.copy(center);
            models.updateActorAccessory(actor, pig, state, time);
        }
        while (ducks.length < state.ducks.length) { const duck = models.createDuck(); ducks.push(duck); mapResource.root.add(duck); }
        ducks.forEach((duck, i) => { duck.visible = Boolean(state.ducks[i]); if (duck.visible) duck.position.set(state.ducks[i][0] - map.columns / 2 + .5, .15, state.ducks[i][1] - map.rows / 2 + .5); });
        cages.forEach(({ cage, object }) => { const left = Math.max(0, cage.unlockAfter - state.exitCount); object.group.visible = left > 0; if (left) object.updateCount(left); });
        hint.visible = !value.transitioning && value.hint !== null && value.hint !== undefined && actors.has(value.hint);
        if (hint.visible) { hint.position.copy(actors.get(value.hint).root.position); hint.position.y = .08; }
        redraw();
    }
    function getEnvironment() { return { season, weather, timeSlot: environment.getTimeSlot(), dayPhase: environment.getDayPhase() }; }
    function redraw() {
        if (!snapshot) return;
        hud.render(snapshot, getEnvironment(), hudMotion);
        // WebGL2 的不可变纹理存储不能原地改变尺寸；横竖屏变化时只重建 HUD 的 GPU 存储。
        if (hud.canvas.width !== uiWidth || hud.canvas.height !== uiHeight) {
            uiTexture.dispose(); uiWidth = hud.canvas.width; uiHeight = hud.canvas.height;
        }
        uiTexture.needsUpdate = true;
    }
    function setEnvironment(values) {
        if (snapshot?.transitioning) return;
        season = values.season || season; weather = values.weather || weather;
        environment.setPreset(season, weather, { cage: Boolean(map.cages?.length) }, true);
        if (values.timeSlot) environment.setTimeSlot(values.timeSlot);
        redraw();
    }
    let themeElapsed = 0;
    function frame(dt) {
        if (disposed) return;
        const visualMs = snapshot?.background ? 0 : Math.min(80, Math.max(0, dt * 1000));
        timeline?.tick(visualMs);
        if (transitionPhase === 'in') {
            hudElapsed = Math.min(hudDuration, hudElapsed + visualMs);
            const progress = 1 - (1 - hudElapsed / hudDuration) ** 3;
            hudMotion = { opacity: progress, offset: platform.reducedMotion() ? 0 : (1 - progress) * 6 };
            if (hudElapsed >= hudDuration) completeHud?.();
            redraw();
        }
        const delta = snapshot?.paused ? 0 : Math.min(dt, .05); time += delta;
        const preset = environment.update(delta, time), light = environment.getLightState();
        scenery?.applyPreset(preset, 1, environment.getHorizonColor(), light); scenery?.update(delta, time, preset.wind); models?.setLightState(light);
        particles.update(transitionPhase === 'idle' ? delta : visualMs / 1000, time, preset, dimensions.height);
        if (snapshot) for (const pig of snapshot.displayState.pigs) {
            const actor = actors.get(pig.id);
            if (!pig.gone) { actor.visual.position.y = Math.sin(time * 2 + actor.phase) * .015; models.updateActorAccessory(actor, pig, snapshot.displayState, time); }
        }
        // 最多15Hz检查实际相位颜色；固定时段/暂停没有新颜色时不重画或上传HUD。
        themeElapsed += visualMs / 1000;
        if (themeElapsed >= 1 / 15) {
            themeElapsed = 0;
            if (JSON.stringify(resolveTheme(getEnvironment()).tokens) !== hud.themeKey()) redraw();
        }
        renderer.clear(); renderer.render(scene, camera); renderer.clearDepth(); renderer.render(overlay, uiCamera);
    }
    function pick(x, y) {
        if (snapshot?.transitioning) return null;
        point.set(x / dimensions.width * 2 - 1, 1 - y / dimensions.height * 2); ray.setFromCamera(point, camera);
        const hits = ray.intersectObjects([...actors.values()].filter(actor => actor.root.visible).map(actor => actor.root), true);
        for (const hit of hits) { let object = hit.object; while (object) { if (object.userData.pigId !== undefined) return object.userData.pigId; object = object.parent; } }
        return null;
    }
    function project(id) { const actor = actors.get(id); if (!actor) return null; const p = actor.root.position.clone(); p.y = .5; p.project(camera); return { x: (p.x + 1) * dimensions.width / 2, y: (1 - p.y) * dimensions.height / 2 }; }
    resize();
    return { sync, redraw, resize, frame, pick, project, setEnvironment, getEnvironment, renderer, camera, transitionLevel,
        diagnostics: () => ({ maps: changeCount, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, drawCalls: renderer.info.render.calls, environment: getEnvironment(), uiTheme: hud.diagnostics(),
            transition: { phase: transitionPhase, ...timeline?.getState(), particles: transitionParticles, backgroundScale: mapResource?.root.scale.toArray(), scales: gameObjects().slice(0, 8).map(object => object.scale.x), hud: { ...hudMotion } } }),
        dispose() { disposed = true; cancelActive?.(); clearMap(); environment.dispose(); particles.dispose(); textures.dispose(); hint.geometry.dispose(); hint.material.dispose(); uiGeometry.dispose(); uiMaterial.dispose(); uiTexture.dispose(); renderer.dispose(); } };
}
