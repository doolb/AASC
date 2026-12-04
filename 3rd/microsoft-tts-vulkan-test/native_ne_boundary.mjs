/** 原特殊识别器的UTF16词边界谓词；不执行特殊类别匹配。 */
import { isNativeTnSpace } from './native_tn_network.mjs';

const inRange = (code, first, last) => code >= first && code <= last;
const inRanges = (code, ranges) => ranges.some(([first, last]) => inRange(code, first, last));
const ranges = Object.freeze([[0x1100, 0x11ff], [0x2e00, 0x9fbf], [0xac00, 0xd7af],
  [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0x0e00, 0x0e5b]]);
const controls = Object.freeze([[0x00, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x600, 0x605],
  [0x61c, 0x61c], [0x6dd, 0x6dd], [0x70f, 0x70f], [0x890, 0x891], [0x8e2, 0x8e2],
  [0x180e, 0x180e], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x206f],
  [0xfeff, 0xfeff], [0xfff9, 0xfffb]]);
const validCode = (code) => Number.isInteger(code) && code >= 0 && code <= 65535;

export function isNativeNeEastAsian(code) {
  if (!validCode(code)) throw new Error('特殊识别器字符无效');
  return inRanges(code, ranges);
}

export function isNativeNePunctuation(code) {
  if (!validCode(code)) throw new Error('特殊识别器字符无效');
  const mask = (base, count, bits) => code >= base && code < base + count && ((bits >> BigInt(code - base)) & 1n) !== 0n;
  return mask(0x21, 0x3d, 0x140000006e0029c3n) || mask(0x3002, 0x1d, 0x1800f001n) ||
    mask(0xff01, 0x1f, 0x46000981n) || mask(0x2018, 0x0f, 0x4033n) ||
    inRange(code, 0x2ca, 0x2cb) || code === 0x7b || code === 0x7d;
}

export function nativeNeBoundaryPair(left, right) {
  if (!validCode(left) || !validCode(right)) throw new Error('特殊识别器字符无效');
  const boundaryCharacter = (code) => isNativeTnSpace(code) || inRanges(code, controls) ||
    isNativeNeEastAsian(code) || isNativeNePunctuation(code);
  return boundaryCharacter(left) || boundaryCharacter(right);
}

export function nativeNeBoundary(text, position, side) {
  if (typeof text !== 'string' || text.length > 65535 || !Number.isInteger(position) || position < 0 ||
      position > text.length || !['start', 'end'].includes(side)) throw new Error('特殊识别器词边界输入无效');
  if (side === 'start' && position === 0) return true;
  if (side === 'end' && position === 0) return false;
  if (position === text.length) return side === 'end';
  return nativeNeBoundaryPair(text.charCodeAt(position - 1), text.charCodeAt(position));
}

/** 原14aa20：普通输入带零消费时推进，保持原高代理项的无条件跨两码元行为。 */
export function advanceNativeNePosition(text, position) {
  if (typeof text !== 'string' || text.length > 65535 || !Number.isInteger(position) || position < 0 || position >= text.length) {
    throw new Error('特殊识别器推进输入无效');
  }
  const code = text.charCodeAt(position);
  if (inRange(code, 0xd800, 0xdbff)) return (position + 2) & 0xffff;
  let next = position + 1;
  if (code !== 0x20) while (next < text.length && !nativeNeBoundary(text, next, 'start')) next++;
  while (next < text.length && text.charCodeAt(next) === 0x20) next++;
  return next;
}
