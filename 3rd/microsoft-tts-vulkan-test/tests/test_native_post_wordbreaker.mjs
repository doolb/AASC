import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativePostWordbreaker } from '../native_post_wordbreaker.mjs';

// 人工构造双终结节点与替换表，不包含授权资源或参考数据。
function fixture() {
  const trie = Buffer.alloc(62);
  trie.writeUInt16LE(1); trie.writeUInt16LE(1, 12);
  trie.writeUInt32LE(2, 20); trie.writeUInt32LE(2, 28); trie.writeUInt32LE(60, 40);
  trie.writeUInt16LE(256, 48); trie.writeUInt32LE(0x10061, 52); trie.writeUInt32LE(0x30062, 56);
  trie[60] = 0; trie[61] = 1;
  const strings = Buffer.from('甲\0乙\0', 'utf16le'), trieStart = 20 + strings.length;
  const bytes = Buffer.alloc(trieStart + trie.length);
  bytes.writeUInt32LE(trieStart, 0); bytes.writeUInt32LE(trie.length, 4); bytes.writeUInt32LE(2, 8);
  bytes.writeUInt32LE(0, 12); bytes.writeUInt32LE(4, 16); strings.copy(bytes, 20); trie.copy(bytes, trieStart);
  return bytes;
}

test('后处理精确键关联同排名替换，并拒绝部分前缀', () => {
  const bytes = fixture(), model = parseNativePostWordbreaker(bytes);
  assert.equal(model.count, 2);
  assert.deepEqual(model.exact('a'), { index: 0, replacement: '甲' });
  assert.deepEqual(model.exact('b'), { index: 1, replacement: '乙' });
  assert.equal(model.exact('ab'), null); assert.equal(model.exact('x'), null);
  assert.deepEqual(model.longest('ab'), { index: 0, length: 1, pattern: 'a', replacement: '甲', wordBoundary: false });
  assert.deepEqual(model.longest('a,b'), { index: 0, length: 1, pattern: 'a', replacement: '甲', wordBoundary: true });
  assert.equal(model.longest('x'), null);
  bytes.fill(0); assert.equal(model.replacementAt(1), '乙');
  for (const value of ['', '\0', 'x'.repeat(513), null]) assert.throws(() => model.exact(value), /无效/u);
  for (const value of [-1, 2, 0.5]) assert.throws(() => model.replacementAt(value), /无效/u);
});

test('后处理拒绝截断、越界偏移、缺失终止符与排名数量不一致', () => {
  assert.throws(() => parseNativePostWordbreaker(Buffer.alloc(64)), /无效/u);
  for (const corrupt of [
    (b) => b.writeUInt32LE(b.readUInt32LE(0) + 1, 0),
    (b) => b.writeUInt32LE(1, 12),
    (b) => b.writeUInt32LE(0xfffffffe, 16),
    (b) => b.fill(65, 20, b.readUInt32LE(0)),
    (b) => b.writeUInt32LE(3, 8)
  ]) {
    const bytes = fixture(); corrupt(bytes);
    assert.throws(() => parseNativePostWordbreaker(bytes), /无效/u);
  }
});

test('原替换表追踪校验长度、调用计数和截断', async () => {
  const { parsePostWordbreakerTrace, readPostWordbreakerTraces } = await import('../post_wordbreaker_trace.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-post-wordbreaker-test-'));
  try {
    const content = Buffer.alloc(12); content.writeUInt32LE(1); content.writeUInt32LE(2, 4);
    Buffer.from('你好', 'utf16le').copy(content, 8);
    assert.deepEqual(parsePostWordbreakerTrace(content), ['你好']);
    for (const bytes of [content.subarray(0, 11), Buffer.concat([content, Buffer.alloc(1)]), Buffer.alloc(4)]) {
      assert.throws(() => parsePostWordbreakerTrace(bytes), /无效/u);
    }
    const manifest = (trace) => fs.writeFileSync(path.join(directory, 'capture-complete.json'), JSON.stringify({ postWordbreakerTrace: trace }));
    fs.writeFileSync(path.join(directory, 'post-wordbreaker-1.bin'), content);
    manifest({ calls: 1, saved: 1, failed: 0 });
    assert.deepEqual(readPostWordbreakerTraces(directory), [['你好']]);
    for (const trace of [{ calls: 0, saved: 0, failed: 0 }, { calls: 1, saved: 0, failed: 1 }, { calls: 1025, saved: 1025, failed: 0 }]) {
      manifest(trace); assert.throws(() => readPostWordbreakerTraces(directory), /无效/u);
    }
    manifest({ calls: 2, saved: 2, failed: 0 });
    assert.throws(() => readPostWordbreakerTraces(directory));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});


test('后分词匹配追踪拒绝缺失调用、损坏编码和截断', async () => {
  const { readPostMatchTrace } = await import('../post_wordbreaker_match.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-post-match-test-'));
  try {
    const manifest = (trace) => fs.writeFileSync(path.join(directory, 'capture-complete.json'), JSON.stringify({ postMatchTrace: trace }));
    const filename = path.join(directory, 'post-wordbreaker-match.txt');
    const valid = 'key=4f60002c597d status=0 index=42 pattern=4f60002c597d\n';
    manifest({ calls: 1, saved: 1, failed: 0 }); fs.writeFileSync(filename, valid);
    assert.deepEqual(readPostMatchTrace(directory), [{ key: '你,好', status: 0, index: 42, pattern: '你,好' }]);
    for (const bad of [valid.trimEnd(), valid.replace('4f60', '4f6'), valid.replace('status=0', 'status=2'), valid + valid]) {
      fs.writeFileSync(filename, bad); assert.throws(() => readPostMatchTrace(directory), /无效/u);
    }
    fs.writeFileSync(filename, valid);
    for (const trace of [{ calls: 0, saved: 0, failed: 0 }, { calls: 1, saved: 0, failed: 1 }, { calls: 65537, saved: 65537, failed: 0 }]) {
      manifest(trace); assert.throws(() => readPostMatchTrace(directory), /无效/u);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('单星模板优先字面匹配，通配至少消耗一个 UTF16 码元', () => {
  const bytes = fixture(), start = bytes.readUInt32LE(0);
  // 人工 Trie 为两个同级终结节点：通配符和字面 a。
  bytes.writeUInt32LE(0x1002a, start + 52); bytes.writeUInt32LE(0x30061, start + 56);
  const model = parseNativePostWordbreaker(bytes), matcher = model.createTemplateMatcher();
  assert.deepEqual(matcher.templateKeys(), ['*']);
  assert.deepEqual(matcher.match('a'), { index: 1, consumed: 1, captures: [] });
  assert.deepEqual(matcher.match('ab'), { index: 0, consumed: 2, captures: [{ start: 0, end: 2 }] });
  assert.deepEqual(matcher.match('😀'), { index: 0, consumed: 2, captures: [{ start: 0, end: 2 }] });
  assert.deepEqual(matcher.match('*'), { index: 0, consumed: 1, captures: [{ start: 0, end: 1 }] });
  assert.deepEqual(matcher.match('a*'), { index: 0, consumed: 2, captures: [{ start: 0, end: 2 }] });
  for (const key of ['', '\0', 'x'.repeat(513), null]) assert.throws(() => matcher.match(key), /无效/u);
  assert.throws(() => model.createTemplateMatcher({ maximumEnumerationSteps: 1 }), /无效/u);
});

test('模板参考拒绝输入错位、捕获范围损坏及不完整清单', async () => {
  const { readPostTemplateReference } = await import('../post_template_reference.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-post-template-test-'));
  try {
    const manifest = (trace) => fs.writeFileSync(path.join(directory, 'capture-complete.json'), JSON.stringify({ postTemplateTrace: trace }));
    const input = path.join(directory, 'post-template-input.txt'), output = path.join(directory, 'post-template-reference.txt');
    const line = 'key=4f60597d index=3 consumed=2 count=1 span=0:2\n';
    manifest({ calls: 1, saved: 1, failed: 0 }); fs.writeFileSync(input, '4f60597d\n'); fs.writeFileSync(output, line);
    assert.deepEqual(readPostTemplateReference(directory), [{ key: '你好', result: { index: 3, consumed: 2, captures: [{ start: 0, end: 2 }] } }]);
    for (const bad of [line.trimEnd(), line.replace('4f60597d', '4f60597e'), line.replace('span=0:2', 'span=1:3'), line.replace('count=1', 'count=0')]) {
      fs.writeFileSync(output, bad); assert.throws(() => readPostTemplateReference(directory), /无效/u);
    }
    fs.writeFileSync(output, line); fs.writeFileSync(input, '4f60597d');
    assert.throws(() => readPostTemplateReference(directory), /无效/u);
    fs.writeFileSync(input, '4f60597d\n');
    for (const trace of [{ calls: 0, saved: 0, failed: 0 }, { calls: 1, saved: 0, failed: 1 }, { calls: 20001, saved: 20001, failed: 0 }]) {
      manifest(trace); assert.throws(() => readPostTemplateReference(directory), /无效/u);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
