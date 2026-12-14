import { createState, cloneState, movePig, verifyPlan } from '../../web/pig-level/engine.mjs';
import { makeCheckpoint, parseCheckpoint, restoreCheckpoint, layoutIdentity } from '../../web/pig-level/progress.mjs';
import { analyzeBoard } from '../../web/pig-level/assistance.mjs';

export const SAVE_KEY = 'mitu.minigame.progress.v1';
const MAX_SAVE_BYTES = 512000;
const identity = level => {
    let hash = 2166136261;
    for (const character of layoutIdentity(level) + JSON.stringify(level.steps)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return `${level.id}:${(hash >>> 0).toString(16)}`;
};
const ended = state => state.failed || state.pigs.every(p => p.gone) && !state.ducks.length;

// 业务会话不依赖 UI 或 URL；构建器将同一套网页规则打包进入小游戏。
export function createSession({ levels, storage, ads, answerEnabled = false, onChange = () => {}, transitionLevel = null }) {
    let level = levels[0], state, previous = null, used = false, generation = 0;
    let analysis = null, idle = 0, hint = null, message = '', overlay = null, steps = 0;
    let answer = null, paused = new Set(), pending = false;
    let panelReturn = null;
    let levelRequest = 0, levelController = null, transitioning = false, disposed = false;
    const unlocks = new Set(), seen = new Set();
    const checkpoint = value => makeCheckpoint({ level, state: value, cursor: null, campaign: 'variant', customLevel: false });
    function save() {
        try {
            storage.set(SAVE_KEY, JSON.stringify({ version: 1, levelId: level.id, checkpoint: checkpoint(state), previous: previous ? checkpoint(previous) : null,
                unlocks: [...unlocks], seen: [...seen], steps }));
        } catch (_) { message = '本机存储暂不可用，仍可继续游玩'; }
    }
    function touch() { idle = 0; hint = null; }
    function emit() { onChange(get()); }
    async function refresh() {
        const revision = ++generation;
        analysis = null; touch();
        if (ended(state)) { overlay = state.failed ? 'failed' : 'won'; emit(); return; }
        try {
            const next = await analyzeBoard(level, state, () => revision !== generation);
            if (revision !== generation || !next) return;
            analysis = next;
            if (next.stuck && !overlay && !paused.size) overlay = 'stuck';
            emit();
        } catch (_) { if (revision === generation) { message = '暂时无法分析出路，请尝试重开'; emit(); } }
    }
    function introduce() {
        const intro = (level.intro || []).filter(item => !item.once || !seen.has(item.key));
        if (!intro.length) return;
        overlay = { type: 'intro', items: intro };
        intro.forEach(item => { if (item.once) seen.add(item.key); });
    }
    function start() {
        state = createState(level);
        try {
            const raw = storage.get(SAVE_KEY);
            if (typeof raw === 'string' && raw.length <= MAX_SAVE_BYTES) {
                const data = JSON.parse(raw);
                if (data.version !== 1) throw new Error('存档版本无效');
                const target = levels.find(item => item.id === data.levelId);
                if (!target) throw new Error('关卡不存在');
                const supported = levels.map(item => String(item.id));
                const restored = restoreCheckpoint(target, parseCheckpoint(JSON.stringify(data.checkpoint), supported), 'variant', false);
                level = target; state = restored.state;
                try { previous = data.previous ? restoreCheckpoint(level, parseCheckpoint(JSON.stringify(data.previous), supported), 'variant', false).state : null; } catch (_) { previous = null; }
                (Array.isArray(data.unlocks) ? data.unlocks : []).filter(key => typeof key === 'string' && key.length < 128).slice(0, 200).forEach(key => unlocks.add(key));
                (Array.isArray(data.seen) ? data.seen : []).filter(key => typeof key === 'string' && key.length < 100).slice(0, 200).forEach(key => seen.add(key));
                steps = Number.isSafeInteger(data.steps) && data.steps >= 0 ? data.steps : 0;
            }
        } catch (_) { message = '旧进度无法恢复，已从第一关重新出发'; level = levels[0]; state = createState(level); previous = null; }
        used = false; introduce(); save(); refresh(); emit();
    }
    function changeLevel(id) {
        if (pending || disposed) return false;
        const next = levels.find(item => item.id === id);
        if (!next) return false;
        let initial;
        try { initial = createState(next); }
        catch (_) { message = '关卡暂时无法加载，请选择其他关卡'; emit(); return false; }
        save(); cancelLevelChange(); generation++;
        const request = levelRequest, controller = new AbortController();
        levelController = controller;
        answer = null; overlay = null; panelReturn = null; message = ''; analysis = null; touch();
        const current = () => !disposed && request === levelRequest && !controller.signal.aborted;
        const commit = () => {
            if (!current()) return;
            level = next; state = initial; previous = null; used = false; steps = 0; timerCarry = 0;
            save(); emit();
        };
        const finish = () => {
            if (!current()) return;
            transitioning = false; paused.delete('transition'); levelController = null;
            introduce(); save(); refresh(); emit();
        };
        if (!transitionLevel) { commit(); finish(); return true; }
        transitioning = true; paused.add('transition'); emit();
        // 视觉适配器在交换点同步提交，外层继续返回“请求已接受”，避免将规则接口改成Promise。
        async function run() {
            try { await transitionLevel(next, { signal: controller.signal, onSwap: commit }); finish(); }
            catch (error) {
                if (!current()) return;
                transitioning = false; paused.delete('transition'); levelController = null;
                message = '切换未完成，请重新选择关卡'; refresh(); emit();
            }
        }
        run(); return true;
    }
    function cancelLevelChange() {
        levelRequest++; levelController?.abort(); levelController = null;
        transitioning = false; paused.delete('transition');
    }
    function restart() {
        if (pending) return false;
        cancelLevelChange();
        state = createState(level); previous = null; used = false; steps = 0; timerCarry = 0; answer = null; overlay = null; message = '';
        save(); refresh(); emit(); return true;
    }
    function move(id) {
        if (pending || paused.size || overlay || ended(state)) return false;
        touch();
        const result = movePig(level, state, id);
        if (!result.ok) { message = result.message; emit(); return false; }
        previous = cloneState(state); state = result.state; steps++; message = ''; save(); refresh(); emit(); return true;
    }
    function recover() {
        // 卡死和炸弹失败都属于本次挑战的恢复面板，正常游玩与答案模式没有撤销入口。
        if (!['stuck', 'failed'].includes(overlay) || used || !previous || pending || transitioning) return false;
        state = cloneState(previous); previous = null; used = true; steps = Math.max(0, steps - 1);
        for (const pig of state.pigs) if (!pig.gone && pig.kind === 'timer_bomb') pig.timerSeconds = Math.max(15, pig.timerSeconds);
        overlay = null; message = '已回退一步，本次挑战的回退已用完'; save(); refresh(); emit(); return true;
    }
    function hasAnswer() { return level.steps.length > 0 && verifyPlan(level); }
    function openAnswer() {
        if (!answerEnabled || pending || transitioning || !unlocks.has(identity(level)) || !hasAnswer()) return false;
        answer = { cursor: 0, state: createState(level) }; overlay = 'answer'; touch(); emit(); return true;
    }
    async function requestAnswer() {
        if (!answerEnabled || pending || transitioning) return false;
        if (unlocks.has(identity(level))) return openAnswer();
        if (!hasAnswer()) { message = '本关暂无完整标准答案'; emit(); return false; }
        if (!ads.available()) { message = '广告暂不可用，稍后再试'; emit(); return false; }
        const key = identity(level); pending = true; paused.add('ad'); touch(); emit();
        try {
            const result = await ads.watch();
            if (result.completed && key === identity(level)) { unlocks.add(key); save(); }
            else message = result.reason === 'interrupted' ? '完整观看后才能解锁本关答案' : '广告未完成，请稍后再试';
        } catch (_) { message = '广告加载失败，请稍后再试'; }
        finally { pending = false; paused.delete('ad'); touch(); }
        if (unlocks.has(key) && key === identity(level)) return openAnswer();
        emit(); return false;
    }
    function answerStep(delta) {
        if (overlay !== 'answer' || !answer) return false;
        const target = Math.max(0, Math.min(level.steps.length, answer.cursor + delta));
        let preview = createState(level);
        for (const action of level.steps.slice(0, target)) {
            const result = movePig(level, preview, action.id);
            if (!result.ok || result.state.failed) return false;
            preview = result.state;
        }
        answer = { cursor: target, state: preview }; emit(); return true;
    }
    function close() {
        if (pending || ['won', 'stuck', 'failed'].includes(overlay)) return;
        overlay = ['levels', 'environment'].includes(overlay) ? panelReturn : null;
        panelReturn = null; answer = null; touch(); save(); emit();
    }
    function setPaused(reason, value) {
        if (value) paused.add(reason); else paused.delete(reason);
        touch(); save(); emit();
    }
    function tick(ms) {
        if (pending || paused.size || overlay || ended(state)) return;
        const elapsed = Math.max(0, Math.min(ms, 1000));
        idle += elapsed;
        let changed = false;
        for (const pig of state.pigs) if (!pig.gone && pig.kind === 'timer_bomb') {
            const before = pig.timerSeconds;
            // 小数毫秒不写入地图字段；帧抖动不会造成额外扣秒。
            pig.timerSeconds = Math.max(0, pig.timerSeconds - Math.floor((timerCarry + elapsed) / 1000));
            if (pig.timerSeconds !== before) changed = true;
            if (!pig.timerSeconds) { state.failed = true; overlay = 'failed'; }
        }
        timerCarry = (timerCarry + elapsed) % 1000;
        if (analysis?.stuck) { overlay = 'stuck'; changed = true; }
        if (idle >= 15000 && hint === null && analysis?.directExits.length) { hint = analysis.directExits[0]; message = '这只动物现在可以直接离场'; changed = true; }
        if (changed) { save(); emit(); }
    }
    let timerCarry = 0;
    function get() {
        return { level, state, displayState: answer?.state || state, steps, overlay, pending, transitioning, background: paused.has('background'), message, hint: answer ? level.steps[answer.cursor]?.id ?? null : hint,
            paused: paused.size > 0 || Boolean(overlay) || pending, undoUsed: used, canRecover: ['stuck', 'failed'].includes(overlay) && !used && Boolean(previous),
            answerCursor: answer?.cursor ?? null, answerUnlocked: unlocks.has(identity(level)), hasAnswer: level.steps.length > 0,
            intro: typeof overlay === 'object' ? overlay?.items : null };
    }
    return { start, get, changeLevel, restart, move, recover, openAnswer, requestAnswer, answerStep, close, tick, save, setPaused,
        touchInput() { touch(); emit(); },
        panel(type) { if (!pending && (!transitioning || type === 'levels') && ['levels', 'environment'].includes(type)) { panelReturn = overlay; overlay = type; touch(); emit(); } },
        pause() { if (!overlay && !pending && !transitioning) { overlay = 'pause'; touch(); emit(); } },
        dispose() { disposed = true; cancelLevelChange(); generation++; ads?.dispose?.(); save(); } };
}
