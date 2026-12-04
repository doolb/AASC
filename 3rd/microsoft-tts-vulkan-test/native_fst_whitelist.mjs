/** 当前中文白名单图的独立研究执行器；未知图结构必须失败，不能把它当成完整前处理。 */
import { loadNativeFstNerAlphabet, loadNativeFstNerGraph } from './native_fst_ner.mjs';

export function createNativeFstWhitelist(graph, alphabet) {
  const invalid = () => new Error('不支持的白名单 FST 结构');
  if (!graph || !alphabet || alphabet.arity !== 2 || !Array.isArray(alphabet.pairs) || !Array.isArray(alphabet.node?.items) ||
      !graph.labels || !graph.targets || !graph.flags || !graph.firstArc || !graph.degrees ||
      graph.labels.length !== graph.targets.length || graph.labels.length !== graph.flags.length ||
      graph.firstArc.length !== graph.degrees.length || !graph.firstArc.length) throw invalid();
  const chars = new Map();
  let alt = -1, end = -1;
  for (let index = 0; index < alphabet.pairs.length; index++) {
    const [left, right] = alphabet.pairs[index];
    const node = alphabet.node.items[left - 2];
    if (!node || !Array.isArray(node.codes)) throw invalid();
    if (right === 0) {
      if (end !== -1 || String.fromCodePoint(...node.codes) !== '</noun%COST=0%POS=0%NOFST=0>') throw invalid();
      end = index;
      continue;
    }
    if (left !== right) throw invalid();
    if (node.codes.length === 1) {
      const code = node.codes[0];
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || chars.has(code)) throw invalid();
      chars.set(code, index);
    } else {
      if (alt !== -1 || String.fromCodePoint(...node.codes) !== '*ALTCHAIN*') throw invalid();
      alt = index;
    }
  }
  if (alt < 0 || end < 0) throw invalid();
  for (let state = 0; state < graph.firstArc.length; state++) {
    const first = graph.firstArc[state], count = graph.degrees[state];
    if (!Number.isInteger(count) || count < 0 || (count === 0 ? first !== 0xffffffff : first + count > graph.labels.length)) throw invalid();
    for (let index = first; count && index < first + count; index++) {
      const label = graph.labels[index], target = graph.targets[index], flags = graph.flags[index];
      if (label >= alphabet.pairs.length || target >= graph.firstArc.length || flags > 3 ||
          Boolean(flags & 2) !== (label === end) || (label === end && graph.degrees[target] !== 0)) throw invalid();
    }
  }
  // 根状态没有空转移时可直接索引标签；保留重复标签的全部目标和原顺序。
  const rootIndex = new Map();
  const rootFirst = graph.firstArc[0], rootCount = graph.degrees[0];
  let rootHasAlt = false;
  for (let index = rootFirst; rootCount && index < rootFirst + rootCount; index++) {
    const label = graph.labels[index];
    if (label === alt) rootHasAlt = true;
    if (!rootIndex.has(label)) rootIndex.set(label, []);
    rootIndex.get(label).push(graph.targets[index]);
  }
  // 分类数字仅描述本资源的符号形式，并由隔离探针逐边核对原 DLL 的高位。
  const classification = (label) => label === alt ? 8 : label === end ? 9 : 5;
  function findMatches(text, { maximumSteps = 20000000 } = {}) {
    if (typeof text !== 'string' || text.includes('\0') || !Number.isSafeInteger(maximumSteps) || maximumSteps < 1) throw new Error('白名单输入或搜索预算无效');
    let steps = 0;
    const inspect = (states, label) => {
      if (!rootHasAlt && states.length === 1 && states[0] === 0) {
        if (++steps > maximumSteps) throw new Error('白名单搜索预算耗尽');
        return rootIndex.get(label) || [];
      }
      const found = [], visited = new Set(), pending = [...states];
      while (pending.length) {
        const state = pending.pop();
        if (visited.has(state)) continue;
        visited.add(state);
        const first = graph.firstArc[state], count = graph.degrees[state];
        for (let index = first; count && index < first + count; index++) {
          if (++steps > maximumSteps) throw new Error('白名单搜索预算耗尽');
          const current = graph.labels[index];
          if (current === alt) pending.push(graph.targets[index]);
          else if (current === label) found.push(graph.targets[index]);
        }
      }
      return found;
    };
    const result = [];
    let start = 0;
    while (start < text.length) {
      let position = start, best = start, states = [0];
      while (position < text.length) {
        const code = text.codePointAt(position), label = chars.get(code);
        if (label === undefined) break;
        states = inspect(states, label);
        if (!states.length) break;
        position += code > 0xffff ? 2 : 1;
        if (inspect(states, end).length) best = position;
      }
      if (best > start) { result.push([start, best - start]); start = best; }
      else start += text.codePointAt(start) > 0xffff ? 2 : 1;
    }
    return result;
  }
  return { findMatches, classification, alt, end };
}

export function loadNativeFstWhitelist(directory, { positionDependent } = {}) {
  const alphabet = loadNativeFstNerAlphabet(directory, { positionDependent });
  const graph = loadNativeFstNerGraph(directory, { positionDependent });
  if (!alphabet || !graph) throw new Error('缺少中文白名单资源');
  return createNativeFstWhitelist(graph, alphabet);
}
