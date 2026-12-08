import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeSsml } from '../native_ssml_parser.mjs';
import { applyNativeStyleBreakChain, projectNativeSsmlBreaks } from '../native_ssml_prosody.mjs';
import { resolveNativeSilenceDuration } from '../native_silence_duration.mjs';
import { createNativeSentenceAbbreviation } from '../native_sentence_abbreviation.mjs';
import { createNativeSentenceProducer } from '../native_sentence_producer.mjs';
import { nativeWorkerSsmlTextOffset } from '../native_worker_ssml.mjs';

const textNodes = (nodes) => nodes.filter((node) => node.text !== null);
const breakNodes = (nodes) => nodes.filter((node) => node.kind === 1);
const makeWord = (start, overrides = {}) => ({
  start, kind: 0, hasPron: 1, state: 2, level: 0,
  stateLocked: 0, guardB: 0, boundary: 0, boundaryLocked: 0, ...overrides
});
const stateLevel = (words) => words.map(({ state, level }) => [state, level]);

test('原 worker 模板输出 7/6/0，保留音色、rate、UTF-16 位置并可送入原普通生产器', () => {
  const prefix = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">' +
    '<voice name="示例 &amp; &quot;晓晓&quot;"><prosody rate="-20.00%">';
  const nodes = parseNativeSsml(prefix + '甲🙋。乙。' + '</prosody></voice></speak>');
  assert.deepEqual(nodes.map(({ kind, length, attribute, text }) => ({ kind, length, attribute, text })), [
    { kind: 7, length: 0, attribute: 0, text: null },
    { kind: 6, length: 0, attribute: 0, text: null },
    { kind: 0, length: 6, attribute: 0, text: '甲🙋。乙。' }
  ]);
  assert.equal(nodes[2].sourceStart, nativeWorkerSsmlTextOffset('示例 & "晓晓"', -2));
  assert.equal(nodes[2].start, 0);
  assert.equal(nodes[2].lang, 'zh-CN');
  assert.equal(nodes[2].voice, '示例 & "晓晓"');
  assert.equal(nodes[2].rate, '-20.00%');

  const producer = createNativeSentenceProducer(nodes, {
    language: 2052, mode: 0, groupBrackets: true, otherListsAbsent: true,
    special: { entries: [], alternatives: [] },
    abbreviation: createNativeSentenceAbbreviation({ language: 2052, otherListsAbsent: true, unicodeVowel: null })
  });
  const first = producer.next();
  const second = producer.next();
  assert.equal(first.text + second.text, '甲🙋。乙。');
  assert.equal(producer.next().status, 1);
});

test('嵌套语音、段、句、rate、say-as、phoneme、style 属性按作用域继承和恢复', () => {
  const xml = '<speak xml:lang="zh-CN" xmlns:mstts="https://www.w3.org/2001/mstts"><voice name="晓晓">' +
    '<p><s>甲<prosody rate="slow">乙<say-as interpret-as="characters">AB</say-as>丙</prosody></s>' +
    '<p xml:lang="en-US"><s><mstts:express-as style="fixture"><phoneme alphabet="ipa" ph="kæt">cat</phoneme>' +
    '<voice name="Ryan">dog</voice></mstts:express-as>bird</s></p><s>丁</s></p></voice>戊</speak>';
  const nodes = parseNativeSsml(xml);
  const [a, b, ab, c, cat, dog, bird, d, e] = textNodes(nodes);
  assert.deepEqual([a.text, b.text, ab.text, c.text, cat.text, dog.text, bird.text, d.text, e.text],
    ['甲', '乙', 'AB', '丙', 'cat', 'dog', 'bird', '丁', '戊']);
  assert.deepEqual([a.rate, b.rate, ab.rate, c.rate, d.rate], [null, 'slow', 'slow', 'slow', null]);
  assert.equal(ab.kind, 4);
  assert.equal(ab.interpretAs, 'characters');
  assert.equal(c.interpretAs, null);
  assert.deepEqual([cat.kind, cat.alphabet, cat.ph, dog.ph], [9, 'ipa', 'kæt', null]);
  assert.deepEqual([cat.lang, dog.lang, d.lang, cat.voice, dog.voice, bird.voice, e.voice],
    ['en-US', 'en-US', 'zh-CN', '晓晓', 'Ryan', '晓晓', null]);
  assert.equal(cat.style, 'fixture');
  assert.equal(cat.styleScope, dog.styleScope);
  assert.equal(bird.style, null);
  assert.notEqual(a.paragraph, cat.paragraph);
  assert.equal(a.paragraph, d.paragraph);
  assert.notEqual(a.sentence, d.sentence);
  assert.deepEqual(nodes.filter((node) => [6, 7].includes(node.kind)).map(({ kind }) => kind),
    [7, 6, 7, 6, 7, 6, 7, 6]);
});

test('原拼读节点 kind=4 和普通 say-as 均保留属性，可作为显式停顿前词', () => {
  const text = '<speak><say-as interpret-as="spell-out">A</say-as><break strength="weak"/>' +
    '<say-as interpret-as="cardinal">2</say-as></speak>';
  const nodes = parseNativeSsml(text);
  assert.deepEqual(textNodes(nodes).map(({ kind, interpretAs }) => [kind, interpretAs]),
    [[4, 'spell-out'], [0, 'cardinal']]);
  const { words } = projectNativeSsmlBreaks(nodes, [makeWord(0, { kind: 4 }), makeWord(1)]);
  assert.deepEqual([words[0].state, words[0].level, words[0].stateLocked], [3, 1, 1]);
});

test('XML 声明、命名空间别名、实体、注释、CDATA 与原 worker 换行', () => {
  const nodes = parseNativeSsml('\uFEFF<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<!--说明--><v:speak xmlns:v="http://www.w3.org/2001/10/synthesis" ' +
    'xmlns:x="https://www.w3.org/2001/mstts" xml:lang="zh&#45;CN">' +
    '<x:express-as style="a&#x2d;b"><v:voice name="x>y &apos;z&apos;">' +
    '&amp; &lt; &gt; &quot; &apos; &#65; &#x1F600; &amp;lt;\r\n&#13;<!--段中注释-->' +
    '<![CDATA[<break>&amp;]]>好</v:voice></x:express-as></v:speak>');
  const [decoded, literal, after] = textNodes(nodes);
  assert.equal(decoded.text, '& < > " \' A 😀 &lt; \n\r');
  assert.equal(decoded.lang, 'zh-CN');
  assert.equal(decoded.voice, "x>y 'z'");
  assert.equal(decoded.style, 'a-b');
  assert.equal(literal.text, '<break>&amp;');
  assert.equal(literal.start, decoded.length);
  assert.equal(after.start, decoded.length + literal.length);
  assert.equal(after.text, '好');
  assert.equal(breakNodes(nodes).length, 0);
});

test('原 44b940/44b970 的六档强度与 0dcd40 状态、等级和锁逐项对应', () => {
  const cases = [
    ['none', -1, 1, 0], ['x-weak', -2, 2, 0], ['weak', -3, 3, 1],
    ['medium', -4, 4, 3], ['strong', -5, 5, 7], ['x-strong', -6, 5, 0]
  ];
  const xml = '<speak>' + cases.map(([strength]) => `甲<break strength="${strength}"/>`).join('') + '</speak>';
  const nodes = parseNativeSsml(xml);
  assert.deepEqual(breakNodes(nodes).map((node) => node.explicitBreak.strength), cases.map((item) => item[1]));
  const lexical = cases.map((_, index) => makeWord(index));
  const result = projectNativeSsmlBreaks(nodes, lexical);
  const written = result.words.filter(({ kind }) => kind === 0);
  assert.deepEqual(stateLevel(written), cases.map((item) => item.slice(2)));
  assert.ok(written.every(({ stateLocked, guardB, boundaryLocked }) => stateLocked === 1 && guardB === 1 && boundaryLocked === 0));
  assert.deepEqual(result.silenceEvents, []);
  assert.ok(lexical.every(({ state, stateLocked }) => state === 2 && stateLocked === 0));
  const paragraph = projectNativeSsmlBreaks(nodes, lexical, { isParagraphBreak: true });
  assert.equal(paragraph.words.at(-2).state, 6);
});

test('显式时间优先并投影为逐标签静音事件，连续停顿与句首停顿保留自己的时长', () => {
  const xml = '<speak><break time="0.125s"/>甲，<break strength="strong" time="1.25s"/>' +
    '<break time="21.5ms"></break>乙<break time="0ms"/><break/></speak>';
  const nodes = parseNativeSsml(xml);
  assert.deepEqual(breakNodes(nodes).map((node) => [node.explicitBreak.strength, node.explicitBreak.timeMs]),
    [[-7, 125], [-5, 1250], [-7, 22], [-7, 0], [-7, null]]);
  const result = projectNativeSsmlBreaks(nodes, [
    makeWord(0), makeWord(1, { kind: 1, hasPron: 0 }), makeWord(2)
  ]);
  assert.deepEqual(result.words.map((word) => word.kind), [3, 0, 1, 3, 3, 0, 3, 3]);
  assert.deepEqual(result.words.filter(({ kind }) => kind === 0).map(({ state, stateLocked }) => [state, stateLocked]), [[1, 1], [1, 1]]);
  assert.deepEqual(result.silenceEvents.map(({ source, owner, result: duration }) => [source, owner, duration]),
    [[0, null, 125], [3, 1, 1250], [4, 1, 22], [6, 5, 0]]);
  for (const event of result.silenceEvents) {
    assert.equal(nodes[event.nodeIndex].explicitBreak.timeMs, event.result);
    assert.equal(resolveNativeSilenceDuration(event.word, event.config), event.result);
    assert.equal(result.words[event.source].duration, event.result);
    assert.equal(result.words[event.source].explicitBreak.strength, -1);
  }
  assert.equal(parseNativeSsml('<speak><break time="150s"/></speak>').at(-1).explicitBreak.timeMs, 65535);
});

test('显式边界码与锁透传，段句开头的 break 不回写前段词', () => {
  const nodes = parseNativeSsml('<speak><p><s>甲</s><s><break strength="weak"/>乙<break strength="strong"/></s></p></speak>');
  // 普通 <break> 不带 boundarytone；投影也接收上游已经解码的原边界码。
  breakNodes(nodes).at(-1).explicitBreak.boundary = 1005;
  const { words } = projectNativeSsmlBreaks(nodes, [makeWord(0), makeWord(1)]);
  assert.equal(words[0].stateLocked, 0);
  assert.deepEqual([words[2].state, words[2].boundary, words[2].boundaryLocked], [5, 1005, 1]);
});

test('0ddcc8 逐词分支跳过标点回溯，比较属性对象身份并仅修改 state=4 的 level', () => {
  const originalAttribute = {};
  const nextAttribute = {};
  const words = [
    makeWord(0, { attributeId: originalAttribute }),
    makeWord(1, { kind: 1, hasPron: 0 }),
    makeWord(2, { state: 4, level: 3, stateLocked: 1, attributeName: 'name', attributeId: nextAttribute }),
    makeWord(3, { state: 4, level: 3, attributeName: 'name', attributeId: nextAttribute }),
    makeWord(4, { state: 4, level: 3, attributeName: 'other', attributeId: originalAttribute }),
    makeWord(5, { state: 3, level: 3, attributeName: 'name', attributeId: nextAttribute })
  ];
  const styleConfig = new Map([['fixture', new Set(['name'])]]);
  const result = applyNativeStyleBreakChain(words, { style: 'fixture', styleConfig });
  assert.deepEqual(stateLevel(result), [[2, 0], [2, 0], [4, 5], [4, 3], [4, 3], [3, 3]]);
  assert.equal(result[2].stateLocked, 1);
  assert.equal(words[2].level, 3);
});

test('0ddcc8 范围分支分别处理范围内部、末词和末词前的可发音词', () => {
  const styleConfig = new Map([['fixture', 'range']]);
  const words = [
    makeWord(0), makeWord(1, { stateLocked: 1, level: 7 }), makeWord(2),
    makeWord(3, { kind: 1, hasPron: 0 }), makeWord(4), makeWord(5)
  ];
  const result = applyNativeStyleBreakChain(words, {
    style: 'fixture', styleConfig, ranges: [{ start: 1, end: 5 }]
  });
  assert.deepEqual(stateLevel(result), [[2, 0], [2, 4], [4, 4], [2, 4], [3, 1], [2, 0]]);
  const singleton = applyNativeStyleBreakChain([
    makeWord(0), makeWord(1, { stateLocked: 1, level: 7 })
  ], { style: 'fixture', styleConfig, ranges: [{ start: 1, end: 2 }] });
  assert.deepEqual(stateLevel(singleton), [[4, 4], [2, 7]]);
  assert.throws(() => applyNativeStyleBreakChain(words, {
    style: 'fixture', styleConfig, ranges: [{ start: 4, end: 4 }]
  }), /范围无效/);
});

test('XML style 与 0dcd40 联动，重复风格标签的词链独立结算', () => {
  const styleConfig = new Map([['fixture', new Set(['name'])], ['range', 'range']]);
  const xml = '<speak>甲<mstts:express-as style="fixture">乙<break strength="medium"/></mstts:express-as>' +
    '<mstts:express-as style="range">丙</mstts:express-as><mstts:express-as style="range">丁</mstts:express-as></speak>';
  const lexical = [
    makeWord(0), makeWord(1, { attributeName: 'name', attributeId: 1 }), makeWord(2), makeWord(3)
  ];
  const { words } = projectNativeSsmlBreaks(parseNativeSsml(xml), lexical, { styleConfig });
  assert.deepEqual(stateLevel(words), [[2, 0], [4, 5], [2, 0], [4, 4], [3, 1]]);
  assert.equal(words[1].stateLocked, 1);
});

test('default、空、未配置的 XML 风格保持 no-op', () => {
  const styleConfig = new Map([['default', 'range'], ['', 'range']]);
  for (const style of [null, '', 'default', 'unknown']) {
    const words = [makeWord(0), makeWord(1)];
    assert.deepEqual(applyNativeStyleBreakChain(words, { style, styleConfig, ranges: [{ start: 0, end: 2 }] }), words);
    const attribute = style === null ? '' : ` style="${style}"`;
    const nodes = parseNativeSsml(`<speak><mstts:express-as${attribute}>甲乙</mstts:express-as></speak>`);
    assert.deepEqual(projectNativeSsmlBreaks(nodes, words, { styleConfig }).words, words);
  }
});

test('拒绝 DTD、实体声明、未知实体与非法 XML 码点', () => {
  const invalid = [
    '<!DOCTYPE speak><speak>甲</speak>',
    '<!DOCTYPE speak [<!ENTITY fixture SYSTEM "urn:fixture">]><speak>&fixture;</speak>',
    '<speak><!ENTITY fixture "甲"></speak>',
    '<speak>&fixture;</speak>',
    '<speak>&amp</speak>',
    '<speak><voice name="&nope;">甲</voice></speak>',
    ...['&#0;', '&#xD800;', '&#x110000;', '&#xFFFF;', '&#;', '&#x;', '&#x0b;', '\u0001', '\ud800']
      .map((text) => '<speak>' + text + '</speak>')
  ];
  for (const xml of invalid) assert.throws(() => parseNativeSsml(xml), SyntaxError, xml);
});

test('拒绝 XML 畸形、非法标签、重复属性与无效的强度和时间格式', () => {
  const invalid = [
    '', '<voice name="v"/>', '<speak/><speak/>', '<speak>甲</speak>乙',
    '<speak><s>甲</p></speak>', '<speak><p>', '<speak><speak/></speak>',
    '<speak><unknown/></speak>', '<speak><a:break/></speak>', '<speak><1voice/></speak>',
    '<speak><mstts:express-as xmlns:mstts="urn:wrong"/></speak>',
    '<speak><voice name="v" name="w"/></speak>', '<speak><voice name=v/></speak>',
    '<speak><voice name="v"xml:lang="en"/></speak>', '<speak><voice name="a<b"/></speak>',
    '<speak><voice name="v></speak>', '<speak><s / ></speak>', '<speak>]]></speak>',
    '<speak><!--a--b--></speak>', '<speak><![CDATA[甲</speak>', '<?xml version="x"?><speak/>',
    '<speak><break><s/></break></speak>', '<speak><break>甲</break></speak>',
    '<speak><break strength="very-strong"/></speak>',
    ...['-1s', '1', 'NaNms', '1M', '1s junk', '1e2ms', '']
      .map((time) => `<speak><break time="${time}"/></speak>`)
  ];
  for (const xml of invalid) assert.throws(() => parseNativeSsml(xml), SyntaxError, xml);
  assert.throws(() => parseNativeSsml(null), TypeError);
});

test('输入恰好 16384 个 UTF-16 码元、深度恰好 32 可解析，超过即拒绝', () => {
  const makeXml = (count) => '<speak>' + '😀'.repeat(count) + '甲</speak>';
  assert.equal(makeXml(8184).length, 16384);
  assert.equal(textNodes(parseNativeSsml(makeXml(8184)))[0].length, 16369);
  assert.throws(() => parseNativeSsml(makeXml(8185)), /16384/);
  const nested = (count, child) => '<speak>' + '<prosody>'.repeat(count) + child + '</prosody>'.repeat(count) + '</speak>';
  assert.equal(textNodes(parseNativeSsml(nested(31, '甲')))[0].text, '甲');
  assert.throws(() => parseNativeSsml(nested(31, '<break/>')), /32/);
});

test('停顿投影拒绝超出文本范围或逆序的分词位置', () => {
  const nodes = parseNativeSsml('<speak>甲<break/>乙</speak>');
  assert.throws(() => projectNativeSsmlBreaks(nodes, [makeWord(2)]), /超出节点文本范围/);
  assert.throws(() => projectNativeSsmlBreaks(nodes, [makeWord(1), makeWord(0)]), /排序/);
});
