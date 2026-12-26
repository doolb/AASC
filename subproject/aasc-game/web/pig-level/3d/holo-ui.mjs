// 游戏界面统一使用原生 DOM，新拟态材质由 ui-theme.css 提供；主画布只负责游戏世界。
import { animateDomTransition } from './level-transition.mjs?v=20261127b';
import { populateEnvironmentDial } from '../ui-components.mjs?v=20261126i';
import { setGameTheme } from '../ui-theme.mjs?v=20261127c';
import { SEASONS, WEATHERS, SEASON_LABELS, WEATHER_LABELS } from './presets.mjs?v=20261126c';
import { TIME_SLOTS, TIME_LABELS } from './environment.mjs?v=20261126c';

export function createHoloUI({ host = document.body, levels, levelId, onAction = () => {}, onEnvChange = () => {},
    onTimeSlot = () => {}, onQualityChange = () => {}, onAudioToggle = () => {}, onTimeToggle = () => {}, onCamReset = () => {}, onLayout = () => {} }) {
    const root = document.createElement('div');
    root.className = 'game-hud'; root.dataset.uiTheme = 'soft-neumorphism';
    root.setAttribute('aria-label', '游戏操作');
    root.innerHTML = [
        '<div class="hud-header-stack"><section class="hud-top neo-surface"><h1 class="hud-level-title" data-ui="level-title"></h1><div class="hud-navigation"></div><div class="hud-meta"><span data-ui="remain"></span><span data-ui="mech"></span></div></section><button data-ui="pause" class="hud-pause">⏸ 暂停</button></div>',
        '<section class="hud-bottom neo-surface"><p data-ui="status" class="hud-status" role="status"></p><div class="hud-actions"></div><div class="hud-progress"><input data-ui="slider" type="range" min="0" value="0" aria-label="参考步骤进度"><span data-ui="progress"></span></div></section>',
        '<p data-ui="guide-banner" class="hud-guide" role="status" hidden><span data-ui="guide-text" class="neo-surface"></span></p>'
    ].join('');
    const byName = new Map(), commands = new Map(), listeners = [];
    let disposed = false, visible = true, settingsOpen = false, levelPickerOpen = false, resultOpen = false;
    let lastUi = { levelId: String(levelId), remaining: 0, ropeText: '', statusText: '', stepText: '准备开始',
        progressText: '0 / 0', hasSteps: true, cursor: 0, totalSteps: 0, hintChecked: true, hintDisabled: false,
        canPrev: false, canNext: false, canUndo: false, won: false, failed: false, season: 'spring',
        weather: 'sunny', timeSlot: 'morning', quality: 'auto', timeCycle: true, music: true, sfx: true };
    let themeStamp = -1;
    let dayStamp = '', returnFocus = null, lastResultKey = '', viewWidth = innerWidth, viewHeight = innerHeight;
    const register = el => { if (el.dataset.ui) byName.set(el.dataset.ui, el); return el; };
    root.querySelectorAll('[data-ui]').forEach(register);
    const guideBanner = byName.get('guide-banner');
    let guideBounds = null;
    function listen(target, name, fn, options) { target.addEventListener(name, fn, options); listeners.push(() => target.removeEventListener(name, fn, options)); }
    function button(name, label, fn, parent, cls = '') {
        const el = document.createElement('button'); el.type = 'button'; el.dataset.ui = name; el.textContent = label;
        el.className = cls; register(el); commands.set(name, fn); parent.append(el); return el;
    }
    function text(name, value) { const el = byName.get(name), next = String(value ?? ''); if (el.textContent !== next) el.textContent = next; }
    function disabled(name, value) { const el = byName.get(name); if (el.disabled !== Boolean(value)) el.disabled = Boolean(value); }
    function pressed(name, value) { const el = byName.get(name), next = String(Boolean(value)); if (el.getAttribute('aria-pressed') !== next) el.setAttribute('aria-pressed', next); }
    function modal(name, title, closeName) {
        const dialog = document.createElement('dialog'); dialog.className = 'neo-dialog hud-dialog'; dialog.dataset.ui = name;
        const header = document.createElement('header'), heading = document.createElement('h2');
        heading.dataset.ui = name === 'settingsBg' ? 'settings-title' : name === 'pickerBg' ? 'picker-title' : 'modal-title';
        heading.id = 'hud-' + heading.dataset.ui; heading.textContent = title; register(heading);
        dialog.setAttribute('aria-labelledby', heading.id); header.append(heading);
        if (closeName) button(closeName, '关闭', () => closeDialog(dialog), header, 'neo-close');
        dialog.append(header); root.append(dialog); register(dialog);
        listen(dialog, 'cancel', event => { event.preventDefault(); if (dialog !== result) closeDialog(dialog); });
        listen(dialog, 'click', event => { if (event.target === dialog && dialog !== result) {
            const r = dialog.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeDialog(dialog);
        } });
        return dialog;
    }
    function closeDialog(dialog, restore = true) {
        if (dialog.open) dialog.close();
        if (dialog === settings) settingsOpen = false;
        if (dialog === picker) levelPickerOpen = false;
        if (dialog === result) resultOpen = false;
        if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    }
    function openDialog(dialog, trigger = null) {
        for (const current of [settings, picker, result]) if (current !== dialog) closeDialog(current, false);
        returnFocus = trigger || document.activeElement;
        if (!dialog.open && visible) dialog.showModal();
        settingsOpen = dialog === settings; levelPickerOpen = dialog === picker; resultOpen = dialog === result;
    }
    const nav = root.querySelector('.hud-navigation'), actions = root.querySelector('.hud-actions');
    button('level-prev', '上关', () => onAction('prevLevel'), nav);
    button('level-picker', '第 ' + levelId + ' 关', () => { openDialog(picker, byName.get('level-picker')); centerCurrentLevel(); }, nav);
    button('level-next', '下关', () => onAction('nextLevel'), nav);
    button('settings-toggle', '设置', () => openDialog(settings, byName.get('settings-toggle')), nav);
    commands.set('pause', () => onAction('pause'));
    for (const [name, label, action] of [['previous', '上步', 'previous'], ['next', '下步', 'next'], ['undo', '撤回', 'undo'], ['hint', '提示', 'hint'], ['reset', '重开', 'reset']]) {
        button(name, label, () => onAction(action), actions);
    }
    const settings = modal('settingsBg', '环境与设置', 'settings-close');
    const content = document.createElement('div'); content.className = 'hud-settings-content'; settings.append(content);
    const environment = document.createElement('div'), system = document.createElement('div');
    environment.className = system.className = 'hud-settings-column'; content.append(environment, system);
    const clock = document.createElement('div'); clock.className = 'hud-clock-summary';
    clock.innerHTML = '<div data-ui="clock-dial" class="environment-dial" role="group" aria-label="环境时钟：外圈时段，中圈天气，内圈季节"><div class="dial-marker" aria-hidden="true"><i></i></div></div><strong data-ui="clock-label"></strong><p>外圈时段 · 中圈天气 · 内圈季节</p>';
    environment.append(clock); clock.querySelectorAll('[data-ui]').forEach(register);
    const dial = byName.get('clock-dial');
    populateEnvironmentDial(dial, (name, prefix, value) => button(name, '', () => {
        const callbacks = { time: () => onTimeSlot(value), weather: () => onEnvChange('weather', value), season: () => onEnvChange('season', value) };
        callbacks[prefix]();
    }, dial));
    button('clock-cycle', '流', onTimeToggle, clock, 'dial-flow').setAttribute('aria-label', '切换天光流动');
    function group(label, items, parent) {
        const field = document.createElement('fieldset'), legend = document.createElement('legend'), row = document.createElement('div');
        legend.textContent = label; row.className = 'hud-segments'; row.style.setProperty('--segment-count', items.length);
        field.append(legend, row); parent.append(field);
        for (const [name, caption, fn] of items) button(name, caption, fn, row);
    }
    group('画质', [['auto', '自动'], ['high', '高'], ['medium', '中'], ['low', '低']].map(([q, label]) => ['quality-' + q, label, () => onQualityChange(q)]), system);
    group('声音', [['music', '音乐', () => onAudioToggle('music')], ['sfx', '音效', () => onAudioToggle('sfx')]], system);
    group('时间与视角', [['time-cycle', '天光流动', () => onTimeToggle()], ['cam-reset', '复位视角', () => onCamReset()]], system);
    group('显示', [['toggle-2d-controls', '辅助控件', () => onAction('toggle2dControls')], ['view-2d', '二维模式', () => onAction('view2d')]], system);
    group('关卡与创作', [['campaign-toggle', '切换原版', () => onAction('campaign')],
        ['environment-debug', '四格环境', () => { closeDialog(settings, false); onAction('debug'); }],
        ['map-editor', '地图编辑', () => { closeDialog(settings, false); onAction('editor'); }]], system);
    const picker = modal('pickerBg', '选择关卡', 'picker-close');
    const levelList = document.createElement('div'); levelList.className = 'hud-level-list'; levelList.setAttribute('aria-label', '关卡列表');
    picker.append(levelList);
    levels.forEach((id, index) => button('pick-' + index, String(id), () => { closeDialog(picker, false); onAction('level', String(id)); }, levelList));
    const pager = document.createElement('footer'); pager.className = 'hud-picker-footer'; picker.append(pager);
    button('picker-prev', '向前浏览', () => levelList.scrollBy({ top: -180, behavior: motion() }), pager);
    button('picker-next', '向后浏览', () => levelList.scrollBy({ top: 180, behavior: motion() }), pager);
    const result = modal('modalBg', '旅途完成');
    const resultText = document.createElement('p'); resultText.dataset.ui = 'modal-text'; register(resultText); result.append(resultText);
    const resultActions = document.createElement('div'); resultActions.className = 'game-dialog-actions'; result.append(resultActions);
    button('modal-btn1', '再玩一次', () => { closeDialog(result, false); onAction(lastUi.failed ? 'undo' : 'reset'); }, resultActions);
    button('modal-btn2', '下一关', () => { closeDialog(result, false); onAction(lastUi.failed ? 'reset' : 'nextLevel'); }, resultActions, 'neo-primary');
    host.append(root);
    // 提示独立于主 WebGL 容器，人物画布和文字共享一个坐标系、一次移动。
    document.body.append(guideBanner);
    function motion() { return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'; }
    function centerCurrentLevel() {
        const index = levels.indexOf(String(lastUi.levelId)), current = byName.get('pick-' + index);
        if (current) levelList.scrollTop = Math.max(0, current.offsetTop - levelList.offsetTop - levelList.clientHeight / 2 + current.offsetHeight / 2);
    }
    listen(root, 'click', event => {
        event.stopPropagation(); const control = event.target.closest('button[data-ui]');
        if (control && !control.disabled) commands.get(control.dataset.ui)?.();
    });
    for (const name of ['pointerdown', 'pointerup', 'pointermove', 'wheel']) listen(root, name, event => event.stopPropagation());
    listen(byName.get('slider'), 'input', event => { if (lastUi.hasSteps) onAction('seek', Number(event.target.value)); });
    function sync(ui) {
        lastUi = { ...lastUi, ...ui };
        const s = lastUi, ended = s.won || s.failed;
        setGameTheme({ season: s.season, weather: s.weather, timeSlot: s.timeSlot, dayPhase: s.dayPhase });
        root.hidden = !visible || s.playing === false;
        if (root.hidden) { for (const dialog of [settings, picker, result]) closeDialog(dialog, false); lastResultKey = ''; }
        text('level-title', s.customLevel ? s.levelTitle || '自定义地图' : '第' + s.levelId + '关');
        byName.get('level-title').title = byName.get('level-title').textContent;
        text('level-picker', '选关');
        text('remain', (s.customLevel ? '自定义' : s.campaign === 'original' ? '原版' : '新版') + ' · 剩余 ' + s.remaining + ' 只'); text('mech', s.ropeText);
        const attached = s.guideTarget != null && Boolean(s.guideText);
        const duplicate = attached && s.statusText === s.guideText;
        text('status', duplicate ? s.stepText : s.statusText || s.stepText); text('progress', s.progressText);
        byName.get('status').dataset.kind = s.statusKind || '';
        // 气泡已有指向动物的尖角，不再同时显示方向固定的手指字符。
        const message = attached ? s.guideText.replace(/^👆\s*/u, '') : s.guideText || '';
        if (byName.get('guide-text').textContent !== message) guideBounds = null;
        text('guide-text', message);
        guideBanner.hidden = root.hidden || !s.guideText || ended;
        guideBanner.classList.toggle('guide-attached', attached);
        if (!attached || guideBanner.hidden) {
            guideBounds = null;
            guideBanner.removeAttribute('data-side');
            guideBanner.style.removeProperty('transform');
            guideBanner.style.removeProperty('max-width');
            root.classList.remove('guide-over-status');
        }
        disabled('pause', ended); disabled('previous', !s.canPrev); disabled('next', !s.canNext); disabled('undo', !s.canUndo);
        disabled('hint', s.hintDisabled); disabled('level-prev', s.customLevel || String(s.levelId) === String(levels[0]));
        disabled('level-next', s.customLevel || String(s.levelId) === String(levels.at(-1)));
        pressed('hint', s.hintChecked);
        const slider = byName.get('slider'); slider.max = Math.max(1, s.totalSteps || 0); slider.disabled = !s.hasSteps;
        if (s.cursor !== null) slider.value = s.cursor;
        for (const [prefix, values, active] of [['season', SEASONS, s.season], ['weather', WEATHERS, s.weather], ['time', TIME_SLOTS, s.timeSlot], ['quality', ['auto', 'high', 'medium', 'low'], s.quality]]) {
            for (const value of values) pressed(prefix + '-' + value, value === active);
        }
        for (const [name, value] of [['music', s.music], ['sfx', s.sfx], ['time-cycle', s.timeCycle], ['toggle-2d-controls', s.show2dControls]]) pressed(name, value);
        text('music', '音乐 · ' + (s.music ? '开' : '关')); text('sfx', '音效 · ' + (s.sfx ? '开' : '关'));
        text('time-cycle', s.timeCycle ? '天光流动' : '固定时段');
        pressed('clock-cycle', s.timeCycle); text('clock-cycle', s.timeCycle ? '流' : '定');
        text('campaign-toggle', '切换' + (s.campaign === 'original' ? '新版' : '原版'));
        text('clock-label', (SEASON_LABELS[s.season] || '') + ' · ' + (WEATHER_LABELS[s.weather] || '') + ' · ' + (TIME_LABELS[s.timeSlot] || ''));
        dial.style.setProperty('--clock-angle', ((Number.isFinite(s.dayPhase) ? s.dayPhase : TIME_SLOTS.indexOf(s.timeSlot) / 4) * 360 - 90) + 'deg');
        for (let i = 0; i < levels.length; i++) {
            const el = byName.get('pick-' + i), active = String(levels[i]) === String(s.levelId);
            const value = active ? 'step' : 'false'; if (el.getAttribute('aria-current') !== value) el.setAttribute('aria-current', value);
        }
        const key = s.failed ? 'failed' : s.won ? 'won' : '';
        if (!key) { if (resultOpen) closeDialog(result, false); lastResultKey = ''; }
        else if (key !== lastResultKey && visible && s.playing !== false) {
            lastResultKey = key; text('modal-title', s.failed ? '这次没能离开' : '这一关，走出来了');
            text('modal-text', s.failed ? '回退一步，或重新开始这一关。' : '小羊们都已安全离开，继续下一段旅途吧。');
            text('modal-btn1', s.failed ? '撤回一步' : '再玩一次'); text('modal-btn2', s.failed ? '重新开始' : '下一关');
            disabled('modal-btn1', s.failed && !s.canUndo); disabled('modal-btn2', !s.failed && (s.customLevel || String(s.levelId) === String(levels.at(-1))));
            openDialog(result);
        }
    }
    function update(_dt, _time, _yaw, phase) {
        // 仅限制提交频率，传给主题的仍是场景实际相位，不再把颜色分成48档。
        const nextStamp = Math.floor(_time * 15);
        if (Number.isFinite(phase) && nextStamp !== themeStamp) {
            themeStamp = nextStamp;
            lastUi.dayPhase = phase;
            lastUi.timeSlot = TIME_SLOTS[Math.floor((((phase + .125) % 1 + 1) % 1) * 4)];
            if (settingsOpen) {
                text('clock-label', (SEASON_LABELS[lastUi.season] || '') + ' · ' + (WEATHER_LABELS[lastUi.weather] || '') + ' · ' + TIME_LABELS[lastUi.timeSlot]);
                for (const slot of TIME_SLOTS) pressed('time-' + slot, slot === lastUi.timeSlot);
            }
            setGameTheme({ season: lastUi.season, weather: lastUi.weather, dayPhase: phase });
        }
        if (!settingsOpen || !Number.isFinite(phase)) return;
        const stamp = String(Math.floor(phase * 1440));
        if (stamp === dayStamp) return; dayStamp = stamp;
        byName.get('clock-dial').style.setProperty('--clock-angle', (phase * 360 - 90) + 'deg');
    }
    function resize(width, height) {
        viewWidth = width || innerWidth; viewHeight = height || innerHeight;
        guideBounds = null;
    }
    // 只在提示尺寸、面板布局或视口改变后重新测量，拖动镜头时不逐帧读取布局。
    function measureGuide(portrait) {
        // 方向判断始终使用常规尺寸。下方窄框的高度不能反过来决定上方能否放下。
        guideBanner.removeAttribute('data-side');
        guideBanner.style.removeProperty('max-width');
        const wide = viewWidth > viewHeight && viewWidth >= 560;
        const header = root.querySelector('.hud-top').getBoundingClientRect();
        const panel = root.querySelector('.hud-bottom').getBoundingClientRect();
        const pause = byName.get('pause').getBoundingClientRect();
        // 当前图集的头部中心在半身画幅约 60% 处，发梢上方约有 5% 的透明留白。
        const headX = portrait ? portrait.offsetLeft + portrait.offsetWidth * 0.6 : guideBanner.offsetWidth / 2;
        const headY = portrait ? portrait.offsetHeight * 0.05 : 0;
        // 矮横屏会缩小半身像，文字框的最小宽度也跟着缩小，保留左右对称的留白。
        const minWidth = portrait ? portrait.offsetWidth + portrait.offsetLeft * 2 : 80;
        const right = wide ? Math.min(header.left, panel.left) - 8 : viewWidth - 8;
        const width = Math.ceil(guideBanner.getBoundingClientRect().width), height = guideBanner.offsetHeight;
        // 狭长视口中，文字在暂停键右侧换成两行通常仍放得下。这里只测一次备用尺寸。
        const besideWidth = Math.min(width, Math.floor(right - pause.right - 6));
        let besideHeight = height;
        if (besideWidth >= minWidth && besideWidth < width) {
            guideBanner.style.maxWidth = besideWidth + 'px';
            besideHeight = guideBanner.offsetHeight;
            guideBanner.style.removeProperty('max-width');
        }
        return {
            width, height, besideWidth, besideHeight, pause, portrait, headX, headY, minWidth,
            left: 8, right,
            top: wide ? 6 : header.bottom + 6,
            bottom: wide ? viewHeight - 8 : panel.top - 6,
            limit: wide ? viewHeight - 8 : root.querySelector('.hud-actions').getBoundingClientRect().top - 6
        };
    }
    function sizeBelow(box, x, space) {
        // 目标在右上角时先让文字换行，只有行数太多会压到动物时才向左扩展。
        const room = Math.min(box.width, Math.max(box.minWidth, Math.floor(box.right - x + box.headX)));
        const last = box.wrap;
        if (last?.room === room && space >= last.min && space < last.max) return last;
        let width = room, max = Infinity;
        guideBanner.style.maxWidth = width + 'px';
        let height = guideBanner.offsetHeight;
        while (height > space && width < box.width) {
            max = height;
            width = Math.min(box.width, Math.ceil(width * 1.3));
            guideBanner.style.maxWidth = width + 'px';
            height = guideBanner.offsetHeight;
        }
        // 同一宽度、同一换行区间内平移相机，直接复用测量结果。
        box.wrap = { room, width: guideBanner.offsetWidth, height, min: width >= box.width ? 0 : height, max };
        return box.wrap;
    }
    function placeGuide(x, y, top, bottom) {
        if (guideBanner.hidden) return;
        if (x < 0 || x > viewWidth || top > viewHeight || bottom < 0) {
            guideBanner.removeAttribute('data-side');
            root.classList.remove('guide-over-status');
            return;
        }
        const first = guideBanner.firstElementChild;
        const portrait = first.tagName === 'CANVAS' && !first.hidden ? first : null;
        if (guideBounds?.portrait !== portrait) guideBounds = measureGuide(portrait);
        const box = guideBounds;
        if (!box.width || !box.height) return;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const below = bottom + 10 - box.headY;
        const besidePause = box.pause.right + 6;
        const underPause = box.pause.bottom + 6;
        const canShift = top - 14 - box.height < underPause && x >= besidePause + 18 &&
            box.besideWidth >= box.minWidth && top - 14 - box.besideHeight >= box.top;
        const widthAbove = canShift ? box.besideWidth : box.width;
        const heightAbove = canShift ? box.besideHeight : box.height;
        const above = top - 14 - heightAbove;
        const centered = clamp(x - widthAbove / 2, canShift ? besidePause : box.left, box.right - widthAbove);
        const edge = centered < besidePause ? Math.max(box.top, underPause) : box.top;
        // 上方用框底的尖角指向动物，下方改以少女头顶为定位点，两个位置都包含完整半身像。
        const flip = above < edge && (below + box.height <= box.limit || y < (edge + box.limit) / 2);
        const side = flip ? 'below' : 'above';
        if (guideBanner.dataset.side !== side) {
            guideBanner.dataset.side = side;
            guideBanner.style.removeProperty('max-width');
            box.wrap = null;
        }
        if (!flip) {
            const maxWidth = widthAbove < box.width ? widthAbove + 'px' : '';
            if (guideBanner.style.maxWidth !== maxWidth) guideBanner.style.maxWidth = maxWidth;
        }
        const { width, height } = flip ? sizeBelow(box, x, box.limit - below) : { width: widthAbove, height: heightAbove };
        const left = Math.round(flip ? clamp(x - box.headX, box.left, box.right - width) : centered);
        const minY = left < besidePause ? Math.max(box.top, underPause) : box.top;
        const row = Math.round(clamp(flip ? below : above, minY, box.limit - height));
        root.classList.toggle('guide-over-status', row + height > box.bottom);
        const tip = Math.round(clamp(x - left, 18, width - 18)) + 'px';
        const motion = 'translate3d(' + left + 'px, ' + row + 'px, 0px)';
        if (guideBanner.style.transform !== motion) guideBanner.style.transform = motion;
        if (guideBanner.style.getPropertyValue('--guide-tip') !== tip) guideBanner.style.setProperty('--guide-tip', tip);
    }
    function rect(el) {
        const target = el.classList.contains('dial-sector') ? el.querySelector('.dial-label') : el;
        const r = target.getBoundingClientRect(), parent = host.getBoundingClientRect();
        return { name: el.dataset.ui, x: r.left - parent.left, y: r.top - parent.top, w: r.width, h: r.height, baseW: r.width };
    }
    function isVisible(el) { return visible && el && !el.closest('[hidden]') && (!el.closest('dialog') || el.closest('dialog').open) && el.getClientRects().length > 0; }
    function getButtonScreen(name) {
        const el = byName.get(name); if (!isVisible(el)) return null;
        if (el.closest('dialog, .hud-top, .hud-bottom')) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = rect(el); return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    }
    function getSettingsBounds() {
        const panel = rect(settings), header = settings.querySelector('header').getBoundingClientRect(), r = settings.getBoundingClientRect();
        const safe = { x: panel.x + 10, y: header.bottom - host.getBoundingClientRect().top, w: panel.w - 20, h: r.bottom - header.bottom - 10 };
        const widgets = Array.from(settings.querySelectorAll('button:not(.neo-close)')).filter(el => {
            const b = rect(el); return b.y >= safe.y && b.y + b.h <= safe.y + safe.h;
        }).map(rect);
        return { panel, safe, title: rect(byName.get('settings-title')), close: rect(byName.get('settings-close')), widgets };
    }
    function getSafeMargins() {
        const size = host.getBoundingClientRect(), top = rect(root.querySelector('.hud-top')), pause = rect(byName.get('pause')), bottom = rect(root.querySelector('.hud-bottom'));
        const width = size.width || viewWidth, height = size.height || viewHeight;
        const landscape = width > height && width >= 560;
        const side = width < 900 ? 248 : Math.min(360, width * .34);
        const styles = getComputedStyle(document.documentElement), inset = edge => parseFloat(styles.getPropertyValue('--game-safe-' + edge)) || 0;
        return landscape ? { top: 72 + inset('top'), bottom: 16 + inset('bottom'), left: 16 + inset('left'), right: Math.max(top.w || side, bottom.w || side) + 28 + inset('right') }
            : { top: top.h ? Math.max(top.y + top.h, pause.y + pause.h) + 12 : 190 + inset('top'), bottom: bottom.h ? height - bottom.y + 12 : 190 + inset('bottom'), left: 16 + inset('left'), right: 16 + inset('right') };
    }
    // DOM 面板处理自身原生事件；场景事件仅需消费模态背景，不再做第二套射线拾取。
    const consumeOverlay = () => settingsOpen || levelPickerOpen || resultOpen;
    // 菜单期间宿主可能尚未显示；首个真实布局到达后再校正取景，控件换行也会更新安全边距。
    const observer = new ResizeObserver(() => {
        guideBounds = null;
        if (!disposed && visible && !root.hidden) onLayout();
    });
    observer.observe(root.querySelector('.hud-top')); observer.observe(root.querySelector('.hud-bottom'));
    sync(lastUi);
    return { ready: Promise.resolve(), sync, resize, update, guideBanner, placeGuide, render() {},
        setTransitioning(value) {
            // 保留选关入口供连续切换；过渡期间关闭设置，避免候选图准备后再改变画质/环境。
            byName.get('settings-toggle').disabled = Boolean(value);
            if (value) for (const dialog of [settings, result]) closeDialog(dialog, false);
        },
        animateLevelChange: (signal, reduced) => animateDomTransition([byName.get('level-title'), root.querySelector('.hud-meta'), root.querySelector('.hud-bottom')], { signal, reduced }),
        handlePointerDown: consumeOverlay, handlePointerMove: consumeOverlay, handlePointerUp: consumeOverlay,
        handleWheel: consumeOverlay, getButtonScreen, getSettingsBounds, getSafeMargins,
        getUiSkinKey: () => 'soft-neumorphism',
        getClockDialSize: () => { const r = rect(byName.get('clock-dial')); return { w: r.w, h: r.h }; },
        hasModalBackdrop: () => resultOpen, hasOpenOverlay: consumeOverlay,
        setVisible(value) {
            visible = Boolean(value); root.hidden = !visible;
            if (!visible) guideBanner.hidden = true;
            if (!visible) { for (const dialog of [settings, picker, result]) closeDialog(dialog, false); lastResultKey = ''; }
            else sync(lastUi);
        },
        dispose() { if (disposed) return; disposed = true; observer.disconnect(); for (const dialog of [settings, picker, result]) closeDialog(dialog, false); listeners.forEach(remove => remove()); guideBanner.remove(); root.remove(); }
    };
}
