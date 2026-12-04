/** TN 普通文本前缀识别研究入口；尚不重建候选森林/脚本/规范化输出，服务不导入。 */
export function recognizeTnPrefix(network, text, options = {}) {
  const { mode = 2, scope = 'sp:default', maximumStates = 60000, maximumSteps = 200000 } = options;
  if (typeof text !== 'string' || !text.length || text.length > 1024 || text.includes('\0') ||
      !Number.isInteger(mode) || mode < 0 || mode > 0xffffffff ||
      (scope !== null && (typeof scope !== 'string' || scope.includes('\0') || scope.length > 8192)) ||
      !Number.isInteger(maximumStates) || maximumStates < 1 || maximumStates > 60000 ||
      !Number.isInteger(maximumSteps) || maximumSteps < 1 || maximumSteps > 200000) throw new Error('TN前缀识别输入无效');
  const queue = [], best = new Map(), waiting = new Map(), completed = new Map();
  let states = 0, steps = 0, serial = 0, answer = null;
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
  const add = (rule, state, start, end, cost) => {
    tick();
    if (!Number.isInteger(cost) || cost < 0 || cost > 65535) throw new Error('TN前缀识别代价超出16位范围');
    const key = `${rule},${state},${start},${end}`;
    if ((best.get(key)?.cost ?? Infinity) <= cost) return;
    if (++states > maximumStates) throw new Error('TN前缀识别超出状态预算');
    const node = { rule, state, start, end, cost, key, serial: serial++ };
    best.set(key, node); push(node);
  };
  const append = (map, key, item) => {
    tick();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  };
  const combine = (parent, edge, child) => {
    add(parent.rule, edge.target, parent.start, child.end, parent.cost + edge.cost + child.cost);
  };
  add(0, 0, 0, 0, 0);
  while (queue.length) {
    tick();
    const node = pop();
    if (best.get(node.key) !== node) continue;
    if (node.state === 65535) {
      if (node.rule === 0 && node.start === 0 && (!answer || node.end > answer.end ||
          (node.end === answer.end && node.cost < answer.cost))) answer = node;
      const key = `${node.rule},${node.start}`;
      append(completed, key, node);
      for (const parent of waiting.get(key) || []) combine(parent.node, parent.edge, node);
      continue;
    }
    for (const edge of network.transitions(node.rule, node.state).entries) {
      tick();
      if (!network.acceptsScope(edge.label, mode, scope) || !network.canStart(edge.label, text, node.end)) continue;
      const key = `${edge.label},${node.end}`;
      append(waiting, key, { node, edge });
      for (const child of completed.get(key) || []) combine(node, edge, child);
      add(edge.label, 0, node.end, node.end, 0);
    }
    for (const edge of network.matchLiterals(node.rule, node.state, text, node.end).entries) {
      add(node.rule, edge.target, node.start, node.end + edge.consumed, node.cost + edge.cost);
    }
  }
  return Object.freeze({ matched: answer !== null, consumed: answer?.end ?? 0, cost: answer?.cost ?? null, states, steps });
}
