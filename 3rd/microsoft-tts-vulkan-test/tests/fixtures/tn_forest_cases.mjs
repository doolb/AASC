/** 固定种子的人工森林，不含原资源或捕获数据。每个节点均可从根到达。 */
export function tnForestCases() {
  let seed = 0x20261204;
  const random = (max) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % max; };
  const cases = [];
  const leaf = (cost) => ({ type: 'sequence', cost, children: [] });
  // 同分排序、二分阈值、零代价回退以及 16 位代价边界。
  for (const cost of [0, 1, 50, 32767, 65535]) {
    for (const count of [1, 2, 8, 9, 10, 31, 1499, 1500, 1999, 2000, 2001, 4096]) {
      const nodes = Array.from({ length: count }, (_, i) => leaf(i === 0 ? cost : Math.min(65535, cost + random(128))));
      nodes.push({ type: 'choice', cost, children: nodes.map((_, i) => i) });
      cases.push({ root: nodes.length - 1, nodes });
    }
  }
  // 共享节点重复计数跨越 65536，且首分支不是最小代价。
  for (const width of [3276, 3277, 6553, 6554, 10000]) {
    const nodes = [leaf(0), { type: 'sequence', cost: 10, children: Array(width).fill(0) }];
    nodes.push({ type: 'choice', cost: 10, children: Array(20).fill(1) });
    cases.push({ root: 2, nodes });
  }
  for (let test = 0; test < 128; test += 1) {
    const nodes = [leaf(random(100))];
    for (let i = 1; i < 20 + test % 30; i += 1) {
      const children = [i - 1, ...Array.from({ length: random(7) }, () => random(i))];
      nodes.push({ type: random(2) ? 'sequence' : 'choice', cost: random(65536), children });
    }
    cases.push({ root: nodes.length - 1, nodes });
  }
  return cases;
}
