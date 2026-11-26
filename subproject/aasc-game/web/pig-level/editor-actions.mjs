// 快捷操作只生成并校验候选，真实草稿与撤销历史由创作控制器统一提交。
import { DIRECTIONS, KINDS, entityCells, normalizeLevel } from './level-data.mjs?v=20261126c';

const collections = { pig: 'pigs', duck: 'ducks', cage: 'cages' };
export function selectionCells(level, selection) {
    const item = level?.[collections[selection?.type]]?.[selection?.index];
    if (!item) return [];
    return ({ pig: () => entityCells(item), duck: () => [item], cage: () => item.cells }[selection.type])();
}
export function cellBounds(cells) {
    const xs = cells.map(c => c[0]), ys = cells.map(c => c[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x + 1, height: Math.max(...ys) - y + 1 };
}
function rectangle(x, y, width, height) {
    if (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 32)) throw new Error('长宽须为 1～32 的整数');
    return Array.from({ length: height }, (_, dy) => Array.from({ length: width }, (_, dx) => [x + dx, y + dy])).flat();
}
function turnCells(cells) {
    const b = cellBounds(cells);
    return cells.map(([x, y]) => [b.x + b.height - 1 - (y - b.y), b.y + x - b.x]);
}

export function planEditorAction(level, selection, action) {
    const name = collections[selection?.type], item = level[name]?.[selection?.index];
    if (!item) throw new Error('请先选择一个物件');
    const candidate = structuredClone(level), cells = selectionCells(level, selection), b = cellBounds(cells);
    let nextSelection = { ...selection };
    const handlers = {
        rotate() {
            if (selection.type === 'duck') throw new Error('小鸭没有朝向，无需旋转');
            if (selection.type === 'cage') { candidate.cages[selection.index].cells = turnCells(cells); return; }
            const next = candidate.pigs[selection.index];
            next.direction = DIRECTIONS[(DIRECTIONS.indexOf(item.direction) + 1) % 4];
            if (item.shape) next.shape = turnCells(cells).map(([x, y]) => [x - item.x, y - item.y]);
        },
        replace() {
            const kind = action.targetKind;
            if (![...KINDS, 'duck', 'cage'].includes(kind)) throw new Error('请选择有效的物件类型');
            if (kind === (selection.type === 'pig' ? item.kind : selection.type)) return;
            candidate[name].splice(selection.index, 1);
            const type = ({ duck: 'duck', cage: 'cage' })[kind] || 'pig';
            const target = candidate[collections[type]];
            nextSelection = { type, index: target.length };
            if (type === 'duck') { target.push([b.x, b.y]); return; }
            if (type === 'cage') { target.push({ unlockAfter: 3, cells: rectangle(b.x, b.y, b.width, b.height) }); return; }
            const direction = selection.type === 'pig' ? item.direction : 'east';
            const horizontal = ['east', 'west'].includes(direction);
            // 跨类型只携带兼容字段，避免小象 shape 或旧机关参数泄漏到新类型。
            const ids = new Set(level.pigs.map(p => p.id)); let availableId = 1;
            while (ids.has(availableId)) availableId++;
            const pig = { id: selection.type === 'pig' ? item.id : availableId,
                kind, x: b.x, y: b.y, direction,
                length: selection.type === 'duck' ? 2 : horizontal ? b.width : b.height,
                width: selection.type === 'duck' ? 1 : horizontal ? b.height : b.width };
            Object.assign(pig, { lock: { unlockAfter: 3 }, bomb: { bombCount: 3 }, timer_bomb: { timerSeconds: 120 } }[kind]);
            target.push(pig);
        },
        resize() {
            if (selection.type !== 'cage') throw new Error('只有铁笼可以调整覆盖范围');
            if (!['width', 'height'].includes(action.axis) || ![-1, 1].includes(action.delta)) throw new Error('尺寸每次只能增减一格');
            const size = { width: b.width, height: b.height }; size[action.axis] += action.delta;
            candidate.cages[selection.index] = { ...item, cells: rectangle(b.x, b.y, size.width, size.height) };
        },
        delete() { candidate[name].splice(selection.index, 1); nextSelection = null; }
    };
    if (!handlers[action.kind]) throw new Error('不支持的编辑动作');
    handlers[action.kind]();
    const normalized = normalizeLevel(candidate, { allowEmpty: true });
    return { candidate: normalized, nextSelection, changed: JSON.stringify(normalized) !== JSON.stringify(level) };
}
