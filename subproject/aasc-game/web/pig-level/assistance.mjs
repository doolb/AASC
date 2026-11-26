// 辅助只模拟已提交棋盘，不执行走子；倒计时变化不会触发整张地图重算。
import { cloneState, movePig } from './engine.mjs?v=20261126b';

export const IDLE_HINT_MS = 15000;
export function boardKey(state) {
    return JSON.stringify([state.failed, state.exitCount, state.remainingScissors, state.ducks,
        state.pigs.map(p => [p.id, p.x, p.y, p.gone, p.bombCount ?? null])]);
}
export async function analyzeBoard(level, state, cancelled = () => false) {
    const snapshot = cloneState(state), directExits = [], safeProgress = [];
    if (snapshot.failed || snapshot.pigs.every(p => p.gone) && !snapshot.ducks.length) return { directExits, safeProgress, stuck: false };
    let lastYield = performance.now();
    for (const pig of snapshot.pigs) {
        if (cancelled()) return null;
        if (pig.gone) continue;
        const result = movePig(level, snapshot, pig.id);
        if (result.ok && !result.state.failed) {
            const action = result.action;
            const changedPosition = action.to && (action.from[0] !== action.to[0] || action.from[1] !== action.to[1]);
            if (action.exited) directExits.push(pig.id);
            // 原地碰撞仅减少炸弹数，不能解开阻挡；有位移或释放动物才算推进。
            if (action.exited || changedPosition || result.state.exitCount > snapshot.exitCount) safeProgress.push(pig.id);
        }
        if (performance.now() - lastYield >= 8) {
            await new Promise(resolve => setTimeout(resolve, 0));
            lastYield = performance.now();
        }
    }
    return cancelled() ? null : { directExits, safeProgress, stuck: safeProgress.length === 0 };
}

export function createAssistance({ onChange, onStuck, onError = error => console.warn('辅助分析失败', error) }) {
    let key = '', generation = 0, analysis = null, idle = 0, hinted = false, hintId = null, message = '', lastStuck = '';
    function touch() {
        idle = 0; hinted = false;
        if (hintId !== null || message) { hintId = null; message = ''; onChange(); }
    }
    async function update(level, state) {
        const nextKey = boardKey(state);
        if (key === nextKey) return;
        key = nextKey; analysis = null; lastStuck = ''; touch();
        const current = ++generation;
        try {
            const next = await analyzeBoard(level, state, () => current !== generation);
            if (current !== generation || !next) return;
            analysis = next;
        } catch (error) { if (current === generation) onError(error); }
    }
    function tick(milliseconds, { interactive, freePlay }) {
        if (!interactive) { touch(); return; }
        if (freePlay) idle += Math.max(0, milliseconds);
        else touch();
        if (!analysis) return;
        if (analysis.stuck) {
            if (lastStuck !== key) { lastStuck = key; onStuck(); }
            return;
        }
        if (!freePlay) return;
        if (idle < IDLE_HINT_MS || hinted) return;
        hinted = true;
        hintId = analysis.directExits[0] ?? null;
        message = hintId === null ? '暂时没有能直接离场的动物，试着先调整位置。' : '这只动物现在可以直接离场，试着点一下。';
        onChange();
    }
    return { update, tick, touch,
        getState: () => ({ idle, hintId, message, pending: !analysis, analysis, key }),
        dispose() { generation++; analysis = null; } };
}
