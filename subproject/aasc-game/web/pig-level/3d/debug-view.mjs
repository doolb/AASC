// 四格使用一个 WebGL 上下文和相同相机；各场景只固定不同时段，避免四份独立游戏的时间与输入漂移。
import { createReferenceSample, syncReferenceSample } from '../ui-components.mjs?v=20261126i';
import { acquireUiTheme, paintLocalTheme } from '../ui-theme.mjs?v=20261127c';
import * as THREE from '../vendor/three.module.min.js';
import { SEASONS, WEATHERS } from './presets.mjs?v=20261126c';
import { createTextureLibrary } from './textures.mjs?v=20261126c';
import { createModelFactory, entityCells, gridToWorldCenter } from './models.mjs?v=20261126c';
import { createEnvironment } from './environment.mjs?v=20261126c';
import { createScenery } from './scenery.mjs?v=20261126c';
import { createGrass } from './grass.mjs?v=20261126c';
import { createParticles } from './particles.mjs?v=20261126c';
import { isSoftwareWebGL } from './post.mjs?v=20261126c';
import { showcaseLevel } from '../level-data.mjs?v=20261126c';

const TIMES = ['morning', 'noon', 'evening', 'night'];
const TIME_NAMES = ['早 · 日出', '中 · 正午', '晚 · 夕阳', '夜 · 月光'];

export function openEnvironmentDebug({ currentLevel, surface, onClose }) {
    const dialog = document.createElement('section');
    dialog.className = 'workshop-layer debug-layer'; dialog.id = 'environmentDebug';
    dialog.innerHTML = `<div class="workshop-dialog floating-panel debug-panel"><header><div><small>同一地图 · 同一相机</small><h2>四格环境对照</h2></div><button id="debugClose" aria-label="关闭环境调试">✕</button></header>
    <div class="debug-toolbar"><div id="debugSeasons" role="group" aria-label="季节"></div><div id="debugWeathers" role="group" aria-label="天气"></div><label>地图 <select id="debugMap"><option value="showcase">全部动物与道具</option><option value="current">当前关卡</option></select></label><button id="debugReset">复位相机</button><button id="debugUiToggle" aria-pressed="true" aria-controls="debugUiSamples">隐藏 UI 样板</button></div>
    <p class="workshop-message">拖动旋转，右键平移，滚轮或双指缩放；四格同步。</p></div><div id="debugViewport" class="debug-viewport"><div class="debug-labels"></div></div>`;
    document.body.append(dialog);
    const $ = id => dialog.querySelector(`#${id}`);
    const renderer = surface.renderer;
    let textures = null, cells = [], frameId = 0, disposed = false;
    let season = 'spring', weather = 'sunny', level = showcaseLevel();
    const theme = acquireUiTheme({ season, weather, timeSlot: 'noon' });
    let yaw = 0, pitch = 0.91, zoom = 1, panX = 0, panZ = 0;
    let elapsed = 0, previousTime = performance.now();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.4, 240);
    const target = new THREE.Vector3();
    const pointerPositions = new Map();
    let width = 1, height = 1;
    const host = $('debugViewport');
    const labels = dialog.querySelector('.debug-labels');
    TIME_NAMES.forEach(text => { const label = document.createElement('span'), badge = document.createElement('b'); badge.textContent = text; label.append(badge); labels.append(label); });
    const samples = document.createElement('div');
    samples.id = 'debugUiSamples'; samples.className = 'debug-ui-samples';
    const fragment = document.createDocumentFragment();
    for (const [index, time] of TIMES.entries()) {
        const cell = document.createElement('section'), card = createReferenceSample(TIME_NAMES[index]);
        cell.className = 'debug-sample-cell'; card.classList.add('debug-ui-sample'); card.dataset.time = time;
        card.setAttribute('aria-label', TIME_NAMES[index] + ' UI 样板');
        cell.append(card); fragment.append(cell);
    }
    samples.append(fragment); host.append(samples);
    const listeners = [];
    function listen(element, type, fn, options) { element.addEventListener(type, fn, options); listeners.push(() => element.removeEventListener(type, fn, options)); }
    function disposeCells() {
        for (const cell of cells) for (const resource of [cell.particles, cell.grass, cell.scenery, cell.models, cell.environment]) resource?.dispose();
        cells = [];
    }
    function dispose() {
        if (disposed) return;
        disposed = true; cancelAnimationFrame(frameId);
        listeners.forEach(remove => remove()); observer?.disconnect(); uiObserver?.disconnect(); modeObserver?.disconnect();
        disposeCells(); textures?.dispose();
        if (window.__pigDebug?.dialog === dialog) delete window.__pigDebug;
        theme.release(); dialog.remove();
    }
    let observer = null, uiObserver = null, modeObserver = null;
    try {
        const software = isSoftwareWebGL(renderer);
        const tier = software ? 'low' : 'medium';
        renderer.setPixelRatio(software ? 0.6 : Math.min(devicePixelRatio || 1, 1.5));
        renderer.shadowMap.enabled = !software; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.domElement.style.touchAction = 'none';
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
            width = Math.max(2, Math.floor(surface.host.clientWidth)); height = Math.max(2, Math.floor(surface.host.clientHeight));
            renderer.setSize(width, height, false);
        }
        function applyPreset() {
            theme.update({ season, weather, timeSlot: 'noon' });
            labels.querySelectorAll('b').forEach((badge, i) => paintLocalTheme(badge, { season, weather, timeSlot: TIMES[i] }));
            samples.querySelectorAll('.debug-ui-sample').forEach(card => {
                const env = { season, weather, timeSlot: card.dataset.time };
                paintLocalTheme(card, env); syncReferenceSample(card, env);
            });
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
        // 样板拥有独立的原生交互状态；不读取文件内容、不上传，也不触发游戏或相机动作。
        for (const event of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'dblclick']) listen(samples, event, e => e.stopPropagation());
        listen(samples, 'click', event => {
            event.stopPropagation();
            const card = event.target.closest('.debug-ui-sample'); if (!card) return;
            const button = event.target.closest('[data-sample-button]');
            if (button) {
                const pressed = button.getAttribute('aria-pressed') !== 'true'; button.setAttribute('aria-pressed', String(pressed));
                card.querySelector('.sample-status').textContent = pressed ? '按钮已选中' : '按钮已复位';
            }
            if (event.target.closest('[data-sample-pause]')) {
                const paused = card.dataset.samplePaused !== 'true'; card.dataset.samplePaused = String(paused);
                event.target.textContent = paused ? '继续' : '暂停'; card.querySelector('.sample-status').textContent = paused ? '样板已暂停' : '样板继续';
            }
            if (event.target.closest('[data-sample-back]')) card.querySelector('.sample-status').textContent = '返回操作示例';
            const sector = event.target.closest('[data-sample-dial]');
            if (sector) card.querySelector('.sample-status').textContent = sector.getAttribute('aria-label') + ' · 跟随上方环境设置';
            if (event.target.closest('[data-sample-file-button]')) card.querySelector('[type="file"]').click();
        });
        listen(samples, 'change', event => {
            const card = event.target.closest('.debug-ui-sample'); if (!card) return;
            if (event.target.type === 'file') card.querySelector('[data-sample-filename]').textContent = event.target.files[0]?.name || '未选择文件';
            if (event.target.type === 'checkbox') card.querySelector('.sample-status').textContent = event.target.checked ? '开关已开启' : '开关已关闭';
        });
        listen($('debugUiToggle'), 'click', () => {
            samples.hidden = !samples.hidden; $('debugUiToggle').setAttribute('aria-pressed', String(!samples.hidden));
            $('debugUiToggle').textContent = samples.hidden ? '显示 UI 样板' : '隐藏 UI 样板'; fitSamples();
        });
        function fitSamples() {
            if (disposed || samples.hidden) return;
            const panel = dialog.querySelector('.debug-panel'), bar = document.querySelector('#workshopModeBar');
            const blocked = [panel, bar].filter(el => el && el.getClientRects().length).map(el => el.getBoundingClientRect());
            for (const cell of samples.children) {
                const area = cell.getBoundingClientRect(), card = cell.firstElementChild;
                const width = Math.min(320, area.width - 20), left = area.right - width - 10;
                let top = area.top + 10, bottom = area.bottom - 10;
                for (const rect of blocked) {
                    if (rect.right <= left || rect.left >= area.right - 10) continue;
                    if (rect.top <= area.top + 20 && rect.bottom > top) top = Math.min(bottom - 48, rect.bottom + 8);
                    if (rect.top > area.top + 20 && rect.top < bottom) bottom = Math.max(top + 48, rect.top - 8);
                }
                card.style.setProperty('--sample-top', Math.max(10, top - area.top) + 'px');
                card.style.setProperty('--sample-max-height', Math.max(48, bottom - top) + 'px');
            }
        }
        uiObserver = new ResizeObserver(fitSamples); uiObserver.observe(host); uiObserver.observe(dialog.querySelector('.debug-panel'));
        listen(window, 'resize', fitSamples);
        const modeBar = document.querySelector('#workshopModeBar'); if (modeBar) uiObserver.observe(modeBar);
        modeObserver = new MutationObserver(fitSamples); modeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        listen($('debugClose'), 'click', onClose);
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
        observer = new ResizeObserver(resize); observer.observe(surface.host);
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
                const x = (i % 2) * halfW, y = i < 2 ? halfH : 0;
                const w = i % 2 ? width - halfW : halfW, h = i < 2 ? height - halfH : halfH;
                renderer.setViewport(x, y, w, h); renderer.setScissor(x, y, w, h);
                renderer.render(cell.scene, camera);
            }
            window.__pigDebug.ready = true;
        }
        window.__pigDebug = { dialog, ready: false, getState: () => ({ season, weather, times: cells.map(c => c.time), phases: cells.map(c => c.environment.getDayPhase()), actorCounts: cells.map(c => c.actors.length), ducks: level.ducks?.length || 0, cages: level.cages?.length || 0, camera: { yaw, pitch, zoom, panX, panZ }, source: $('debugMap').value, contexts: 1 }) };
        frameId = requestAnimationFrame(frame);
        return { dispose };
    } catch (error) { dispose(); throw error; }
}
