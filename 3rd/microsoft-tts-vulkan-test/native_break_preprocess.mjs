/** 原 DLL 0x1800dca80 停顿预处理剩余阶段：0dcd40 显式停顿、0dd694 标志停顿与 0de1a4 词组绑定。 */
import { previousPronounceableWord } from './native_previous_pronounceable.mjs';

// 原 0x1800dcd40 对显式 <break> 强度 (-6..-1) 到前词 state/level 的映射表。
const EXPLICIT_BREAK_TABLE = new Map([
  [-1, () => ({ state: 1 })],
  [-2, () => ({ state: 2 })],
  [-3, () => ({ state: 3, level: 1 })],
  [-4, () => ({ state: 4, level: 3 })],
  [-5, () => ({ state: 5, level: 7 })],
  [-6, (isParagraphBreak) => ({ state: isParagraphBreak ? 6 : 5 })]
]);

function validateWordList(words, label) {
  if (!Array.isArray(words) || words.length < 1 || words.length > 1024) {
    throw new Error(`${label}输入词链无效`);
  }
  return words.map((word) => {
    if (!word || typeof word !== 'object' || !Number.isInteger(word.state) || !Number.isInteger(word.level) ||
        ![0, 1].includes(word.stateLocked)) {
      throw new Error(`${label}词对象字段未覆盖`);
    }
    return { ...word };
  });
}

/**
 * 原 0x1800dcd40 第一遍：处理 kind=3 静音词携带的显式 SSML <break> 属性，
 * 更新前一个可发音词的停顿状态/等级并加状态锁，可选设置边界码与边界锁。
 */
export function applyNativeExplicitBreak(words, { isParagraphBreak = false } = {}) {
  if (typeof isParagraphBreak !== 'boolean') throw new Error('显式停顿配置无效');
  const result = validateWordList(words, '原显式停顿阶段');
  const lexical = result.map((item) => ({ kind: item.kind, text: item.hasPron ? 'x' : null }));
  for (let index = 0; index < result.length; index += 1) {
    const word = result[index];
    if (word.kind !== 3 || !word.explicitBreak) continue;
    const { strength, boundary = 0 } = word.explicitBreak;
    if (!Number.isInteger(strength) || !Number.isInteger(boundary)) {
      throw new Error('原显式停顿属性无效');
    }
    const resolver = EXPLICIT_BREAK_TABLE.get(strength);
    if (!resolver) continue;
    const prevIndex = previousPronounceableWord(lexical, index);
    if (prevIndex < 0) continue;
    const prev = result[prevIndex];
    const patch = resolver(isParagraphBreak);
    prev.state = patch.state;
    if (patch.level !== undefined) prev.level = patch.level;
    prev.stateLocked = 1;
    if ('guardB' in prev) prev.guardB = 1;
    if (boundary !== 0) {
      prev.boundary = boundary;
      prev.boundaryLocked = 1;
    }
  }
  return result;
}

/**
 * 原 0x1800dd694：对携带特殊停顿标志（vtable+0x2d8）且未被状态锁保护的词，
 * 统一设定 state=4、level=4。
 */
export function applyNativeBreakFlag(words) {
  const result = validateWordList(words, '原标志停顿阶段');
  for (const word of result) {
    const flag = word.hasBreakFlag ?? 0;
    if (![0, 1].includes(flag)) throw new Error('原标志停顿字段无效');
    if (flag === 1 && word.stateLocked === 0) {
      word.state = 4;
      word.level = 4;
    }
  }
  return result;
}

/**
 * 原 0x1800de1a4：遍历相邻词对，若共享同一个非空词组归属标识（原对象 +0x408），
 * 则将前词设为紧凑连接 state=1 并施加状态锁。
 */
export function applyNativeGroupBind(words) {
  const result = validateWordList(words, '原词组绑定阶段');
  for (let index = 0; index < result.length - 1; index += 1) {
    const current = result[index];
    const next = result[index + 1];
    const groupId = current.groupId ?? null;
    if (groupId !== null && groupId !== 0 && groupId === (next.groupId ?? null)) {
      current.state = 1;
      current.stateLocked = 1;
      if ('guardB' in current) current.guardB = 1;
    }
  }
  return result;
}
