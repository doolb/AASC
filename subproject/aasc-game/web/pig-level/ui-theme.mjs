import { createWatercolorLibrary } from './ui-watercolor.mjs?v=20261126i';
// 参考原图的纸面、颜料与彩墨分别建模；Canvas 材质有界缓存，昼夜复用预生成纸面。
const SEASONS = {
    spring: { paper: '#fff2df', control: '#ffe9db', ink: '#365735', label: '#8b414c', primary: '#b9546d', position: '0% 0%' },
    summer: { paper: '#def2f1', control: '#d5edf0', ink: '#174f59', label: '#225570', primary: '#247d87', position: '100% 0%' },
    autumn: { paper: '#ffe9d4', control: '#ffded0', ink: '#652c46', label: '#85444c', primary: '#c45154', position: '0% 100%' },
    winter: { paper: '#ebebfa', control: '#dcdaf6', ink: '#4c3b76', label: '#574382', primary: '#8660b9', position: '100% 100%' }
};
const WEATHER = { sunny: ['#fff1d5', .025], cloudy: ['#c8dce9', .07], rain: ['#bcc8e1', .13] };
// 程序纸面的明暗边界，用于给普通小字预留真实颜料反差，而非只检查纯色底。
const PAPER_EXTREMES = { spring: '#bdbdbd', summer: '#bdbdbd', autumn: '#bdbdbd', winter: '#bdbdbd' };
const NIGHT_INKS = { spring: '#d8ffe0', summer: '#ccf7f4', autumn: '#ffe0db', winter: '#dcffe4' };
const TIMES = ['morning', 'noon', 'evening', 'night'];
const DEFAULT = { season: 'spring', weather: 'sunny', timeSlot: 'noon', dayPhase: .25 };
const clamp = (x, low = 0, high = 1) => Math.max(low, Math.min(high, x));
const rgb = value => value.match(/[a-f\d]{2}/gi).map(n => parseInt(n, 16));
const mix = (a, b, t) => a.map((n, i) => n * (1 - t) + b[i] * t);
const hex = value => '#' + value.map(n => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
const luminance = value => value.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
export const contrast = (a, b) => { const x = luminance(rgb(a)), y = luminance(rgb(b)); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
const readable = (ink, paper, target = 4.5) => {
    let value = rgb(ink); const end = rgb(luminance(rgb(ink)) < luminance(rgb(paper)) ? '#182b39' : '#effff6');
    for (let i = 0; i < 32 && contrast(hex(value), paper) < target; i++) value = mix(value, end, .1);
    return hex(value);
};
export function normalizeEnvironment(input = {}) {
    const season = Object.hasOwn(SEASONS, input.season) ? input.season : DEFAULT.season;
    const weather = Object.hasOwn(WEATHER, input.weather) ? input.weather : DEFAULT.weather;
    const slot = TIMES.includes(input.timeSlot) ? input.timeSlot : DEFAULT.timeSlot;
    const raw = Number.isFinite(input.dayPhase) ? input.dayPhase : TIMES.indexOf(slot) / 4;
    const phase = Math.floor((((raw % 1) + 1) % 1) * 48) / 48;
    return { season, weather, dayPhase: phase, timeSlot: TIMES[Math.floor(((phase + .125) % 1) * 4)] };
}
export function resolveTheme(input) {
    const env = normalizeEnvironment(input), s = SEASONS[env.season], w = WEATHER[env.weather];
    const position = env.dayPhase * 4, index = Math.floor(position), weight = (1 - Math.cos(position % 1 * Math.PI)) / 2;
    const night = index === 2 ? weight : index === 3 ? 1 - weight : 0;
    const dark = night > .55;
    const dayPaper = mix(mix(rgb(s.paper), rgb(w[0]), w[1]), rgb(['#ffe9d5', '#fff9ea', '#f5d3d8', '#d4d9f4'][index]), .045);
    // 过渡阶段保留浅纸，跨入夜间后用靛蓝纸；控件始终是原图的浅色厚纸。
    const surface = hex(dark ? mix(mix(rgb('#293c75'), rgb(s.ink), .06), rgb(w[0]), w[1] * .18) : dayPaper);
    const control = hex(mix(rgb(s.control), rgb(dark ? '#d2ddf4' : w[0]), dark ? .7 : w[1]));
    const veilAlpha = dark ? 51 / 255 : 20 / 255;
    const washAlpha = dark ? 0 : env.weather === 'rain' ? 56 / 255 : env.weather === 'cloudy' ? 46 / 255 : 36 / 255;
    const lights = ['#f4bcc8', '#fff5de', '#d6aac8', '#243867'];
    const light = mix(rgb(lights[index]), rgb(lights[(index + 1) % 4]), weight);
    const washColor = hex(mix(rgb(w[0]), light, env.weather === 'sunny' ? .7 : .3));
    const pigmentEdge = rgb(dark ? '#647aa0' : PAPER_EXTREMES[env.season]);
    const worstPaper = hex(mix(mix(pigmentEdge, rgb(surface), veilAlpha), rgb(washColor), washAlpha));
    const heading = dark ? NIGHT_INKS[env.season] : s.ink;
    const ink = readable(heading, worstPaper, 4.8);
    const muted = readable(dark ? '#d6f4ee' : s.label, worstPaper, 4.8);
    const controlInk = readable(dark ? '#4c3c78' : s.label, control, 5);
    const accent = s.primary, onAccent = '#fff4da';
    const tokens = {
        '--neo-surface': surface, '--neo-inset': control, '--neo-control-surface': control, '--neo-control-ink': controlInk,
        '--neo-text': ink, '--neo-muted': muted, '--neo-heading': heading, '--neo-label': dark ? NIGHT_INKS[env.season] : s.label, '--neo-accent': accent, '--neo-on-accent': onAccent,
        '--neo-selected': hex(mix(rgb(control), rgb(accent), .12)), '--neo-danger': readable(dark ? '#ffe4d8' : '#8b3045', worstPaper, 4.8),
        '--neo-hover': hex(mix(rgb(control), rgb('#fff8e9'), .25)), '--neo-accent-hover': hex(mix(rgb(accent), rgb('#432b54'), .12)),
        '--neo-border': hex(mix(rgb(control), rgb(controlInk), .2)), '--neo-edge': '#fff9e4',
        '--neo-shadow': `0 9px 18px ${dark ? '#17234c66' : '#82664c33'}, inset 0 2px 2px #fff7e3aa`,
        '--neo-control-shadow': `0 5px 7px ${dark ? '#1a285d66' : '#8a61533d'}, inset 0 2px 3px #fff9e4cc, inset 0 -2px 3px #8c64621f`,
        '--neo-inset-shadow': 'inset 0 3px 6px #6f686b45, 0 2px 3px #fff9e4aa',
        '--neo-paper-veil': surface + (dark ? '33' : '14'), '--neo-control-veil': control + 'b8', '--neo-primary-veil': accent + '33',
        '--neo-paper-position': dark ? '100% 100%' : s.position, '--neo-primary-position': s.position,
        '--neo-control-position': s.position,
        '--neo-dial-ink': dark ? '#3c4972' : s.ink,
        '--neo-dial-a': dark ? '#c6dff5' : hex(mix(rgb(control), rgb('#f6cac4'), .38)),
        '--neo-dial-b': dark ? '#d9cff4' : hex(mix(rgb(control), rgb('#fce7bf'), .4)),
        '--neo-dial-c': dark ? '#ccd2f1' : hex(mix(rgb(control), rgb('#e4c8da'), .45)),
        '--neo-dial-d': dark ? '#c0e2f1' : hex(mix(rgb(control), rgb('#c6e1d2'), .48)),
        '--neo-weather-wash': washColor + (dark ? '00' : env.weather === 'rain' ? '38' : env.weather === 'cloudy' ? '2e' : '24')
    };
    return { env, tokens, key: `${env.season}:${env.weather}:${env.dayPhase}`, textureKey: `${env.season}:${env.weather}`, night: dark };
}
const materials = createWatercolorLibrary();
const textureBindings = new WeakMap();
let failed = false;
function paint(element, theme) {
    for (const [name, value] of Object.entries(theme.tokens)) element.style.setProperty(name, value);
    const bindingKey = theme.textureKey + ':' + theme.night;
    try {
        if (textureBindings.get(element) !== bindingKey) {
            const paper = materials.get(theme.env.season, theme.env.weather);
            element.style.setProperty('--watercolor-texture', theme.night ? paper.night : paper.day);
            element.style.setProperty('--control-texture', paper.day);
            element.style.setProperty('--primary-texture', paper.primary);
            textureBindings.set(element, bindingKey);
        }
    } catch (_) {
        failed = true; textureBindings.delete(element);
        for (const name of ['--watercolor-texture', '--control-texture', '--primary-texture']) element.style.setProperty(name, 'none');
    }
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
