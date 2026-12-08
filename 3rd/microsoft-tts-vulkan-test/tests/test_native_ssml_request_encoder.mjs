/** SSML 请求主链：规则边界、线程契约以及可选的真实 Wine 全量张量对照。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { createNativeSsmlRequestEncoder, loadNativeSsmlRequestEncoder, parseNativeSsmlRate } from '../native_ssml_request_encoder.mjs';
import { createNativeSentenceAbbreviation } from '../native_sentence_abbreviation.mjs';
import { NativeHanFrontendClient } from '../native_han_frontend_client.mjs';
import { assertNativeEncoderChunks } from '../native_encoder_reference.mjs';
import { loadPhoneTable, closePhoneTable, ssmlToPhonemeChunksAsync, textToPhonemeChunksAsync } from '../text_frontend.mjs';

const language = { language: 2052, mode: 0, groupBrackets: true, otherListsAbsent: true,
  special: { entries: [], alternatives: [] }, abbreviation: createNativeSentenceAbbreviation({ language: 2052, otherListsAbsent: true, unicodeVowel: null }) };
function fixture(prepare = () => ({ ids: [1, 2], speedRatios: [1, 1] })) {
  const seen = [];
  const encoder = createNativeSsmlRequestEncoder({ language, encoder: { prepare(text, options) { seen.push({ text, ...options }); return prepare(text, options); } } });
  return { encoder, seen };
}

test('p/s 与原句界共同分段，保留显式停顿及属性，不把空结构当成语音段', () => {
  const { encoder, seen } = fixture();
  const result = encoder.prepare('<speak><p/><p><s>甲<break strength="weak"/>乙。</s><s>丙。丁。</s></p><p>戊</p></speak>');
  assert.deepEqual(seen.map(item => item.text), ['甲乙。', '丙。', '丁。', '戊']);
  assert.equal(seen[0].ssmlContext.nodes[1].explicitBreak.strength, -3);
  assert.equal(seen[0].ssmlContext.nodes[1].start, 1);
  assert.equal(result.segments.length, 4);
  assert.equal(result.unitSpeed, true);
  assert.ok(Object.isFrozen(result.segments));
});

test('break strength/time、say-as 四种模式和风格都以 SSML 上下文进入同一后端', () => {
  const { encoder, seen } = fixture();
  encoder.prepare('<speak>甲<break strength="none"/><break time=".5s"/><mstts:express-as style="cheerful">乙</mstts:express-as></speak>');
  const nodes = seen[0].ssmlContext.nodes;
  assert.equal(nodes[1].explicitBreak.strength, -1);
  assert.equal(nodes[2].explicitBreak.timeMs, 500);
  assert.equal(nodes[3].style, 'cheerful');
  for (const mode of ['characters', 'spell-out', 'spell', 'letters']) {
    encoder.prepare(`<speak><say-as interpret-as="${mode}">ABC</say-as></speak>`);
    assert.equal(seen.at(-1).ssmlContext.nodes[0].kind, 4);
  }
});

test('rate 支持比例、绝对百分比、相对百分比和命名速度，声学张量保持单位速度', () => {
  for (const [input, expected] of [[null, 1], ['1.2', 1.2], ['120%', 1.2], ['+20.00%', 1.2], ['-20%', .8], ['slow', .75]]) assert.equal(parseNativeSsmlRate(input), expected);
  for (const input of ['0', '-1', '-100%', 'NaN', '20wat', '1000000%', '']) assert.throws(() => parseNativeSsmlRate(input), /rate/u);
  const { encoder } = fixture();
  const result = encoder.prepare('<speak>甲<prosody rate="+20%">乙</prosody>丙</speak>');
  assert.deepEqual(result.segments[0].rates.map(item => item.ratio), [1, 1.2, 1]);
  assert.deepEqual(result.segments[0].speedRatios, [1, 1]);
});

test('非法 SSML、未覆盖音色/语言/音素、空内容和后段失败拒绝整个请求', () => {
  const { encoder } = fixture();
  for (const xml of ['', '甲', '<speak>甲', '<speak><break time="bad"/>甲</speak>', '<speak><script>甲</script></speak>',
    '<speak><voice name="other">甲</voice></speak>', '<speak xml:lang="en-US">hi</speak>', '<speak><phoneme ph="x">甲</phoneme></speak>',
    '<speak><prosody rate="bad">甲</prosody></speak>', '<speak/>', '<speak>  <break time="1s"/></speak>']) assert.throws(() => encoder.prepare(xml));
  let count = 0;
  const atomic = fixture(() => { if (++count === 2) throw new Error('后段失败'); return { ids: [1], speedRatios: [1] }; }).encoder;
  assert.throws(() => atomic.prepare('<speak><s>甲</s><s>乙</s></speak>'), /后段失败/u);
  assert.equal(atomic.prepare('<speak>丙</speak>').segments.length, 1);
  for (const output of [{ ids: [192], speedRatios: [1] }, { ids: [1], speedRatios: [.5] }, { ids: [], speedRatios: [] }]) assert.throws(() => fixture(() => output).encoder.prepare('<speak>甲</speak>'));
});

test('SSML、plain 多段和单段共用线程；取消后不交付旧线程结果', async () => {
  const workers = [];
  class FakeWorker extends EventEmitter {
    constructor() { super(); this.sent = []; this.terminations = 0; }
    ref() {} unref() {}
    postMessage(message) { this.sent.push(message); }
    terminate() { this.terminations += 1; return Promise.resolve(0); }
    reply(chunks) { this.emit('message', { id: this.sent.at(-1).id, chunks, unitSpeed: true }); }
  }
  const client = new NativeHanFrontendClient('/local-model', { createWorker() { const worker = new FakeWorker(); workers.push(worker); return worker; } });
  try {
    const ssml = client.prepareSsml('<speak>甲</speak>'), plain = client.prepareChunks('乙。丙。');
    assert.equal(workers[0].sent[0].ssml, true);
    workers[0].reply([[1]]); assert.deepEqual(await ssml, [[1]]);
    assert.equal(workers.length, 1); assert.equal(workers[0].sent[1].ssml, undefined);
    workers[0].reply([[2], [3]]); assert.deepEqual(await plain, [[2], [3]]);
    await assert.rejects(client.prepareSsml('<speak>'), { status: 422 });
    const controller = new AbortController(), active = client.prepareSsml('<speak>丁</speak>', { signal: controller.signal });
    const rejected = assert.rejects(active, /取消/u); controller.abort(); await rejected;
    assert.equal(workers[0].terminations, 1);
    const next = client.prepareSsml('<speak>戊</speak>'); workers[0].reply([[9]]); workers[1].reply([[4]]);
    assert.deepEqual(await next, [[4]]);
  } finally { await client.close(); }
});

const manifest = new URL('../.cache/ssml-refs-manifest.json', import.meta.url);
const models = new URL('../../tts-server/models/extracted/', import.meta.url).pathname;
let realEncoder;
const cases = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : [];
test('Wine SSML 清单存在时必须包含全部八组验收项目', { skip: !cases.length }, () => {
  assert.deepEqual(cases.map(item => item.name).sort(), ['break-strengths', 'break-time', 'p-s-segments', 'prosody-rate', 'style-default', 'style-cheerful', 'say-as-chars', 'mixed-ssml'].sort());
});
for (const item of cases) {
  test(`真实 Wine SSML ${item.name}：逐段逐编号及 speed_ratios 100% 一致`, () => {
    realEncoder ??= loadNativeSsmlRequestEncoder(models);
    const result = realEncoder.prepare(item.ssml);
    assert.equal(result.segments.length, item.segments);
    assert.deepEqual(result.segments.map(segment => segment.ids.length), item.lengths);
    assertNativeEncoderChunks(item.directory, result.segments);
    if (item.name === 'break-time') assert.deepEqual(result.segments[0].ssmlSilenceEvents.map(event => event.result), [300, 1000]);
    if (item.name === 'prosody-rate') assert.equal(result.segments[0].rates[0].ratio, 1.2);
  });
}

test('真实线程 SSML/文本复用、非法 SSML 失败后恢复和资源关闭', { skip: !cases.length }, async () => {
  const table = loadPhoneTable(models);
  try {
    const reference = realEncoder ??= loadNativeSsmlRequestEncoder(models);
    assert.deepEqual(await ssmlToPhonemeChunksAsync(cases[0].ssml, table), reference.prepare(cases[0].ssml).segments.map(segment => segment.ids));
    await assert.rejects(ssmlToPhonemeChunksAsync('<speak>甲', table));
    const text = '你好';
    assert.deepEqual(await ssmlToPhonemeChunksAsync(`<speak>${text}</speak>`, table), await textToPhonemeChunksAsync(text, table));
    await assert.rejects(textToPhonemeChunksAsync('<speak>你好</speak>', table));
  } finally { await closePhoneTable(table); }
  await assert.rejects(ssmlToPhonemeChunksAsync('<speak>甲</speak>', table), { status: 503 });
});

test('真实 SSML 静音计划精确映射词尾 br 与句首 br0，线程新旧接口兼容', { skip: !cases.length }, async () => {
  const encoder = realEncoder ??= loadNativeSsmlRequestEncoder(models);
  const timed = encoder.prepare(cases.find(item => item.name === 'break-time').ssml).segments[0];
  assert.deepEqual(timed.silences, [{ phoneIndex: 13, durationMs: 300 }, { phoneIndex: 25, durationMs: 1000 }]);
  const strengths = encoder.prepare(cases.find(item => item.name === 'break-strengths').ssml).segments[0];
  assert.deepEqual(strengths.silences.map(item => item.durationMs), [0, 500, 750, 1000, 1250]);
  const initial = encoder.prepare('<speak><break time="300ms"/>你好<break strength="x-weak"/>世界</speak>').segments[0];
  assert.deepEqual(initial.silences[0], { phoneIndex: 1, durationMs: 300 });
  assert.equal(initial.silences[1].durationMs, 250);
  const client = new NativeHanFrontendClient(models);
  try {
    const item = cases.find(item => item.name === 'prosody-rate');
    const plan = await client.prepareSsmlRequest(item.ssml);
    assert.deepEqual(plan.segmentRates, [1.2]);
    assert.deepEqual(plan.silences, [[]]);
    assert.deepEqual(await client.prepareSsml(item.ssml), plan.chunks);
  } finally { await client.close(); }
});
