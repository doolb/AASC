import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';import path from 'node:path';
import { parsePhoneTable, textToPhonemes, textToPhonemeChunks, textToPhonemeChunksAsync,loadPhoneTable,closePhoneTable } from '../text_frontend.mjs';
import { normalizeText } from '../text_normalizer.mjs';
import { englishPhoneNames, englishToPhones, ipaToPhones, nativeEnglishToPhones } from '../english_frontend.mjs';
import { chineseWords, contextualReadings, splitProsodyText } from '../prosody.mjs';

const table = parsePhoneTable([
  '-bos-:2', '~:1', '-:3', 'br0:68', 'br1:25', 'br3:39', 'br4:17',
  'ni:48', 'i_l:165', 'i_h:6', 'h:166', 'aa_l:118', 'o_l:101', 'punc!:125'
].join('\n'));

test('关闭尚未创建线程的资源表也阻止新请求，重复关闭幂等',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tts-phone-close-')),file=path.join(directory,'phones.txt');
 try{
  fs.writeFileSync(file,'-bos-:2\n');const local=loadPhoneTable(directory);
  await closePhoneTable(local);await closePhoneTable(local);
  for(const text of ['你好','hello','你好。'])await assert.rejects(textToPhonemeChunksAsync(text,local),{status:503});
 }finally{fs.unlinkSync(file);fs.rmdirSync(directory);}
});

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
for (const name of englishPhoneNames) names.add(name);
const fullTable = new Map([...names].map((name, index) => [name, index]));
const reverse = new Map([...fullTable].map(([name, id]) => [id, name]));
const phoneNames = (text) => textToPhonemes(text, fullTable).map((id) => reverse.get(id));

test('数值、日期、时间、百分数与前导零有明确读法', () => {
  assert.equal(normalizeText('2026-12-04，12:30，-3.5，25%。'), '二零二六年十二月四日,十二点三十分,负三点五,百分之二十五。');
  assert.equal(normalizeText('0 10 11 101 1001 10001 100010001 00123'), '零 十 十一 一百零一 一千零一 一万零一 一亿零一万零一 零零一二三');
  assert.equal(normalizeText('１２３ +1.20 12:00'), '一百二十三 正一点二零 十二点');
  assert.equal(normalizeText('1,234.50'), '一千二百三十四点五零');
  for (const text of ['1+2', '1*2', '3/0', '2026-02-30', '24:61', '你好\u0000', '你'.repeat(513)]) assert.throws(() => normalizeText(text));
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

test('同步辅助入口保留已解析英文音素，未解析英文和其他字符明确拒绝', () => {
  const phones = phoneNames('你好，hello world，CPU和GPU。');
  assert.ok(phones.includes('ow1'));
  assert.ok(phones.includes('uw1'));
  assert.throws(() => phoneNames('这是unverifiedword。'), /需要异步/u);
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

test('通用英文覆盖词表外句子、缩合词、缩写、数字与混合文本', async () => {
  for (const text of ['The quick brown fox jumps over the lazy dog.',
    "Don't stop, we're testing version 3.5.", 'Extraordinary opportunities require careful preparation.',
    'NASA and OpenAI support English pronunciation.', 'Dr. Smith bought 12 apples for $3.50.', 'The café serves tea.',
    'constructor',
    '你好，this is a completely new English sentence！']) {
    const chunks = await textToPhonemeChunksAsync(text, fullTable);
    assert.ok(chunks.length > 0);
    assert.ok(chunks.flat().every((id) => reverse.has(id)));
  }
  assert.equal(normalizeText("Don't stop. I have 12 apples."), "Don't stop. I have 十二 apples.");
  assert.equal(normalizeText('Dr. Smith has 3.5 dollars.'), 'Doctor Smith has 三点五 dollars.');
});

test('英语重音、卷舌、音节辅音、缺依赖和取消', async () => {
  assert.deepEqual(ipaToPhones('h|ə|l|ˈoʊ'), ['hh', 'ax', '-', 'l', 'ow1']);
  assert.ok(ipaToPhones('ɹ|ɪ|k|w|ˈaɪɚ').includes('rr'));
  assert.ok(ipaToPhones('b|ˈʌ|t|n̩').includes('ax'));
  assert.equal((await englishToPhones('dog')).at(-1), 'gg');
  assert.equal((await englishToPhones('stop')).at(-1), 'ph');
  const decimal = await englishToPhones('version 3.5');
  assert.equal(decimal.at(-1), 'v');
  assert.ok(decimal.includes('oy'));
  await assert.rejects(englishToPhones('dependencyunavailable', { executable: '/missing-espeak' }), /不可用/u);
  const controller = new AbortController();
  const pending = englishToPhones('cancellationpronunciation', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /取消/u);
  await assert.rejects(englishToPhones('the dog', { signal: controller.signal }), /取消/u);
});

test('重复动词轻声、序列数字与标点簇、词边界切分', () => {
  assert.deepEqual(contextualReadings('看看', ['kan4', 'kan4']), ['kan4', 'kan0']);
  assert.deepEqual(contextualReadings('一二三四', ['yi2', 'er4', 'san1', 'si4']), ['yi1', 'er4', 'san1', 'si4']);
  assert.deepEqual(contextualReadings('去不去', ['qu4', 'bu0', 'qu4']), ['qu4', 'bu4', 'qu4']);
  assert.equal(normalizeText('你好！？欢迎……再见。'), '你好?欢迎…再见。');
  const text = '欢迎使用服务'.repeat(10) + '，' + '这是完整词组测试'.repeat(5) + '。';
  const chunks = splitProsodyText(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks[0].endsWith('，'));
  assert.equal(splitProsodyText('The version is 3.5 and the price is 2.5 dollars.').length, 1);
});

test('Wine 数值语义覆盖英文数值、分数、横杠、温度、货币与单位', async () => {
  assert.equal(normalizeText('version 3.5，12 apples，$3.50，CPU 123。'), 'version 三点五,十二 apples,三点五零美元,CPU 一百二十三。');
  assert.equal(normalizeText('12:00，12:30:05，3/4，3-5，50%，100元，3.5kg。'),
    '十二点,十二点三十分零五秒,四分之三,三杠五,百分之五十,一百元,三点五千克。');
  assert.equal(normalizeText('温度-3.5度，+3度，-5℃，32°F。'), '温度零下三点五度,零上三度,零下五摄氏度,三十二华氏度。');
  for (const [number, spoken] of [['version 3.5', 'version 三点五'], ['3/4', '四分之三'], ['-3.5℃', '零下三点五摄氏度']]) {
    assert.deepEqual(await textToPhonemeChunksAsync(number, fullTable), await textToPhonemeChunksAsync(spoken, fullTable));
  }
});

test('分词修正避免误变调，同时保留非数词和全部文字', () => {
  assert.deepEqual(chineseWords('我很好'), ['我', '很', '好']);
  assert.deepEqual(chineseWords('两把雨伞'), ['两', '把', '雨伞']);
  assert.deepEqual(chineseWords('第一百零一个'), ['第一百零一', '个']);
  assert.deepEqual(chineseWords('零下三点五度'), ['零下', '三点五', '度']);
  assert.deepEqual(chineseWords('三点五千克'), ['三点五', '千克']);
  for (const text of ['一起一样一般万一零下', '一旦决定千万不要放弃', '分开讨论一分钟和一点点', '一个人第一百零一个']) {
    assert.equal(chineseWords(text).join(''), text);
  }
  assert.deepEqual(chineseWords('一起一样一般万一零下'), ['一起', '一样', '一般', '万一', '零下']);
  const phones = phoneNames('我很好，想买两把雨伞。');
  assert.deepEqual(phones.slice(2, 13), ['wu', 'o_l', 'o_h', 'br1', 'h', 'el_l', 'nn_l', 'br1', 'h', 'aa_l', 'o_l']);
  assert.deepEqual(phoneNames('好好学习').slice(6, 9), ['h', 'aa_m', 'o_m']);
});

test('已验证英文读法在含未知词的整句中也生效', async () => {
  const phones = (await textToPhonemeChunksAsync('The quick brown fox jumps over the lazy dog.', fullTable)).flat().map((id) => reverse.get(id));
  assert.deepEqual(phones.slice(2, 4), ['dh', 'ax1']);
  assert.deepEqual(phones.slice(-6, -3), ['dd', 'ao1', 'gg']);
  assert.deepEqual(await englishToPhones("we're testing"), ['wu', 'iy1', 'rr', 'br1', 'tt', 'eh1', '-', 's', 'tt', 'ih', 'ng']);
});

test('原词典优先保留音节和重音，未登录词走原 LTS，ASCII 路径不启动 eSpeak', async () => {
  const lookups = [], predictions = [];
  const options = {
    executable: '/missing-espeak',
    nativeLexicon: { firstPronunciation(word) { lookups.push(word); return word === 'plughlex' ? ['K', 'AE', '1', '-', 'T'] : null; } },
    nativeLts: { pronounce(word) { predictions.push(word); return 'w ah1 g'; } }
  };
  assert.deepEqual(await englishToPhones('plughlex wug', options), ['kk', 'ae1', '-', 'tt', 'br1', 'wu', 'ah1', 'gg']);
  assert.deepEqual(lookups, ['plughlex', 'wug']);
  assert.deepEqual(predictions, ['wug']);
  assert.deepEqual(nativeEnglishToPhones(['K', 'AE', '-', 'F', 'EY', '1']), ['kk', 'ae', '-', 'ff', 'ey1']);
  assert.throws(() => nativeEnglishToPhones(['R', '1']), /重音/u);
  assert.throws(() => nativeEnglishToPhones(['UNKNOWN']), /映射/u);
  await assert.rejects(englishToPhones('éxø', options), /不可用/u);
  const signal = AbortSignal.abort();
  await assert.rejects(englishToPhones('plughlex', { ...options, signal }), /取消/u);
});
