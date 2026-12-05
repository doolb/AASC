import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseChineseToneData, loadChineseToneData, loadLanguageResource } from '../language_resources.mjs';
import { resourceNeutralPositions, wordTones } from '../prosody.mjs';

function toneFixture() {
  const tables = [[['甲乙', '甲乙']], [['丙', '丙丁']]];
  const blocks = tables.map((pairs) => {
    const strings = [], offsets = [];
    let size = 0;
    for (const pair of pairs) for (const value of [...pair, '']) {
      const bytes = Buffer.from(value + '\0', 'utf16le');
      offsets.push(size); strings.push(bytes); size += bytes.length;
    }
    const head = Buffer.alloc(4 + offsets.length * 4);
    head.writeUInt32LE(offsets.length * 4 + size);
    offsets.forEach((offset, index) => head.writeUInt32LE(offset, 4 + index * 4));
    return { count: offsets.length, bytes: Buffer.concat([head, ...strings]) };
  });
  const head = Buffer.alloc(12);
  head.writeUInt32LE(2); head.writeUInt32LE(blocks[0].count, 4); head.writeUInt32LE(blocks[1].count, 8);
  return Buffer.concat([head, ...blocks.map((block) => block.bytes)]);
}

function node(type, instance, payload) {
  const header = Buffer.alloc(40);
  Buffer.from(type, 'hex').copy(header); Buffer.from(instance, 'hex').copy(header, 16);
  header.writeBigUInt64LE(BigInt(payload.length), 32);
  return Buffer.concat([header, payload]);
}

test('声调词对解析使用相对偏移和空字符串边界，损坏数据明确拒绝', () => {
  const bytes = toneFixture();
  assert.deepEqual(parseChineseToneData(bytes), { repeatPairs: [['甲乙', '甲乙']], verbPairs: [['丙', '丙丁']] });
  for (const damaged of [bytes.subarray(0, 11), bytes.subarray(0, -2)]) assert.throws(() => parseChineseToneData(damaged), /格式无效/u);
  for (const [offset, value] of [[0, 3], [4, 1000000], [12, 1], [16, 999999], [16, 1]]) {
    const damaged = Buffer.from(bytes); damaged.writeUInt32LE(value, offset);
    assert.throws(() => parseChineseToneData(damaged), /格式无效/u);
  }
});

test('有界资源文件读取正确处理八字节对齐、未知节点、缺失文件和截断', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-language-resource-'));
  try {
    assert.equal(loadChineseToneData(directory), null);
    const unknown = node('00'.repeat(16), '00'.repeat(16), Buffer.alloc(3));
    const padding = Buffer.alloc(5);
    const leaf = node('a59d5cb854fc194fb222b038efbfc108', 'dca8df1b6e26f14a84f51c7d9763ce6e', toneFixture());
    const inner = node('bc04f7e548f6d14186f2b0fe5c0fbfff', '00'.repeat(16), Buffer.concat([unknown, padding, leaf]));
    const bytes = node('14989f09ab92984ea8b382867d871cc5', '00'.repeat(16), inner);
    const file = path.join(directory, 'MSTTSLocZhCN.dat');
    fs.writeFileSync(file, bytes);
    assert.deepEqual(loadChineseToneData(directory), parseChineseToneData(toneFixture()));
    const mixed = path.join(directory, 'ZhCN.mixlingual.dat');
    fs.writeFileSync(mixed, bytes);
    assert.deepEqual(loadLanguageResource(directory, 'ZhCN.mixlingual.dat', 'a59d5cb854fc194fb222b038efbfc108', 'dca8df1b6e26f14a84f51c7d9763ce6e'), toneFixture());
    assert.throws(() => loadLanguageResource(directory, '../ZhCN.mixlingual.dat', 'a59d5cb854fc194fb222b038efbfc108', 'dca8df1b6e26f14a84f51c7d9763ce6e'));
    fs.writeFileSync(file, bytes.subarray(0, -2));
    assert.throws(() => loadChineseToneData(directory), /格式无效/u);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('只对资源中的双音节重复词和动宾重叠词施加相应轻声', () => {
  const data = parseChineseToneData(toneFixture());
  assert.deepEqual([...resourceNeutralPositions('甲乙甲乙', data)], [1, 3]);
  assert.deepEqual([...resourceNeutralPositions('丙丙丁', data)], [1]);
  assert.deepEqual([...resourceNeutralPositions('甲乙', data)], []);
  // 原 DLL 先完成第三声，再应用词对轻声，首字应保留已得到的第二声。
  const items = wordTones('甲乙', [{ spelling: 'jia', tone: 3 }, { spelling: 'yi', tone: 3 }]);
  const positions = resourceNeutralPositions('甲乙甲乙', data);
  assert.deepEqual(items.map((item, index) => positions.has(index) ? 0 : item.tone), [2, 0]);
  const retained = { verbPairs: [['挂', '挂红'], ['碰', '碰杯'], ['散', '散热']] };
  assert.deepEqual([...resourceNeutralPositions('请你挂挂红大家碰碰杯先散散热', retained)], []);
});
