/** 中文普通输入实体首命中研究模块；不加载Wine，不构造完整词对象。 */
import { recognizeTnPrefix } from './native_tn_matcher.mjs';
import { buildTnForest, renderTnForest } from './native_tn_builder.mjs';
import { advanceNativeNePosition, nativeNeBoundary } from './native_ne_boundary.mjs';

/** 按完整路径代价及原首个同代价次序选择唯一顶层作用域。 */
export function selectNativeNeScope(network, graph) {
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
    const scopes = new Set(node.scopeFlag === 1 ? [network.ruleOutput(node.rule).scope] : []);
    let cost = node.cost;
    for (const child of selected) { cost += child.cost; for (const scope of child.scopes) scopes.add(scope); }
    if (!Number.isSafeInteger(cost) || scopes.size > 1) throw new Error('特殊识别输出包含不支持的多个作用域');
    const result = { cost, scopes }; memo.set(id, result); visiting.delete(id); return result;
  };
  const scopes = [...choose(graph.root, 0).scopes];
  if (!scopes.length || typeof scopes[0] !== 'string') throw new Error('特殊识别输出缺少顶层作用域');
  return scopes[0];
}

export function findNativeNe(network, text, { maximumAttempts = 1024, maximumTotalSteps = 2000000 } = {}) {
  if (!network || typeof text !== 'string' || !text.length || text.length > 1024 || text.includes('\0') ||
      !Number.isInteger(maximumAttempts) || maximumAttempts < 1 || maximumAttempts > 1024 ||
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
    const category = selectNativeNeScope(network, graph);
    if (category) return { start, length: candidate.consumed, category };
    start += candidate.consumed;
  }
  return null;
}
