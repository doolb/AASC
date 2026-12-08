/** SSML 节点到原停顿词链的投影，以及 0ddcc8 风格停顿分支。 */
import { applyNativeExplicitBreak } from './native_break_preprocess.mjs';
import { resolveNativeSilenceDuration } from './native_silence_duration.mjs';

const MAX_WORDS = 1024;
const isUint = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
const isPronounceable = (word) => (word.kind === 0 || word.kind === 4) && Boolean(word.hasPron);
const invalid = (reason) => new TypeError('原 SSML ' + reason);

function copyWordChain(words) {
  if (!Array.isArray(words) || words.length > MAX_WORDS) throw invalid('词链无效');
  return Array.from(words, (word) => {
    if (!word || !isUint(word.kind) || !Number.isInteger(word.state) || !isUint(word.level) ||
        ![0, 1].includes(word.stateLocked) ||
        (word.hasPron !== undefined && ![0, 1, false, true].includes(word.hasPron))) {
      throw invalid('词链字段无效');
    }
    return { ...word };
  });
}

function previousPronounceableIndices(words) {
  let previous = -1;
  return words.map((word, index) => {
    const result = previous;
    if (isPronounceable(word)) previous = index;
    return result;
  });
}

function styleRule(styleConfig, style) {
  if (style == null || style === '' || style === 'default') return null;
  if (typeof style !== 'string') throw invalid('style 名称无效');
  const rule = styleConfig.get(style);
  if (rule === undefined) return null;
  if (rule !== 'range' && !(rule instanceof Set)) throw invalid('style 词链配置无效');
  return rule;
}

function applyStyleRule(words, previous, rule, start, end) {
  if (rule === 'range') {
    // 0de05d：范围内末词之前的词一律设 level=4，原分支在这里不查询状态锁。
    const lastIndex = end - 1;
    for (let index = start; index < lastIndex; index += 1) words[index].level = 4;
    const last = words[lastIndex];
    if (last.state < 3 && last.stateLocked === 0) {
      last.state = 3;
      last.level = 1;
    }
    // 0de106 从末词向前回溯，允许命中范围以外的可发音词。
    const prior = words[previous[lastIndex]];
    if (prior && prior.state < 4 && prior.stateLocked === 0) {
      prior.state = 4;
      prior.level = 4;
    }
    return;
  }

  for (let index = start; index < end; index += 1) {
    const current = words[index];
    const prior = words[previous[index]];
    const name = current.attributeName;
    // 0ddf6f：按配置匹配当前词的属性名；原比较的是属性对象身份，故同名属性仍须区分实例。
    if (!prior || current.state !== 4 || !rule.has(name) || current.attributeId == null ||
        current.attributeId === (prior.attributeId ?? null)) continue;
    current.level = 5;
  }
}

/**
 * 复刻 0ddcc8 对词链的两种写回。styleConfig 由调用方传入，可按模型配置给出
 * Map<style, Set<属性名> | 'range'>。未提供的风格、空串与 default 都不改词。
 * 逐词分支使用 attributeName/attributeId；范围分支使用半开词索引 [start, end)。
 */
export function applyNativeStyleBreakChain(words, {
  style = null, styleConfig = new Map(), ranges = []
} = {}) {
  if (!(styleConfig instanceof Map)) throw invalid('style 配置无效');
  const result = copyWordChain(words);
  const rule = styleRule(styleConfig, style);
  if (rule === null || result.length === 0) return result;
  const previous = previousPronounceableIndices(result);
  if (rule !== 'range') {
    applyStyleRule(result, previous, rule, 0, result.length);
    return result;
  }
  if (!Array.isArray(ranges) || ranges.length > MAX_WORDS) throw invalid('style 范围无效');
  for (const range of ranges) {
    if (!range || !isUint(range.start) || !isUint(range.end) ||
        range.start >= range.end || range.end > result.length) throw invalid('style 范围无效');
    applyStyleRule(result, previous, rule, range.start, range.end);
  }
  return result;
}

function makeBreakWord(node) {
  const item = node.explicitBreak;
  if (!item || !Number.isInteger(item.strength) || item.strength < -7 || item.strength > -1 ||
      (item.timeMs !== null && (!isUint(item.timeMs) || item.timeMs > 0xffff)) ||
      !isUint(item.boundary)) throw invalid('break 节点属性无效');

  // 原标准 SSML 的 time 分支以 -1 写入停顿等级，毫秒数另存，供 0fb704 的时长函数读取。
  const strength = item.timeMs === null ? item.strength : -1;
  return {
    kind: 3, text: ' ', start: node.start, skip: 1, hasPron: 0, state: 2, level: 0,
    stateLocked: 0, guardB: 0, boundary: 0, boundaryLocked: 0,
    explicitBreak: { strength, boundary: item.boundary },
    explicitDuration: item.timeMs ?? 0,
    duration: 0
  };
}

/**
 * 将 parseNativeSsml 的顺序节点与已分词的词链合并。词的 start 是解码后的 UTF-16 位置，
 * 须按升序排列；同位置的 break 位于下一个文本词之前。段/句节点隔离原前词查找。
 * 返回新词链以及显式 time 的事件。source 是词链中的静音词索引，owner 是句内前词索引
 * （句首为 null），nodeIndex 是解析器节点索引。事件只投影显式时长，不生成默认静音。
 */
export function projectNativeSsmlBreaks(nodes, words, {
  isParagraphBreak = false, styleConfig = new Map()
} = {}) {
  if (!Array.isArray(nodes) || nodes.length > 16_384 || typeof isParagraphBreak !== 'boolean' ||
      !(styleConfig instanceof Map)) throw invalid('停顿投影参数无效');
  const lexical = copyWordChain(words);
  let lastStart = -1;
  for (const word of lexical) {
    if (!isUint(word.start) || word.start < lastStart) throw invalid('分词起点必须按 UTF-16 位置排序');
    lastStart = word.start;
  }

  const projected = [];
  const silenceEvents = [];
  let segment = [];
  let styleRanges = [];
  let timedBreaks = [];
  let nextWord = 0;
  let textEnd = 0;

  function append(word, node) {
    const index = segment.length;
    if (projected.length + index >= MAX_WORDS) throw invalid('投影词链超过 1024 个词');
    segment.push(word);
    if (node.kind === 1) return;
    const last = styleRanges.at(-1);
    if (last && last.scope === node.styleScope && last.style === node.style) {
      last.end = index + 1;
    } else {
      styleRanges.push({ scope: node.styleScope, style: node.style, start: index, end: index + 1 });
    }
  }

  function finishSegment() {
    if (segment.length === 0) return;
    const processed = applyNativeExplicitBreak(segment, { isParagraphBreak });
    const previous = previousPronounceableIndices(processed);
    // 在 0dcd40 之后执行 0ddcc8。内嵌 style 有独立 scope，即使相邻标签同名也各自结算。
    for (const range of styleRanges) {
      const rule = styleRule(styleConfig, range.style);
      if (rule !== null) applyStyleRule(processed, previous, rule, range.start, range.end);
    }

    for (const { index, nodeIndex } of timedBreaks) {
      const marker = processed[index];
      const word = { explicitDuration: marker.explicitDuration, level: marker.level,
        overrideFlag: 0, hasAttribute: true, parent: 'self' };
      const result = resolveNativeSilenceDuration(word, null);
      marker.duration = result;
      silenceEvents.push({
        source: projected.length + index,
        owner: previous[index] < 0 ? null : projected.length + previous[index],
        nodeIndex, word, config: null, result
      });
    }
    projected.push(...processed);
    segment = [];
    styleRanges = [];
    timedBreaks = [];
  }

  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const node = nodes[nodeIndex];
    if (!node || node.start !== textEnd || !isUint(node.length) ||
        ![0, 1, 4, 6, 7, 9].includes(node.kind)) throw invalid('节点位置或类型无效');
    switch (node.kind) {
      case 6:
      case 7:
        if (node.length !== 0) throw invalid('段/句节点长度无效');
        finishSegment();
        break;
      case 1:
        if (node.length !== 0) throw invalid('break 节点长度无效');
        if (node.explicitBreak?.timeMs != null) timedBreaks.push({ index: segment.length, nodeIndex });
        append(makeBreakWord(node), node);
        break;
      case 0:
      case 4:
      case 9:
        if (typeof node.text !== 'string' || node.text.length !== node.length) throw invalid('文本节点长度无效');
        textEnd += node.length;
        while (nextWord < lexical.length && lexical[nextWord].start < textEnd) {
          append(lexical[nextWord], node);
          nextWord += 1;
        }
        break;
    }
  }
  if (nextWord !== lexical.length) throw invalid('分词起点超出节点文本范围');
  finishSegment();
  return { words: projected, silenceEvents };
}
