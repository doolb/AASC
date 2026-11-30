// 纯程序水彩纸：离屏画布只在季节/天气首次使用时生成，不参与游戏渲染或逐帧更新。
const PROFILES = {
    spring: { night: '#3d587b', paper: '#fff2e1', primary: '#c76c82', dark: '#a94d6b', colors: ['#e995ae', '#a2ba79', '#edbea7'] },
    summer: { night: '#335777', paper: '#e0f2f1', primary: '#388b95', dark: '#246a7c', colors: ['#60b6b6', '#85b9de', '#b4d9c1'] },
    autumn: { night: '#584470', paper: '#ffeadb', primary: '#d4726b', dark: '#b4505c', colors: ['#e9957f', '#a092bc', '#edb97e'] },
    winter: { night: '#40598e', paper: '#eceefa', primary: '#a086cf', dark: '#7959ac', colors: ['#9fc6e4', '#b3a1da', '#d0d8ed'] }
};
const POOLS = [
    [.18, .08, .42, .2, 0], [.82, .13, .4, .28, 2],
    [.04, .74, .42, .34, 1], [.43, 1.03, .52, .27, 1], [.99, .86, .27, .39, 0],
    [.96, .49, .2, .38, 2]
];
const rgb = value => value.match(/[a-f\d]{2}/gi).map(n => parseInt(n, 16));
const mix = (a, b, t) => a.map((n, i) => n * (1 - t) + b[i] * t);
const clamp = value => Math.max(0, Math.min(1, value));
const smooth = value => { const t = clamp(value); return t * t * (3 - 2 * t); };
const luminance = c => c.reduce((n, v, i) => n + (v / 255 <= .04045 ? v / 3294.6 : ((v / 255 + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i], 0);
function seeded(key) {
    let seed = 2166136261;
    for (const c of key) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
    return () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
}
function field(random) {
    const grid = Float32Array.from({ length: 64 * 64 }, () => random());
    return (x, y) => {
        const ix = Math.floor(x), iy = Math.floor(y), tx = smooth(x - ix), ty = smooth(y - iy);
        const at = (dx, dy) => grid[((iy + dy) & 63) * 64 + ((ix + dx) & 63)];
        return (at(0, 0) * (1 - tx) + at(1, 0) * tx) * (1 - ty) + (at(0, 1) * (1 - tx) + at(1, 1) * tx) * ty;
    };
}
function createPaper(profile, weather, night, primary, key, createCanvas, serialize) {
    const canvas = createCanvas(); canvas.width = primary ? 256 : 384; canvas.height = primary ? 128 : 288;
    const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('水彩纸离屏画布不可用');
    const random = seeded(key + (primary ? ':pigment' : ':paper')), noise = field(random);
    const width = canvas.width, height = canvas.height, image = ctx.createImageData(width, height);
    const wet = { sunny: .88, cloudy: 1, rain: 1.18 }[weather];
    const base = rgb(primary ? profile.primary : night ? profile.night : profile.paper);
    const pigments = primary ? [rgb(profile.dark), mix(base, rgb('#fff4e4'), .3), rgb(profile.dark)]
        : night ? [rgb('#243b77'), rgb('#91b7df'), rgb('#ac9cdb')] : profile.colors.map(rgb);
    const pools = primary ? [[.1, .1, .7, .7, 1], [.91, .2, .62, .7, 0], [.28, 1.15, .8, .64, 0]] : POOLS;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const u = x / (width - 1), v = y / (height - 1);
        const coarse = noise(u * 7 + 3, v * 7 + 11), medium = noise(u * 19 + 17, v * 19 + 5);
        const fine = noise(u * 61 + 7, v * 61 + 23), tooth = random();
        let color = base;
        for (const [i, pool] of pools.entries()) {
            const [cx, cy, rx, ry, pigment] = pool;
            // 湿边由多尺度扰动形成松散毛边；积色只贴近边缘，不画闭合轮廓线。
            const dx = (u - cx) / (rx * wet), dy = (v - cy) / (ry * wet);
            const edge = 1 - Math.hypot(dx, dy) + (coarse - .5) * .6 + (medium - .5) * .2 + (fine - .5) * .075;
            const coverage = smooth((edge + .035) / .095);
            const tide = Math.exp(-Math.abs(edge) * 48) * .14;
            const watery = .62 + .24 * noise(u * 4 + i * 7, v * 4 + i * 3);
            const concentration = (primary ? .36 : night ? .55 : .47) * watery;
            const opacity = clamp(coverage * concentration + tide) * (.92 + fine * .08);
            color = mix(color, pigments[pigment], opacity);
        }
        // 颗粒聚集在纸牙凹处，细纤维具有方向，避免旧版均匀像素白噪声。
        const grain = (tooth - .5) * (primary ? 9 : 8) + (fine - .5) * 5;
        color = color.map(n => Math.max(0, Math.min(255, n + grain)));
        // 保留颜料色相，在普通小字的可读范围内压缩最深/最亮纸牙。
        const lum = luminance(color), lower = primary ? .08 : night ? .035 : .52, upper = primary ? .245 : night ? .155 : .98;
        if (lum < lower) color = mix(color, [255,255,255], Math.min(.5, (lower - lum) * 1.6));
        if (lum > upper) color = color.map(n => n * Math.sqrt(upper / lum));
        const offset = (y * width + x) * 4;
        image.data[offset] = color[0]; image.data[offset + 1] = color[1]; image.data[offset + 2] = color[2]; image.data[offset + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    const fibers = seeded(key + ':fibers');
    // 短纤维只占很小的明暗反差，远看是纸，近看有自然斜向压纹。
    ctx.lineWidth = .55;
    for (let i = 0; i < (primary ? 950 : 2200); i++) {
        const x = fibers() * width, y = fibers() * height;
        ctx.strokeStyle = i % 2 ? 'rgba(255,249,225,.1)' : 'rgba(52,43,65,.065)';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 1.5 + fibers() * 3, y - .5 - fibers()); ctx.stroke();
    }
    return serialize(canvas);
}
export function createWatercolorLibrary({ createCanvas = () => document.createElement('canvas'), serialize = canvas => `url("${canvas.toDataURL()}")` } = {}) {
    const cache = new Map(); let generated = 0, generationMs = 0;
    return {
        get(season, weather) {
            const key = season + ':' + weather;
            if (cache.has(key)) { const result = cache.get(key); cache.delete(key); cache.set(key, result); return result; }
            const started = performance.now(), profile = PROFILES[season];
            const result = { day: createPaper(profile, weather, false, false, key, createCanvas, serialize), night: createPaper(profile, weather, true, false, key, createCanvas, serialize), primary: createPaper(profile, weather, false, true, key, createCanvas, serialize) };
            cache.set(key, result); if (cache.size > 8) cache.delete(cache.keys().next().value);
            generated++; generationMs += performance.now() - started; return result;
        },
        stats: () => ({ cachedTextures: cache.size, generated, generationMs })
    };
}
