import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parsePhoneTable, textToPhonemes, textToPhonemeChunks } from '../text_frontend.mjs';
import { normalizeText } from '../text_normalizer.mjs';

const table = parsePhoneTable([
  '-bos-:2', '~:1', '-:3', 'br0:68', 'br1:25', 'br3:39', 'br4:17',
  'ni:48', 'i_l:165', 'i_h:6', 'h:166', 'aa_l:118', 'o_l:101', 'punc!:125'
].join('\n'));

test('你好与 Wine 采集的音素编号一致，且处理第三声变调', () => {
  assert.deepEqual(textToPhonemes('你好', table), [2, 68, 48, 165, 6, 3, 166, 118, 101, 17, 1]);
  assert.deepEqual(textToPhonemes('你好！', table), [2, 68, 48, 165, 6, 3, 166, 118, 101, 17, 125, 1]);
});

test('拒绝未知文本、表情及不完整音素表', () => {
  for (const text of ['', 'unverifiedword', '你好😀']) assert.throws(() => textToPhonemes(text, table));
  assert.throws(() => textToPhonemes('你好', new Map()));
  assert.throws(() => parsePhoneTable('ni:48\nni:49'));
  assert.equal(parsePhoneTable('ni:48\nh:48').get('h'), 48);
});

const syllables = JSON.parse(fs.readFileSync(new URL('../data/zh-syllables.json', import.meta.url)));
const english = JSON.parse(fs.readFileSync(new URL('../data/en-words.json', import.meta.url)));
const names = new Set(['-bos-', '~', '-', 'br0', 'br1', 'br3', 'br4', 'punc,', 'punc。', 'punc.', 'punc!', 'punc?', 'punc;', 'punc、']);
for (const [initial, first, last] of Object.values(syllables)) {
  names.add(initial);
  for (const tone of ['l', 'm', 'h']) { names.add(`${first}_${tone}`); names.add(`${last}_${tone}`); }
}
for (const phones of Object.values(english)) for (const name of phones) names.add(name);
const fullTable = new Map([...names].map((name, index) => [name, index]));
const reverse = new Map([...fullTable].map(([name, id]) => [id, name]));
const phoneNames = (text) => textToPhonemes(text, fullTable).map((id) => reverse.get(id));

test('数值、日期、时间、百分数与前导零有明确读法', () => {
  assert.equal(normalizeText('2026-12-04，12:30，-3.5，25%。'), '二零二六年十二月四日,十二点三十分,负三点五,百分之二十五。');
  assert.equal(normalizeText('0 10 11 101 1001 10001 100010001 00123'), '零 十 十一 一百零一 一千零一 一万零一 一亿零一万零一 零零一二三');
  assert.equal(normalizeText('１２３ +1.20 12:00'), '一百二十三 正一点二零 十二点整');
  assert.equal(normalizeText('1,234.50'), '一千二百三十四点五零');
  for (const text of ['1+2', '1-2', '2026-02-30', '24:61', '你好\u0000', '你'.repeat(513)]) assert.throws(() => normalizeText(text));
});

test('数字与对应中文读法产生相同音素', () => {
  assert.deepEqual(phoneNames('有123个苹果，完成25%。'), phoneNames('有一百二十三个苹果，完成百分之二十五。'));
});

test('上下文多音字、变调与修正的音节映射', () => {
  const phones = phoneNames('重庆银行重新行走，音乐快乐。');
  assert.ok(phones.includes('chu'));
  assert.ok(phones.includes('yv'));
  assert.deepEqual(phoneNames('汽车').slice(-5, -2), ['ch', 'el_h', 'el_h']);
  assert.ok(phoneNames('摧毁古怪让步').includes('cu'));
  assert.deepEqual(phoneNames('你好').slice(2, 5), ['ni', 'i_l', 'i_h']);
});

test('已验证英文混合保留英文音素，未知英文和其他字符明确拒绝', () => {
  const phones = phoneNames('你好，hello world，CPU和GPU。');
  assert.ok(phones.includes('ow1'));
  assert.ok(phones.includes('uw1'));
  assert.throws(() => phoneNames('这是unverifiedword。'), /未验证英文词/u);
  assert.throws(() => textToPhonemeChunks('你好。😀', fullTable));
  assert.throws(() => textToPhonemeChunks('……', fullTable));
});

test('多种标点和长文本按句分块，每块保留起止标记', () => {
  const result = textToPhonemeChunks('“你好”；请问：你好？\n欢迎！再见……', fullTable);
  assert.equal(result.length, 3);
  for (const ids of result) {
    assert.equal(reverse.get(ids[0]), '-bos-');
    assert.equal(reverse.get(ids.at(-1)), '~');
  }
  const long = textToPhonemeChunks('欢迎使用语音服务。'.repeat(30), fullTable);
  assert.equal(long.length, 30);
  assert.ok(long.every((chunk) => chunk.length < 100));
  assert.ok(textToPhonemeChunks('你好'.repeat(120), fullTable).length >= 3);
  assert.ok(textToPhonemeChunks('你'.repeat(79) + 'Microsoft欢迎。', fullTable).length >= 2);
});
