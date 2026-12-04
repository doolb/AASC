/** 独立复刻原 TN 森林剪枝；只接受有界 DAG，不加载 DLL，也不执行规范化脚本。 */
const f32 = Math.fround;
// 同分顺序遵循参考 ucrtbase qsort，首候选由调用方另行保留。
function sortAlternatives(values, nodes) {
  const compare = (left, right) => nodes[values[left]].cost - nodes[values[right]].cost;
  const swap = (left, right) => { [values[left], values[right]] = [values[right], values[left]]; };
  const sort = (low, high) => {
    if (high <= low) return;
    if (high - low < 8) {
      for (let last = high; last > low; last -= 1) {
        let worst = low;
        for (let index = low + 1; index <= last; index += 1) if (compare(index, worst) > 0) worst = index;
        swap(last, worst);
      }
      return;
    }
    let middle = low + Math.floor((high - low + 1) / 2);
    if (compare(low, middle) > 0) swap(low, middle);
    if (compare(low, high) > 0) swap(low, high);
    if (compare(middle, high) > 0) swap(middle, high);
    let left = low + 1, right = high - 1;
    while (true) {
      while (left <= right && (left === middle || compare(left, middle) <= 0)) left += 1;
      while (right !== middle && compare(right, middle) > 0) right -= 1;
      if (right < left) break;
      swap(left, right);
      if (right === middle) middle = left;
      left += 1; right -= 1;
    }
    while (low < right && (right === middle || compare(right, middle) === 0)) right -= 1;
    sort(low, right); sort(left, high);
  };
  sort(0, values.length - 1);
}

export function pruneTnForest(forest) {
  const invalid = () => new Error('TN 森林格式或预算无效');
  if (!forest || !Array.isArray(forest.nodes) || !forest.nodes.length || forest.nodes.length > 60000) throw invalid();
  const validId = (id) => Number.isInteger(id) && id >= 0 && id < forest.nodes.length;
  if (!validId(forest.root)) throw invalid();
  let links = 0;
  const nodes = forest.nodes.map((node) => {
    if (!node || !['sequence', 'choice'].includes(node.type) || !Number.isInteger(node.cost) || node.cost < 0 || node.cost > 65535 ||
        !Array.isArray(node.children) || node.children.length > 32767 || (node.type === 'choice' && !node.children.length) ||
        !node.children.every(validId)) throw invalid();
    links += node.children.length;
    if (links > 200000) throw invalid();
    return { type: node.type, cost: node.cost, children: [...node.children], active: node.children.length };
  });
  const marks = new Uint8Array(nodes.length), heights = new Uint16Array(nodes.length), order = [];
  const visit = (id, depth) => {
    if (depth > 512 || marks[id] === 1) throw invalid();
    if (marks[id] === 2) return;
    marks[id] = 1;
    for (const child of nodes[id].children) {
      visit(child, depth + 1);
      heights[id] = Math.max(heights[id], heights[child] + 1);
    }
    if (heights[id] > 512) throw invalid();
    marks[id] = 2; order.push(id);
  };
  visit(forest.root, 0);
  // 仅接受完整根可达森林，避免未校验的孤立环或节点混入输出。
  if (marks.some((mark) => mark !== 2)) throw invalid();
  for (const id of order) {
    const node = nodes[id];
    if (node.type !== 'choice') continue;
    const rest = node.children.slice(1);
    sortAlternatives(rest, nodes);
    node.children = [node.children[0], ...rest];
  }
  const sizes = new Uint32Array(nodes.length);
  const measure = () => {
    sizes.fill(0);
    const count = (id) => {
      if (sizes[id]) return sizes[id];
      const node = nodes[id];
      let size = node.type === 'choice' ? 1 : 0;
      for (let i = 0; i < node.active; i += 1) size = (size + count(node.children[i])) >>> 0;
      if (node.type === 'sequence' && !size) size = 1;
      if (node.type === 'choice' && size > 65536) {
        let sum = 0, index = 0;
        for (; index < node.active; index += 1) {
          sum = (sum + sizes[node.children[index]]) >>> 0;
          if (sum > 65535) break;
        }
        // 原函数边界回退多减一个，并且重算时不再加 choice 自身的 1。
        node.active = index > 1 ? index - 1 : 1;
        size = 0;
        for (let i = 0; i < node.active; i += 1) size = (size + sizes[node.children[i]]) >>> 0;
      }
      sizes[id] = size;
      return size;
    };
    return count(forest.root);
  };
  const window = (ratio) => {
    for (const id of order) {
      const node = nodes[id];
      if (node.type !== 'choice') continue;
      const cutoff = Math.trunc(f32(node.cost * ratio)) & 65535;
      for (let i = 1; i < node.children.length; i += 1) {
        if (cutoff < nodes[node.children[i]].cost - node.cost) { node.active = i; break; }
      }
      // 没命中截断点时保留上轮 active，不能恢复为总长度。
    }
  };
  let size = measure(), low = 0, high = 2;
  if (size > 2000) {
    for (let iteration = 0; iteration < 10; iteration += 1) {
      const ratio = f32(f32(low + high) * 0.5);
      window(ratio); size = measure();
      if (size >= 1500 && size <= 2000) break;
      if (size > 2000) high = ratio;
      else low = ratio;
    }
  }
  if (size > 2000) { window(0); size = measure(); }
  if (size > 2000) {
    for (const id of order) if (nodes[id].type === 'choice') nodes[id].active = 1;
    size = measure();
  }
  return { root: forest.root, nodes, expandedSize: size };
}
