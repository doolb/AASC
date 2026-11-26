// 统一水彩新拟态材质：配色是纯数据运算，纹理只按季节/天气生成，不随昼夜逐帧重画。
const SEASONS = {
    spring: ['#d4e4c6', '#70ad83', '#ed9eb5', '#385f48'],
    summer: ['#c0dfd9', '#3caeaa', '#67ace2', '#225d68'],
    autumn: ['#eed7b5', '#df9c4c', '#cf7e6a', '#7c4b31'],
    winter: ['#ced9ed', '#91b3d8', '#b1a2d7', '#4e537b']
};
const WEATHER = { sunny: ['#fff0c4', .12, 1], cloudy: ['#c6cadc', .28, .7], rain: ['#9bbdc9', .34, .48] };
const TIMES = ['morning', 'noon', 'evening', 'night'];
const LIGHT = ['#f7d5bf', '#fff4da', '#d6a7c1', '#252e51'];
// 墨色带有季节色相；次级文字用另一支彩墨，而非把正文简单降低透明度。
const INKS = {
    spring: ['#173f2e', '#344a60', '#e6efc9', '#d6eee9'],
    summer: ['#123e54', '#354a68', '#cfeff0', '#e0e6ff'],
    autumn: ['#57301e', '#603b51', '#ffe0bc', '#f5dce6'],
    winter: ['#303253', '#354c64', '#e7e0ff', '#d6ebfb']
};
const DEFAULT = { season: 'spring', weather: 'sunny', timeSlot: 'noon', dayPhase: .25 };
const clamp = (x, low = 0, high = 1) => Math.max(low, Math.min(high, x));
const rgb = value => value.match(/[a-f\d]{2}/gi).map(n => parseInt(n, 16));
const mix = (a, b, t) => a.map((n, i) => n * (1 - t) + b[i] * t);
const hex = value => '#' + value.map(n => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
const luminance = value => value.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
export const contrast = (a, b) => { const x = luminance(rgb(a)), y = luminance(rgb(b)); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };

export function normalizeEnvironment(input = {}) {
    const season = Object.hasOwn(SEASONS, input.season) ? input.season : DEFAULT.season;
    const weather = Object.hasOwn(WEATHER, input.weather) ? input.weather : DEFAULT.weather;
    const slot = TIMES.includes(input.timeSlot) ? input.timeSlot : DEFAULT.timeSlot;
    const raw = Number.isFinite(input.dayPhase) ? input.dayPhase : TIMES.indexOf(slot) / 4;
    // 量化约 1.875 秒一次的光色，避免连续昼夜给 DOM 带来每帧样式写入。
    const phase = Math.floor((((raw % 1) + 1) % 1) * 48) / 48;
    return { season, weather, dayPhase: phase, timeSlot: TIMES[Math.floor(((phase + .125) % 1) * 4)] };
}

export function resolveTheme(input) {
    const env = normalizeEnvironment(input), season = SEASONS[env.season], weather = WEATHER[env.weather];
    const position = env.dayPhase * 4, index = Math.floor(position), weight = (1 - Math.cos((position % 1) * Math.PI)) / 2;
    const light = mix(rgb(LIGHT[index]), rgb(LIGHT[(index + 1) % 4]), weight);
    const night = index === 2 ? weight : index === 3 ? 1 - weight : 0;
    const paper = mix(rgb(season[0]), rgb(weather[0]), weather[1]);
    const moonPaper = mix(rgb('#252e46'), rgb(weather[0]), weather[1] * .3);
    let surface = mix(mix(paper, light, .22), moonPaper, night * .88);
    const inks = INKS[env.season], dark = night > .55;
    const ink = hex(mix(rgb(inks[dark ? 2 : 0]), rgb(dark ? '#d9e8fa' : '#244452'), WEATHER[env.weather][1] * .2));
    // 交界时段也要预留颜料与纸纹的对比余量，避免中灰表面配深浅字都不够清晰。
    for (let i = 0; i < 40 && contrast(ink, hex(surface)) < (dark ? 11 : 8.5); i++) surface = mix(surface, rgb(dark ? '#151b30' : '#fff8ec'), .08);
    const muted = hex(mix(rgb(inks[dark ? 3 : 1]), rgb(ink), .4));
    let accent = mix(rgb(season[3]), rgb('#bdd5e6'), night * .9);
    const onAccent = contrast('#fff3d1', hex(accent)) > contrast('#243748', hex(accent)) ? '#fff3d1' : '#243748';
    for (let i = 0; i < 24 && contrast(onAccent, hex(accent)) < 7; i++) accent = mix(accent, rgb(onAccent === '#fff3d1' ? '#1a3341' : '#fff8e8'), .08);
    let danger = rgb(night > .55 ? '#ffe8d9' : '#822b36');
    for (let i = 0; i < 32 && contrast(hex(danger), hex(surface)) < 8; i++) danger = mix(danger, rgb(ink), .15);
    const shadow = hex(mix(surface, rgb('#182238'), .26)), highlight = hex(mix(surface, rgb('#ffffff'), .18));
    const tokens = {
        '--neo-surface': hex(surface), '--neo-inset': hex(mix(surface, rgb('#1c2b3b'), .045)),
        '--neo-text': ink, '--neo-muted': muted, '--neo-heading': hex(mix(rgb(ink), rgb(muted), .18)), '--neo-accent': hex(accent), '--neo-on-accent': onAccent,
        '--neo-selected': hex(mix(surface, accent, .16)), '--neo-danger': hex(danger),
        '--neo-hover': hex(mix(surface, rgb(dark ? '#dce4f0' : '#fff7e6'), .09)),
        '--neo-accent-hover': hex(mix(accent, rgb(onAccent === '#fff3d1' ? '#142d3a' : '#fff8e8'), .09)),
        '--neo-border': hex(mix(surface, rgb(ink), .22)), '--neo-edge': hex(mix(surface, rgb('#ffffff'), .36)),
        '--neo-shadow': `7px 7px 17px ${shadow}66, -7px -7px 17px ${highlight}66`,
        '--neo-control-shadow': `3px 3px 7px ${shadow}70, -3px -3px 7px ${highlight}80`,
        '--neo-inset-shadow': `inset 3px 3px 7px ${shadow}99, inset -3px -3px 7px ${highlight}99`
    };
    return { env, tokens, key: `${env.season}:${env.weather}:${env.dayPhase}`, textureKey: `${env.season}:${env.weather}` };
}

// 固定种子使来回切换仍是同一张纸；独立于游戏随机数，不影响天气或地图。
function randomFor(key) {
    let value = 2166136261;
    for (const char of key) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
    return () => { value ^= value << 13; value ^= value >>> 17; value ^= value << 5; return (value >>> 0) / 4294967296; };
}
const textures = new Map();
let paperTexture = null, generated = 0, generationMs = 0, failed = false;
function canvas(width, height) {
    const element = document.createElement('canvas'); element.width = width; element.height = height;
    const context = element.getContext('2d', { willReadFrequently: true }); if (!context) throw new Error('纸纹画布不可用');
    return { element, context };
}
function paper() {
    if (paperTexture) return paperTexture;
    const { element, context } = canvas(192, 192), random = randomFor('mitu-origami-fibers');
    context.fillStyle = '#808080'; context.fillRect(0, 0, 192, 192);
    // 参考折纸纸样的细短纤维，稀疏低反差，而不是逐像素黑白噪点。
    for (let i = 0; i < 3120; i++) {
        context.fillStyle = i % 2 ? 'rgba(255,251,229,.25)' : 'rgba(51,39,27,.14)';
        context.fillRect(random() * 192, random() * 192, 1 + random() * 3, .7 + random() * .5);
    }
    paperTexture = `url("${element.toDataURL()}")`; return paperTexture;
}
function pigment(key) {
    if (textures.has(key)) { const value = textures.get(key); textures.delete(key); textures.set(key, value); return value; }
    const started = performance.now(), [season, weather] = key.split(':'), random = randomFor(key);
    const { element, context: ctx } = canvas(256, 256);
    // 对照生图参考，用连续湿润场形成大块松散洗染；不勾闭合轮廓，避免像迷彩或等高线。
    const wetness = { sunny: .95, cloudy: 1.08, rain: 1.25 }[weather];
    const palette = [rgb(SEASONS[season][1]), mix(rgb(SEASONS[season][2]), rgb(WEATHER[weather][0]), weather === 'sunny' ? .04 : .24)];
    const grid = Float32Array.from({ length: 32 * 32 }, () => random());
    const ease = value => { const t = clamp(value); return t * t * (3 - 2 * t); };
    const noise = (x, y) => {
        const ix = Math.floor(x), iy = Math.floor(y), tx = ease(x - ix), ty = ease(y - iy);
        const sample = (dx, dy) => grid[((iy + dy) & 31) * 32 + ((ix + dx) & 31)];
        const a = sample(0, 0) * (1 - tx) + sample(1, 0) * tx;
        const b = sample(0, 1) * (1 - tx) + sample(1, 1) * tx;
        return a * (1 - ty) + b * ty;
    };
    const pixels = ctx.createImageData(256, 256), scale = 2.8 / wetness;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
        const u = x / 255, v = y / 255, ripple = noise(u * 9 + 5, v * 9 + 11);
        const wet = noise(u * scale + .25 * ripple, v * scale + .2 * ripple) + (ripple - .5) * .11;
        const coverage = ease((wet - .38) / .18), edge = Math.exp(-Math.abs(wet - .42) * 50) * .07;
        const blend = ease((noise(u * 2.4 + 13, v * 2.4 + 19) - .35) / .3);
        const color = mix(palette[0], palette[1], blend), tooth = .78 + .22 * (noise(u * 37, v * 37) * .6 + random() * .4);
        const quiet = .72 + .28 * Math.min(1, Math.hypot(u - .5, v - .5) * 2);
        const alpha = Math.min(72, Math.round((coverage * .32 + edge) * quiet * tooth * 255)), offset = (y * 256 + x) * 4;
        pixels.data[offset] = color[0]; pixels.data[offset + 1] = color[1]; pixels.data[offset + 2] = color[2]; pixels.data[offset + 3] = alpha;
    }
    ctx.putImageData(pixels, 0, 0);
    const image = `url("${element.toDataURL()}")`; textures.set(key, image);
    if (textures.size > 8) textures.delete(textures.keys().next().value);
    generated++; generationMs += performance.now() - started; return image;
}

const textureBindings = new WeakMap();
function paint(element, theme) {
    for (const [name, value] of Object.entries(theme.tokens)) element.style.setProperty(name, value);
    try {
        // 昼夜只写颜色；不反复提交长 PNG 字符串，也不触发纹理解码。
        if (textureBindings.get(element) !== theme.textureKey) {
            element.style.setProperty('--paper-texture', paper());
            element.style.setProperty('--watercolor-texture', pigment(theme.textureKey));
            textureBindings.set(element, theme.textureKey);
        }
    } catch (_) {
        textureBindings.delete(element);
        failed = true; element.style.setProperty('--paper-texture', 'none'); element.style.setProperty('--watercolor-texture', 'none');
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
    return { key: currentKey, baseKey: baseTheme.key, overrides: overrides.size, cachedTextures: textures.size,
        generated, generationMs, failed, material: 'watercolor-neumorphism' };
}
