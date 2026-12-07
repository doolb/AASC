/** 普通来源图到原式序列/选择森林的研究构造；尚需原结构逐字段验收。 */
import { isNativeTnSpace } from './native_tn_network.mjs';
import { pruneTnForest } from './native_tn_forest.mjs';
export function buildTnForest(recognition, { prune = true } = {}) {
  if (typeof prune !== 'boolean' || !Array.isArray(recognition?.forest?.nodes) || recognition.forest.nodes.length > 60000) throw new Error('TN构造来源无效');
  if (recognition.forest.root === null) return { root: null, nodes: [] };
  const sourceNodes = new Map(recognition.forest.nodes.map((node) => [node.id, node]));
  const integer = (value, maximum) => Number.isInteger(value) && value >= 0 && value <= maximum;
  let sourceCount = 0;
  if (sourceNodes.size !== recognition.forest.nodes.length) throw new Error('TN构造重复节点');
  for (const node of sourceNodes.values()) {
    if (!integer(node.id, 59999) || !integer(node.rule, 65534) || !integer(node.cost, 65535) ||
        !integer(node.start, 1024) || !integer(node.end, 1024) || node.start > node.end || !Array.isArray(node.sources)) throw new Error('TN构造节点无效');
    sourceCount += node.sources.length;
    if (sourceCount > 100000) throw new Error('TN构造来源超出预算');
    for (const source of node.sources) {
      if (!source || !['seed', 'literal', 'child'].includes(source.kind) || !integer(source.cost, 65535)) throw new Error('TN构造来源无效');
      if (source.kind === 'seed') continue;
      if (!sourceNodes.has(source.previous) || (source.kind === 'child' && !sourceNodes.has(source.child)) ||
          (source.kind === 'literal' && !integer(source.arc, 65534))) throw new Error('TN构造前驱无效');
    }
  }
  const nodes = [], memo = new Map(), visiting = new Set();
  let links = 0;
  const add = (node) => {
    links += node.children.length;
    if (nodes.length >= 60000 || links > 200000) throw new Error('TN构造超出预算');
    nodes.push({ ...node, active: node.children.length }); return nodes.length - 1;
  };
  const walk = (id, depth) => {
    if (depth > 512 || visiting.has(id)) throw new Error('TN构造环或深度超限');
    if (memo.has(id)) return memo.get(id);
    const sourceNode = sourceNodes.get(id);
    if (!sourceNode) throw new Error('TN构造引用无效');
    visiting.add(id);
    const sources = sourceNode.sources.filter((source) => source.kind !== 'seed');
    // 原队列保留最佳首项，新替代项插到首项之后；低代价替换时旧首项成为第二项。
    const ordered = [];
    for (const source of sources) {
      if (!ordered.length || source.cost < ordered[0].cost) ordered.unshift(source);
      else ordered.splice(1, 0, source);
    }
    const alternatives = [];
    for (const source of ordered) {
      const children = [], previous = walk(source.previous, depth + 1);
      if (previous !== null) children.push(previous);
      if (source.kind === 'child') {
        const child = walk(source.child, depth + 1);
        if (child !== null) children.push(child);
      } else {
        if (source.kind !== 'literal') throw new Error('TN构造来源类型无效');
        const prior = sourceNodes.get(source.previous);
        children.push(add({ type: 'sequence', rule: sourceNode.rule, arc: source.arc,
          start: prior.end, end: sourceNode.end, cost: (source.cost - (previous === null ? 0 : nodes[previous].cost)) & 65535, children: [] }));
      }
      if (children.length) alternatives.push(add({ type: 'sequence', rule: sourceNode.rule, start: sourceNode.start, end: sourceNode.end,
        cost: source.cost, children }));
    }
    const root = alternatives.length > 1 ? add({ type: 'choice', rule: sourceNode.rule, start: sourceNode.start, end: sourceNode.end,
      cost: sourceNode.cost, children: alternatives }) : (alternatives[0] ?? null);
    visiting.delete(id); memo.set(id, root); return root;
  };
  const root = walk(recognition.forest.root, 0);
  if (root === null) return { root: null, nodes: [] };
  if (!prune) return { root, nodes };
  const result = pruneTnForest({ root, nodes });
  return { ...result, nodes: nodes.map((node, id) => ({ ...node, ...result.nodes[id] })) };
}

/** 原输出叶投影与有效子项展开；仅用于对照，不是完整规范化。 */
export function projectTnForest(network, text, forest) {
  if (forest.root === null) return [];
  const memo = new Map(), visiting = new Set();
  let steps = 0;
  const bounded = (values) => {
    const result = [...new Set(values)];
    if (result.length > 256 || result.some((value) => value.length > 8192)) throw new Error('TN森林输出超出预算');
    return result;
  };
  const combine = (left, right) => bounded(left.flatMap((a) => right.map((b) => a + b)));
  const leaf = (tree) => {
    if (tree.type === 0) return [tree.text];
    if (tree.type === 2) return bounded(tree.children.flatMap(leaf));
    return tree.children.reduce((result, child) => combine(result, leaf(child)), ['']);
  };
  const walk = (id, depth) => {
    if (++steps > 200000 || depth > 512 || visiting.has(id)) throw new Error('TN森林输出环或预算超限');
    if (memo.has(id)) return memo.get(id);
    const node = forest.nodes[id];
    if (!node) throw new Error('TN森林输出引用无效');
    visiting.add(id);
    let result;
    if (!node.children.length) result = leaf(network.outputGroup(network.outputGroupForArc(node.rule, node.arc ?? node.token), text, node.start, node.end));
    else {
      const children = node.children.slice(0, node.active ?? node.children.length);
      result = node.type === 'choice' || node.type === 1 ? bounded(children.flatMap((child) => walk(child, depth + 1))) :
        children.reduce((values, child) => combine(values, walk(child, depth + 1)), ['']);
    }
    visiting.delete(id); memo.set(id, result); return result;
  };
  return walk(forest.root, 0).sort();
}

/** 原14f97c的普通输出图，保留规则属性、跨度与共享节点。非零脚本显式拒绝。 */
export function renderTnForest(network, text, forest) {
  if (forest.root === null) return { root: null, nodes: [] };
  const nodes = [], memo = new Map(), visiting = new Set();
  const fresh = () => ({ type: 1, cost: 0, textHex: '', rule: 65535, break: 0, start: 65535, end: 65535,
    flag: 0, scopeFlag: 0, attributes: [], children: [] });
  const add = (node) => {
    if (nodes.length >= 60000) throw new Error('TN渲染超出节点预算');
    nodes.push(node); return nodes.length - 1;
  };
  const output = (tree, target) => {
    const node = nodes[target];
    node.type = tree.type; node.cost = tree.cost; node.break = tree.break;
    if (tree.type === 0) {
      node.textHex = Buffer.from(tree.text, 'utf16le').swap16().toString('hex');
      node.start = tree.start; node.end = tree.end;
      if (tree.attributes.length) node.attributes = tree.attributes;
    }
    node.children = tree.children.map((child) => { const id = add(fresh()); output(child, id); return id; });
  };
  const walk = (id, parentRule, inheritedFlag, scopeSet, depth) => {
    if (depth > 512 || visiting.has(id)) throw new Error('TN渲染环或深度超限');
    if (memo.has(id)) { const target = memo.get(id); nodes[target].flag = inheritedFlag; return target; }
    const source = forest.nodes[id], rule = network.ruleOutput(source.rule);
    if (rule.script) throw new Error('TN规则脚本尚未实现');
    const node = { ...fresh(), rule: source.rule, start: source.start, end: source.end, flag: inheritedFlag };
    const target = add(node); memo.set(id, target); visiting.add(id);
    if (parentRule !== source.rule) {
      node.attributes = rule.attributes;
      if (!scopeSet && rule.top && source.rule !== 0) { node.scopeFlag = 1; scopeSet = true; }
    }
    if (rule.top && rule.output) node.flag = 1;
    if (source.children.length) {
      node.type = source.type === 'choice' || source.type === 1 ? 2 : 1;
      node.children = source.children.slice(0, source.active ?? source.children.length)
        .map((child) => walk(child, source.rule, node.flag, scopeSet, depth + 1));
    } else output(network.outputGroup(network.outputGroupForArc(source.rule, source.arc ?? source.token), text, source.start, source.end), target);
    visiting.delete(id); return target;
  };
  const root = walk(forest.root, 65535, 0, false, 0);
  let postSteps = 0;
  const tick = (depth) => { if (++postSteps > 200000 || depth > 512) throw new Error('TN输出后处理超出预算'); };
  const flatten = (id, inherited, depth) => {
    tick(depth);
    const node = nodes[id];
    if (node.type === 0) return;
    const rule = network.ruleOutput(node.rule), cascade = inherited || rule.inheritance.length > 0;
    let eligible = (node.type === 1 || node.children.length === 1) && (rule.order.length > 0 || cascade);
    for (let index = 0; index < node.children.length; index += 1) {
      const childId = node.children[index], child = nodes[childId], sameRule = child.rule === node.rule;
      flatten(childId, cascade, depth + 1);
      if (!eligible || !sameRule || child.attributes.length) continue;
      const empty = child.type === 0 ? !child.textHex && [0, 1].includes(child.break) : !child.children.length;
      if (empty) {
        node.cost = (node.cost + child.cost) & 65535; node.type = 1;
        node.children.splice(index--, 1); continue;
      }
      if (child.type === 1) {
        node.type = 1; node.cost = (node.cost + child.cost) & 65535;
        node.children.splice(index, 1, ...child.children); index += child.children.length - 1; continue;
      }
      if (child.type !== 2 || node.type === 2) continue;
      const alternatives = child.children.map((alternative) => {
        const copy = { ...node, attributes: node.attributes.map((attr) => [...attr]), children: [...node.children] };
        copy.children[index] = alternative; return add(copy);
      });
      Object.assign(node, { ...child, attributes: child.attributes.map((attr) => [...attr]), children: alternatives });
      eligible = node.children.length === 1; index = -1;
    }
  };
  flatten(root, false, 0);
  const ordered = new Set();
  const reorder = (id, order, depth) => {
    tick(depth);
    const node = nodes[id];
    if (node.type === 2) {
      for (const child of node.children) if (nodes[child].rule === node.rule) reorder(child, order, depth + 1);
    } else if (node.type === 1 && node.children.length === order.length) {
      const previous = [...node.children];
      node.children = order.map((index, position) => previous[index] ?? previous[position]);
    }
  };
  const post = (id, boundary, depth) => {
    tick(depth);
    const node = nodes[id];
    for (const child of node.children) post(child, nodes[child].rule !== node.rule, depth + 1);
    if (node.type === 0 || !boundary || ordered.has(id)) return;
    ordered.add(id);
    const order = network.ruleOutput(node.rule).order;
    if (order.length) reorder(id, order, depth + 1);
  };
  post(root, true, 0);
  return { root, nodes };
}

/** 研究首结果：完整路径代价及原叶边界拼接；同分和上下文约束须由参考验证。 */
export function selectTnText(graph) {
  if (graph.root === null) return '';
  const memo = new Map(), visiting = new Set();
  const choose = (id, depth) => {
    if (depth > 512 || visiting.has(id)) throw new Error('TN选择环或深度超限');
    if (memo.has(id)) return memo.get(id);
    const node = graph.nodes[id];
    if (!node) throw new Error('TN选择引用无效');
    visiting.add(id);
    const children = node.children.map((child) => choose(child, depth + 1));
    let cost = node.cost, leaves = node.type === 0 ? [id] : [];
    if (node.type === 1) {
      for (const child of children) { cost += child.cost; leaves.push(...child.leaves); }
    }
    if (node.type === 2 && children.length) {
      // 原 1801c7b48 队列插入在代价相等时用 <= 往前排，使同代价后分支优先出队。
      const best = children.reduce((a, b) => b.cost <= a.cost ? b : a);
      cost += best.cost; leaves = [...best.leaves];
    }
    if (leaves.length > 20000 || !Number.isSafeInteger(cost)) throw new Error('TN选择超出预算');
    const result = { cost, leaves }; memo.set(id, result); visiting.delete(id); return result;
  };
  let result = '', pendingSpace = false, suppressSpace = false;
  for (const id of choose(graph.root, 0).leaves) {
    const node = graph.nodes[id], raw = Buffer.from(node.textHex, 'hex').swap16().toString('utf16le');
    if (!raw) { if (node.break === 3) suppressSpace = true; continue; }
    let left = 0, right = raw.length, leading = pendingSpace;
    while (left < right && raw[left] === ' ') { left += 1; leading = true; }
    pendingSpace = false;
    while (right > left && raw[right - 1] === ' ') { right -= 1; pendingSpace = true; }
    if (!suppressSpace && result && [0, 2].includes(node.break)) leading = true;
    if (left === right) { if (leading) pendingSpace = true; }
    else {
      if (leading && result && !result.endsWith(' ')) result += ' ';
      result += raw.slice(left, right);
    }
    suppressSpace = [2, 3].includes(node.break);
    if (result.length > 8192) throw new Error('TN选择文本超出预算');
  }
  while (result.length && isNativeTnSpace(result.charCodeAt(result.length - 1))) result = result.slice(0, -1);
  return result;
}
