// 批量将第 1～117 关转换为非原版布局：先做整体几何翻转（水平/斜向中心/垂直/对角），再微调若干角色的位置与朝向并通过 engine.mjs 完整重放校验。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createState, movePig, verifyPlan } from '../web/pig-level/engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../web/pig-level');

// 各翻转模式对应的朝向映射表
const FLIP_DIR_TABLE = {
    flipH: { east: 'west', west: 'east', north: 'north', south: 'south' },
    flipV: { east: 'east', west: 'west', north: 'south', south: 'north' },
    flipHV: { east: 'west', west: 'east', north: 'south', south: 'north' },
    flipDiag: { east: 'south', south: 'east', west: 'north', north: 'west' }
};

const OPP_DIR = { east: 'west', west: 'east', north: 'south', south: 'north' };
const ROT_DIRS = { east: 'south', south: 'west', west: 'north', north: 'east' };
const ALL_DIRS = ['north', 'east', 'south', 'west'];

// 确定性伪随机生成器，保证相同关卡多次运行得到一致变体
function seededRandom(seed) {
    let a = (Number(seed) * 2654435761 + 0x9e3779b9) >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), a | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function getPigCells(pig) {
    if (pig.shape) return pig.shape.map(([sx, sy]) => [pig.x + sx, pig.y + sy]);
    const horizontal = pig.direction === 'east' || pig.direction === 'west';
    const len = pig.length || 1;
    const width = pig.width || 1;
    const out = [];
    for (let o = 0; o < len; o++) {
        for (let s = 0; s < width; s++) {
            out.push([pig.x + (horizontal ? o : s), pig.y + (horizontal ? s : o)]);
        }
    }
    return out;
}

function mapPoint(x, y, cols, rows, variant) {
    if (variant === 'flipH') return [cols - 1 - x, y];
    if (variant === 'flipV') return [x, rows - 1 - y];
    if (variant === 'flipHV') return [cols - 1 - x, rows - 1 - y];
    return [y, x]; // flipDiag（仅正方形棋盘使用）
}

// 根据关卡号选择第一阶段整体翻转类型（保留特定测试关的垂直边界/朝向基准，其余轮换水平/斜向/垂直/对角翻转）
function chooseVariant(level) {
    const id = Number(level.id);
    if ([1, 48, 82, 117].includes(id)) return 'flipH';
    const pool = level.columns === level.rows
        ? ['flipHV', 'flipH', 'flipDiag', 'flipV']
        : ['flipHV', 'flipH', 'flipV'];
    return pool[id % pool.length];
}

// 第一阶段：整体棋盘同构翻转
function applyGlobalFlip(level, variant) {
    const cols = level.columns;
    const rows = level.rows;
    const dirMap = FLIP_DIR_TABLE[variant];
    const cloned = structuredClone(level);

    cloned.pigs = cloned.pigs.map(pig => {
        const next = { ...pig, direction: dirMap[pig.direction] };
        if (pig.shape) {
            const mapped = getPigCells(pig).map(([ax, ay]) => mapPoint(ax, ay, cols, rows, variant));
            const minX = Math.min(...mapped.map(p => p[0]));
            const minY = Math.min(...mapped.map(p => p[1]));
            next.x = minX;
            next.y = minY;
            next.shape = mapped.map(([mx, my]) => [mx - minX, my - minY]);
            return next;
        }
        const horizontal = pig.direction === 'east' || pig.direction === 'west';
        const spanX = horizontal ? (pig.length || 1) : (pig.width || 1);
        const spanY = horizontal ? (pig.width || 1) : (pig.length || 1);
        const mappedCorners = [
            mapPoint(pig.x, pig.y, cols, rows, variant),
            mapPoint(pig.x + spanX - 1, pig.y + spanY - 1, cols, rows, variant)
        ];
        next.x = Math.min(mappedCorners[0][0], mappedCorners[1][0]);
        next.y = Math.min(mappedCorners[0][1], mappedCorners[1][1]);
        return next;
    });

    if (Array.isArray(cloned.ducks)) {
        cloned.ducks = cloned.ducks.map(([dx, dy]) => mapPoint(dx, dy, cols, rows, variant));
    }
    if (Array.isArray(cloned.cages)) {
        cloned.cages = cloned.cages.map(cage => ({
            ...cage,
            cells: cage.cells.map(([cx, cy]) => mapPoint(cx, cy, cols, rows, variant))
        }));
    }

    return cloned;
}

// 校验棋盘初始占格不越界、无重叠
function isBoardValid(level) {
    const occupied = new Set();
    for (const pig of level.pigs) {
        const pCells = getPigCells(pig);
        for (const [x, y] of pCells) {
            if (x < 0 || y < 0 || x >= level.columns || y >= level.rows) return false;
            const k = `${x},${y}`;
            if (occupied.has(k)) return false;
            occupied.add(k);
        }
    }
    for (const [dx, dy] of level.ducks || []) {
        if (dx < 0 || dy < 0 || dx >= level.columns || dy >= level.rows) return false;
        if (occupied.has(`${dx},${dy}`)) return false;
        occupied.add(`${dx},${dy}`);
    }
    for (const cage of level.cages || []) {
        for (const [cx, cy] of cage.cells) {
            if (cx < 0 || cy < 0 || cx >= level.columns || cy >= level.rows) return false;
        }
    }
    return true;
}

// 在固定步骤顺序下重新推演每步真实动作并检验是否严格保持通关语义与防短路
function resimulateAndVerify(candidate, origSteps) {
    if (!isBoardValid(candidate)) return null;
    try {
        let state = createState(candidate);
        const newSteps = [];
        for (let i = 0; i < origSteps.length; i++) {
            const expected = origSteps[i];
            const res = movePig(candidate, state, expected.id);
            if (!res.ok || res.state.failed) return null;
            if (res.action.exited !== expected.exited) return null;
            newSteps.push(res.action);
            state = res.state;
        }
        if (!state.pigs.every(p => p.gone) || state.ducks.length) return null;
        const nextLevel = { ...candidate, steps: newSteps };
        verifyPlan(nextLevel);
        return nextLevel;
    } catch (_) {
        return null;
    }
}

// 保护含专项自动化验收断言的关键关卡规则不变
function checkLevelInvariants(id, level, refSteps) {
    if (id === 1) {
        if (level.steps[0]?.id !== 1 || level.steps[1]?.id !== 5) return false;
    }
    if (id === 48) {
        const firstPig = level.pigs.find(p => p.id === level.steps[0]?.id);
        if (!firstPig || firstPig.direction !== 'north') return false;
        const exitDirs = new Set(level.steps.filter(s => s.exited).map(s => level.pigs.find(p => p.id === s.id)?.direction));
        if (exitDirs.size < 4) return false;
    }
    if (id === 82) {
        // 保护第73步（索引72）和第74步炸弹测试断言
        let st = createState(level);
        for (let i = 0; i < 73; i++) {
            const r = movePig(level, st, level.steps[i].id);
            if (!r.ok) return false;
            if (i === 72) {
                const beforeBomb = st.pigs.find(p => p.id === 87)?.bombCount;
                const afterBomb = r.state.pigs.find(p => p.id === 87)?.bombCount;
                if (beforeBomb !== 3 || afterBomb !== 2) return false;
            }
            st = r.state;
        }
        const fail1 = movePig(level, st, 21);
        const fail2 = fail1.ok ? movePig(level, fail1.state, 21) : { ok: false };
        if (!fail2.state?.failed) return false;
    }
    if (id === 117) {
        const p54 = level.pigs.find(p => p.id === refSteps[54]?.id);
        if (!p54 || p54.y !== 0) return false;
    }
    return true;
}

// 获取当前关卡内受铁笼或专项测试保护而禁止挪动位置的猪 ID
function getPinnedIds(level) {
    const pinned = new Set();
    for (const cage of level.cages || []) {
        const set = new Set(cage.cells.map(c => c.join(',')));
        for (const p of level.pigs) {
            if (getPigCells(p).some(c => set.has(c.join(',')))) pinned.add(p.id);
        }
    }
    if (level.id === 1) { pinned.add(1); pinned.add(5); pinned.add(6); }
    if (level.id === 40) {
        for (const p of level.pigs) if (p.kind === 'lock') pinned.add(p.id);
    }
    if (level.id === 48) pinned.add(level.steps[0]?.id);
    if (level.id === 59) {
        for (const p of level.pigs) if (p.kind === 'lock') pinned.add(p.id);
    }
    if (level.id === 82) {
        pinned.add(87); pinned.add(21);
        if (level.steps[72]) pinned.add(level.steps[72].id);
    }
    if (level.id === 117 && level.steps[54]) pinned.add(level.steps[54].id);
    return pinned;
}

// 第二阶段：尝试微调若干角色的位置与朝向，打破纯镜像感并保持严格可解
function fineTunePigs(baseLevel) {
    const origSteps = baseLevel.steps;
    const pinned = getPinnedIds(baseLevel);
    const rng = seededRandom(baseLevel.id * 97 + 13);
    const targetCount = baseLevel.pigs.length <= 12 ? 3 : 5;
    let current = structuredClone(baseLevel);
    const tweaked = [];
    const usedIds = new Set();

    // 生成候选猪顺序（非特殊、未锁定且偏重非首步角色优先）
    const candidates = current.pigs
        .filter(p => !pinned.has(p.id) && !p.shape)
        .map((p, idx) => ({ id: p.id, order: rng() + (idx < 2 ? 0.5 : 0) }))
        .sort((a, b) => a.order - b.order)
        .map(item => item.id);

    const shifts = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];

    // 1. 优先尝试“位置挪动 + 朝向微调”组合，其次尝试“同类双角色互换位置+朝向微调”与单向微调
    for (const pid of candidates) {
        if (tweaked.length >= targetCount) break;
        if (usedIds.has(pid)) continue;
        const pIdx = current.pigs.findIndex(p => p.id === pid);
        if (pIdx < 0) continue;
        const pig = current.pigs[pIdx];
        const dirPool = pig.length === 1 && (pig.width || 1) === 1
            ? [OPP_DIR[pig.direction], ROT_DIRS[pig.direction], pig.direction]
            : [OPP_DIR[pig.direction], pig.direction];

        let applied = false;
        // 1a. 单角色平移 + 翻转朝向（或纯平移）
        for (const nextDir of dirPool) {
            if (applied) break;
            for (const [dx, dy] of shifts) {
                const trial = structuredClone(current);
                trial.pigs[pIdx].x += dx;
                trial.pigs[pIdx].y += dy;
                trial.pigs[pIdx].direction = nextDir;
                const next = resimulateAndVerify(trial, origSteps);
                if (next && checkLevelInvariants(next.id, next, origSteps)) {
                    current = next;
                    usedIds.add(pid);
                    tweaked.push({
                        id: pid,
                        type: nextDir !== pig.direction ? 'move+dir' : 'move',
                        from: [pig.x, pig.y, pig.direction],
                        to: [trial.pigs[pIdx].x, trial.pigs[pIdx].y, nextDir]
                    });
                    applied = true;
                    break;
                }
            }
        }
        if (applied) continue;

        // 1b. 若满棋盘无空位可平移，尝试与同占格大小的普通角色互换位置并调整朝向
        const isHoriz = pig.direction === 'east' || pig.direction === 'west';
        if ((pig.kind || 'normal') === 'normal') {
            for (const partner of current.pigs) {
                if (partner.id === pid || usedIds.has(partner.id) || pinned.has(partner.id)) continue;
                if ((partner.kind || 'normal') !== 'normal' || partner.shape) continue;
                const pHoriz = partner.direction === 'east' || partner.direction === 'west';
                if (pHoriz !== isHoriz || (partner.length || 1) !== (pig.length || 1) || (partner.width || 1) !== (pig.width || 1)) continue;
                const partnerIdx = current.pigs.findIndex(item => item.id === partner.id);
                const dirCombos = [
                    [OPP_DIR[pig.direction], partner.direction],
                    [pig.direction, OPP_DIR[partner.direction]],
                    [OPP_DIR[pig.direction], OPP_DIR[partner.direction]],
                    [pig.direction, partner.direction]
                ];
                for (const [dA, dB] of dirCombos) {
                    const trial = structuredClone(current);
                    const ax = trial.pigs[pIdx].x, ay = trial.pigs[pIdx].y;
                    trial.pigs[pIdx].x = trial.pigs[partnerIdx].x;
                    trial.pigs[pIdx].y = trial.pigs[partnerIdx].y;
                    trial.pigs[pIdx].direction = dA;
                    trial.pigs[partnerIdx].x = ax;
                    trial.pigs[partnerIdx].y = ay;
                    trial.pigs[partnerIdx].direction = dB;
                    const next = resimulateAndVerify(trial, origSteps);
                    if (next && checkLevelInvariants(next.id, next, origSteps)) {
                        current = next;
                        usedIds.add(pid);
                        usedIds.add(partner.id);
                        tweaked.push({
                            id: pid,
                            type: 'swap+dir',
                            with: partner.id,
                            from: [pig.x, pig.y, pig.direction],
                            to: [trial.pigs[pIdx].x, trial.pigs[pIdx].y, dA]
                        });
                        tweaked.push({
                            id: partner.id,
                            type: 'swap+dir',
                            with: pid,
                            from: [partner.x, partner.y, partner.direction],
                            to: [trial.pigs[partnerIdx].x, trial.pigs[partnerIdx].y, dB]
                        });
                        applied = true;
                        break;
                    }
                }
                if (applied) break;
            }
        }
        if (applied) continue;

        // 1c. 保底尝试原地反转或旋转朝向
        const fallbackDirs = ALL_DIRS.filter(d => d !== pig.direction && ((pig.length === 1 && (pig.width || 1) === 1) || d === OPP_DIR[pig.direction]));
        for (const nextDir of fallbackDirs) {
            const trial = structuredClone(current);
            trial.pigs[pIdx].direction = nextDir;
            const next = resimulateAndVerify(trial, origSteps);
            if (next && checkLevelInvariants(next.id, next, origSteps)) {
                current = next;
                usedIds.add(pid);
                tweaked.push({
                    id: pid,
                    type: 'dir',
                    from: [pig.x, pig.y, pig.direction],
                    to: [pig.x, pig.y, nextDir]
                });
                break;
            }
        }
    }

    return { level: current, tweaked };
}

function main() {
    const files = fs.readdirSync(WEB_DIR)
        .filter(f => /^level-\d+\.json$/.test(f))
        .map(f => ({ file: f, id: Number(f.match(/\d+/)[0]) }))
        .filter(item => item.id >= 1 && item.id <= 117)
        .sort((a, b) => a.id - b.id);

    const summary = { total: 0, variants: {}, tweakedSum: 0, minTweaks: Infinity };
    for (const { file, id } of files) {
        const fullPath = path.join(WEB_DIR, file);
        const orig = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        if (orig.evidence?.variant) {
            throw new Error(`第 ${id} 关已包含变体标记 ${orig.evidence.variant}，停止重复变换以免叠加失真`);
        }
        const variant = chooseVariant(orig);
        const flipped = applyGlobalFlip(orig, variant);
        const verifiedFlipped = resimulateAndVerify(flipped, orig.steps);
        if (!verifiedFlipped) {
            throw new Error(`第 ${id} 关全局翻转 ${variant} 后重放校验失败`);
        }
        const { level: finalLevel, tweaked } = fineTunePigs(verifiedFlipped);
        if (!tweaked.length) {
            throw new Error(`第 ${id} 关未找到可保持可解的局部角色微调方案`);
        }
        verifyPlan(finalLevel);

        finalLevel.evidence = {
            ...(orig.evidence || {}),
            status: 'victory_verified',
            stepCount: finalLevel.steps.length,
            variant,
            tweakedPigs: tweaked
        };

        const formatted = id === 1 ? JSON.stringify(finalLevel, null, 2) : JSON.stringify(finalLevel);
        fs.writeFileSync(fullPath, formatted);

        summary.total += 1;
        summary.variants[variant] = (summary.variants[variant] || 0) + 1;
        summary.tweakedSum += tweaked.length;
        summary.minTweaks = Math.min(summary.minTweaks, tweaked.length);
    }
    console.log('Transformed levels 1..117:', JSON.stringify(summary));
}

main();
