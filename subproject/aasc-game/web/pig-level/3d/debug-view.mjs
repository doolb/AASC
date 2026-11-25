// 四格使用一个 WebGL 上下文和相同相机；各场景只固定不同时段，避免四份独立游戏的时间与输入漂移。
import * as THREE from '../vendor/three.module.min.js';
import { SEASONS, WEATHERS } from './presets.mjs?v=20261125m';
import { createTextureLibrary } from './textures.mjs?v=20261125m';
import { createModelFactory, entityCells, gridToWorldCenter } from './models.mjs?v=20261125m';
import { createEnvironment } from './environment.mjs?v=20261125m';
import { createScenery } from './scenery.mjs?v=20261125m';
import { createGrass } from './grass.mjs?v=20261125m';
import { createParticles } from './particles.mjs?v=20261125m';
import { isSoftwareWebGL } from './post.mjs?v=20261125m';
import { showcaseLevel } from '../level-data.mjs?v=20261125m';

const TIMES = ['morning', 'noon', 'evening', 'night'];
const TIME_NAMES = ['早 · 日出', '中 · 正午', '晚 · 夕阳', '夜 · 月光'];

export async function openEnvironmentDebug(currentLevel, onClose) {
    const dialog = document.createElement('dialog');
    dialog.className = 'workshop-dialog debug-dialog'; dialog.id = 'environmentDebug';
    dialog.innerHTML = `<header><div><small>同一地图 · 同一相机</small><h2>四格环境对照</h2></div><button id="debugClose" aria-label="关闭环境调试">✕</button></header>
    <div class="debug-toolbar"><div id="debugSeasons" role="group" aria-label="季节"></div><div id="debugWeathers" role="group" aria-label="天气"></div><label>地图 <select id="debugMap"><option value="showcase">全部动物与道具</option><option value="current">当前关卡</option></select></label><button id="debugReset">复位相机</button></div>
    <div id="debugViewport" class="debug-viewport"><div class="debug-labels"></div></div><p class="workshop-message">拖动旋转，右键拖动平移，滚轮或双指缩放；四格同步。样板中的小鸭与倒计时保持展示。</p>`;
    document.body.append(dialog);
    const $ = id => dialog.querySelector(`#${id}`);
    let renderer = null, textures = null, cells = [], frameId = 0, disposed = false;
    let season = 'spring', weather = 'sunny', level = showcaseLevel();
    let yaw = 0, pitch = 0.91, zoom = 1, panX = 0, panZ = 0;
    let elapsed = 0, previousTime = performance.now();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.4, 240);
    const target = new THREE.Vector3();
    const pointerPositions = new Map();
    let width = 1, height = 1;
    const host = $('debugViewport');
    const labels = dialog.querySelector('.debug-labels');
    TIME_NAMES.forEach(text => { const label = document.createElement('span'); label.textContent = text; labels.append(label); });
    const listeners = [];
    function listen(element, type, fn, options) { element.addEventListener(type, fn, options); listeners.push(() => element.removeEventListener(type, fn, options)); }
    function disposeCells() {
        for (const cell of cells) for (const resource of [cell.particles, cell.grass, cell.scenery, cell.models, cell.environment]) resource?.dispose();
        cells = [];
    }
    function dispose() {
        if (disposed) return;
        disposed = true; cancelAnimationFrame(frameId);
        listeners.forEach(remove => remove()); observer?.disconnect();
        disposeCells(); textures?.dispose(); renderer?.dispose(); renderer?.forceContextLoss();
        if (window.__pigDebug?.dialog === dialog) delete window.__pigDebug;
        dialog.remove(); onClose();
    }
    let observer = null;
    try {
        dialog.showModal();
        renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.04;
        const software = isSoftwareWebGL(renderer);
        const tier = software ? 'low' : 'medium';
        renderer.setPixelRatio(software ? 0.6 : Math.min(devicePixelRatio || 1, 1.5));
        renderer.shadowMap.enabled = !software; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.domElement.style.touchAction = 'none';
        host.prepend(renderer.domElement);
        textures = createTextureLibrary(tier);
        function build() {
            disposeCells();
            // 创建后立即登记资源，初始化失败时也可沿统一的释放路径清理。
            for (const time of TIMES) {
                const scene = new THREE.Scene();
                const cell = { scene, time, actors: [], positions: new Map() };
                cells.push(cell);
                cell.environment = createEnvironment(scene, textures, tier, () => {});
                cell.environment.setTimeCycle(false); cell.environment.setTimeSlot(time);
                cell.environment.setPreset(season, weather, { cage: false }, true);
                cell.scenery = createScenery(scene, textures, level, tier);
                cell.grass = createGrass(scene, textures, level, tier, software);
                cell.scenery.setInteractTexture(cell.grass.getInteractTexture());
                cell.models = createModelFactory(textures);
                cell.particles = createParticles(scene, textures, tier);
                for (const pig of level.pigs) {
                    const actor = cell.models.createActor(pig);
                    gridToWorldCenter(entityCells(pig), level.columns, level.rows, actor.root.position);
                    scene.add(actor.root); cell.actors.push({ actor, pig }); cell.positions.set(pig.id, actor.root.position);
                }
                for (const [x, y] of level.ducks || []) {
                    const duck = cell.models.createDuck(); duck.position.set(x - level.columns / 2 + 0.5, 0, y - level.rows / 2 + 0.5); scene.add(duck);
                }
                for (const cage of level.cages || []) {
                    const model = cell.models.createCage(cage);
                    gridToWorldCenter(cage.cells, level.columns, level.rows, model.group.position); scene.add(model.group);
                }
            }
        }
        function resize() {
            width = Math.max(2, Math.floor(host.clientWidth)); height = Math.max(2, Math.floor(host.clientHeight));
            renderer.setSize(width, height, false);
        }
        function applyPreset() {
            for (const cell of cells) cell.environment.setPreset(season, weather, { cage: false }, true);
            for (const button of dialog.querySelectorAll('[data-season]')) button.setAttribute('aria-pressed', String(button.dataset.season === season));
            for (const button of dialog.querySelectorAll('[data-weather]')) button.setAttribute('aria-pressed', String(button.dataset.weather === weather));
        }
        const addButtons = (id, items, names, attr, action) => items.forEach((value, i) => {
            const button = document.createElement('button'); button.textContent = names[i]; button.dataset[attr] = value;
            listen(button, 'click', () => { action(value); applyPreset(); }); $(id).append(button);
        });
        addButtons('debugSeasons', SEASONS, ['春', '夏', '秋', '冬'], 'season', value => { season = value; });
        addButtons('debugWeathers', WEATHERS, ['晴', '阴', '雨'], 'weather', value => { weather = value; });
        listen($('debugClose'), 'click', () => dialog.close());
        listen(dialog, 'close', dispose);
        listen($('debugMap'), 'change', () => { level = $('debugMap').value === 'current' ? structuredClone(currentLevel) : showcaseLevel(); build(); });
        listen($('debugReset'), 'click', () => { yaw = 0; pitch = 0.91; zoom = 1; panX = 0; panZ = 0; });
        const canvas = renderer.domElement;
        listen(canvas, 'contextmenu', event => event.preventDefault());
        listen(canvas, 'pointerdown', event => { canvas.setPointerCapture(event.pointerId); pointerPositions.set(event.pointerId, { x: event.clientX, y: event.clientY }); });
        listen(canvas, 'pointermove', event => {
            const before = pointerPositions.get(event.pointerId);
            if (!before) return;
            const after = { x: event.clientX, y: event.clientY };
            if (pointerPositions.size === 2) {
                const other = [...pointerPositions.entries()].find(([id]) => id !== event.pointerId)[1];
                const d0 = Math.hypot(before.x - other.x, before.y - other.y), d1 = Math.hypot(after.x - other.x, after.y - other.y);
                if (d0 > 1 && d1 > 1) zoom = THREE.MathUtils.clamp(zoom * d0 / d1, 0.55, 2);
            } else if (event.buttons === 2) {
                panX = THREE.MathUtils.clamp(panX - (after.x - before.x) * 0.03, -25, 25);
                panZ = THREE.MathUtils.clamp(panZ - (after.y - before.y) * 0.03, -25, 25);
            } else {
                yaw -= (after.x - before.x) * 0.008;
                pitch = THREE.MathUtils.clamp(pitch + (after.y - before.y) * 0.004, 0.35, 1.35);
            }
            pointerPositions.set(event.pointerId, after);
        });
        for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(canvas, name, event => pointerPositions.delete(event.pointerId));
        listen(canvas, 'wheel', event => { event.preventDefault(); zoom = THREE.MathUtils.clamp(zoom + event.deltaY * 0.001, 0.55, 2); }, { passive: false });
        observer = new ResizeObserver(resize); observer.observe(host);
        build(); resize(); applyPreset();
        function frame(now) {
            if (disposed) return;
            frameId = requestAnimationFrame(frame);
            const dt = Math.min(0.05, (now - previousTime) / 1000); previousTime = now;
            if (document.hidden) return;
            elapsed += dt;
            const halfW = Math.floor(width / 2), halfH = Math.floor(height / 2);
            camera.aspect = halfW / halfH;
            const distance = Math.max(level.rows * 1.65, level.columns / camera.aspect * 1.65, 14) * zoom;
            target.set(panX, 0, panZ);
            camera.position.set(panX + Math.sin(yaw) * Math.cos(pitch) * distance, Math.sin(pitch) * distance, panZ + Math.cos(yaw) * Math.cos(pitch) * distance);
            camera.lookAt(target); camera.updateProjectionMatrix();
            renderer.setScissorTest(true);
            for (let i = 0; i < cells.length; i++) {
                const cell = cells[i], preset = cell.environment.update(dt, elapsed), light = cell.environment.getLightState(), horizon = cell.environment.getHorizonColor();
                cell.scenery.applyPreset(preset, 1, horizon, light); cell.scenery.update(dt, elapsed, preset.wind);
                cell.grass.update(dt, elapsed, null, cell.positions, preset, cell.environment.getShadowData(), horizon, light);
                cell.models.setLightState(light);
                const state = { exitCount: 0, remainingScissors: level.pigs.filter(p => p.kind === 'scissors').length };
                for (const { actor, pig } of cell.actors) cell.models.updateActorAccessory(actor, pig, state, elapsed);
                cell.particles.update(dt, elapsed, preset, halfH);
                const x = (i % 2) * halfW, y = i < 2 ? height - halfH : 0;
                renderer.setViewport(x, y, halfW, halfH); renderer.setScissor(x, y, halfW, halfH);
                renderer.render(cell.scene, camera);
            }
            window.__pigDebug.ready = true;
        }
        window.__pigDebug = { dialog, ready: false, getState: () => ({ season, weather, times: cells.map(c => c.time), phases: cells.map(c => c.environment.getDayPhase()), actorCounts: cells.map(c => c.actors.length), ducks: level.ducks?.length || 0, cages: level.cages?.length || 0, camera: { yaw, pitch, zoom, panX, panZ }, source: $('debugMap').value, contexts: 1 }) };
        frameId = requestAnimationFrame(frame);
        return { dispose };
    } catch (error) { dispose(); throw error; }
}
