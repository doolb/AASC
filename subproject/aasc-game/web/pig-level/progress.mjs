// 只持久化已提交棋盘；地图定义仍以关卡/分享数据为准，不信任存档中的动物类型和机关配置。
import { normalizeLevel, entityCells } from './level-data.mjs?v=20261126a';

export const PROGRESS_KEY = 'pig3d.checkpoint.v1';
export const MAX_PROGRESS_LENGTH = 300000;
export function layoutIdentity(level) {
    const map = normalizeLevel(level);
    return JSON.stringify([map.columns, map.rows, map.pigs, map.ducks, map.cages]);
}
export function makeCheckpoint({ level, state, cursor, campaign, customLevel }) {
    return { version: 1, campaign, levelId: String(level.id), customMap: customLevel ? normalizeLevel(level) : null,
        identity: layoutIdentity(level), cursor, savedAt: Date.now(), failed: state.failed,
        pigs: state.pigs.map(pig => [pig.id, pig.x, pig.y, pig.gone, pig.bombCount ?? null, pig.timerSeconds ?? null]),
        ducks: state.ducks.map(cell => [...cell]) };
}
export function parseCheckpoint(raw, levels) {
    if (!raw) return null;
    if (typeof raw !== 'string' || raw.length > MAX_PROGRESS_LENGTH) throw new Error('旅途记录过大');
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !['original', 'variant'].includes(saved.campaign) || typeof saved.identity !== 'string') throw new Error('旅途记录版本无效');
    if (saved.customMap) { saved.customMap = normalizeLevel(saved.customMap); if (saved.levelId !== '0') throw new Error('自定义旅途编号无效'); }
    else if (!levels.includes(saved.levelId)) throw new Error('旅途关卡已不可用');
    if (!Array.isArray(saved.pigs) || saved.pigs.length > 400 || !Array.isArray(saved.ducks) || saved.ducks.length > 400) throw new Error('旅途记录格式无效');
    return saved;
}
export function restoreCheckpoint(level, saved, campaign, customLevel) {
    if (!saved || saved.campaign !== campaign || saved.levelId !== String(level.id) || Boolean(saved.customMap) !== customLevel) return null;
    if (saved.identity !== layoutIdentity(level)) throw new Error('地图已更新，将从本关起点继续');
    if (saved.pigs.length !== level.pigs.length || typeof saved.failed !== 'boolean') throw new Error('旅途动物记录不完整');
    if (saved.cursor !== null && (!Number.isInteger(saved.cursor) || saved.cursor < 0 || saved.cursor > (level.steps || []).length)) throw new Error('旅途步骤记录无效');
    const ids = new Set(), occupied = new Set();
    const occupy = cell => {
        const [x, y] = cell;
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= level.columns || y >= level.rows) throw new Error('旅途坐标越界');
        const key = cell.join(','); if (occupied.has(key)) throw new Error('旅途动物占格重叠'); occupied.add(key);
    };
    const originals = new Map(level.pigs.map(pig => [pig.id, pig]));
    const pigs = saved.pigs.map(tuple => {
        if (!Array.isArray(tuple) || tuple.length !== 6) throw new Error('旅途动物格式无效');
        const [id, x, y, gone, bomb, timer] = tuple, original = originals.get(id);
        if (!original || ids.has(id) || typeof gone !== 'boolean' || !Number.isInteger(x) || !Number.isInteger(y)) throw new Error('旅途动物编号或坐标无效');
        ids.add(id);
        const pig = { ...original, x, y, gone };
        if (original.kind === 'bomb') {
            if (!Number.isInteger(bomb) || bomb < 0 || bomb > original.bombCount) throw new Error('旅途炸弹计数无效'); pig.bombCount = bomb;
        }
        if (original.kind === 'timer_bomb') {
            if (!Number.isInteger(timer) || timer < 0 || timer > Math.max(15, original.timerSeconds)) throw new Error('旅途倒计时无效'); pig.timerSeconds = timer;
        }
        // 离场猪也检查边界，防止非法坐标污染三维动画；活跃动物额外检查占格互斥。
        const cells = entityCells(pig);
        for (const cell of cells) {
            if (gone) { const [a, b] = cell; if (a < 0 || b < 0 || a >= level.columns || b >= level.rows) throw new Error('旅途离场坐标无效'); }
            else occupy(cell);
        }
        return pig;
    });
    const availableDucks = new Set((level.ducks || []).map(cell => cell.join(',')));
    const ducks = saved.ducks.map(cell => {
        if (!Array.isArray(cell) || cell.length !== 2 || !availableDucks.has(cell.join(','))) throw new Error('旅途小鸭记录无效'); occupy(cell); return [...cell];
    });
    const failed = pigs.some(pig => pig.kind === 'bomb' && pig.bombCount === 0 || pig.kind === 'timer_bomb' && !pig.gone && pig.timerSeconds === 0);
    if (failed !== saved.failed) throw new Error('旅途失败状态无效');
    return { cursor: saved.cursor, state: { pigs, ducks, failed,
        exitCount: pigs.filter(pig => pig.gone).length + (level.ducks || []).length - ducks.length,
        remainingScissors: pigs.filter(pig => pig.kind === 'scissors' && !pig.gone).length } };
}
