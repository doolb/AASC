/** TN 普通文本前缀识别研究入口；保留不同代价来源图交给独立森林模块，词汇上下文尚未接通，服务不导入。 */
export function recognizeTnPrefix(network, text, options = {}) {
  const { mode = 2, scope = 'sp:default', ruleMask = 1, acceptEnd = null, maximumStates = 60000, maximumSteps = 200000, keepForest = false, maximumLinks = 100000 } = options;
  if (typeof text !== 'string' || !text.length || text.length > 1024 || text.includes('\0') ||
      !Number.isInteger(mode) || mode < 0 || mode > 0xffffffff ||
      !Number.isInteger(ruleMask) || ruleMask < 0 || ruleMask > 0xffffffff ||
      (acceptEnd !== null && typeof acceptEnd !== 'function') ||
      (scope !== null && (typeof scope !== 'string' || scope.includes('\0') || scope.length > 8192)) ||
      !Number.isInteger(maximumStates) || maximumStates < 1 || maximumStates > 60000 ||
      typeof keepForest !== 'boolean' || !Number.isInteger(maximumLinks) || maximumLinks < 1 || maximumLinks > 100000 ||
      !Number.isInteger(maximumSteps) || maximumSteps < 1 || maximumSteps > 200000) throw new Error('TN前缀识别输入无效');
  const queue = [], best = new Map(), waiting = new Map(), completed = new Map();
  let states = 0, steps = 0, serial = 0, links = 0, answer = null, exhaustedCost = false;
  const tick = () => { if (++steps > maximumSteps) throw new Error('TN前缀识别超出步骤预算'); };
  const before = (left, right) => left.cost < right.cost || (left.cost === right.cost && left.serial < right.serial);
  const push = (node) => {
    let index = queue.length;
    queue.push(node);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!before(node, queue[parent])) break;
      queue[index] = queue[parent]; index = parent;
    }
    queue[index] = node;
  };
  const pop = () => {
    const first = queue[0], last = queue.pop();
    if (!queue.length) return first;
    let index = 0;
    while (index * 2 + 1 < queue.length) {
      let child = index * 2 + 1;
      if (child + 1 < queue.length && before(queue[child + 1], queue[child])) child += 1;
      if (!before(queue[child], last)) break;
      queue[index] = queue[child]; index = child;
    }
    queue[index] = last;
    return first;
  };
  // 只存共享节点的前驱关系；后到的不同代价来源直接附加，不重新展开子规则。
  const attach = (node, source) => {
    if (!keepForest) return;
    const key = JSON.stringify([source.kind, source.previous?.serial, source.child?.serial, source.arc, source.target, source.label, source.edgeCost]);
    if (node.sourceKeys.has(key)) return;
    if (++links > maximumLinks) throw new Error('TN前缀识别超出候选预算');
    node.sourceKeys.add(key); node.sources.push(source);
  };
  const add = (rule, state, start, end, cost, source) => {
    tick();
    if (!Number.isSafeInteger(cost) || cost < 0) throw new Error('TN前缀识别代价无效');
    // 原80041003结束当前搜索，保留已经选中的根；不是16位环绕或量化乘加饱和。
    if (exhaustedCost || cost > 65535) { exhaustedCost = true; return; }
    const key = `${rule},${state},${start},${end}`;
    const prior = best.get(key);
    if (prior && prior.cost <= cost) { attach(prior, { ...source, cost }); return; }
    if (++states > maximumStates) throw new Error('TN前缀识别超出状态预算');
    const node = { rule, state, start, end, cost, key, serial: serial++, sources: prior?.sources ?? [], sourceKeys: prior?.sourceKeys ?? new Set() };
    attach(node, { ...source, cost });
    best.set(key, node); push(node);
  };
  const append = (map, key, item) => {
    tick();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  };
  const combine = (parent, edge, child) => {
    add(parent.rule, edge.target, parent.start, child.end, parent.cost + edge.cost + child.cost,
      { kind: 'child', previous: parent, child, target: edge.target, label: edge.label, edgeCost: edge.cost });
  };
  add(0, 0, 0, 0, 0, { kind: 'seed' });
  while (queue.length && !exhaustedCost) {
    tick();
    const node = pop();
    if (best.get(node.key) !== node) continue;
    if (node.state === 65535) {
      if (node.rule === 0 && node.start === 0 && (network.acceptsEnd?.(text, node.end) ?? true) &&
          (acceptEnd?.(node.end) ?? true) && (!answer || node.end > answer.end ||
          (node.end === answer.end && node.cost < answer.cost))) answer = node;
      const key = `${node.rule},${node.start}`;
      append(completed, key, node);
      for (const parent of waiting.get(key) || []) combine(parent.node, parent.edge, node);
      continue;
    }
    for (const edge of network.transitions(node.rule, node.state).entries) {
      tick();
      if (!(network.acceptsRuleMask?.(edge.label, ruleMask) ?? true) ||
          !network.acceptsScope(edge.label, mode, scope) || !network.canStart(edge.label, text, node.end)) continue;
      const key = `${edge.label},${node.end}`;
      append(waiting, key, { node, edge });
      for (const child of completed.get(key) || []) combine(node, edge, child);
      add(edge.label, 0, node.end, node.end, 0, { kind: 'seed' });
    }
    for (const edge of network.matchLiterals(node.rule, node.state, text, node.end).entries) {
      add(node.rule, edge.target, node.start, node.end + edge.consumed, node.cost + edge.cost,
        { kind: 'literal', previous: node, arc: edge.arc, target: edge.target, edgeCost: edge.cost });
    }
  }
  // 按节点ID导出根可达图，递归环只保留引用，不展开成无限树。
  let forest;
  if (keepForest) {
    const pending = answer ? [answer] : [], seen = new Set(), nodes = [];
    for (let index = 0; index < pending.length; index += 1) {
      const node = pending[index];
      if (seen.has(node.serial)) continue;
      seen.add(node.serial);
      const sources = node.sources.map((source) => {
        const entry = { ...source };
        for (const name of ['previous', 'child']) {
          if (!source[name]) continue;
          pending.push(source[name]); entry[name] = source[name].serial;
        }
        return Object.freeze(entry);
      });
      nodes.push(Object.freeze({ id: node.serial, rule: node.rule, state: node.state,
        start: node.start, end: node.end, cost: node.cost, sources: Object.freeze(sources) }));
    }
    forest = Object.freeze({ root: answer?.serial ?? null, nodes: Object.freeze(nodes), links });
  }
  return Object.freeze({ ...(keepForest ? { forest } : {}), matched: answer !== null, consumed: answer?.end ?? 0, cost: answer?.cost ?? null, states, steps });
}
