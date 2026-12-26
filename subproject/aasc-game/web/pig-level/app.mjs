import { animateDomTransition } from './3d/level-transition.mjs?v=20261127b';
import { initializeUiTheme } from './ui-theme.mjs?v=20261127c';
import { createState, cloneState, movePig, sameAction, verifyPlan } from './engine.mjs?v=20261225d';
import { decodeMap, mapUrl } from './share-codec.mjs?v=20261126c';
import { createWorkshop } from './workshop.mjs?v=20261225d';
import { showLevelIntro } from './intro.mjs?v=20261225d';
import { createStartup, queueLaunch, consumeLaunch } from './startup.mjs?v=20261226g';
import { PROGRESS_KEY, MAX_PROGRESS_LENGTH, makeCheckpoint, parseCheckpoint, restoreCheckpoint } from './progress.mjs?v=20261126c';
import { createAssistance } from './assistance.mjs?v=20261225d';
import { createGameDialogs } from './game-dialogs.mjs?v=20261225d';

initializeUiTheme();

const SUPPORTED_LEVELS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47', '48', '49', '50', '51', '52', '53', '54', '55', '56', '57', '58', '59', '60', '61', '62', '63', '64', '65', '66', '67', '68', '69', '70', '71', '72', '73', '74', '75', '76', '77', '78', '79', '80', '81', '82', '83', '84', '85', '86', '87', '88', '89', '90', '91', '94', '95', '97', '98', '99', '100', '101', '102', '103', '104', '112', '113', '114', '115', '116', '117', '118'];
const $ = id => document.getElementById(id);
const ui = { board: $('board'), scene3d: $('scene3d'), guideBanner: $('guideBanner'), remaining: $('remaining'), rope: $('ropeCount'), status: $('status'), slider: $('slider'), previous: $('previous'), next: $('next'), undo: $('undo'), hint: $('hintToggle'), step: $('stepText'), progress: $('progressText'), win: $('win'), failure: $('failure'), prevLevel: $('prevLevelButton'), nextLevel: $('nextLevelButton'), modeBadge: $('modeBadge') };
let level;
let state;
let cursor = 0;
let history = [];
let notice = '';
let noticeKind = '';
let moving = false;
let activeAnimation = null;
let animationVersion = 0;
let view3d = null;
let guide3d = null;
let show2dControls = false;
let campaign = 'variant';
let customLevel = false;
let workshop = null;
let levelRequest = 0, levelAbort = null;
const NAVIGATION_KEY = 'pig3d.internalTarget.v1';
const activeOverlays = new Set(['startup']);
let playing = false, restored = false, lastSavedState = '';
let lastTick = performance.now(), bombElapsed = 0, helperRenderQueued = false;
const launchIntent = consumeLaunch();
const startup = createStartup({
    onNew() {
        if (!customLevel && String(level.id) === '1' && !restored) { enterGame(); return; }
        return goLevel('1', { campaign }, 'new');
    },
    onResume: enterGame,
    async onEditor() {
        startup.dismiss('editor');
        await workshop.openEditor({ preferDraft: true, emptyIfMissing: true });
    }
});

function makeAssistance() {
    return createAssistance({ onChange: scheduleHelperRender, onStuck: () => gameDialogs.open('stuck', history.length > 0) });
}
let assistance = makeAssistance();
const gameDialogs = createGameDialogs({ onBusy: setBusy, onResume: () => assistance.touch(),
    onRestart: () => seek(0), onUndo: undo, onMenu: returnToMenu });

function won() { return Boolean(state && !state.failed && state.pigs.every(p => p.gone) && !state.ducks.length); }
// 参考步骤只是可选帮助，不能据此排除普通游玩的空闲提示；只有前两步强制教学保留原目标。
function isForcedTutorial() { return Boolean(level?.id === 1 && level.steps?.length && (cursor === 0 || cursor === 1)); }
function canRunGame() {
    return playing && state && !state.failed && !won() && !document.hidden && !activeOverlays.size && !view3d?.hasOverlay() && !document.querySelector('dialog[open]');
}
// 只有三维 HUD 的提示携带立绘。沿用提示文字的显隐和游戏的暂停条件，不改二维提示。
function syncGuidePortrait(interactive = canRunGame() && !moving) {
    if (!guide3d) return;
    guide3d.classList.toggle('guide-suspended', !interactive);
    startup.setGuide(interactive && !guide3d.hidden ? guide3d : null);
}
function scheduleHelperRender() {
    if (helperRenderQueued) return;
    helperRenderQueued = true;
    queueMicrotask(() => {
        helperRenderQueued = false;
        // 二维离场仍在等待 Animation.finished，不能重建其 DOM。
        if (state && !moving) render();
    });
}
function togglePause() {
    if (gameDialogs.getMode() === 'pause') { gameDialogs.resume(); return; }
    if (canRunGame()) gameDialogs.open('pause');
}
function returnToMenu() {
    setBusy('startup', true); cancelAnimation(); saveProgress();
    playing = false; restored = true; render();
    startup.ready({ canResume: true, description: '旅途已保存，随时可以继续。' });
}

// 预加载和菜单不覆盖旅途记录；仅记录已提交状态，存储不可用时仍可继续游玩。
function saveProgress() {
    if (!playing || !state) return;
    try {
        const checkpoint = makeCheckpoint({ level, state, cursor, campaign, customLevel });
        const signature = JSON.stringify({ ...checkpoint, savedAt: 0 });
        if (signature === lastSavedState) return;
        const raw = JSON.stringify(checkpoint);
        if (raw.length > MAX_PROGRESS_LENGTH) return;
        localStorage.setItem(PROGRESS_KEY, raw);
        lastSavedState = signature;
    } catch (_) {}
}
function enterGame({ intro = true } = {}) {
    if (customLevel && !new URLSearchParams(location.hash.slice(1)).has('map')) window.history.replaceState(null, '', mapUrl(level));
    playing = true;
    if (!customLevel) {
        savePreference('pig3d.campaign', campaign);
        savePreference('pig3d.level.' + campaign, level.id);
    }
    saveProgress();
    assistance.touch(); lastTick = performance.now();
    startup.dismiss('game'); setBusy('startup', false);
    render();
    if (intro) showLevelIntro(level, customLevel ? 'custom' : campaign, setBusy);
}

// 两个分享地图之间仅 fragment 不同，浏览器不会自动重载；显式重新初始化，避免试玩仍显示上一张地图。
window.addEventListener('hashchange', () => location.reload());

function setBusy(name, open) {
    if (open) activeOverlays.add(name);
    else activeOverlays.delete(name);
    view3d?.setPaused(activeOverlays.size > 0);
    syncGuidePortrait();
    assistance.touch(); lastTick = performance.now();
    if (activeAnimation) {
        if (activeOverlays.size || document.hidden) activeAnimation.pause();
        else activeAnimation.play();
    }
}

function readPreference(key, fallback) {
    try { return localStorage.getItem(key) || fallback; } catch (_) { return fallback; }
}

function savePreference(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (_) {}
}

// 离场时先保留棋盘上的小猪，根据方向移动到棋盘外并淡出；结束后才提交游戏状态。
async function animateExit(id) {
    if (view3d) {
        await view3d.animateExit(id);
        return;
    }
    const element = ui.board.querySelector(`[data-pig-id="${id}"]`);
    const pig = state.pigs.find(item => item.id === id);
    if (!element || !pig || !element.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const board = ui.board.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const offsets = {
        north: [0, board.top - rect.bottom - 12],
        south: [0, board.bottom - rect.top + 12],
        west: [board.left - rect.right - 12, 0],
        east: [board.right - rect.left + 12, 0]
    };
    const [x, y] = offsets[pig.direction];
    const duration = Math.max(300, Math.min(780, Math.hypot(x, y) * 1.35));
    activeAnimation = element.animate(
        [{ transform: 'translate(0, 0)', opacity: 1 }, { transform: `translate(${x}px, ${y}px)`, opacity: 0.15 }],
        { duration, easing: 'ease-in', fill: 'forwards' }
    );
    if (activeOverlays.size || document.hidden) activeAnimation.pause();
    try { await activeAnimation.finished; } catch (error) {
        if (error.name !== 'AbortError') throw error;
    }
}

function cancelAnimation() {
    animationVersion += 1;
    if (activeAnimation) activeAnimation.cancel();
    activeAnimation = null;
    moving = false;
    ui.board.style.pointerEvents = '';
    if (level?.steps?.length) ui.hint.disabled = false;
    view3d?.cancelAnimations();
}

function shakeBlockedPig(id, message) {
    if (view3d) {
        view3d.shake(id, message);
        return;
    }
    const el = ui.board.querySelector(`[data-pig-id="${id}"]`);
    if (el) {
        el.classList.remove('shake');
        void el.offsetWidth;
        el.classList.add('shake');
    }
}

// 同一套可逆状态用于自由操作、回放和撤回，动画期间不重复提交动作。
async function apply(id) {
    if (moving || activeOverlays.size) return;
    assistance.touch();
    const hasSteps = level.steps.length > 0;
    const expected = !hasSteps || cursor === null ? null : level.steps[cursor];
    // 第 1 关新手引导前两步期间禁止点击引导目标之外的其它小猪，保持引导流程清晰
    if (isForcedTutorial() && !state.failed && expected && id !== expected.id) {
        notice = '请先点击手势指引的高亮小羊';
        noticeKind = 'warn';
        render();
        shakeBlockedPig(id, notice);
        return;
    }
    const result = movePig(level, state, id);
    if (!result.ok) {
        notice = result.message;
        noticeKind = 'warn';
        render();
        shakeBlockedPig(id, result.message);
        return;
    }
    const version = ++animationVersion;
    if (result.action.exited) {
        if (view3d) {
            // 3D 模式下不阻塞后续点击，离场猪在场外独立冲刺淡出，玩家可连续点击下一只猪。
            view3d.animateExit(id).catch(error => console.error('离场动画失败', error));
        } else {
            moving = true;
            ui.board.style.pointerEvents = 'none';
            ui.previous.disabled = true;
            ui.next.disabled = true;
            ui.undo.disabled = true;
            ui.hint.disabled = true;
            try { await animateExit(id); } catch (error) { console.error('离场动画失败', error); }
            if (version !== animationVersion) return;
            activeAnimation = null;
            moving = false;
            ui.board.style.pointerEvents = '';
            if (level.steps.length) ui.hint.disabled = false;
        }
    }
    history.push({ state: cloneState(state), cursor });
    cursor = expected && sameAction(result.action, expected) ? cursor + 1 : null;
    state = result.state;
    notice = !hasSteps ? '自由试玩中（本关未附带参考步骤）。' : cursor === null ? '已偏离参考步骤，可以自由操作或撤回。' : '';
    noticeKind = result.won ? 'ok' : '';
    render();
}

function undo() {
    if (activeOverlays.has('level')) return;
    if (moving) return;
    assistance.touch(); bombElapsed = 0;
    const previous = history.pop();
    if (!previous) return;
    state = previous.state;
    // 撤回后若在场计时炸弹剩余秒数过少，保底恢复至 15 秒以免再次瞬间引爆
    for (const pig of state.pigs) {
        if (pig.kind === 'timer_bomb' && !pig.gone && pig.timerSeconds <= 5) {
            pig.timerSeconds = Math.max(pig.timerSeconds, 15);
        }
    }
    cursor = previous.cursor;
    notice = '';
    noticeKind = '';
    render();
}

function seek(target) {
    if (activeOverlays.has('level')) return;
    assistance.touch(); bombElapsed = 0;
    cancelAnimation();
    state = createState(level);
    cursor = level.steps.length ? 0 : null;
    history = [];
    for (let index = 0; index < target; index += 1) {
        const result = movePig(level, state, level.steps[index].id);
        if (!result.ok || result.state.failed || !sameAction(result.action, level.steps[index])) throw new Error(`第 ${index + 1} 步回放失败`);
        history.push({ state: cloneState(state), cursor });
        state = result.state;
        cursor += 1;
    }
    notice = '';
    noticeKind = '';
    render();
}

function pigArt(pig) {
    const dirMarks = { north: '▲', south: '▼', west: '◀', east: '▶' };
    if (pig.kind === 'elephant') {
        return `<span class="animal-icon" aria-hidden="true">🐘<span class="elephant-dir">${dirMarks[pig.direction] || ''}</span></span>`;
    }
    const horizontal = pig.direction === 'east' || pig.direction === 'west';
    const width = horizontal ? pig.length * 100 : (pig.width || 1) * 100;
    const height = horizontal ? (pig.width || 1) * 100 : pig.length * 100;
    const cx = width / 2, cy = height / 2;
    const dx = pig.direction === 'east' ? 1 : pig.direction === 'west' ? -1 : 0;
    const dy = pig.direction === 'south' ? 1 : pig.direction === 'north' ? -1 : 0;
    const hx = cx + dx * (width / 2 - 31), hy = cy + dy * (height / 2 - 31);
    const tx = cx - dx * (width / 2 - 10), ty = cy - dy * (height / 2 - 10);
    const tail = `<path d="M ${tx} ${ty} q ${-dx * 7 - dy * 7} ${-dy * 7 + dx * 7} ${-dx * 3} ${-dy * 3}" fill="none" stroke="#d98784" stroke-width="3" stroke-linecap="round"/>`;
    const ears = dx
        ? `<ellipse cx="${hx - dx * 12}" cy="${hy - 22}" rx="8" ry="6" fill="#f39d98" stroke="#ce7d78" stroke-width="2"/><ellipse cx="${hx - dx * 12}" cy="${hy + 22}" rx="8" ry="6" fill="#f39d98" stroke="#ce7d78" stroke-width="2"/>`
        : `<ellipse cx="${hx - 22}" cy="${hy - dy * 12}" rx="6" ry="8" fill="#f39d98" stroke="#ce7d78" stroke-width="2"/><ellipse cx="${hx + 22}" cy="${hy - dy * 12}" rx="6" ry="8" fill="#f39d98" stroke="#ce7d78" stroke-width="2"/>`;
    const eyeX = dx ? hx + dx * 6 : hx, eyeY = dy ? hy + dy * 6 : hy;
    const eyes = dx
        ? `<circle cx="${eyeX}" cy="${eyeY - 10}" r="3.6"/><circle cx="${eyeX}" cy="${eyeY + 10}" r="3.6"/>`
        : `<circle cx="${eyeX - 10}" cy="${eyeY}" r="3.6"/><circle cx="${eyeX + 10}" cy="${eyeY}" r="3.6"/>`;
    const snoutX = hx + dx * 19, snoutY = hy + dy * 19;
    const snout = `<ellipse cx="${snoutX}" cy="${snoutY}" rx="${dx ? 6 : 9}" ry="${dx ? 9 : 6}" fill="#f49492" stroke="#cc7673" stroke-width="2"/>`;
    const rope = pig.kind === 'rope' ? Array.from({ length: state.remainingScissors }, (_, i) => {
        const offset = (i - (state.remainingScissors - 1) / 2) * 15;
        const [x1, y1, x2, y2] = horizontal
            ? [cx + offset, cy - 33, cx + offset, cy + 33]
            : [cx - 33, cy + offset, cx + 33, cy + offset];
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#397aa9" stroke-width="8" stroke-linecap="round"/>`;
    }).join('') : '';
    const spring = pig.kind === 'spring' ? [-14, 0, 14].map(offset => (horizontal
        ? `<ellipse cx="${cx + offset}" cy="${cy}" rx="6" ry="33" fill="none" stroke="#2c6eb5" stroke-width="6"/><ellipse cx="${cx + offset}" cy="${cy}" rx="6" ry="33" fill="none" stroke="#85c7ff" stroke-width="2"/>`
        : `<ellipse cx="${cx}" cy="${cy + offset}" rx="33" ry="6" fill="none" stroke="#2c6eb5" stroke-width="6"/><ellipse cx="${cx}" cy="${cy + offset}" rx="33" ry="6" fill="none" stroke="#85c7ff" stroke-width="2"/>`
    )).join('') : '';
    const lockRemaining = pig.kind === 'lock' ? Math.max(0, pig.unlockAfter - state.exitCount) : 0;
    const lock = lockRemaining ? `<rect x="${cx - 23}" y="${cy - 20}" width="46" height="40" rx="9" fill="#edb83f" stroke="#a66b22" stroke-width="3"/><text x="${cx}" y="${cy + 10}" text-anchor="middle" font-size="26" font-weight="bold" fill="white">${lockRemaining}</text>` : '';
    const scissors = pig.kind === 'scissors' ? `<text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="46">✂️</text>` : '';
    const bomb = pig.kind === 'bomb' ? `<rect x="${cx - 22}" y="${cy - 22}" width="44" height="44" rx="10" fill="#b44332" stroke="#6d2319" stroke-width="3"/><text x="${cx}" y="${cy + 10}" text-anchor="middle" font-size="28" font-weight="bold" fill="white">${pig.bombCount}</text>` : '';
    const timerBomb = pig.kind === 'timer_bomb' ? `<rect x="${cx - 26}" y="${cy - 18}" width="52" height="36" rx="9" fill="#2b2628" stroke="#c83728" stroke-width="3"/><text x="${cx}" y="${cy + 8}" text-anchor="middle" font-size="21" font-weight="900" fill="#ff5b45">${pig.timerSeconds}s</text>` : '';
    return `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true">${tail}${ears}<ellipse cx="${cx}" cy="${cy}" rx="${width / 2 - 9}" ry="${height / 2 - 9}" fill="#f6a7a3" stroke="#ce7d79" stroke-width="3"/><ellipse cx="${hx}" cy="${hy}" rx="27" ry="27" fill="#fac0b7" stroke="#d4837d" stroke-width="3"/>${snout}<g fill="#4d2e28">${eyes}</g>${rope}${spring}${scissors}${lock}${bomb}${timerBomb}</svg>`;
}

function render() {
    assistance.update(level, state);
    const helper = assistance.getState();
    $('pauseButton').disabled = state.failed || state.pigs.every(p => p.gone) && !state.ducks.length;
    const remaining = state.pigs.filter(pig => !pig.gone).length;
    const hasSteps = level.steps.length > 0;
    const expected = !hasSteps || cursor === null ? null : level.steps[cursor];

    // 两种提示共用一个目标，避免自动目标与参考目标不同时在二维棋盘上同时高亮。
    const hintId = helper.hintId ?? (hasSteps && ui.hint.checked && expected ? expected.id : null);

    if (!view3d) {
        const fragment = document.createDocumentFragment();
        const backdrop = document.createElement('div');
        backdrop.className = 'board-backdrop';
        backdrop.style.setProperty('--cols', level.columns);
        backdrop.style.setProperty('--rows', level.rows);
        fragment.append(backdrop);

        for (const [x, y] of state.ducks) {
            const duck = document.createElement('span');
            duck.className = 'duck';
            duck.style.left = `${100 * x / level.columns}%`;
            duck.style.top = `${100 * y / level.rows}%`;
            duck.style.width = `${100 / level.columns}%`;
            duck.style.height = `${100 / level.rows}%`;
            duck.textContent = '🐤';
            duck.setAttribute('aria-label', '小鸭');
            fragment.append(duck);
        }
        for (const cage of level.cages || []) {
            if (state.exitCount >= cage.unlockAfter) continue;
            for (const [x, y] of cage.cells) {
                const cell = document.createElement('span');
                cell.className = 'cage-cell';
                cell.style.left = `${100 * x / level.columns}%`;
                cell.style.top = `${100 * y / level.rows}%`;
                cell.style.width = `${100 / level.columns}%`;
                cell.style.height = `${100 / level.rows}%`;
                fragment.append(cell);
            }
            const centerX = cage.cells.reduce((sum, cell) => sum + cell[0], 0) / cage.cells.length;
            const centerY = cage.cells.reduce((sum, cell) => sum + cell[1], 0) / cage.cells.length;
            const [labelX, labelY] = cage.cells.reduce((best, cell) =>
                Math.hypot(cell[0] - centerX, cell[1] - centerY) < Math.hypot(best[0] - centerX, best[1] - centerY) ? cell : best);
            const label = document.createElement('span');
            label.className = 'cage-count';
            label.style.left = `${100 * (labelX + 0.5) / level.columns}%`;
            label.style.top = `${100 * (labelY + 0.5) / level.rows}%`;
            label.textContent = String(cage.unlockAfter - state.exitCount);
            label.setAttribute('aria-label', `铁笼还需 ${label.textContent} 只小羊离场`);
            fragment.append(label);
        }
        for (const pig of state.pigs) {
            if (pig.gone) continue;
            const horizontal = pig.direction === 'east' || pig.direction === 'west';
            const button = document.createElement('button');
            const hinted = hintId === pig.id;
            button.type = 'button';
            button.className = `pig${hinted ? ' hinted' : ''}`;
            button.dataset.pigId = pig.id;
            button.style.left = `${100 * pig.x / level.columns}%`;
            button.style.top = `${100 * pig.y / level.rows}%`;
            button.style.width = `${100 * (horizontal ? pig.length : (pig.width || 1)) / level.columns}%`;
            button.style.height = `${100 * (horizontal ? (pig.width || 1) : pig.length) / level.rows}%`;
            const locked = pig.kind === 'lock' && state.exitCount < pig.unlockAfter;
            button.disabled = state.failed || locked || (pig.kind === 'rope' && state.remainingScissors > 0);
            const label = pig.kind === 'bomb'
                ? `炸弹羊 ${pig.id}，剩余 ${pig.bombCount} 次`
                : pig.kind === 'timer_bomb'
                    ? `计时炸弹羊 ${pig.id}，限时 ${pig.timerSeconds} 秒`
                    : pig.kind === 'spring'
                        ? `弹簧羊 ${pig.id}`
                        : `${pig.kind === 'elephant' ? '小象' : pig.kind === 'scissors' ? '剪刀羊' : pig.kind === 'rope' ? '绳子羊' : pig.kind === 'lock' ? '锁羊' : '小羊'} ${pig.id}${locked ? `，锁还剩 ${pig.unlockAfter - state.exitCount}` : pig.kind === 'rope' && state.remainingScissors > 0 ? '，绳子未解开' : ''}`;
            button.setAttribute('aria-label', label);
            button.innerHTML = pigArt(pig) + (hinted ? '<span class="hint-arrow" aria-hidden="true">▼</span><span class="hint-hand" aria-hidden="true">👆</span>' : '');
            button.addEventListener('click', () => apply(pig.id));
            fragment.append(button);
        }
        ui.board.replaceChildren(fragment);
    }

    ui.remaining.textContent = `剩余 ${remaining} 只`;
    const lock = state.pigs.find(pig => pig.kind === 'lock' && !pig.gone);
    ui.rope.textContent = lock
        ? (state.exitCount < lock.unlockAfter ? `🔒 还需 ${lock.unlockAfter - state.exitCount} 只` : '🔓 锁已解开')
        : level.id === 40
            ? '🔓 锁已解开'
            : level.id === 1
                ? '🐾 新手引导 · 点击滑出'
                : state.remainingScissors
                    ? `✂ 还需 ${state.remainingScissors} 把剪刀`
                    : '✂ 绳子已全部解开';
    if (level.cages?.length) ui.rope.textContent = level.cages.map(cage => `铁笼 ${Math.max(0, cage.unlockAfter - state.exitCount)}`).join(' · ');
    if (level.pigs.some(pig => pig.kind === 'bomb')) ui.rope.textContent = `💣 剩余 ${state.pigs.filter(pig => pig.kind === 'bomb' && !pig.gone).length} 只`;
    if (level.pigs.some(pig => pig.kind === 'timer_bomb') && !lock && !level.cages?.length && !level.pigs.some(pig => pig.kind === 'bomb')) {
        ui.rope.textContent = `⏱ 计时炸弹 ${state.pigs.filter(pig => pig.kind === 'timer_bomb' && !pig.gone).length} 只`;
    }
    const won = !state.failed && remaining === 0 && state.ducks.length === 0;
    const guideText = helper.message || (!won && !state.failed && level.id === 1
        ? (cursor === 0 || cursor === 1
            ? (noticeKind === 'warn'
                ? '👆 请先点击手势指引的高亮小羊'
                : cursor === 0
                    ? '👆 点击高亮小羊向前移动'
                    : '👆 继续点击下一只畅通的小羊')
            : noticeKind === 'warn'
                ? '前面有其他小羊挡住了，先点前方畅通的小羊'
                : '')
        : '');
    const showGuideHand = Boolean(hintId !== null && !won && !state.failed);
    if (ui.guideBanner) {
        ui.guideBanner.hidden = !guideText;
        ui.guideBanner.textContent = guideText;
    }
    ui.modeBadge.hidden = hasSteps;
    ui.step.textContent = !hasSteps ? '自由试玩（无参考步骤）' : cursor === null ? '自由游玩中' : cursor === level.steps.length ? '步骤已完成' : `下一步 · ${cursor + 1} / ${level.steps.length}`;
    ui.progress.textContent = !hasSteps ? '仅支持手动点击与撤回' : cursor === null ? '已偏离参考步骤' : `${cursor} / ${level.steps.length}`;
    ui.status.textContent = state.failed
        ? '炸弹爆炸，请撤回一步或重新开始。'
        : helper.message || notice || (!hasSteps ? '本关暂无官方参考步骤，可直接点击任意可移动小羊尝试（支持撤回与重开）。' : cursor === null ? '拖动进度条可回到参考步骤。' : ui.hint.checked ? '提示标记下一只小羊，支持键盘 ←/→ 步进、Z 撤回。' : '点击小羊自由操作，或使用步骤按钮。');
    ui.status.className = `status${state.failed || noticeKind === 'warn' ? ' is-warn' : remaining === 0 && !state.ducks.length ? ' is-ok' : ''}`;
    ui.slider.max = level.steps.length;
    ui.slider.disabled = !hasSteps;
    ui.hint.disabled = !hasSteps;
    if (hasSteps && cursor !== null) ui.slider.value = cursor;
    ui.previous.disabled = history.length === 0;
    ui.undo.disabled = history.length === 0;
    ui.next.disabled = !hasSteps || state.failed || cursor === null || cursor >= level.steps.length;
    ui.win.hidden = !won;
    ui.failure.hidden = !state.failed;

    if (view3d) {
        view3d.sync({
            level,
            state,
            hintId,
            ui: {
                levelId: String(level.id),
                levelTitle: customLevel ? level.title : '',
                campaign,
                customLevel,
                playing,
                remaining,
                ropeText: ui.rope.textContent,
                stepText: ui.step.textContent,
                progressText: ui.progress.textContent,
                statusText: ui.status.textContent,
                statusKind: state.failed || noticeKind === 'warn' ? 'warn' : won ? 'ok' : '',
                ruleText: $('ruleText').textContent,
                hintChecked: ui.hint.checked,
                autoHint: helper.hintId !== null,
                hintDisabled: ui.hint.disabled,
                hasSteps,
                cursor,
                totalSteps: level.steps.length,
                canPrev: !ui.previous.disabled,
                canNext: !ui.next.disabled,
                canUndo: !ui.undo.disabled,
                won,
                failed: state.failed,
                freeMode: !hasSteps,
                show2dControls,
                guideText,
                // 仅有「调整位置」建议时没有明确目标，不借用参考步骤中的另一只羊。
                guideTarget: guideText ? (helper.message ? helper.hintId : hintId) : null,
                showGuideHand
            }
        });
        syncGuidePortrait();
    }
    saveProgress();
}

// 关卡导航只更新运行中目标；地址栏仍表示用户最初打开的链接。
async function fetchLevel(id, selectedCampaign, signal) {
    if (!SUPPORTED_LEVELS.includes(String(id))) throw new Error('该关卡暂未开放');
    const response = await fetch(`./${selectedCampaign === 'original' ? 'original/' : ''}level-${id}.json?v=20261126c`, { signal });
    if (!response.ok) throw new Error('关卡数据加载失败，请重新选关');
    const next = await response.json();
    next.steps ||= [];
    verifyPlan(next);
    return next;
}

function updateLevelPresentation() {
    const id = String(level.id), pos = customLevel ? -1 : SUPPORTED_LEVELS.indexOf(id);
    ui.prevLevel.disabled = pos <= 0;
    ui.nextLevel.disabled = customLevel || pos >= SUPPORTED_LEVELS.length - 1;
    ui.board.style.aspectRatio = `${level.columns} / ${level.rows}`;
    ui.board.style.setProperty('--cols', level.columns);
    ui.board.style.setProperty('--rows', level.rows);
    $('levelNumber').textContent = customLevel ? '自定义' : id;
    $('levelSelect').value = customLevel ? '' : id;
    document.title = customLevel ? `${level.title} · 迷途咩` : `迷途咩 · ${campaign === 'original' ? '原版' : '新版'}第 ${id} 关`;
    $('campaignName').textContent = customLevel ? level.title : `${campaign === 'original' ? '原版' : '新版'}关卡`;
    const rules = [
        ['spring', '弹簧羊遇阻会弹回原位'], ['bomb', '数字炸弹碰撞减一，归零爆炸'],
        ['timer_bomb', '计时炸弹可在场内停靠并带有限时提示'], ['lock', '离场累计到锁计数后解锁'],
        ['scissors', '剪刀羊离场逐根解开绳索'], ['rope', '剪刀羊离场逐根解开绳索']
    ].filter(([kind]) => level.pigs.some(p => p.kind === kind)).map(([, text]) => text);
    if (level.cages?.length) rules.push('小羊离场减少铁笼计数，归零打开');
    $('ruleText').textContent = rules.length ? `${[...new Set(rules)].join('；')}。支持撤回与重开。`
        : '小羊沿朝向滑到阻挡前或离开棋盘；点击、撤回和步骤回放使用同一套规则。';
}

function adjacentLevel(offset) {
    if (customLevel) return;
    const id = SUPPORTED_LEVELS[SUPPORTED_LEVELS.indexOf(String(level.id)) + offset];
    if (id) return goLevel(id);
}

function switchCampaign() {
    const next = campaign === 'original' ? 'variant' : 'original';
    const saved = readPreference(`pig3d.level.${next}`, customLevel ? '1' : String(level.id));
    return goLevel(SUPPORTED_LEVELS.includes(saved) ? saved : '1', { campaign: next });
}

// 只在同标签页刷新时使用内部目标；打开新的外链仍遵守链接优先级。
function readInternalTarget(checkpoint) {
    try {
        if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') {
            sessionStorage.removeItem(NAVIGATION_KEY);
            return null;
        }
        const target = JSON.parse(sessionStorage.getItem(NAVIGATION_KEY));
        if (target?.url !== location.href || checkpoint?.customMap || !checkpoint) return null;
        if (target.campaign !== checkpoint.campaign || target.id !== checkpoint.levelId) return null;
        return checkpoint;
    } catch (_) { return null; }
}

async function goLevel(id, extra = {}, action = 'play') {
    // 显式二维模式切换仍是独立显示入口，普通切关不走这条兼容路径。
    if (extra.view) {
        const url = new URL(location.href);
        if (id !== null) { url.hash = ''; url.searchParams.set('level', id); url.searchParams.set('campaign', campaign); }
        url.searchParams.set('view', extra.view);
        queueLaunch(url.toString(), action); location.assign(url.toString()); return;
    }
    const request = ++levelRequest;
    levelAbort?.abort();
    const controller = new AbortController(); levelAbort = controller;
    const selectedCampaign = extra.campaign || campaign;
    setBusy('level', true);
    try {
        const next = await fetchLevel(String(id), selectedCampaign, controller.signal);
        if (request !== levelRequest) return;
        function commit() {
            cancelAnimation(); gameDialogs.close();
            document.getElementById('levelIntro')?.close();
            assistance.dispose(); assistance = makeAssistance();
            level = next; campaign = selectedCampaign; customLevel = false;
            state = createState(level); cursor = level.steps.length ? 0 : null;
            history = []; notice = ''; noticeKind = ''; restored = false; lastSavedState = '';
            bombElapsed = 0; lastTick = performance.now();
            updateLevelPresentation();
            try { sessionStorage.setItem(NAVIGATION_KEY, JSON.stringify({ url: location.href, campaign, id: String(level.id) })); } catch (_) {}
            // 提交新地图与存档，入场期间保持 level busy，介绍在物件完全出现后再显示。
            enterGame({ intro: false });
        }
        if (view3d) await view3d.transitionLevel(next, { signal: controller.signal, onSwap: commit });
        else {
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            await animateDomTransition([ui.board], { signal: controller.signal, phase: 'out', reduced, scale: true });
            if (request !== levelRequest) return;
            commit();
            await animateDomTransition([ui.board, document.querySelector('.topbar')], { signal: controller.signal, reduced, scale: true });
        }
        if (request === levelRequest) showLevelIntro(level, campaign, setBusy);
    } catch (error) {
        if (request !== levelRequest || error.name === 'AbortError') return;
        notice = error.message; noticeKind = 'warn'; updateLevelPresentation(); render();
        if (!playing) startup.ready({ canResume: true, problem: notice });
    } finally {
        if (request === levelRequest) { levelAbort = null; setBusy('level', false); }
    }
}

function toggle2dControls() {
    show2dControls = !show2dControls;
    document.body.classList.toggle('show-2d-controls', show2dControls);
    try { localStorage.setItem('pig3d.show2dControls', show2dControls ? '1' : '0'); } catch (_) {}
    render();
}

async function start() {
    try {
        const params = new URLSearchParams(location.search);
        startup.update(0, '正在读取旅途记录…');
        const shared = new URLSearchParams(location.hash.slice(1)).get('map');
        const explicitTarget = shared !== null || params.has('level') || params.has('campaign');
        let checkpoint = null, progressProblem = '';
        try { checkpoint = parseCheckpoint(readPreference(PROGRESS_KEY, ''), SUPPORTED_LEVELS); }
        catch (_) { progressProblem = '旅途记录暂时无法恢复，可以从关卡起点重新出发。'; }
        const internalTarget = !launchIntent ? readInternalTarget(checkpoint) : null;
        const savedTarget = internalTarget || (!explicitTarget && !launchIntent ? checkpoint : null);
        const selectedCampaign = internalTarget?.campaign || params.get('campaign') || savedTarget?.campaign || readPreference('pig3d.campaign', 'variant');
        campaign = selectedCampaign === 'original' ? 'original' : 'variant';
        customLevel = !internalTarget && (shared !== null || Boolean(savedTarget?.customMap));
        const legacyLevel = readPreference(`pig3d.level.${campaign}`, '');
        const id = customLevel ? '0' : internalTarget?.levelId || params.get('level') || savedTarget?.levelId || legacyLevel || '1';
        if (!customLevel && !SUPPORTED_LEVELS.includes(id)) throw new Error(`暂时只有第 ${SUPPORTED_LEVELS.join('、')} 关`);
        ui.prevLevel.addEventListener('click', () => adjacentLevel(-1));
        ui.nextLevel.addEventListener('click', () => adjacentLevel(1));
        $('levelSelect').addEventListener('change', event => goLevel(event.target.value));

        if (customLevel) level = shared !== null ? decodeMap(shared) : savedTarget.customMap;
        else level = await fetchLevel(id, campaign);
        startup.update(1, '正在校验牧场地图…');
        level.steps ||= [];
        verifyPlan(level);
        updateLevelPresentation();
        state = createState(level);
        cursor = level.steps.length ? 0 : null;
        if (!launchIntent) {
            try {
                const resume = restoreCheckpoint(level, checkpoint, campaign, customLevel);
                if (resume) { state = resume.state; cursor = resume.cursor; restored = true; }
            } catch (error) { progressProblem = error.message + '，可以从本关起点继续。'; }
        }
        await startup.artworkReady;
        startup.update(2, '正在搭建牧场场景…');
        // 默认启用 3D 模式；URL 含 ?view=2d 或 WebGL 不可用时回退原 2D 视图。
        const want2d = params.get('view') === '2d';
        if (!want2d && ui.scene3d) {
            try {
                const mod = await import('./3d/view.mjs?v=20261226g');
                const actionHandlers = {
                    pause: togglePause,
                    next: () => { if (level.steps.length && cursor !== null && cursor < level.steps.length && !ui.next.disabled) apply(level.steps[cursor].id); },
                    previous: () => { if (!ui.previous.disabled) undo(); },
                    undo: () => { if (!ui.undo.disabled) undo(); },
                    reset: () => seek(0),
                    seek: target => { if (level.steps.length) seek(Math.max(0, Math.min(level.steps.length, Number(target) || 0))); },
                    hint: () => { if (!ui.hint.disabled) { ui.hint.checked = !ui.hint.checked; render(); } },
                    level: nextId => { if (SUPPORTED_LEVELS.includes(String(nextId))) goLevel(String(nextId)); },
                    prevLevel: () => adjacentLevel(-1),
                    nextLevel: () => adjacentLevel(1),
                    campaign: switchCampaign,
                    editor: () => { if (!activeOverlays.has('level')) workshop.openEditor(); },
                    debug: () => { if (!activeOverlays.has('level')) workshop.openDebug(); },
                    toggle2dControls: () => toggle2dControls(),
                    view2d: () => goLevel(customLevel ? null : String(level.id), { view: '2d' })
                };
                view3d = await mod.createView3D({
                    container: ui.scene3d,
                    level,
                    levels: SUPPORTED_LEVELS,
                    onPick: apply,
                    onAction: (name, payload) => actionHandlers[name]?.(payload)
                });
                view3d.setPaused(true);
                document.body.classList.add('mode-3d');
                guide3d = view3d.guideBanner;
                try {
                    show2dControls = localStorage.getItem('pig3d.show2dControls') === '1';
                    document.body.classList.toggle('show-2d-controls', show2dControls);
                } catch (_) {}
            } catch (error) {
                console.warn('3D 视图初始化失败，已自动回退 2D 模式', error);
                view3d = null;
            }
        }

        workshop = createWorkshop({ getLevel: () => level, getCampaign: () => campaign, onCampaign: switchCampaign,
            onPlay: url => {
                queueLaunch(url);
                // 同一分享地图的 fragment 不变时，assign 不触发初始化；显式重载才能重新试玩。
                if (url === location.href) location.reload();
                else location.assign(url);
            }, onBusy: setBusy, sceneHost: ui.scene3d, getGameSurface: () => view3d?.getSurface(),
            onExit: () => { if (!playing) startup.showMenu(); }, getReturnLabel: () => playing ? '返回游戏' : '返回菜单' });
        $('pauseButton').addEventListener('click', togglePause);
        $('workshopButton').addEventListener('click', () => { if (!activeOverlays.has('level')) workshop.openMenu(); });

        ui.slider.addEventListener('input', event => seek(Number(event.target.value)));
        ui.previous.addEventListener('click', undo);
        ui.undo.addEventListener('click', undo);
        ui.next.addEventListener('click', () => { if (level.steps.length && cursor !== null && cursor < level.steps.length) apply(level.steps[cursor].id); });
        ui.hint.addEventListener('change', render);
        $('resetButton').addEventListener('click', () => seek(0));
        $('winReset').addEventListener('click', () => seek(0));
        $('failureReset').addEventListener('click', () => seek(0));
        $('failureUndo').addEventListener('click', undo);
        document.addEventListener('keydown', event => {
            if (event.defaultPrevented) return;
            const editable = event.target?.isContentEditable || ['SELECT', 'INPUT', 'TEXTAREA'].includes(event.target?.tagName);
            if (!editable && !event.repeat && ['p', 'escape'].includes(event.key.toLowerCase())) {
                if (gameDialogs.getMode() === 'pause' || canRunGame()) { event.preventDefault(); togglePause(); return; }
            }
            if (activeOverlays.size || view3d?.hasOverlay() || document.querySelector('dialog[open]')) return;
            const hudButton = event.target?.tagName === 'BUTTON' && event.target.closest('.game-hud');
            if (!hudButton && ['SELECT', 'INPUT', 'TEXTAREA', 'BUTTON'].includes(event.target?.tagName)) return;
            if (event.key === 'ArrowRight' && !ui.next.disabled) ui.next.click();
            else if (event.key === 'ArrowLeft' && !ui.previous.disabled) ui.previous.click();
            else if ((event.key === 'z' || event.key === 'Z') && !ui.undo.disabled) undo();
            else if (event.key === 'r' || event.key === 'R') seek(0);
            else if ((event.key === 'h' || event.key === 'H') && !ui.hint.disabled) { ui.hint.checked = !ui.hint.checked; render(); }
            else if ((event.key === 'm' || event.key === 'M') && view3d) view3d.toggleMusic();
            else if ((event.key === 'v' || event.key === 'V') && view3d) view3d.resetCamera();
            else if ((event.key === 'c' || event.key === 'C') && view3d) toggle2dControls();
        });
        // 同一调度累计可操作时间；暂停和后台时间不补扣，也不启动额外计时器。
        document.addEventListener('click', event => {
            if (!canRunGame() || event.target.closest('#startupScreen,#gameDialog')) return;
            if (guide3d && !guide3d.hidden && view3d.isCameraDragClick(event)) return;
            if (event.target.closest('.app,#scene3d')) assistance.touch();
        }, true);
        document.addEventListener('visibilitychange', () => {
            assistance.touch(); lastTick = performance.now();
            if (activeAnimation) {
                if (document.hidden || activeOverlays.size) activeAnimation.pause();
                else activeAnimation.play();
            }
        });
        const timerInterval = setInterval(() => {
            const now = performance.now(), elapsed = now - lastTick; lastTick = now;
            const interactive = Boolean(canRunGame() && !moving);
            syncGuidePortrait(interactive);
            assistance.tick(elapsed, { interactive: interactive && !view3d?.isAnimating(), freePlay: !isForcedTutorial() });
            if (!interactive || activeOverlays.size) return;
            bombElapsed += elapsed;
            const seconds = Math.floor(bombElapsed / 1000);
            if (!seconds) return;
            bombElapsed %= 1000;
            const timers = state.pigs.filter(p => !p.gone && p.kind === 'timer_bomb');
            if (!timers.length) return;
            for (const pig of timers) pig.timerSeconds = Math.max(0, (Number(pig.timerSeconds) || 0) - seconds);
            if (timers.some(pig => pig.timerSeconds <= 0)) {
                state.failed = true;
                notice = '计时炸弹时间到爆炸，请撤回一步或重新开始。';
                noticeKind = 'warn';
            }
            render();
        }, 250);
        window.addEventListener('beforeunload', () => { saveProgress(); clearInterval(timerInterval); });
        render();
        startup.update(3, '正在点亮牧场…');
        if (view3d) await view3d.ready;
        else await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        window.__pigGame = { getAssistance: () => structuredClone(assistance.getState()), getState: () => ({ level: structuredClone(level), state: cloneState(state), cursor, campaign, customLevel, playing, paused: activeOverlays.size > 0, dialog: gameDialogs.getMode(), moving }) };
        const targetName = customLevel ? level.title : `${campaign === 'original' ? '原版' : '新版'} · 第 ${id} 关`;
        startup.ready({ canResume: explicitTarget || Boolean(checkpoint) || SUPPORTED_LEVELS.includes(legacyLevel),
            description: restored ? `继续上次旅途：${targetName}` : `牧场已就绪 · ${targetName}`, problem: progressProblem, auto: Boolean(launchIntent) });
        if (launchIntent) enterGame();
    } catch (error) {
        startup.fail(error);
        ui.status.textContent = error.message;
        ui.board.setAttribute('aria-label', '关卡加载失败');
        ui.next.disabled = true;
        ui.previous.disabled = true;
        ui.undo.disabled = true;
    }
}
start();
