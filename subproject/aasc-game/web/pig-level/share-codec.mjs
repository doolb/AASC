import { normalizeLevel, KINDS, DIRECTIONS } from './level-data.mjs?v=20261125m';

export const MAX_SHARE_LENGTH = 12000;
const MAX_BYTES = 65536;
const MAX_DICTIONARY = 4096;

// LZW 使用双方一致的 256 字节初始字典和最多 4096 项，无浏览器压缩 API 或外部服务依赖。
function compress(bytes) {
    const dictionary = new Map(Array.from({ length: 256 }, (_, i) => [String.fromCharCode(i), i]));
    let word = '', nextCode = 256;
    const output = [];
    const emit = code => {
        while (code >= 128) { output.push((code & 127) | 128); code >>>= 7; }
        output.push(code);
    };
    for (const byte of bytes) {
        const char = String.fromCharCode(byte), candidate = word + char;
        if (dictionary.has(candidate)) { word = candidate; continue; }
        emit(dictionary.get(word));
        if (nextCode < MAX_DICTIONARY) dictionary.set(candidate, nextCode++);
        word = char;
    }
    if (word) emit(dictionary.get(word));
    return Uint8Array.from(output);
}

function decompress(bytes) {
    const dictionary = Array.from({ length: 256 }, (_, i) => String.fromCharCode(i));
    let previous = '', size = 0, index = 0;
    const output = [];
    while (index < bytes.length) {
        let code = 0, shift = 0, byte;
        do {
            if (index >= bytes.length || shift > 7) throw new Error('分享压缩数据已损坏');
            byte = bytes[index++]; code |= (byte & 127) << shift; shift += 7;
        } while (byte & 128);
        const word = dictionary[code] ?? (previous && code === dictionary.length && code < MAX_DICTIONARY ? previous + previous[0] : null);
        if (word === null) throw new Error('分享压缩字典无效');
        size += word.length;
        if (size > MAX_BYTES) throw new Error('分享地图展开后过大');
        output.push(word);
        if (previous && dictionary.length < MAX_DICTIONARY) dictionary.push(previous + word[0]);
        previous = word;
    }
    return Uint8Array.from(output.join(''), char => char.charCodeAt(0));
}

export function encodeMap(input) {
    const level = normalizeLevel(input);
    const payload = [level.title, level.columns, level.rows,
        level.pigs.map(p => [KINDS.indexOf(p.kind), p.x, p.y, p.length, DIRECTIONS.indexOf(p.direction), p.width || 1,
            p.unlockAfter || p.bombCount || p.timerSeconds || 0, p.shape || null]),
        level.ducks, level.cages.map(c => [c.unlockAfter, c.cells])];
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    if (bytes.length > MAX_BYTES) throw new Error('地图数据过大，请减少动物或铁笼占格');
    const compressed = compress(bytes);
    const encoded = `1.${btoa(String.fromCharCode(...compressed)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;
    if (encoded.length > MAX_SHARE_LENGTH) throw new Error('分享链接过长，请缩小地图或减少机关');
    return encoded;
}

export function decodeMap(encoded) {
    if (typeof encoded !== 'string' || encoded.length > MAX_SHARE_LENGTH) throw new Error('分享链接过长');
    if (!/^1\.[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('分享版本不支持或链接已损坏');
    try {
        const raw = encoded.slice(2).replaceAll('-', '+').replaceAll('_', '/');
        const bytes = Uint8Array.from(atob(raw), char => char.charCodeAt(0));
        const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decompress(bytes)));
        if (!Array.isArray(data) || data.length !== 6 || !Array.isArray(data[3]) || data[3].length > 400 || !Array.isArray(data[5])) throw new Error('地图结构无效');
        return normalizeLevel({ title: data[0], columns: data[1], rows: data[2],
            pigs: data[3].map((p, i) => {
                if (!Array.isArray(p) || p.length !== 8 || !Number.isInteger(p[0]) || !KINDS[p[0]] || !Number.isInteger(p[4]) || !DIRECTIONS[p[4]]) throw new Error('动物结构无效');
                return { id: i + 1, kind: KINDS[p[0]], x: p[1], y: p[2], length: p[3], direction: DIRECTIONS[p[4]], width: p[5],
                    ...({ lock: { unlockAfter: p[6] }, bomb: { bombCount: p[6] }, timer_bomb: { timerSeconds: p[6] } }[KINDS[p[0]]] || {}),
                    ...(p[7] === null ? {} : { shape: p[7] }) };
            }), ducks: data[4], cages: data[5].map(c => ({ unlockAfter: c[0], cells: c[1] })) });
    } catch (error) { throw new Error(`无法打开分享地图：${error.message}`); }
}

export function mapUrl(level, base = location.href) {
    const url = new URL(base);
    // 自定义地图只需要当前渲染模式；清理普通关号及临时调试参数使分享链接更短。
    const view = url.searchParams.get('view');
    url.search = view === '2d' ? '?view=2d' : '';
    url.hash = `map=${encodeMap(level)}`;
    return url.toString();
}
