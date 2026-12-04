/** 脚本前候选文本的研究投影；不是完整规范化接口，不供服务使用。 */
export function collectTnRawCandidates(network, text, recognition, options = {}) {
  const { maximumCandidates = 256, maximumDepth = 512, maximumSteps = 200000, maximumLength = 8192 } = options;
  for (const [value, limit] of [[maximumCandidates, 256], [maximumDepth, 512], [maximumSteps, 200000], [maximumLength, 8192]]) {
    if (!Number.isInteger(value) || value < 1 || value > limit) throw new Error('TN输出预算无效');
  }
  if (typeof text !== 'string' || text.length > 1024 || text.includes('\0') || !Array.isArray(recognition?.forest?.nodes) || recognition.forest.nodes.length > 60000) throw new Error('TN输出输入无效');
  const nodes = new Map(recognition.forest.nodes.map((node) => [node.id, node])), memo = new Map(), visiting = new Set();
  let steps = 0;
  const tick = (depth) => {
    if (++steps > maximumSteps) throw new Error('TN输出超出步骤预算');
    if (depth > maximumDepth) throw new Error('TN输出超出深度预算');
  };
  const insert = (set, value) => {
    if (value.length > maximumLength) throw new Error('TN输出超出文本预算');
    set.add(value);
    if (set.size > maximumCandidates) throw new Error('TN输出超出候选预算');
  };
  const combine = (left, right) => {
    const result = new Set();
    for (const a of left) for (const b of right) { tick(0); insert(result, a + b); }
    return result;
  };
  const project = (tree, depth) => {
    tick(depth);
    if (tree.type === 0) { const result = new Set(); insert(result, tree.text); return result; }
    if (tree.type === 1) return tree.children.reduce((result, child) => combine(result, project(child, depth + 1)), new Set(['']));
    if (tree.type !== 2) throw new Error('TN输出节点类型无效');
    const result = new Set();
    for (const child of tree.children) for (const value of project(child, depth + 1)) insert(result, value);
    return result;
  };
  const walk = (id, depth) => {
    tick(depth);
    if (visiting.has(id)) throw new Error('TN输出候选存在递归环');
    if (memo.has(id)) return memo.get(id);
    const node = nodes.get(id);
    if (!node) throw new Error('TN输出候选引用无效');
    visiting.add(id);
    const result = new Set();
    for (const source of node.sources) {
      tick(depth);
      if (source.kind === 'seed') { insert(result, ''); continue; }
      const previous = nodes.get(source.previous);
      if (!previous) throw new Error('TN输出前驱引用无效');
      let next;
      if (source.kind === 'child') next = walk(source.child, depth + 1);
      else {
        if (source.kind !== 'literal') throw new Error('TN输出来源类型无效');
        next = project(network.outputGroup(network.outputGroupForArc(node.rule, source.arc), text, previous.end, node.end), depth + 1);
      }
      for (const value of combine(walk(source.previous, depth + 1), next)) insert(result, value);
    }
    visiting.delete(id); memo.set(id, result);
    return result;
  };
  return recognition.forest.root === null ? [] : [...walk(recognition.forest.root, 0)].sort();
}
