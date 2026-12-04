/** 原中英词对象的等长大写归一化；与 POS RNN 的 ASCII 小写输入职责不同。 */
const unchanged = new Set([0x019b, 0x0264, 0x0282, 0x1c8a, 0x1d8e, 0x2c5f, 0xa794]);
const greek = new Map([[0x1fb3, 0x1fbc], [0x1fc3, 0x1fcc], [0x1ff3, 0x1ffc]]);
export function nativeCaseInsensitiveText(text) {
  if (typeof text !== 'string' || text.length > 65536 || text.includes('\0')) throw new Error('原大小写输入无效');
  // 原 LCMapStringW 不展开字符，也不改变补充平面的代理对；逐 UTF16 码元处理。
  return text.split('').map((unit) => {
    const code = unit.charCodeAt(0);
    if (unchanged.has(code) || code >= 0x10d0 && code <= 0x10ff || code >= 0xa7b9 && code <= 0xa7ff) return unit;
    if (code >= 0x1f80 && code <= 0x1fa7 && (code & 15) < 8) return String.fromCharCode(code + 8);
    if (greek.has(code)) return String.fromCharCode(greek.get(code));
    const upper = unit.toUpperCase();
    return upper.length === 1 ? upper : unit;
  }).join('');
}
