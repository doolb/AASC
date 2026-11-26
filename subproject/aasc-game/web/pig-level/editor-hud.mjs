// 物件快捷工具浮在主画布上；位置更新不重建按钮，连续改尺寸时保留焦点。
import { SUBJECTS } from './level-data.mjs?v=20261126c';
import { selectionCells, cellBounds } from './editor-actions.mjs?v=20261126c';

export function createEditorHud({ parent, onAction, onDeselect }) {
    const el = document.createElement('section');
    el.id = 'editorObjectHud'; el.className = 'workshop-dialog editor-object-hud'; el.hidden = true;
    el.setAttribute('aria-label', '选中物件快捷编辑');
    el.innerHTML = `<header><strong data-hud-title></strong><button data-hud="close" aria-label="取消选择">✕</button></header>
        <div class="object-hud-actions"><button data-hud="rotate">↻ 旋转</button><button data-hud="palette" aria-expanded="false">⇄ 替换</button><button data-hud="delete">删除</button></div>
        <div class="object-hud-cage" hidden><strong data-hud-size></strong><div><span>横向</span><button data-axis="width" data-delta="-1" aria-label="铁笼横向减少一格">−</button><button data-axis="width" data-delta="1" aria-label="铁笼横向增加一格">＋</button></div>
        <div><span>纵向</span><button data-axis="height" data-delta="-1" aria-label="铁笼纵向减少一格">−</button><button data-axis="height" data-delta="1" aria-label="铁笼纵向增加一格">＋</button></div><small data-hud-shape></small></div>
        <div class="object-hud-palette" aria-label="替换物件类型" hidden></div><p class="workshop-message" data-hud-message role="status"></p>`;
    const find = selector => el.querySelector(selector), palette = find('.object-hud-palette');
    for (const [kind, [icon, name]] of Object.entries(SUBJECTS)) {
        const button = document.createElement('button'); button.dataset.replace = kind; button.textContent = `${icon} ${name}`;
        palette.append(button);
    }
    parent.append(el);
    let key = '', anchor = null, dirty = true, positionKey = '', disposed = false;
    function setPalette(open) {
        palette.hidden = !open; find('[data-hud="palette"]').setAttribute('aria-expanded', String(open)); dirty = true;
        if (anchor) position(anchor);
    }
    function hide() { el.hidden = true; key = ''; anchor = null; setPalette(false); }
    function sync(level, selection, enabled) {
        const cells = selectionCells(level, selection);
        if (!enabled || !cells.length) { hide(); return; }
        const item = ({ pig: level.pigs, duck: level.ducks, cage: level.cages }[selection.type])[selection.index];
        const nextKey = JSON.stringify([selection, item]);
        if (nextKey === key && !el.hidden) return;
        key = nextKey; el.hidden = false; dirty = true; setPalette(false);
        const kind = selection.type === 'pig' ? item.kind : selection.type, b = cellBounds(cells);
        find('[data-hud-title]').textContent = `${SUBJECTS[kind][0]} ${SUBJECTS[kind][1]}`;
        find('[data-hud="rotate"]').hidden = selection.type === 'duck';
        find('.object-hud-cage').hidden = selection.type !== 'cage';
        find('[data-hud-size]').textContent = `覆盖 ${b.width} × ${b.height} 格`;
        find('[data-hud-shape]').textContent = cells.length === b.width * b.height ? '' : '调整尺寸后将按矩形覆盖';
        find('[data-hud-message]').textContent = '';
        find('[data-hud-message]').classList.remove('error');
        for (const button of palette.children) { button.disabled = button.dataset.replace === kind; button.setAttribute('aria-pressed', String(button.disabled)); }
    }
    function position(next) {
        if (disposed || el.hidden || !next || !Number.isFinite(next.x + next.y)) return;
        anchor = next;
        const panel = parent.querySelector('.editor-panel')?.getBoundingClientRect(), bar = document.getElementById('workshopModeBar')?.getBoundingClientRect();
        const styles = getComputedStyle(document.documentElement), inset = side => parseFloat(styles.getPropertyValue(`--game-safe-${side}`)) || 0;
        const left = 12 + inset('left'), right = 12 + inset('right'), bottom = 12 + inset('bottom');
        const top = Math.max(12 + inset('top'), (bar?.bottom || 0) + 8), vw = innerWidth, vh = innerHeight;
        const stamp = JSON.stringify([Math.round(next.x), Math.round(next.y), vw, vh, top, left, right, bottom, panel?.width, panel?.height, panel?.top, panel?.left]);
        if (!dirty && stamp === positionKey) return;
        positionKey = stamp; dirty = false;
        el.style.setProperty('--hud-top', `${top}px`);
        el.style.setProperty('--hud-bottom', `${bottom}px`);
        const { width: w, height: h } = el.getBoundingClientRect();
        el.style.setProperty('--object-hud-height', `${h}px`);
        const clamp = (v, min, max) => Math.max(min, Math.min(v, Math.max(min, max)));
        const candidates = [[next.x - w / 2, next.y - h - 28], [next.x - w / 2, next.y + 28], [next.x + 36, next.y - h / 2], [next.x - w - 36, next.y - h / 2]];
        const overlap = (x, y) => !panel?.width ? 0 : Math.max(0, Math.min(x + w, panel.right) - Math.max(x, panel.left)) * Math.max(0, Math.min(y + h, panel.bottom) - Math.max(y, panel.top));
        const options = candidates.map(([x, y]) => {
            x = clamp(x, left, vw - w - right); y = clamp(y, top, vh - h - bottom);
            const coversAnchor = next.x >= x && next.x <= x + w && next.y >= y && next.y <= y + h;
            return { x, y, score: overlap(x, y) * 1000 + (coversAnchor ? 100000 : 0) + Math.hypot(x + w / 2 - next.x, y + h / 2 - next.y) };
        }).sort((a, b) => a.score - b.score);
        // 这里只提交期望位置，CSS 再按当前视口限制边界，覆盖 ResizeObserver 尚未送达的换屏瞬间。
        el.style.setProperty('--object-hud-x', `${Math.round(options[0].x)}px`);
        el.style.setProperty('--object-hud-y', `${Math.round(options[0].y)}px`);
    }
    function reportError(error) {
        find('[data-hud-message]').textContent = error.message; find('[data-hud-message]').classList.add('error'); dirty = true;
        if (anchor) position(anchor);
    }
    el.addEventListener('click', event => {
        event.stopPropagation(); const button = event.target.closest('button'); if (!button || button.disabled) return;
        const actions = { close: onDeselect, palette: () => setPalette(palette.hidden) };
        if (actions[button.dataset.hud]) { actions[button.dataset.hud](); return; }
        const action = button.dataset.replace ? { kind: 'replace', targetKind: button.dataset.replace }
            : button.dataset.axis ? { kind: 'resize', axis: button.dataset.axis, delta: Number(button.dataset.delta) } : { kind: button.dataset.hud };
        try { onAction(action); } catch (error) { reportError(error); }
    });
    for (const name of ['pointerdown', 'pointerup', 'wheel']) el.addEventListener(name, event => event.stopPropagation());
    const onEscape = event => {
        if (event.key === 'Escape' && !el.hidden && !palette.hidden) { event.preventDefault(); event.stopImmediatePropagation(); setPalette(false); find('[data-hud="palette"]').focus(); }
    };
    document.addEventListener('keydown', onEscape, true);
    const observer = new ResizeObserver(() => { dirty = true; if (anchor) position(anchor); }); observer.observe(el);
    return { sync, position, hide, reportError,
        dispose() { disposed = true; observer.disconnect(); document.removeEventListener('keydown', onEscape, true); el.remove(); } };
}
