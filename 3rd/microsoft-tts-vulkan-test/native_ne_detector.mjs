/** 中文普通输入实体首命中研究模块；不加载Wine，不构造完整词对象。 */
import { recognizeTnPrefix } from './native_tn_matcher.mjs';
import { buildTnForest, renderTnForest } from './native_tn_builder.mjs';
import { advanceNativeNePosition, nativeNeBoundary } from './native_ne_boundary.mjs';

/** 按完整路径代价及原首个同代价次序选择唯一顶层作用域。 */
export function selectNativeNeOutput(network, graph) {
  if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length > 60000 || !Number.isInteger(graph.root)) throw new Error('特殊识别输出森林无效');
  const memo = new Map(), visiting = new Set();
  let steps = 0;
  const choose = (id, depth) => {
    if (++steps > 200000 || depth > 512 || visiting.has(id)) throw new Error('特殊识别输出森林环或预算超限');
    if (memo.has(id)) return memo.get(id);
    const node = graph.nodes[id];
    if (!node || ![0, 1, 2].includes(node.type) || !Number.isInteger(node.cost) || node.cost < 0 || !Array.isArray(node.children)) {
      throw new Error('特殊识别输出森林无效');
    }
    visiting.add(id);
    const children = node.children.map((child) => choose(child, depth + 1));
    const selected = node.type === 2 && children.length ? [children.reduce((left, right) => right.cost < left.cost ? right : left)] : children;
    const tops = node.scopeFlag === 1 ? [{ scope: network.ruleOutput(node.rule).scope, attributes: node.attributes ?? [] }] : [];
    let cost = node.cost;
    for (const child of selected) { cost += child.cost; tops.push(...child.tops); }
    if (!Number.isSafeInteger(cost) || tops.length > 1) throw new Error('特殊识别输出包含不支持的多个作用域');
    const result = { cost, tops }; memo.set(id, result); visiting.delete(id); return result;
  };
  const tops = choose(graph.root, 0).tops;
  if (!tops.length || typeof tops[0].scope !== 'string' || !Array.isArray(tops[0].attributes)) throw new Error('特殊识别输出缺少顶层作用域');
  const attributes = tops[0].attributes.map((item) => {
    if (!Array.isArray(item) || item.length !== 12 || item.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
      throw new Error('特殊识别属性无效');
    }
    // 当前资源顶层属性使用已核对的简单记录；其他标志及继承语义不得猜测。
    if (item.slice(4).some((value, index) => value !== (index === 4 ? 1 : 0))) throw new Error('特殊识别属性标志尚未支持');
    return { group: item[0] | item[1] << 8, value: item[2] | item[3] << 8 };
  });
  return { scope: tops[0].scope, attributes };
}

export function selectNativeNeScope(network, graph) { return selectNativeNeOutput(network, graph).scope; }

export function findNativeNe(network, text, { posAttributeId = null, maximumAttempts = 1024, maximumTotalSteps = 2000000 } = {}) {
  if (!network || typeof text !== 'string' || !text.length || text.length > 1024 || text.includes('\0') ||
      !Number.isInteger(maximumAttempts) || maximumAttempts < 1 || maximumAttempts > 1024 ||
      (posAttributeId !== null && (!Number.isInteger(posAttributeId) || posAttributeId < 0 || posAttributeId > 65535)) ||
      !Number.isInteger(maximumTotalSteps) || maximumTotalSteps < 1 || maximumTotalSteps > 2000000) throw new Error('特殊识别输入或预算无效');
  let start = 0, attempts = 0, steps = 0;
  while (start < text.length) {
    if (++attempts > maximumAttempts || steps >= maximumTotalSteps) throw new Error('特殊识别搜索预算耗尽');
    const current = start, suffix = text.slice(current);
    const candidate = recognizeTnPrefix(network, suffix, { mode: 1, scope: null, ruleMask: 1, keepForest: true,
      maximumSteps: Math.min(200000, maximumTotalSteps - steps),
      acceptEnd: (end) => nativeNeBoundary(text, current + end, 'end') });
    steps += candidate.steps;
    if (!candidate.matched) { start = advanceNativeNePosition(text, start); continue; }
    const graph = renderTnForest(network, suffix, buildTnForest(candidate));
    const selected = selectNativeNeOutput(network, graph), category = selected.scope;
    if (category) return { start, length: candidate.consumed, category,
      ...(posAttributeId === null ? {} : { tag: selected.attributes.find((item) => item.group === posAttributeId)?.value ?? 65535 }) };
    start += candidate.consumed;
  }
  return null;
}
