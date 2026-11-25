import { KINDS, DIRECTIONS, SUBJECTS, entityCells, normalizeLevel } from './level-data.mjs?v=20261125l';
import { mapUrl } from './share-codec.mjs?v=20261125l';

const DRAFT_KEY = 'pig3d.mapDraft.v1';
const ARROWS = { north: '↑', east: '→', south: '↓', west: '←' };

export function createWorkshop({ getLevel, getCampaign, onCampaign, onPlay, onBusy }) {
    const dialog = document.createElement('dialog');
    dialog.id = 'mapEditor';
    dialog.className = 'workshop-dialog editor-dialog';
    dialog.innerHTML = `<header><div><small>牧场创作工坊</small><h2>编辑自己的关卡</h2></div><button data-action="close" aria-label="关闭编辑器">✕</button></header>
    <div class="editor-toolbar"><label>名称 <input id="mapTitle" maxlength="60"></label><label>列 <input id="mapColumns" type="number" min="2" max="32"></label><label>行 <input id="mapRows" type="number" min="2" max="32"></label><button data-action="resize">调整尺寸</button></div>
    <div class="editor-body"><aside><label>工具 <select id="mapTool"><option value="select">选择 / 移动</option><option value="select-cage">选择 / 移动铁笼</option><option value="erase">橡皮擦</option></select></label>
    <div class="editor-properties"><label>朝向 <select id="mapDirection"></select></label><label>长度 <input id="mapLength" type="number" min="1" max="32" value="2"></label><label>宽度 <input id="mapWidth" type="number" min="1" max="32" value="1"></label><label>解锁数 / 碰撞数 / 秒数 <input id="mapCount" type="number" min="1" max="3600" value="3"></label></div>
    <button data-action="update">更新选中物件</button><button data-action="remove">删除选中物件</button><p>点动物选中，再点空格移动。切换工具后点击格子放置。铁笼可覆盖动物，尺寸使用长、宽；小象可设置宽度。</p></aside>
    <div class="editor-grid-scroll"><div id="editorGrid" class="editor-grid" role="group" aria-label="地图编辑格子"></div></div></div>
    <p id="editorMessage" class="workshop-message" role="status"></p><footer><button data-action="undo">撤销</button><button data-action="clear">新建空地图</button><button data-action="current">载入当前关卡</button><button data-action="save">保存草稿</button><button data-action="restore">恢复草稿</button><button data-action="play" class="accent">试玩</button><button data-action="share" class="accent">压缩链接分享</button></footer>
    <div id="sharePanel" hidden><label>分享链接 <textarea id="shareUrl" readonly rows="3"></textarea></label><p id="shareInfo"></p><button data-action="copy">复制链接</button></div>`;
    document.body.append(dialog);
    const $ = id => dialog.querySelector(`#${id}`);
    for (const [kind, values] of Object.entries(SUBJECTS)) $('mapTool').add(new Option(`${values[0]} ${values[1]}`, kind));
    DIRECTIONS.forEach(dir => $('mapDirection').add(new Option(ARROWS[dir], dir)));
    let draft = null, selected = null;
    const history = [];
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
            button.addEventListener('click', () => editCell(x, y, entity, cageIndex));
            fragment.append(button);
        }
        grid.replaceChildren(fragment);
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
        const item = getSelected();
        if (entity.type === 'pig') {
            $('mapDirection').value = item.direction;
            $('mapLength').value = item.length;
            $('mapWidth').value = item.width || 1;
            $('mapCount').value = item.unlockAfter || item.bombCount || item.timerSeconds || 3;
        }
        if (entity.type === 'cage') {
            $('mapCount').value = item.unlockAfter;
            $('mapLength').value = Math.max(...item.cells.map(c => c[0])) - Math.min(...item.cells.map(c => c[0])) + 1;
            $('mapWidth').value = Math.max(...item.cells.map(c => c[1])) - Math.min(...item.cells.map(c => c[1])) + 1;
        }
        render(); message('已选中。点击空格移动，或修改参数后点“更新选中物件”。');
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

    function editCell(x, y, entity, cageIndex) {
        try {
            const tool = $('mapTool').value;
            const candidate = structuredClone(draft), props = values();
            const hit = tool === 'select-cage' ? (cageIndex === undefined ? null : { type: 'cage', index: cageIndex }) : entity || (cageIndex === undefined ? null : { type: 'cage', index: cageIndex });
            if (['select', 'select-cage'].includes(tool) && hit) { select(hit); return; }
            if (['select', 'select-cage'].includes(tool)) {
                if (!selected) { message('先选择一只动物或一个铁笼，再点空格移动。'); return; }
                const item = getSelected();
                const target = { pig: candidate.pigs, duck: candidate.ducks, cage: candidate.cages }[selected.type];
                const movers = {
                    pig: () => ({ ...item, x, y }), duck: () => [x, y],
                    cage: () => { const minX = Math.min(...item.cells.map(c => c[0])), minY = Math.min(...item.cells.map(c => c[1])); return { ...item, cells: item.cells.map(([a, b]) => [a + x - minX, b + y - minY]) }; }
                };
                target[selected.index] = movers[selected.type]();
                commit(candidate, selected); return;
            }
            if (tool === 'erase') {
                if (hit) { ({ pig: candidate.pigs, duck: candidate.ducks, cage: candidate.cages }[hit.type]).splice(hit.index, 1); commit(candidate); }
                return;
            }
            if (tool === 'cage') { candidate.cages.push(cageAt(x, y, props)); commit(candidate); return; }
            if (tool === 'duck') { candidate.ducks.push([x, y]); commit(candidate); return; }
            const id = Math.max(0, ...draft.pigs.map(p => p.id)) + 1;
            candidate.pigs.push(pigProps({ id, kind: tool, x, y }, props));
            commit(candidate);
        } catch (error) { message(error.message, true); }
    }

    const actions = {
        close: () => dialog.close(),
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
    dialog.addEventListener('close', () => onBusy('editor', false));

    const menu = document.createElement('dialog');
    menu.id = 'workshopMenu'; menu.className = 'workshop-dialog menu-dialog';
    menu.innerHTML = `<header><h2>关卡与创作</h2><button data-menu="close" aria-label="关闭设置">✕</button></header><p id="campaignLabel"></p><button id="campaignToggle" data-menu="campaign">切换关卡版本</button><button data-menu="editor">地图编辑器</button><button data-menu="debug">四格环境调试</button><p class="workshop-message" id="menuMessage"></p>`;
    document.body.append(menu);
    menu.addEventListener('close', () => onBusy('menu', false));
    let debugWindow = null;
    async function debug() {
        onBusy('debug', true);
        try {
            const { openEnvironmentDebug } = await import('./3d/debug-view.mjs?v=20261125l');
            debugWindow = await openEnvironmentDebug(getLevel(), () => { debugWindow = null; onBusy('debug', false); });
        } catch (error) {
            onBusy('debug', false);
            openMenu(); menu.querySelector('#menuMessage').textContent = `环境调试打开失败：${error.message}`;
        }
    }
    function openEditor() {
        if (dialog.open) return;
        try {
            draft ??= normalizeLevel({ ...getLevel(), title: getLevel().title || `第 ${getLevel().id} 关改编` }, { allowEmpty: true });
            render(); message('选择工具后点击格子开始创作。分享前请先试玩确认关卡有解。');
            dialog.showModal(); onBusy('editor', true);
        } catch (error) { openMenu(); menu.querySelector('#menuMessage').textContent = error.message; }
    }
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
    return { openEditor, openMenu, openDebug: debug, getDraft: () => structuredClone(draft), dispose: () => { debugWindow?.dispose(); dialog.remove(); menu.remove(); } };
}
