import { createWatercolorLibrary } from '../../web/pig-level/ui-watercolor.mjs';
import { resolveTheme } from '../../web/pig-level/ui-theme.mjs';

const SEASONS = ['spring', 'summer', 'autumn', 'winter'], WEATHER = ['sunny', 'cloudy', 'rain'], TIMES = ['morning', 'noon', 'evening', 'night'];
const LABELS = { spring: '春', summer: '夏', autumn: '秋', winter: '冬', sunny: '晴', cloudy: '阴', rain: '雨', morning: '早', noon: '中', evening: '晚', night: '夜' };

// 所有界面绘到一张离屏纸面，由主 WebGL Canvas 合成；点击区域与绘制使用相同逻辑像素。
export function createHud({ platform, levels, onAction }) {
    const canvas = platform.createCanvas(), ctx = canvas.getContext('2d');
    const papers = createWatercolorLibrary({ createCanvas: platform.createCanvas, serialize: value => value });
    let buttons = [], page = 0, snapshot, metrics, env, colors, paper, theme, renderOffset = 0, renders = 0;
    const bounds = () => ({ top: metrics.top + 146, bottom: metrics.bottom + 132 });
    function path(x, y, w, h, r = 22) {
        ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
    }
    function panel(x, y, w, h, primary = false, control = false) {
        ctx.save(); ctx.shadowColor = '#302b4a45'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 5;
        path(x, y, w, h, Math.min(22, h / 2)); ctx.fillStyle = colors[primary ? '--neo-accent' : control ? '--neo-control-surface' : '--neo-surface']; ctx.fill();
        ctx.shadowColor = 'transparent'; ctx.clip();
        if (paper) {
            ctx.drawImage(primary ? paper.primary : paper.day, x, y, w, h);
            if (!primary && !control) {
                ctx.save(); ctx.globalAlpha *= theme.nightMix; ctx.drawImage(paper.night, x, y, w, h); ctx.restore();
            }
            ctx.fillStyle = primary ? colors['--neo-primary-veil'] : control ? colors['--neo-control-veil'] : colors['--neo-paper-veil']; ctx.fillRect(x, y, w, h);
            if (!primary && !control) { ctx.fillStyle = colors['--neo-weather-wash']; ctx.fillRect(x, y, w, h); }
        }
        ctx.restore(); ctx.save(); path(x + .8, y + .8, w - 1.6, h - 1.6, Math.min(21, (h - 2) / 2)); ctx.strokeStyle = '#fff8e58c'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
    }
    function text(label, x, y, size = 16, color = colors['--neo-text'], align = 'left', maxWidth) {
        ctx.font = `900 ${size}px ${platform.fontFamily}`; ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillStyle = color;
        if (maxWidth) ctx.fillText(label, x, y, maxWidth); else ctx.fillText(label, x, y);
    }
    function button(label, x, y, w, action, { primary = false, enabled = true, height = 46 } = {}) {
        ctx.save(); if (!enabled) ctx.globalAlpha *= .45; panel(x, y, w, height, primary, true);
        text(label, x + w / 2, y + height / 2, 16, colors[primary ? '--neo-on-accent' : '--neo-control-ink'], 'center', w - 14); ctx.restore();
        buttons.push({ x, y, width: w, height, label, action, enabled });
    }
    function wrapped(value, x, y, width, size = 16, lineHeight = 25) {
        ctx.font = `700 ${size}px ${platform.fontFamily}`;
        let line = '', row = y;
        for (const ch of value) {
            if (ctx.measureText(line + ch).width > width && line) { text(line, x, row, size); line = ''; row += lineHeight; }
            line += ch;
        }
        if (line) text(line, x, row, size);
        return row + lineHeight;
    }
    function clock(x, y) {
        ctx.save(); ctx.translate(x, y);
        [TIMES, WEATHER, SEASONS].forEach((items, ring) => {
            const outer = 42 - ring * 11, inner = outer - 10;
            items.forEach((value, i) => {
                const a = i / items.length * Math.PI * 2 - Math.PI / 2, b = (i + 1) / items.length * Math.PI * 2 - Math.PI / 2;
                ctx.beginPath(); ctx.arc(0, 0, outer, a, b); ctx.arc(0, 0, inner, b, a, true); ctx.closePath();
                ctx.fillStyle = Object.values(env).includes(value) ? colors['--neo-accent'] : ['#f5d5dc', '#f5e6c8', '#c9e6d6'][ring]; ctx.fill();
                const mid = (a + b) / 2, radius = (inner + outer) / 2;
                text(LABELS[value], Math.cos(mid) * radius, Math.sin(mid) * radius, 10, '#513c5d', 'center');
            });
        });
        ctx.restore(); buttons.push({ x: x - 44, y: y - 44, width: 88, height: 88, label: '环境', action: 'environment', enabled: true });
    }
    function render(value, environment, motion = { opacity: 1, offset: 0 }) {
        snapshot = value; env = environment; metrics = platform.metrics();
        const { width: w, height: h, dpr, top, bottom } = metrics;
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h); buttons = [];
        // 切关只在现有离屏Canvas上做透明度和轻微位移，点击坐标同步平移，不依赖DOM动画。
        renderOffset = motion.offset; ctx.save(); ctx.globalAlpha = motion.opacity; ctx.translate(0, renderOffset);
        theme = resolveTheme(env); colors = theme.tokens; renders++;
        try { paper = papers.get(env.season, env.weather); }
        catch (_) { paper = null; }
        const cardW = Math.min(250, w - 124);
        panel(14, top, cardW, 84);
        text('迷途猪', 28, top + 23, 22); text(`第 ${value.level.id} 关 · 新版`, 28, top + 48, 17);
        text(`剩余 ${value.state.pigs.filter(p => !p.gone).length + value.state.ducks.length} 只 · ${value.steps} 步`, 28, top + 69, 14);
        button('Ⅱ 暂停', 14, top + 94, 100, 'pause'); clock(w - 58, top + 44);
        const answerLabel = !value.hasAnswer ? '暂无标准答案' : value.answerUnlocked ? '查看本关答案' : '看广告 · 解锁答案';
        button(answerLabel, 14, h - bottom - 48, Math.max(155, w - 126), 'answer', { primary: true, enabled: value.hasAnswer && !value.pending });
        button('关卡', w - 100, h - bottom - 48, 86, 'levels', { enabled: !value.pending });
        if (value.message) { panel(14, h - bottom - 107, w - 28, 46); text(value.message, w / 2, h - bottom - 84, 14, undefined, 'center', w - 48); }
        if (value.pending) modal('广告正在准备', '完整观看后，可解锁本关的完整标准答案。', []);
        if (value.overlay === 'answer') {
            panel(14, top, w - 28, 90); text('本关标准答案', w / 2, top + 25, 23, undefined, 'center');
            text(`第 ${value.answerCursor} / ${value.level.steps.length} 步 · 不影响当前棋盘`, w / 2, top + 62, 14, undefined, 'center');
            panel(8, h - bottom - 118, w - 16, 118);
            const bw = (w - 52) / 3, y = h - bottom - 72;
            buttons = [];
            button('上一步', 14, y, bw, 'answer-prev', { enabled: value.answerCursor > 0 });
            button('下一步', 26 + bw, y, bw, 'answer-next', { primary: true, enabled: value.answerCursor < value.level.steps.length });
            button('返回游玩', 38 + bw * 2, y, bw, 'close');
        }
        if (value.overlay === 'pause') modal('歇一会儿', '旅途已保存，准备好后继续出发。', [['继续旅途', 'close'], ['重开本关', 'restart'], ['选择关卡', 'levels']]);
        if (['stuck', 'failed'].includes(value.overlay)) modal(value.overlay === 'failed' ? '挑战未完成' : '暂时没有出路', value.canRecover ? '可以免费回退一步一次，或重开本关。' : '本次挑战无法再回退，重开后次数恢复。', [
            ...(value.canRecover ? [['免费回退一步', 'recover']] : []), ['重开本关', 'restart'], ['选择关卡', 'levels']]);
        if (value.overlay === 'won') modal('成功回到牧场', '所有动物都平安离开了！', [['下一关', 'next-level'], ['再玩一次', 'restart'], ['选择关卡', 'levels']]);
        if (value.intro) modal(value.intro.map(item => item.title).join(' · '), value.intro.map(item => item.text).join('\n'), [['出发吧', 'close']]);
        if (value.overlay === 'levels') levelPicker();
        if (value.overlay === 'environment') environmentPicker();
        ctx.restore(); return canvas;
    }
    function modal(title, content, actions) {
        const { width: w, height: h, top, bottom } = metrics;
        ctx.fillStyle = '#22274077'; ctx.fillRect(0, 0, w, h); buttons = [];
        const width = Math.min(390, w - 28), x = (w - width) / 2;
        const size = Math.min(23, (width - 32) / Math.max(8, title.length)), lines = Math.ceil(content.length / Math.max(12, (width - 44) / 16));
        const height = Math.min(h - top - bottom - 12, 110 + lines * 25 + actions.length * 58), y = Math.max(top, (h - height) / 2);
        panel(x, y, width, height); text(title, w / 2, y + 33, size, undefined, 'center', width - 30);
        wrapped(content, x + 22, y + 73, width - 44, 16);
        actions.forEach(([label, action], i) => button(label, x + 20, y + height - (actions.length - i) * 58 - 2, width - 40, action, { primary: i === 0 }));
    }
    function levelPicker() {
        const { width: w, height: h, top, bottom } = metrics;
        ctx.fillStyle = '#26344899'; ctx.fillRect(0, 0, w, h); buttons = [];
        const width = Math.min(430, w - 24), x = (w - width) / 2, y = top;
        panel(x, y, width, h - top - bottom); text('选择关卡', w / 2, y + 30, 23, undefined, 'center');
        const count = Math.min(24, Math.max(6, Math.floor((h - top - bottom - 155) / 58) * 3)), maxPage = Math.ceil(levels.length / count) - 1;
        page = Math.min(page, maxPage);
        levels.slice(page * count, (page + 1) * count).forEach((item, i) => {
            const bw = (width - 48) / 3;
            button(String(item.id), x + 12 + (i % 3) * (bw + 12), y + 62 + Math.floor(i / 3) * 58, bw, { level: item.id }, { primary: item.id === snapshot.level.id });
        });
        const bw = (width - 48) / 3, by = h - bottom - 62;
        button('上一页', x + 12, by, bw, { page: page - 1 }, { enabled: page > 0 });
        button('返回', x + 24 + bw, by, bw, 'close');
        button('下一页', x + 36 + bw * 2, by, bw, { page: page + 1 }, { enabled: page < maxPage });
    }
    function environmentPicker() {
        const { width: w, height: h, top, bottom } = metrics;
        ctx.fillStyle = '#25314c77'; ctx.fillRect(0, 0, w, h); buttons = [];
        const width = Math.min(400, w - 24), x = (w - width) / 2, height = Math.min(400, h - top - bottom), y = (h - height) / 2;
        panel(x, y, width, height); text('牧场环境', w / 2, y + 30, 24, undefined, 'center');
        [[SEASONS, 'season', '四季'], [WEATHER, 'weather', '天气'], [TIMES, 'timeSlot', '时段']].forEach(([items, key, label], row) => {
            const ry = y + 72 + row * 78; text(label, x + 18, ry, 14);
            const bw = (width - 36 - (items.length - 1) * 8) / items.length;
            items.forEach((item, i) => button(LABELS[item], x + 18 + i * (bw + 8), ry + 15, bw, { environment: { [key]: item } }, { primary: env[key] === item }));
        });
        button('返回牧场', x + 18, y + height - 60, width - 36, 'close');
    }
    const allowed = action => !snapshot.transitioning || action === 'levels' || action === 'close' && snapshot.overlay === 'levels'
        || typeof action === 'object' && (action.level !== undefined || action.page !== undefined);
    return { canvas, render, bounds, themeKey: () => theme ? JSON.stringify(theme.tokens) : '',
        diagnostics: () => ({ renders, ...papers.stats(), nightMix: theme?.nightMix, phase: theme?.env.dayPhase, colors: theme?.tokens }),
        controls: () => buttons.map(item => ({ ...item, y: item.y + renderOffset, enabled: item.enabled && allowed(item.action) })),
        tap(x, y) {
            y -= renderOffset;
            const button = [...buttons].reverse().find(item => x >= item.x && x <= item.x + item.width && y >= item.y && y <= item.y + item.height);
            if (!button) return Boolean(snapshot.overlay || snapshot.pending || snapshot.transitioning);
            if (button.enabled && allowed(button.action)) {
                if (typeof button.action === 'object' && 'page' in button.action) { page = button.action.page; onAction('redraw'); }
                else onAction(button.action);
            }
            return true;
        } };
}
