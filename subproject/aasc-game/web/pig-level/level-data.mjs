// 编辑、分享和展示共用地图白名单；不把取证数据、参考步骤及运行状态带入玩家地图。
export const KINDS = ['normal', 'elephant', 'spring', 'scissors', 'rope', 'lock', 'bomb', 'timer_bomb'];
export const DIRECTIONS = ['north', 'east', 'south', 'west'];
export const SUBJECTS = {
    normal: ['🐷', '小猪', '点击动物，它会沿朝向前进；遇到阻挡停下，通向边缘时离开地图。'],
    elephant: ['🐘', '小象', '小象占用较大的区域，必须让整个前方通道畅通才能离场。'],
    duck: ['🐥', '小鸭', '小鸭会自动从连通地图边缘的空格通路逃出；先移开围住它的动物。'],
    spring: ['🌀', '弹簧猪', '前方有阻挡时会弹回原位；请先清理整条离场通路。'],
    scissors: ['✂️', '剪刀猪', '每送走一只剪刀猪，就解开一根绳索。'],
    rope: ['🪢', '绳索猪', '先送走全部剪刀猪，解开绳索后才能移动。'],
    lock: ['🔒', '计数锁', '送走足够数量的动物，锁上计数归零后就能移动。'],
    bomb: ['💣', '碰撞炸弹', '碰撞会让炸弹计数减一；降到零会爆炸。请安排好移动顺序。'],
    timer_bomb: ['⏱️', '计时炸弹', '倒计时归零会爆炸，请在时间耗尽前把它送走。介绍和编辑期间暂停计时。'],
    cage: ['🔐', '铁笼', '先送走笼外动物，达到铁笼的解锁数量后，笼子自动打开。']
};

export function entityCells(pig) {
    if (pig.shape) return pig.shape.map(([x, y]) => [pig.x + x, pig.y + y]);
    const horizontal = ['east', 'west'].includes(pig.direction);
    return Array.from({ length: pig.length }, (_, a) => Array.from({ length: pig.width || 1 }, (_, b) => [pig.x + (horizontal ? a : b), pig.y + (horizontal ? b : a)])).flat();
}

function integer(value, min, max, label) {
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${label}须为 ${min}～${max} 的整数`);
    return value;
}

function coordinate(cell, columns, rows) {
    if (!Array.isArray(cell) || cell.length !== 2) throw new Error('地图坐标格式错误');
    return [integer(cell[0], 0, columns - 1, '横坐标'), integer(cell[1], 0, rows - 1, '纵坐标')];
}

export function normalizeLevel(input, { allowEmpty = false } = {}) {
    if (!input || typeof input !== 'object') throw new Error('地图数据格式错误');
    const columns = integer(input.columns, 2, 32, '列数');
    const rows = integer(input.rows, 2, 32, '行数');
    if (!Array.isArray(input.pigs) || input.pigs.length > 400) throw new Error('动物数量不能超过 400');
    if (!allowEmpty && !input.pigs.length) throw new Error('请至少放置一只可点击的动物');
    if (input.title !== undefined && (typeof input.title !== 'string' || input.title.length > 60)) throw new Error('标题最多 60 个字符');
    const level = { id: 0, title: input.title || '我的牧场', columns, rows, pigs: [], ducks: [], cages: [], steps: [] };
    const occupied = new Set();
    const ids = new Set();
    const occupy = cell => {
        const key = coordinate(cell, columns, rows).join(',');
        if (occupied.has(key)) throw new Error(`动物占格重叠：${key}`);
        occupied.add(key);
    };
    for (const raw of input.pigs) {
        if (!raw || !KINDS.includes(raw.kind || 'normal') || !DIRECTIONS.includes(raw.direction)) throw new Error('动物类型或方向无效');
        const id = integer(raw.id, 1, 10000, '动物编号');
        if (ids.has(id)) throw new Error('动物编号不能重复');
        ids.add(id);
        const [x, y] = coordinate([raw.x, raw.y], columns, rows);
        const pig = { id, x, y, kind: raw.kind || 'normal', direction: raw.direction, length: integer(raw.length, 1, 32, '动物长度') };
        pig.width = integer(raw.width ?? 1, 1, 32, '动物宽度');
        if (raw.shape !== undefined) {
            if (pig.kind !== 'elephant' || !Array.isArray(raw.shape) || !raw.shape.length || raw.shape.length > 64) throw new Error('小象形状无效');
            pig.shape = raw.shape.map(cell => coordinate(cell, 32, 32));
        }
        if (pig.kind === 'lock') pig.unlockAfter = integer(raw.unlockAfter, 1, 800, '解锁数');
        if (pig.kind === 'bomb') pig.bombCount = integer(raw.bombCount, 1, 99, '碰撞计数');
        if (pig.kind === 'timer_bomb') pig.timerSeconds = integer(raw.timerSeconds, 1, 3600, '倒计时秒数');
        entityCells(pig).forEach(occupy);
        level.pigs.push(pig);
    }
    const ducks = input.ducks ?? [];
    if (!Array.isArray(ducks) || ducks.length > 400) throw new Error('小鸭数量无效');
    level.ducks = ducks.map(cell => { const pos = coordinate(cell, columns, rows); occupy(pos); return pos; });
    const cages = input.cages ?? [];
    if (!Array.isArray(cages) || cages.length > 64) throw new Error('铁笼数量无效');
    const cageCells = new Set();
    level.cages = cages.map(cage => {
        if (!cage || !Array.isArray(cage.cells) || !cage.cells.length || cage.cells.length > 1024) throw new Error('铁笼占格无效');
        const cells = cage.cells.map(cell => {
            const pos = coordinate(cell, columns, rows);
            const key = pos.join(',');
            if (cageCells.has(key)) throw new Error('铁笼之间不能重叠');
            cageCells.add(key);
            return pos;
        });
        return { unlockAfter: integer(cage.unlockAfter, 1, 800, '铁笼解锁数'), cells };
    });
    return level;
}

export function levelSubjects(level) {
    return [...new Set([...level.pigs.map(p => p.kind || 'normal'), ...(level.ducks?.length ? ['duck'] : []), ...(level.cages?.length ? ['cage'] : [])])];
}

// 样板只展示初始布局，不调用自动逃鸭或计时逻辑，所有动物与道具始终可见。
export function showcaseLevel() {
    return normalizeLevel({ title: '动物与机关全览', columns: 12, rows: 10,
        pigs: KINDS.map((kind, i) => ({ id: i + 1, kind, x: 1 + (i % 4) * 3, y: 1 + Math.floor(i / 4) * 4,
            length: 2, width: kind === 'elephant' ? 2 : 1, direction: 'north', unlockAfter: 3, bombCount: 3, timerSeconds: 120 })),
        ducks: [[2, 8], [5, 8]], cages: [{ unlockAfter: 3, cells: [[7, 5], [8, 5], [7, 6], [8, 6]] }]
    });
}
