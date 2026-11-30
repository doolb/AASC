import { createWatercolorLibrary } from './ui-watercolor.mjs?v=20261126i';
// 纸面、颜料与彩墨分别建模；连续场景相位只改变合成权重，日夜纸面保持缓存。
const SEASONS = {
    spring: { paper: '#fff2df', control: '#ffe9db', ink: '#365735', label: '#8b414c', primary: '#b9546d', position: '0% 0%' },
    summer: { paper: '#def2f1', control: '#d5edf0', ink: '#174f59', label: '#225570', primary: '#247d87', position: '100% 0%' },
    autumn: { paper: '#ffe9d4', control: '#ffded0', ink: '#652c46', label: '#85444c', primary: '#c45154', position: '0% 100%' },
    winter: { paper: '#ebebfa', control: '#dcdaf6', ink: '#4c3b76', label: '#574382', primary: '#8660b9', position: '100% 100%' }
};
const WEATHER = { sunny: ['#fff1d5', .025], cloudy: ['#c8dce9', .07], rain: ['#bcc8e1', .13] };
// 程序纸面的明暗边界，用于给普通小字预留真实颜料反差，而非只检查纯色底。
const NIGHT_INKS = { spring: '#d8ffe0', summer: '#ccf7f4', autumn: '#ffe0db', winter: '#dcffe4' };
const TIMES = ['morning', 'noon', 'evening', 'night'];
const DEFAULT = { season: 'spring', weather: 'sunny', timeSlot: 'noon', dayPhase: .25 };
const clamp = (x, low = 0, high = 1) => Math.max(low, Math.min(high, x));
const rgb = value => value.match(/[a-f\d]{2}/gi).map(n => parseInt(n, 16));
const mix = (a, b, t) => a.map((n, i) => n * (1 - t) + b[i] * t);
const hex = value => '#' + value.map(n => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
const luminance = value => value.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
export const contrast = (a, b) => { const x = luminance(rgb(a)), y = luminance(rgb(b)); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
const readable = (ink, paper, target = 4.5, light = false) => {
    let value = rgb(ink); const end = light ? [255, 255, 255] : [0, 0, 0];
    for (let i = 0; i < 128 && contrast(hex(value), paper) < target; i++) value = mix(value, end, .08);
    return hex(value);
};
const rgba = (color, alpha) => `rgba(${color.map(Math.round).join(',')},${alpha.toFixed(6)})`;
// 黄昏纸面接近中间明度时，连续增强同色纸面覆层，给深/浅彩墨留足对比；纸纹不会切换身份。
function paperReadability(surface, night, wash, washAlpha) {
    // 沿用既有纸纹明暗边界；夜纸的偏蓝上界可保留彩墨，避免灰色估计把文字过度推白。
    const sourceLow = mix([189, 189, 189], [25, 25, 25], night);
    const sourceHigh = mix([255, 255, 255], [100, 122, 160], night);
    const flat = mix(surface, wash, washAlpha), light = luminance(flat) < Math.sqrt(.05 * 1.05) - .05;
    const edge = light ? sourceHigh : sourceLow, limit = light ? '#ffffff' : '#000000';
    const background = opacity => hex(mix(mix(edge, surface, opacity), wash, washAlpha));
    const ratio = opacity => Math.min(contrast(limit, background(opacity)), contrast(limit, hex(flat)));
    let opacity = (20 + 31 * night) / 255;
    if (ratio(opacity) < 4.56) {
        let low = opacity, high = 1;
        for (let i = 0; i < 20; i++) { const mid = (low + high) / 2; if (ratio(mid) >= 4.56) high = mid; else low = mid; }
        opacity = high;
    }
    const worst = background(opacity);
    const reference = light ? (luminance(rgb(worst)) > luminance(flat) ? worst : hex(flat))
        : (luminance(rgb(worst)) < luminance(flat) ? worst : hex(flat));
    return { light, opacity, reference, target: Math.min(4.8, contrast(limit, reference) - .01) };
}
export function normalizeEnvironment(input = {}) {
    const season = Object.prototype.hasOwnProperty.call(SEASONS, input.season) ? input.season : DEFAULT.season;
    const weather = Object.prototype.hasOwnProperty.call(WEATHER, input.weather) ? input.weather : DEFAULT.weather;
    const slot = TIMES.includes(input.timeSlot) ? input.timeSlot : DEFAULT.timeSlot;
    const raw = Number.isFinite(input.dayPhase) ? input.dayPhase : TIMES.indexOf(slot) / 4;
    const phase = ((raw % 1) + 1) % 1;
    return { season, weather, dayPhase: phase, timeSlot: TIMES[Math.floor(((phase + .125) % 1) * 4)] };
}
export function resolveTheme(input) {
    const env = normalizeEnvironment(input), s = SEASONS[env.season], w = WEATHER[env.weather];
    const position = env.dayPhase * 4, index = Math.floor(position), weight = (1 - Math.cos(position % 1 * Math.PI)) / 2;
    const night = index === 2 ? weight : index === 3 ? 1 - weight : 0;
    const lights = ['#f4bcc8', '#fff5de', '#d6aac8', '#243867'];
    const light = mix(rgb(lights[index]), rgb(lights[(index + 1) % 4]), weight);
    const tints = ['#ffe9d5', '#fff9ea', '#f5d3d8', '#d4d9f4'];
    const dayPaper = mix(mix(rgb(s.paper), rgb(w[0]), w[1]), mix(rgb(tints[index]), rgb(tints[(index + 1) % 4]), weight), .045);
    const nightPaper = mix(mix(rgb('#293c75'), rgb(s.ink), .06), rgb(w[0]), w[1] * .18);
    const surfaceRgb = mix(dayPaper, nightPaper, night);
    const control = hex(mix(mix(rgb(s.control), rgb(w[0]), w[1]), mix(rgb(s.control), rgb('#d2ddf4'), .7), night));
    const washAlpha = (env.weather === 'rain' ? 56 : env.weather === 'cloudy' ? 46 : 36) / 255 * (1 - night);
    const washColor = mix(rgb(w[0]), light, env.weather === 'sunny' ? .7 : .3);
    const surface = hex(mix(surfaceRgb, washColor, washAlpha));
    const readablePaper = paperReadability(surfaceRgb, night, washColor, washAlpha);
    const { light: lightInk, reference, target } = readablePaper;
    const ink = readable(lightInk ? NIGHT_INKS[env.season] : s.ink, reference, target, lightInk);
    let muted = readable(lightInk ? '#d6f4ee' : s.label, reference, target, lightInk);
    if (muted === ink) {
        const candidate = rgb(muted);
        for (const channel of [2, 0, 1]) {
            const changed = [...candidate]; changed[channel] = clamp(changed[channel] + (lightInk ? -1 : 1), 0, 255);
            if (contrast(hex(changed), reference) >= 4.5 && contrast(hex(changed), surface) >= 4.5) { muted = hex(changed); break; }
        }
    }
    const heading = ink;
    const controlInk = readable(hex(mix(rgb(s.label), rgb('#4c3c78'), night)), control, 5);
    const accent = s.primary, onAccent = '#fff4da';
    const dial = (day, midnight) => hex(mix(rgb(day), rgb(midnight), night));
    const tokens = {
        '--neo-surface': surface, '--neo-inset': control, '--neo-control-surface': control, '--neo-control-ink': controlInk,
        '--neo-text': ink, '--neo-muted': muted, '--neo-heading': heading, '--neo-label': muted, '--neo-accent': accent, '--neo-on-accent': onAccent,
        '--neo-selected': hex(mix(rgb(control), rgb(accent), .12)), '--neo-danger': readable(lightInk ? '#ffe4d8' : '#8b3045', reference, target, lightInk),
        '--neo-hover': hex(mix(rgb(control), rgb('#fff8e9'), .25)), '--neo-accent-hover': hex(mix(rgb(accent), rgb('#432b54'), .12)),
        '--neo-border': hex(mix(rgb(control), rgb(controlInk), .2)), '--neo-edge': '#fff9e4',
        '--neo-shadow': `0 9px 18px ${rgba(mix(rgb('#82664c'), rgb('#17234c'), night), (51 + 51 * night) / 255)}, inset 0 2px 2px #fff7e3aa`,
        '--neo-control-shadow': `0 5px 7px ${rgba(mix(rgb('#8a6153'), rgb('#1a285d'), night), (61 + 41 * night) / 255)}, inset 0 2px 3px #fff9e4cc, inset 0 -2px 3px #8c64621f`,
        '--neo-inset-shadow': 'inset 0 3px 6px #6f686b45, 0 2px 3px #fff9e4aa',
        '--neo-paper-veil': rgba(surfaceRgb, readablePaper.opacity), '--neo-control-veil': control + 'b8', '--neo-primary-veil': accent + '33',
        '--neo-night-mix': String(night), '--neo-paper-position': s.position, '--neo-primary-position': s.position,
        '--neo-control-position': s.position,
        '--neo-dial-ink': dial(s.ink, '#3c4972'),
        '--neo-dial-a': dial(hex(mix(rgb(control), rgb('#f6cac4'), .38)), '#c6dff5'),
        '--neo-dial-b': dial(hex(mix(rgb(control), rgb('#fce7bf'), .4)), '#d9cff4'),
        '--neo-dial-c': dial(hex(mix(rgb(control), rgb('#e4c8da'), .45)), '#ccd2f1'),
        '--neo-dial-d': dial(hex(mix(rgb(control), rgb('#c6e1d2'), .48)), '#c0e2f1'),
        '--neo-weather-wash': rgba(washColor, washAlpha)
    };
    return { env, tokens, key: `${env.season}:${env.weather}:${env.dayPhase}`, textureKey: `${env.season}:${env.weather}`, night: night > .5, nightMix: night, paperColor: surfaceRgb };
}
const materials = createWatercolorLibrary();
const textureBindings = new WeakMap();
let failed = false;
function paint(element, theme) {
    for (const [name, value] of Object.entries(theme.tokens)) element.style.setProperty(name, value);
    const bindingKey = theme.textureKey;
    try {
        if (textureBindings.get(element) !== bindingKey) {
            const paper = materials.get(theme.env.season, theme.env.weather);
            element.style.setProperty('--watercolor-texture', paper.day);
            element.style.setProperty('--watercolor-night-texture', paper.night);
            const css = globalThis.CSS;
            const standard = 'cross-fade(var(--watercolor-texture), var(--watercolor-night-texture) calc(var(--neo-night-mix) * 100%))';
            const webkit = '-webkit-cross-fade(var(--watercolor-texture), var(--watercolor-night-texture), var(--neo-night-mix))';
            const blending = css?.supports('background-image', '-webkit-cross-fade(url(a), url(b), 0.5)') ? webkit
                : css?.supports('background-image', 'cross-fade(url(a), url(b) 50%)') ? standard : 'var(--watercolor-texture)';
            element.style.setProperty('--watercolor-blended', blending);
            element.dataset.paperBlend = blending === webkit ? 'webkit' : blending === standard ? 'standard' : 'solid';
            element.style.setProperty('--control-texture', paper.day);
            element.style.setProperty('--primary-texture', paper.primary);
            textureBindings.set(element, bindingKey);
        }
    } catch (_) {
        failed = true; textureBindings.delete(element); element.dataset.paperBlend = 'solid';
        for (const name of ['--watercolor-texture', '--watercolor-night-texture', '--watercolor-blended', '--control-texture', '--primary-texture']) element.style.setProperty(name, 'none');
    }
    if (element.dataset.paperBlend === 'solid') element.style.setProperty('--neo-paper-veil', rgba(theme.paperColor, 1));
    element.dataset.themeKey = theme.key; element.dataset.themeSeason = theme.env.season;
    element.dataset.themeWeather = theme.env.weather; element.dataset.themeTime = theme.env.timeSlot;
    element.dataset.uiMaterial = 'watercolor-neumorphism';
}

let baseTheme = resolveTheme(DEFAULT), currentKey = '';
const overrides = new Map();
function commit() {
    const theme = [...overrides.values()].at(-1) || baseTheme;
    if (currentKey === theme.key) return;
    paint(document.documentElement, theme); currentKey = theme.key;
}
export function initializeUiTheme() { commit(); }
export function setGameTheme(input) { baseTheme = resolveTheme(input); commit(); }
export function acquireUiTheme(input) {
    const id = Symbol('环境主题'); overrides.set(id, resolveTheme(input)); commit();
    return { update(next) { if (!overrides.has(id)) return; overrides.set(id, resolveTheme(next)); commit(); },
        release() { if (overrides.delete(id)) commit(); } };
}
export function paintLocalTheme(element, input) { paint(element, resolveTheme(input)); }
// 仅返回计数与规范化状态，供自测观察缓存和所有权；不会暴露大体积纹理字符串。
export function getThemeState() {
    return { key: currentKey, baseKey: baseTheme.key, overrides: overrides.size, ...materials.stats(), failed, material: 'watercolor-neumorphism' };
}
