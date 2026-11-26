import { acquireUiTheme } from './ui-theme.mjs?v=20261126f';
import { KINDS, DIRECTIONS, SUBJECTS, entityCells, normalizeLevel } from './level-data.mjs?v=20261126c';
import { mapUrl } from './share-codec.mjs?v=20261126c';

import { planEditorAction, selectionCells, cellBounds } from './editor-actions.mjs?v=20261126c';
import { createEditorHud } from './editor-hud.mjs?v=20261126c';

const DRAFT_KEY = 'pig3d.mapDraft.v1';
const ARROWS = { north: '↑', east: '→', south: '↓', west: '←' };

export function createWorkshop({ getLevel, getCampaign, onCampaign, onPlay, onBusy, sceneHost, getGameSurface, onExit, getReturnLabel = () => '返回游戏' }) {
    // 场景仍在主 canvas，section 仅承载可折叠的浮动工具，不进入浏览器模态顶层。
    const dialog = document.createElement('section');
    dialog.id = 'mapEditor'; dialog.className = 'workshop-layer editor-layer'; dialog.hidden = true;
    dialog.innerHTML = `<div class="workshop-dialog floating-panel editor-panel"><header><div><small>牧场创作工坊</small><h2>编辑自己的关卡</h2></div><button data-action="close" aria-label="返回游戏">✕</button></header>
    <div class="editor-toolbar"><label>名称 <input id="mapTitle" maxlength="60"></label><label>列 <input id="mapColumns" type="number" min="2" max="32"></label><label>行 <input id="mapRows" type="number" min="2" max="32"></label><button data-action="resize">调整尺寸</button></div>
    <div class="editor-view-toolbar"><label>工具 <select id="mapTool"><option value="select">选择 / 移动</option><option value="select-cage">选择 / 移动铁笼</option><option value="erase">橡皮擦</option></select></label><button data-action="view">网格视图</button><button data-action="camera" aria-pressed="false">转动视角</button><button data-action="camera-reset">复位视角</button></div>
    <div class="editor-properties"><label>朝向 <select id="mapDirection"></select></label><label>长度 <input id="mapLength" type="number" min="1" max="32" value="2"></label><label>宽度 <input id="mapWidth" type="number" min="1" max="32" value="1"></label><label>解锁数 / 碰撞数 / 秒数 <input id="mapCount" type="number" min="1" max="3600" value="3"></label></div>
    <div class="editor-selection-actions"><button data-action="update">更新选中物件</button><button data-action="remove">删除选中物件</button></div>
    <p id="editorGesture" class="workshop-message">点模型选中，再点空格移动。拖动平移，右键旋转，滚轮或双指缩放。</p>
    <p id="editorMessage" class="workshop-message" role="status"></p><footer><button data-action="undo">撤销</button><button data-action="clear">新建空地图</button><button data-action="current">载入当前关卡</button><button data-action="save">保存草稿</button><button data-action="restore">恢复草稿</button><button data-action="play" class="accent">试玩</button><button data-action="share" class="accent">压缩链接分享</button></footer>
    <div id="sharePanel" hidden><label>分享链接 <textarea id="shareUrl" readonly rows="3"></textarea></label><p id="shareInfo"></p><button data-action="copy">复制链接</button></div></div>
    <div id="editorScene" class="editor-scene"><p data-scene-status role="status">正在载入 3D 场景…</p></div>
    <div id="editorGridScroll" class="workshop-dialog editor-grid-scroll" hidden><div id="editorGrid" class="editor-grid" role="group" aria-label="地图编辑格子"></div></div>`;
    const modeBar = document.createElement('nav');
    modeBar.id = 'workshopModeBar'; modeBar.className = 'workshop-dialog workshop-modebar'; modeBar.hidden = true;
    modeBar.setAttribute('aria-label', '创作模式');
    modeBar.innerHTML = `<strong id="workshopModeName">地图编辑</strong><button data-mode="tools" aria-expanded="true">收起工具</button><button data-mode="editor">编辑地图</button><button data-mode="debug">四格环境</button><button data-mode="exit">返回游戏</button><span id="workshopModeStatus" role="status"></span>`;
    document.body.append(dialog, modeBar);
    const $ = id => dialog.querySelector(`#${id}`);
    for (const [kind, values] of Object.entries(SUBJECTS)) $('mapTool').add(new Option(`${values[0]} ${values[1]}`, kind));
    DIRECTIONS.forEach(dir => $('mapDirection').add(new Option(ARROWS[dir], dir)));
    let draft = null, selected = null;
    const history = [];
    let editorView = null, viewMode = '3d', cameraMode = false, loadGeneration = 0, disposed = false;
    let editorTheme = null;
    let activeMode = null, modeGeneration = 0, canvasSession = null, surface = null, debugWindow = null;
    const objectHud = createEditorHud({ parent: dialog, onAction: applyQuickAction, onDeselect: () => { selected = null; render(); } });
    function syncHud() {
        objectHud.sync(draft, selected, activeMode === 'editor');
        if (!selected) return;
        if (viewMode === '3d') { objectHud.position(editorView?.getSelectionScreen()); return; }
        const cells = selectionCells(draft, selected);
        if (!cells.length) return;
        const b = cellBounds(cells), cell = $('editorGrid').querySelector(`[data-x="${b.x}"][data-y="${b.y}"]`);
        if (cell) { const r = cell.getBoundingClientRect(); objectHud.position({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); }
    }
    function applyQuickAction(action) {
        const plan = planEditorAction(draft, selected, action);
        if (plan.changed) { commit(plan.candidate, plan.nextSelection); syncSelectionFields(); }
    }
    $('editorGridScroll').addEventListener('scroll', syncHud, { passive: true });
    window.addEventListener('resize', syncHud);
    function releaseView() { objectHud.hide(); loadGeneration++; editorView?.dispose(); editorView = null; }
    async function setView(mode) {
        releaseView(); viewMode = mode;
        $('editorScene').hidden = mode !== '3d'; $('editorGridScroll').hidden = mode !== 'grid';
        dialog.querySelector('[data-action="view"]').textContent = mode === '3d' ? '网格视图' : '3D 场景';
        for (const name of ['camera', 'camera-reset']) dialog.querySelector(`[data-action="${name}"]`).hidden = mode !== '3d';
        $('editorGesture').hidden = mode !== '3d';
        syncHud();
        if (mode !== '3d' || activeMode !== 'editor' || disposed) return;
        const generation = loadGeneration;
        $('editorScene').querySelector('[data-scene-status]').textContent = '正在载入 3D 场景…';
        try {
            const currentSurface = await ensureSurface(modeGeneration);
            if (!currentSurface) return;
            const { createEditorView } = await import('./3d/editor-view.mjs?v=20261126c');
            if (disposed || generation !== loadGeneration || activeMode !== 'editor' || viewMode !== '3d') return;
            const instance = createEditorView({ host: $('editorScene'), surface: currentSurface, level: draft, onActivate: editCell, getPreview: previewCell,
                getTool: () => $('mapTool').value, getCameraMode: () => cameraMode, onSelectionAnchor: anchor => objectHud.position(anchor) });
            if (disposed || generation !== loadGeneration || activeMode !== 'editor' || viewMode !== '3d') { instance.dispose(); return; }
            editorView = instance; editorView.setMap(draft, selected);
        } catch (error) {
            if (generation !== loadGeneration || activeMode !== 'editor' || disposed) return;
            await setView('grid'); message(`3D 场景暂不可用，已切换网格编辑：${error.message}`, true);
        }
    }
    const message = (text, error = false) => { $('editorMessage').textContent = text; $('editorMessage').classList.toggle('error', error); };
    const getSelected = () => selected ? ({ pig: draft.pigs, duck: draft.ducks, cage: draft.cages }[selected.type]?.[selected.index]) : null;

    function render() {
        $('mapTitle').value = draft.title;
        $('mapColumns').value = draft.columns;
        $('mapRows').value = draft.rows;
        const grid = $('editorGrid');
        grid.style.setProperty('--map-cols', draft.columns);
        const fragment = document.createDocumentFragment();
        const animals = new Map();
        draft.pigs.forEach((pig, index) => entityCells(pig).forEach(cell => animals.set(cell.join(','), { type: 'pig', index, pig })));
        draft.ducks.forEach((cell, index) => animals.set(cell.join(','), { type: 'duck', index }));
        const cages = new Map();
        draft.cages.forEach((cage, index) => cage.cells.forEach(cell => cages.set(cell.join(','), index)));
        for (let y = 0; y < draft.rows; y++) for (let x = 0; x < draft.columns; x++) {
            const button = document.createElement('button');
            const key = `${x},${y}`, entity = animals.get(key), cageIndex = cages.get(key);
            button.type = 'button'; button.dataset.x = x; button.dataset.y = y;
            button.setAttribute('aria-label', `${x + 1}列 ${y + 1}行${entity ? ` ${entity.type === 'duck' ? '小鸭' : SUBJECTS[entity.pig.kind][1]}` : ''}`);
            button.className = 'map-cell';
            if (entity) button.textContent = entity.type === 'duck' ? '🐥' : `${SUBJECTS[entity.pig.kind][0]}${ARROWS[entity.pig.direction]}`;
            if (cageIndex !== undefined) { button.classList.add('caged'); if (!entity) button.textContent = '🔐'; }
            if (selected && ((entity?.type === selected.type && entity.index === selected.index) || (selected.type === 'cage' && cageIndex === selected.index))) button.classList.add('selected');
            button.addEventListener('click', () => editCell(x, y));
            fragment.append(button);
        }
        grid.replaceChildren(fragment);
        editorView?.setMap(draft, selected);
        syncHud();
        dialog.querySelector('[data-action="undo"]').disabled = !history.length;
    }

    function commit(candidate, nextSelection = null) {
        const normalized = normalizeLevel(candidate, { allowEmpty: true });
        history.push(structuredClone(draft));
        if (history.length > 80) history.shift();
        draft = normalized; selected = nextSelection;
        $('sharePanel').hidden = true;
        render();
        message('地图已更新。分享前请先试玩，确认关卡能通关。');
    }

    function values() {
        return { direction: $('mapDirection').value, length: Number($('mapLength').value), width: Number($('mapWidth').value), count: Number($('mapCount').value) };
    }

    function select(entity) {
        selected = { type: entity.type, index: entity.index };
        syncSelectionFields();
        render(); message('已选中。使用物件旁的快捷工具，或点空格移动。');
    }
    function syncSelectionFields() {
        const item = getSelected();
        if (!item) return;
        if (selected.type === 'pig') {
            $('mapDirection').value = item.direction;
            $('mapLength').value = item.length;
            $('mapWidth').value = item.width || 1;
            $('mapCount').value = item.unlockAfter || item.bombCount || item.timerSeconds || 3;
        }
        if (selected.type === 'cage') {
            $('mapCount').value = item.unlockAfter;
            $('mapLength').value = Math.max(...item.cells.map(c => c[0])) - Math.min(...item.cells.map(c => c[0])) + 1;
            $('mapWidth').value = Math.max(...item.cells.map(c => c[1])) - Math.min(...item.cells.map(c => c[1])) + 1;
        }
    }

    function cageAt(x, y, props) {
        if (!Number.isInteger(props.length) || !Number.isInteger(props.width) || props.length < 1 || props.width < 1 || props.length > 32 || props.width > 32) throw new Error('铁笼长宽须为 1～32 的整数');
        return { unlockAfter: props.count, cells: Array.from({ length: props.length }, (_, a) => Array.from({ length: props.width }, (_, b) => [x + a, y + b])).flat() };
    }

    function pigProps(pig, props) {
        const parameters = { lock: { unlockAfter: props.count }, bomb: { bombCount: props.count }, timer_bomb: { timerSeconds: props.count } };
        // 不规则小象保留原有占格；新放小象使用长方形占格，避免修改方向时丢失原始形状。
        return { ...pig, direction: props.direction, length: props.length, width: props.width, ...parameters[pig.kind] };
    }

    // 预览和提交共用编辑计划，避免绿色落点提示与实际地图校验不一致。
    function planEdit(x, y, modelHit = null) {
        const tool = $('mapTool').value, props = values();
        if (['select', 'select-cage'].includes(tool) && modelHit) return { selection: { type: modelHit.type, index: modelHit.index }, cells: modelHit.cells, message: '点击选中物件' };
        if (['select', 'select-cage', 'erase'].includes(tool) && modelHit) [x, y] = modelHit.cells[0];
        const pigIndex = draft.pigs.findIndex(pig => entityCells(pig).some(cell => cell[0] === x && cell[1] === y));
        const duckIndex = draft.ducks.findIndex(cell => cell[0] === x && cell[1] === y);
        const cageIndex = draft.cages.findIndex(cage => cage.cells.some(cell => cell[0] === x && cell[1] === y));
        const animal = pigIndex >= 0 ? { type: 'pig', index: pigIndex } : duckIndex >= 0 ? { type: 'duck', index: duckIndex } : null;
        const cage = cageIndex >= 0 ? { type: 'cage', index: cageIndex } : null;
        const hit = tool === 'select-cage' ? cage : animal || cage;
        const cellsOf = item => ({ pig: () => entityCells(draft.pigs[item.index]), duck: () => [draft.ducks[item.index]], cage: () => draft.cages[item.index].cells }[item.type])();
        if (['select', 'select-cage'].includes(tool) && hit) return { selection: hit, cells: cellsOf(hit), message: '点击选中物件' };
        const candidate = structuredClone(draft);
        if (['select', 'select-cage'].includes(tool)) {
            if (!selected) return { cells: [[x, y]], error: '先选择物件，再点空格移动。' };
            const item = getSelected(), target = { pig: candidate.pigs, duck: candidate.ducks, cage: candidate.cages }[selected.type];
            const movers = {
                pig: () => ({ ...item, x, y }), duck: () => [x, y],
                cage: () => { const minX = Math.min(...item.cells.map(c => c[0])), minY = Math.min(...item.cells.map(c => c[1])); return { ...item, cells: item.cells.map(([a, b]) => [a + x - minX, b + y - minY]) }; }
            };
            const moved = movers[selected.type](); target[selected.index] = moved;
            const cells = { pig: () => entityCells(moved), duck: () => [moved], cage: () => moved.cells }[selected.type]();
            return { candidate, nextSelection: selected, cells };
        }
        if (tool === 'erase') {
            if (!hit) return { cells: [[x, y]], error: '这里没有可以删除的物件' };
            ({ pig: candidate.pigs, duck: candidate.ducks, cage: candidate.cages }[hit.type]).splice(hit.index, 1);
            return { candidate, cells: cellsOf(hit), message: '点击删除物件' };
        }
        if (tool === 'cage') { const item = cageAt(x, y, props); candidate.cages.push(item); return { candidate, cells: item.cells }; }
        if (tool === 'duck') { candidate.ducks.push([x, y]); return { candidate, cells: [[x, y]] }; }
        if (![props.length, props.width].every(value => Number.isInteger(value) && value >= 1 && value <= 32)) throw new Error('动物长宽须为 1～32 的整数');
        const id = Math.max(0, ...draft.pigs.map(p => p.id)) + 1;
        const pig = pigProps({ id, kind: tool, x, y }, props);
        candidate.pigs.push(pig); return { candidate, cells: entityCells(pig) };
    }
    function previewCell(x, y, hit) {
        let plan;
        try {
            plan = planEdit(x, y, hit);
            if (plan.error) return { cells: plan.cells, valid: false, message: plan.error };
            if (plan.candidate) normalizeLevel(plan.candidate, { allowEmpty: true });
            return { cells: plan.cells, valid: true, message: plan.message || '点击确认落点' };
        } catch (error) { return { cells: plan?.cells || [[x, y]], valid: false, message: error.message }; }
    }
    function editCell(x, y, hit = null) {
        try {
            const plan = planEdit(x, y, hit);
            if (plan.error) { message(plan.error, true); return; }
            if (plan.selection) { select(plan.selection); return; }
            commit(plan.candidate, plan.nextSelection);
        } catch (error) { message(error.message, true); }
    }

    const actions = {
        close: closeMode,
        view: () => setView(viewMode === '3d' ? 'grid' : '3d'),
        camera: () => { cameraMode = !cameraMode; dialog.querySelector('[data-action="camera"]').setAttribute('aria-pressed', String(cameraMode)); },
        'camera-reset': () => editorView?.resetCamera(),
        resize: () => commit({ ...draft, columns: Number($('mapColumns').value), rows: Number($('mapRows').value), title: $('mapTitle').value }),
        update: () => {
            if (!selected) throw new Error('请先选择一个物件');
            const candidate = structuredClone(draft), props = values(), item = getSelected();
            if (selected.type === 'pig') candidate.pigs[selected.index] = pigProps(item, props);
            if (selected.type === 'cage') candidate.cages[selected.index] = cageAt(Math.min(...item.cells.map(c => c[0])), Math.min(...item.cells.map(c => c[1])), props);
            commit(candidate, selected);
        },
        remove: () => {
            if (!selected) throw new Error('请先选择一个物件');
            const candidate = structuredClone(draft);
            ({ pig: candidate.pigs, duck: candidate.ducks, cage: candidate.cages }[selected.type]).splice(selected.index, 1);
            commit(candidate);
        },
        undo: () => { if (history.length) { draft = history.pop(); selected = null; $('sharePanel').hidden = true; render(); message('已撤销'); } },
        clear: () => commit({ ...draft, title: '我的牧场', pigs: [], ducks: [], cages: [] }),
        current: () => commit({ ...getLevel(), title: getLevel().title || `第 ${getLevel().id} 关改编` }),
        save: () => { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, title: $('mapTitle').value })); message('草稿已保存在当前浏览器'); },
        restore: () => { const stored = localStorage.getItem(DRAFT_KEY); if (!stored) throw new Error('当前浏览器还没有草稿'); commit(JSON.parse(stored)); },
        play: () => { const url = mapUrl({ ...draft, title: $('mapTitle').value }); onPlay(url); },
        share: () => {
            const url = mapUrl({ ...draft, title: $('mapTitle').value });
            $('shareUrl').value = url; $('sharePanel').hidden = false;
            const originalBytes = new TextEncoder().encode(JSON.stringify(draft)).length;
            $('shareInfo').textContent = `已压缩 · 链接 ${url.length} 字符，原地图 ${originalBytes} 字节。打开即可玩；请先试玩确认有解。`;
            message('分享链接已生成，点击复制或长按下方链接复制。');
        },
        copy: async () => {
            try { await navigator.clipboard.writeText($('shareUrl').value); message('分享链接已复制'); }
            catch (_) { $('shareUrl').focus(); $('shareUrl').select(); message('请复制已选中的链接（Ctrl+C 或长按复制）'); }
        }
    };
    dialog.addEventListener('click', async event => {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (!action) return;
        try { await actions[action](); } catch (error) { message(error.message, true); }
    });
    $('mapTool').addEventListener('change', () => {
        selected = null;
        if ($('mapTool').value === 'elephant') $('mapWidth').value = 2;
        else $('mapWidth').value = 1;
        $('mapCount').value = $('mapTool').value === 'timer_bomb' ? 120 : 3;
        render();
    });
    $('mapTitle').addEventListener('input', () => { if (draft) draft.title = $('mapTitle').value; $('sharePanel').hidden = true; });
    for (const input of dialog.querySelectorAll('.editor-properties input, .editor-properties select')) input.addEventListener('input', () => editorView?.refreshPreview());

    const menu = document.createElement('dialog');
    menu.id = 'workshopMenu'; menu.className = 'workshop-dialog menu-dialog';
    menu.innerHTML = `<header><h2>关卡与创作</h2><button data-menu="close" aria-label="关闭设置">✕</button></header><p id="campaignLabel"></p><button id="campaignToggle" data-menu="campaign">切换关卡版本</button><button data-menu="editor">地图编辑器</button><button data-menu="debug">四格环境调试</button><p class="workshop-message" id="menuMessage"></p>`;
    document.body.append(menu);
    menu.addEventListener('close', () => onBusy('menu', false));
    // 模式切换先作废迟到加载与旧场景，再归还画布；不允许两个场景同时持有渲染器。
    function clearMode() {
        modeGeneration++; releaseView(); selected = null; debugWindow?.dispose(); debugWindow = null;
        dialog.hidden = true; surface?.release(); surface = null;
        editorTheme?.release(); editorTheme = null;
    }
    function closeMode({ silent = false } = {}) {
        const hadMode = Boolean(activeMode);
        clearMode(); activeMode = null; modeBar.hidden = true;
        document.body.classList.remove('workshop-active', 'workshop-tools-collapsed');
        const tools = modeBar.querySelector('[data-mode="tools"]');
        tools.textContent = '收起工具'; tools.setAttribute('aria-expanded', 'true');
        delete document.body.dataset.workshopMode; onBusy('workshop', false);
        if (hadMode && !silent) onExit?.();
    }
    function beginMode(next) {
        clearMode(); activeMode = next;
        if (next === 'editor') editorTheme = acquireUiTheme({ season: 'spring', weather: 'sunny', timeSlot: 'noon' });
        document.body.classList.add('workshop-active'); document.body.dataset.workshopMode = next;
        modeBar.hidden = false; onBusy('workshop', true);
        modeBar.querySelector('[data-mode="exit"]').textContent = getReturnLabel();
        dialog.querySelector('[data-action="close"]').setAttribute('aria-label', getReturnLabel());
        modeBar.querySelector('#workshopModeName').textContent = next === 'editor' ? '地图编辑' : '四格环境';
        modeBar.querySelector('#workshopModeStatus').textContent = '正在载入…';
        for (const button of modeBar.querySelectorAll('[data-mode="editor"],[data-mode="debug"]')) button.setAttribute('aria-pressed', String(button.dataset.mode === next));
        return modeGeneration;
    }
    async function ensureSurface(generation) {
        const { createCanvasSession } = await import('./3d/canvas-session.mjs?v=20261126c');
        if (disposed || generation !== modeGeneration || !activeMode) return null;
        canvasSession ??= createCanvasSession({ host: sceneHost, getGameSurface });
        surface ??= canvasSession.acquire(activeMode);
        return surface;
    }
    async function debug() {
        if (disposed || activeMode === 'debug') return;
        const generation = beginMode('debug');
        try {
            const currentSurface = await ensureSurface(generation);
            if (!currentSurface) return;
            const { openEnvironmentDebug } = await import('./3d/debug-view.mjs?v=20261126f');
            if (disposed || generation !== modeGeneration || activeMode !== 'debug') return;
            debugWindow = openEnvironmentDebug({ currentLevel: getLevel(), surface: currentSurface, onClose: closeMode });
            modeBar.querySelector('#workshopModeStatus').textContent = '';
        } catch (error) {
            if (generation !== modeGeneration || disposed) return;
            surface?.release(); surface = null;
            modeBar.querySelector('#workshopModeStatus').textContent = `四格环境暂不可用：${error.message}`;
        }
    }
    async function openEditor({ preferDraft = false, emptyIfMissing = false } = {}) {
        if (disposed || activeMode === 'editor') return;
        try {
            let draftProblem = '';
            if (!draft && preferDraft) {
                try { const saved = localStorage.getItem(DRAFT_KEY); if (saved) draft = normalizeLevel(JSON.parse(saved), { allowEmpty: true }); }
                catch (_) { draftProblem = '草稿暂时无法恢复，已打开空地图。'; }
            }
            if (!draft && emptyIfMissing) draft = normalizeLevel({ columns: 8, rows: 8, title: '我的迷途地图', pigs: [], ducks: [], cages: [] }, { allowEmpty: true });
            draft ??= normalizeLevel({ ...getLevel(), title: getLevel().title || `第 ${getLevel().id} 关改编` }, { allowEmpty: true });
            beginMode('editor'); dialog.hidden = false; render();
            message(draftProblem || '选择工具后点击场景开始创作。可收起工具查看完整地图。');
            await setView(viewMode);
            if (activeMode === 'editor') modeBar.querySelector('#workshopModeStatus').textContent = '';
        } catch (error) { closeMode(); openMenu(); menu.querySelector('#menuMessage').textContent = error.message; }
    }
    modeBar.addEventListener('click', event => {
        const action = event.target.closest('[data-mode]')?.dataset.mode;
        const handlers = { editor: openEditor, debug, exit: closeMode, tools() {
            const collapsed = document.body.classList.toggle('workshop-tools-collapsed');
            const button = modeBar.querySelector('[data-mode="tools"]');
            button.textContent = collapsed ? '展开工具' : '收起工具'; button.setAttribute('aria-expanded', String(!collapsed));
        } };
        handlers[action]?.();
    });
    const onEscape = event => {
        if (event.key !== 'Escape' || !activeMode || menu.open) return;
        event.preventDefault(); closeMode();
    };
    document.addEventListener('keydown', onEscape);
    window.__pigWorkshop = { getState: () => ({ level: draft && structuredClone(draft), selection: selected && { ...selected }, historyLength: history.length, mode: activeMode, canvas: canvasSession?.getState().canvas, owner: canvasSession?.getState().owner, ready: Boolean(editorView || debugWindow) }) };
    function openMenu() {
        menu.querySelector('#campaignLabel').textContent = `当前关卡版本：${getCampaign() === 'original' ? '原版' : '新版'}`;
        menu.querySelector('#campaignToggle').textContent = `切换到${getCampaign() === 'original' ? '新版' : '原版'}关卡`;
        menu.querySelector('#menuMessage').textContent = '';
        if (!menu.open) { menu.showModal(); onBusy('menu', true); }
    }
    menu.addEventListener('click', event => {
        const action = event.target.closest('[data-menu]')?.dataset.menu;
        if (!action) return;
        menu.close();
        const handlers = { campaign: onCampaign, editor: openEditor, debug, close() {} };
        handlers[action]?.();
    });
    return { openEditor, openMenu, openDebug: debug, getDraft: () => structuredClone(draft), dispose: () => { if (disposed) return; closeMode({ silent: true }); disposed = true; canvasSession?.dispose(); objectHud.dispose(); window.removeEventListener('resize', syncHud); document.removeEventListener('keydown', onEscape); dialog.remove(); modeBar.remove(); menu.remove(); delete window.__pigWorkshop; } };
}
