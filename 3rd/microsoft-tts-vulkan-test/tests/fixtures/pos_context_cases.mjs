/** 人工规则，不包含私有资源或捕获输出。 */
export function posContextCases() {
  const cases = [], split = [0x215, 0x217, 0x219, 0x21b, 0x21d, 0x21e];
  for (let opcode = 0x201; opcode <= 0x21e; opcode += 1) {
    for (const length of [1, 2, 3, 7]) for (const kind of [1, 2, 3]) for (const allowed of [false, true]) {
      const text = split.includes(opcode) ? 'aa' : opcode >= 0x212 && opcode <= 0x214 ? '\u0001' : 'a';
      cases.push({ rules: [{ opcode, from: 1, to: 2, arg: 1, text }], tokens: Array.from({ length }, () =>
        ({ word: 'a', tag: 1, kind, candidates: allowed ? [1, 2] : [1] })) });
    }
    for (const text of ['S-T-A-R-T', 'S-T-A-R-TS-T-A-R-T', '', 'ab', '\ufffe']) {
      cases.push({ rules: [{ opcode, from: 1, to: 2, arg: split.includes(opcode) ? Math.floor(text.length / 2) : 65534, text }],
        tokens: [{ word: 'a', tag: 1, kind: 2, candidates: [] }] });
    }
  }
  // 多条规则级联，前词更新立即影响当前词；候选限制仍然有效。
  cases.push({ rules: [{ opcode: 0x205, from: 1, to: 2, arg: 65534, text: '' },
    { opcode: 0x205, from: 1, to: 2, arg: 2, text: '' }],
  tokens: Array.from({ length: 20 }, () => ({ word: 'x', tag: 1, kind: 1, candidates: [1, 2] })) });
  return cases;
}

export function posLexicalCases() {
  const cases = [];
  for (const opcode of [0x101, 0x102, 0x105, 0x106, 0x10f, 0x110, 0x111, 0x112, 0x113, 0x114, 0x115, 0x116]) {
    for (const word of ['', 'a', 'abc', 'Abc', '中文', 'ab中', 'S-T-A-R-T']) for (const text of ['', 'a', 'bc', '中', 'S-T-A-R-T']) {
      cases.push({ rules: [{ opcode, from: 0, to: 2, arg: 0, text }],
        tokens: Array.from({ length: 4 }, (_, i) => ({ word, tag: 1, kind: i === 2 ? 3 : 2, candidates: [] })) });
    }
  }
  return cases;
}
