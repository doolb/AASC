import {probeHanFallback} from './probe_dll_han_fallback.mjs';
import {writeNativeRnnPronunciation} from './native_rnn_writeback.mjs';
import {loadNativePhoneComparator} from './native_phone_compare.mjs';
import { loadNativePhoneConverter } from './native_phone_converter.mjs';
import { loadNativeCrossPosMapping } from './native_cross_pos_mapping.mjs';
import { prepareNativeCrossPosCandidates } from './native_cross_pos_candidates.mjs';
import { loadNativeCaseNetwork } from './native_case_network.mjs';
import { predictNativeCrfWord, nativeCrfSinglePrediction, selectNativeCrfPronunciation, writeNativeCrfPronunciation, acceptsNativePolyphonyScope } from './native_crf_decode.mjs';
import { nativeCaseInsensitiveText } from './native_case.mjs';
import { nativeCrfCharacterContext, nativeCrfContextFeatures } from './native_crf_context.mjs';
import { loadNativeCrfModels } from './native_crf.mjs';
import { loadNativePolyphonyRnn, selectNativePolyphonyCandidate, flattenNativePolyphonyTokens } from './native_polyphony_rnn.mjs';
/** 显式隔离参考：原分词/音节化与独立实现比较；所有模型和报告只留本机。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadNativeWordBreaker, nativeCharacterClass, nativeWordsFromLabels } from './native_wordbreaker.mjs';
import { loadNativeSyllables } from './native_syllables.mjs';
import { buildTnForest, projectTnForest, renderTnForest, selectTnText } from './native_tn_builder.mjs';
import { pruneTnForest } from './native_tn_forest.mjs';
import { tnForestCases } from './tests/fixtures/tn_forest_cases.mjs';
import { recognizeTnPrefix } from './native_tn_matcher.mjs';
import { loadNativeTnNetwork, isNativeTnSpace, isNativeTnAlpha } from './native_tn_network.mjs';
import { loadNativePosDefinitions, analyzeNativePosWords, tagNativePosTokens, prepareNativePosCandidates } from './native_pos_definitions.mjs';
import { applyNativePosContext, applyNativePosLexical, loadNativePosRules } from './native_pos_rules.mjs';
import { posContextCases, posLexicalCases } from './tests/fixtures/pos_context_cases.mjs';
import { loadNativeRnnPos } from './native_rnn_pos.mjs';
import { loadNativeLts } from './native_lts.mjs';
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions, loadNativeLexicon, selectNativePronunciation } from './native_lexicon.mjs';

const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const DLL_HASH = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (file) => `Z:${file.replace(/\//gu, '\\')}`;

function randomGenerator() {
  let seed = 0x20261204;
  return (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
}

async function runProbe(executable, dll, model, input, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn('wine', [executable, toWine(dll), toWine(model), ...args], {
      cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let output = '', settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) { child.kill('SIGKILL'); reject(error); } else resolve(output.replace(/\r/gu, ''));
    };
    const timer = setTimeout(() => finish(new Error('原前端参考超时')), 60000);
    child.on('error', () => finish(new Error('原前端参考 Wine 不可用')));
    child.stdin.on('error', () => finish(new Error('原前端参考通信失败')));
    child.stderr.on('data', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (part) => { output += part; if (output.length > 16 * 1024 * 1024) finish(new Error('原前端参考输出过大')); });
    child.on('close', (code) => finish(code === 0 ? null : new Error('原前端参考函数失败')));
    child.stdin.end(input);
  });
}

async function wordBreaker(exe, dll, modelDirectory) {
  const model = loadNativeWordBreaker(modelDirectory);
  if (!model) throw new Error('缺少原中文 LSTM 分词资源');
  const random = randomGenerator(), filename = path.join(modelDirectory, 'MSTTSLocZhCN.dat');
  const texts = ['今天天气很好欢迎来到这里', '研究生命起源', '南京市长江大桥', '中华人民共和国', '重庆银行行长重新开始工作',
    '请到展览馆看展览', '一不小心就不会了', 'OpenAI', '今天是第一天', "中文 hello-world don't 12.5%", '  你好 世界  ',
    '①②③中国１２３你好', '今天……明天——昨天--Hello', 'café ÀÜＡＺａｚ 你好'];
  const chinese = '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经展览馆你好今天现在北京欢迎重庆银行长';
  const mixed = "你好吗今天工作是的中国我很欢迎来到这里OpenAIHTTPsAbCdEF0123456789-'.,!?:;%（）<>_/   ①⑨㊿０９ＡＺａｚéàü";
  for (let index = 0; index < 768; index += 1) {
    const alphabet = index < 512 ? chinese : mixed;
    texts.push(Array.from({ length: 1 + random(160) }, () => alphabet[random(alphabet.length)]).join(''));
  }
  for (const length of [18, 19, 20, 21, 38, 39, 40, 41, 79, 80, 81, 127, 128, 255, 256, 511, 512, 1024]) {
    texts.push(Array.from({ length }, () => chinese[random(chinese.length)]).join(''));
  }
  const classes = await runProbe(exe, dll, filename, '', ['classes']);
  if (classes.length !== 65536) throw new Error('原字符分类参考不完整');
  const classDifferences = [];
  for (let code = 0; code < 65536; code += 1) if (nativeCharacterClass(code) !== Number(classes[code])) classDifferences.push(code);
  const reference = (await runProbe(exe, dll, filename, texts.join('\n') + '\n')).trimEnd().split('\n').map(JSON.parse);
  if (reference.length !== texts.length) throw new Error('原分词参考不完整');
  const mismatches = [], start = performance.now();
  for (let index = 0; index < texts.length; index += 1) {
    const text = texts[index], labels = model.predict(text), words = nativeWordsFromLabels(text, labels);
    const expected = reference[index], expectedWords = expected.words.map((codes) => String.fromCharCode(...codes));
    if (expected.status || JSON.stringify(labels) !== JSON.stringify(expected.labels) || JSON.stringify(words) !== JSON.stringify(expectedWords)) {
      mismatches.push({ text, labels, expectedLabels: expected.labels, words, expectedWords });
    }
  }
  return { cases: texts.length, characterCases: classes.length, classDifferences, elapsedMs: performance.now() - start, mismatches,
    scope: 'LSTM 标签和原词界后处理；不等于上下文词性、发音及韵律组词完整复刻' };
}

async function syllables(exe, dll, modelDirectory) {
  const model = loadNativeSyllables(modelDirectory), lts = loadNativeLts(modelDirectory);
  if (!model || !lts) throw new Error('缺少原英文音节化/LTS资源');
  const definitions = loadLanguageResource(modelDirectory, 'MSTTSLocEnUS.dat', '4b58a5296f5a4d4dbc817b524468fe8c', '641b3f15ac812e4c8eab132a1aef81c3', 65536);
  const names = parseNativePhoneDefinitions(definitions), byName = new Map([...names].map(([code, name]) => [name.toUpperCase(), code]));
  const inputs = [[23, 7, 29, 7], [7, 1, 14, 7], [7, 35, 36, 7], [7, 37, 35, 36, 7], [7, 5, 31, 14, 7, 6], [7, 2, 8, 2, 9], [7], [14, 31, 37]];
  const random = randomGenerator(), ids = [...names.keys()];
  // 验证元音/辅音/特殊属性和空音节组，不能仅使用未音节化的LTS输入。
  for(const code of ids)for(const input of [[code],[code,2,code],[7,7,code,2,7],[2,code],[code,2],[code,2,2,7]])inputs.push(input);
  for (let index = 0; index < 2048; index += 1) inputs.push(Array.from({ length: 1 + random(160) }, () => ids[random(ids.length)]));
  const spellings = ['extraordinary', 'pseudoword', 'OpenAI', 'phonotactic', 'concurrency', 'cancellation', 'multilingual'];
  for (let index = 0; index < 512; index += 1) spellings.push('a' + Array.from({ length: 1 + random(60) }, () => 'abcdefghijklmnopqrstuvwxyz'[random(26)]).join(''));
  const tokensToIds = (tokens) => tokens.flatMap((token) => {
    const key = token.toUpperCase();
    if (byName.has(key)) return [byName.get(key)];
    const match = /^([A-Z]+)([12])$/u.exec(key);
    if (!match || !byName.has(match[1]) || !byName.has(match[2])) throw new Error('参考 LTS 包含未知音素');
    return [byName.get(match[1]), byName.get(match[2])];
  });
  const generated = spellings.map((word) => lts.pronounce(word).trim().split(/\s+/u));
  inputs.push(...generated.map(tokensToIds));
  const reference = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocEnUS.dat'), inputs.map((value) => value.join(',')).join('\n') + '\n')).trimEnd().split('\n');
  if (reference.length !== inputs.length) throw new Error('原音节化参考不完整');
  const mismatches = [], start = performance.now();
  for (let index = 0; index < inputs.length; index += 1) {
    const [status, valid, ...expected] = reference[index].split(' ').map(Number), actual = model.splitIds(inputs[index]);
    const generatedIndex = index - (inputs.length - generated.length);
    const namesMatch = generatedIndex < 0 || JSON.stringify(model.syllabify(generated[generatedIndex])) === JSON.stringify(expected.map((code) => names.get(code)));
    const complete=valid===1?inputs[index]:expected;
    if (status || ![0,1].includes(valid) || Number(model.isComplete(inputs[index]))!==valid || JSON.stringify(model.completeIds(inputs[index]))!==JSON.stringify(complete) || JSON.stringify(actual) !== JSON.stringify(expected) || !namesMatch) mismatches.push({ input: inputs[index], actual, expected,valid });
  }
  return { cases: inputs.length, ltsCases: generated.length, elapsedMs: performance.now() - start, mismatches,
    scope: '原音素音节化和 LTS 标签转换；不等于完整英文规范化、候选选择或韵律一致' };
}

/** 逐表摘要覆盖每条记录，不把解析通过等同于文本规范化通过。 */
async function tnNetwork(exe, dll, modelDirectory) {
  const digest = (bytes) => {
    let value = 14695981039346656037n;
    for (const byte of bytes) value = BigInt.asUintN(64, (value ^ BigInt(byte)) * 1099511628211n);
    return value.toString(16).padStart(16, '0');
  };
  const mismatches = [], languages = [];
  let elapsedMs = 0;
  for (const language of ['ZhCN', 'EnUS']) {
    const start = performance.now(), model = loadNativeTnNetwork(modelDirectory, language);
    const loadMs = performance.now() - start;
    if (!model) throw new Error('缺少原文本规范化资源');
    elapsedMs += loadMs;
    const actual = { status: 0, bytes: model.byteLength, versions: model.versions, markers: model.markers,
      tables: model.counts.map((count, index) => ({ count, digest: digest(model.tableBytes(index)) })),
      pools: [0, 1, 2].map((index) => { const bytes = model.poolBytes(index); return { bytes: bytes.length, digest: digest(bytes) }; }) };
    const codes = [...Array.from({ length: 127 }, (_, index) => index + 1),
      0xa0, 0xe9, 0x3000, 0x3002, 0x4e00, 0x4e8c, 0x4eba, 0x4f60,
      0x516b, 0x5929, 0x5e74, 0x91cd, 0xff10, 0xff21, 0xd83d, 0xde00, 0xffff];
    const decisions = [];
    for (let rule = 0; rule < model.counts[0]; rule += 1) {
      for (const code of codes) decisions.push(Number(model.canStart(rule, String.fromCharCode(code))));
      for (const structured of [false, true]) decisions.push(Number(model.canStart(rule, 'x', 1, structured)));
    }
    actual.startFilter = { cases: decisions.length, digest: digest(Buffer.from(decisions)) };
    const transitionParts = [], scopeResults = [];
    let transitionCases = 0;
    for (let rule = 0; rule < model.counts[0]; rule += 1) {
      for (let state = 0; state < model.stateCount(rule); state += 1) {
        for (const reverse of [false, true]) {
          for (const capacity of [0, 1, 3, 65535]) {
            const result = model.transitions(rule, state, reverse, capacity), part = Buffer.alloc(6 + result.entries.length * 6);
            part.writeUInt32LE(result.status); part.writeUInt16LE(result.entries.length, 4);
            result.entries.forEach(({ label, target, cost }, index) => {
              part.writeUInt16LE(label, 6 + index * 6); part.writeUInt16LE(target, 8 + index * 6); part.writeUInt16LE(cost, 10 + index * 6);
            });
            transitionParts.push(part); transitionCases += 1;
          }
        }
      }
      for (const mode of [0, 1, 2, 7, 0xffffffff]) {
        for (const scope of [null, '', 'sp:default', 'OverallToplevel', 'missing']) scopeResults.push(Number(model.acceptsScope(rule, mode, scope)));
      }
    }
    actual.transitions = { cases: transitionCases, digest: digest(Buffer.concat(transitionParts)) };
    actual.scopes = { cases: scopeResults.length, digest: digest(Buffer.from(scopeResults)) };
    const literalParts = [], literalQueries = [], unsupportedStates = [];
    const addLiteral = (rule, state, text, offset, capacity) => {
      const result = model.matchLiterals(rule, state, text, offset, capacity), count = result.entries.length;
      const part = Buffer.alloc(6 + count * 12);
      part.writeUInt32LE(result.status); part.writeUInt16LE(count, 4);
      result.entries.forEach(({ arc, target, consumed, cost, flag }, index) => {
        part.writeUInt16LE(arc, 6 + index * 8); part.writeUInt16LE(target, 8 + index * 8);
        part.writeUInt16LE(consumed, 10 + index * 8); part.writeUInt16LE(cost, 12 + index * 8);
        part.writeUInt32LE(flag, 6 + count * 8 + index * 4);
      });
      literalParts.push(part);
      const hex = Array.from({ length: text.length }, (_, index) => text.charCodeAt(index).toString(16).padStart(4, '0')).join('');
      literalQueries.push(`${rule} ${state} ${offset} ${capacity} ${hex || '-'}`);
    };
    for (let rule = 0; rule < model.counts[0]; rule += 1) {
      for (let state = 0; state < model.stateCount(rule); state += 1) {
        let inputs;
        try { inputs = model.literalInputs(rule, state); }
        catch (error) {
          if (!error.message.includes('尚未实现')) throw error;
          unsupportedStates.push({ rule, state }); continue;
        }
        addLiteral(rule, state, '', 0, 65535);
        if (!inputs.length) continue;
        const sample = inputs[0];
        for (const text of new Set(['¤', sample, inputs.at(-1), sample.toUpperCase(), sample.toLowerCase()])) {
          if (text.length <= 1024) addLiteral(rule, state, text, 0, 65535);
        }
        if (sample.length < 1024) {
          addLiteral(rule, state, '!' + sample, 1, 65535);
          addLiteral(rule, state, sample, sample.length, 65535);
          for (const capacity of [0, 1]) addLiteral(rule, state, sample, 0, capacity);
        }
      }
    }
    actual.literals = { cases: literalQueries.length, digest: digest(Buffer.concat(literalParts)) };
    const expected = JSON.parse(await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), literalQueries.join('\n') + '\n'));
    hash = 14695981039346656037n;
    bytes(Buffer.from(Array.from({ length: 65536 }, (_, code) => Number(isNativeTnSpace(code)))));
    if (hash.toString(16).padStart(16, '0') !== expected.spaceDigest) mismatches.push({ language, field: 'spaceDigest' });
    if (actual.cases !== expected.cases || actual.digest !== expected.digest) {
      mismatches.push({ language, actual, expected: { cases: expected.cases, digest: expected.digest },
        groups: groups.flatMap((digest, index) => digest === expected.groups[index] ? [] : [index]) });
    }
    languages.push({ language, loadMs, unsupportedStates, ...actual });
  }
  return { cases: 22, filterCases: languages.reduce((sum, item) => sum + item.startFilter.cases, 0), languages, mismatches, elapsedMs,
    scope: '两种语言表/池、起始筛选、子规则转移、域过滤及普通字面匹配；明确排除词汇上下文，不代表完整规范化' };
}

/** 输出组全部候选与属性逐字节摘要，不将其等同完整规范化树。 */
async function tnOutput(exe, dll, modelDirectory) {
  const start = performance.now(), languages = [], mismatches = [];
  for (const language of ['ZhCN', 'EnUS']) {
    const model = loadNativeTnNetwork(modelDirectory, language);
    if (!model) throw new Error('缺少原文本规范化资源');
    let hash = 14695981039346656037n, cases = 0;
    const groups = [];
    const bytes = (buffer) => { for (const byte of buffer) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n); };
    const number = (value, size) => { const buffer = Buffer.alloc(size); buffer.writeUIntLE(value, 0, size); bytes(buffer); };
    const digestTree = (tree) => {
      number(tree.type, 4); number(tree.break, 4); number(tree.cost, 2);
      number(tree.start, 2); number(tree.end, 2); number(tree.text.length, 2); bytes(Buffer.from(tree.text, 'utf16le'));
      number(tree.attributes.length, 2); tree.attributes.forEach((attribute) => bytes(Buffer.from(attribute)));
      number(tree.children.length, 2); tree.children.forEach(digestTree);
    };
    for (let group = 0; group < model.counts[3]; group += 1) {
      const prior = hash; hash = 14695981039346656037n;
      for (const text of ['x', ' \tab c\r ', '\u00a0abc\u3000']) digestTree(model.outputGroup(group, text));
      groups.push(hash.toString(16).padStart(16, '0')); hash = prior;
      for (const text of ['x', ' \tab c\r ', '\u00a0abc\u3000']) { digestTree(model.outputGroup(group, text)); cases += 1; }
    }
    const actual = { cases, digest: hash.toString(16).padStart(16, '0') };
    const expected = JSON.parse(await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), ''));
    hash = 14695981039346656037n;
    bytes(Buffer.from(Array.from({ length: 65536 }, (_, code) => Number(isNativeTnSpace(code)))));
    if (hash.toString(16).padStart(16, '0') !== expected.spaceDigest) mismatches.push({ language, field: 'spaceDigest' });
    if (actual.cases !== expected.cases || actual.digest !== expected.digest) {
      mismatches.push({ language, actual, expected: { cases: expected.cases, digest: expected.digest },
        groups: groups.flatMap((digest, index) => digest === expected.groups[index] ? [] : [index]) });
    }
    languages.push({ language, ...actual });
  }
  return { cases: languages.reduce((sum, item) => sum + item.cases, 0), languages, mismatches,
    elapsedMs: performance.now() - start, scope: '输出组候选/叶文本/代价/停顿/跨度/原属性；不含完整森林、脚本及最终规范化读法' };
}

/** 原树只投影候选文本集合；不把集合相等当作优先级/属性继承/脚本相等。 */
function projectReferenceTree(graph) {
  if (!graph) return [];
  const memo = new Map(), visiting = new Set();
  const walk = (id, depth) => {
    if (depth > 512 || visiting.has(id)) throw new Error('原输出图过深或存在递归环');
    if (memo.has(id)) return memo.get(id);
    const tree = graph.nodes[id];
    if (!tree) throw new Error('原输出图引用无效');
    if (tree.cost === 65535) return [];
    if (tree.type === 0) return [Array.from(tree.textHex.matchAll(/.{4}/gu), (item) => String.fromCharCode(parseInt(item[0], 16))).join('')];
    visiting.add(id);
    const children = tree.children.map((child) => walk(child, depth + 1));
    const result = tree.type === 2 ? children.flat() : children.reduce((left, right) => {
      if (left.length * right.length > 65536) throw new Error('原输出候选组合过多');
      return [...new Set(left.flatMap((a) => right.map((b) => a + b)))];
    }, ['']);
    if (result.length > 65536 || result.some((value) => value.length > 8192)) throw new Error('原输出候选过多或过长');
    const values = [...new Set(result)].sort();
    visiting.delete(id); memo.set(id, values); return values;
  };
  return walk(graph.root, 0);
}

function tnPrefixTexts() {
  const texts = ['123', '2026年12月4日', '12.5%', '你好', 'OpenAI', 'CPU', '一百二十三',
    '今天是2026年12月4日。', '￥12.5', '1/2', '2026-12-04', 'AB12', 'Dr. Smith', '1', '0', '-12',
    '1,234.5', ' 123', '123 ', '   ', 'Hello world', 'Dr.', 'abc-def', '12:34', '12月4日',
    '3.1415926', '!?!', 'éàÄß', 'OpenAI GPT-4'];
  const random = randomGenerator(), alphabets = ['0123456789.,-+%:/年月日号元块',
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-', '今天你好12345 %:AabZz.,!?'];
  for (let index = 0; index < 512; index += 1) {
    const alphabet = alphabets[index % 3];
    texts.push(Array.from({ length: 1 + random(40) }, () => alphabet[random(alphabet.length)]).join(''));
  }
  for (const length of [64, 128, 256, 512, 1024]) {
    for (const prefix of ['', '123', 'CPU']) texts.push(prefix + '你'.repeat(length - prefix.length));
  }
  return texts;
}

/** 验证完整普通输入网络的前缀范围；不把跨度相同当作输出树或最终读法相同。 */
async function tnPrefix(exe, dll, modelDirectory) {
  const model = loadNativeTnNetwork(modelDirectory, 'ZhCN');
  if (!model) throw new Error('缺少原中文规范化网络');
  const texts = tnPrefixTexts();
  const mismatches = [];
  let elapsedMs = 0, maximumStates = 0, maximumSteps = 0, maximumForestNodes = 0, maximumForestLinks = 0;
  // 原树比跨度记录大，分批消费并及时释放，不扩大隔离子进程的输出上限。
  for (let batchStart = 0; batchStart < texts.length; batchStart += 32) {
    const batch = texts.slice(batchStart, batchStart + 32);
    const expected = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocZhCN.dat'), batch.join('\n') + '\n')).trimEnd().split('\n').map(JSON.parse);
    if (expected.length !== batch.length) throw new Error('原TN前缀参考不完整');
    const started = performance.now();
    for (let local = 0; local < batch.length; local += 1) {
      const index = batchStart + local;
      const actual = recognizeTnPrefix(model, texts[index], { keepForest: true }), reference = expected[local];
      const plain = recognizeTnPrefix(model, texts[index]);
      if (plain.matched !== actual.matched || plain.consumed !== actual.consumed || plain.cost !== actual.cost) throw new Error('保留候选影响前缀识别结果');
      maximumForestNodes = Math.max(maximumForestNodes, actual.forest.nodes.length);
      maximumForestLinks = Math.max(maximumForestLinks, actual.forest.links);
      const outputs = projectTnForest(model, texts[index], buildTnForest(actual));
      const referenceOutputs = projectReferenceTree(reference.tree);
      if (JSON.stringify(outputs) !== JSON.stringify(referenceOutputs)) mismatches.push({ text: texts[index], field: 'rawCandidates', outputs, referenceOutputs });
      maximumStates = Math.max(maximumStates, actual.states); maximumSteps = Math.max(maximumSteps, actual.steps);
      if (reference.status !== 0 || actual.matched !== reference.matched || actual.consumed !== reference.consumed) {
        mismatches.push({ text: texts[index], actual, reference });
      }
    }
    elapsedMs += performance.now() - started;
  }
  return { cases: texts.length, mismatches, elapsedMs, maximumStates, maximumSteps, maximumForestNodes, maximumForestLinks,
    scope: '中文网络普通输入、mode=2、sp:default的前缀范围及独立森林剪枝候选；不保证规则属性继承和完整规范化' };
}

/** 人工共享森林逐节点比较，不能替代真实文本森林构造验证。 */
async function tnForest(exe, dll, modelDirectory) {
  const cases = tnForestCases(), mismatches = [];
  let elapsedMs = 0;
  for (let offset = 0; offset < cases.length; offset += 32) {
    const batch = cases.slice(offset, offset + 32);
    const input = batch.map(({ root, nodes }) => [nodes.length, root,
      ...nodes.flatMap((node) => [node.type === 'choice' ? 1 : 0, node.cost, node.children.length, ...node.children])].join(' ')).join('\n') + '\n';
    const reference = (await runProbe(exe, dll, modelDirectory, input)).trim().split('\n').map(JSON.parse);
    if (reference.length !== batch.length) throw new Error('原森林参考数量不符');
    const started = performance.now();
    for (let index = 0; index < batch.length; index += 1) {
      const result = pruneTnForest(batch[index]);
      const actual = result.nodes.map(({ active, children }) => ({ active, children }));
      if (JSON.stringify(actual) !== JSON.stringify(reference[index])) mismatches.push({ case: offset + index, actual, reference: reference[index] });
    }
    elapsedMs += performance.now() - started;
  }
  return { cases: cases.length, elapsedMs, mismatches, scope: '人工拓扑 DAG 的原 1519b4 排序和保留数量；尚非真实文本森林构造或完整 TN' };
}

async function tnStages(exe, dll, modelDirectory) {
  const texts = tnPrefixTexts();
  const records = [], mismatches = [], model = loadNativeTnNetwork(modelDirectory, 'ZhCN');
  const started = performance.now();
  for (let batchStart = 0; batchStart < texts.length; batchStart += 16) {
    const batch = texts.slice(batchStart, batchStart + 16);
    const references = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocZhCN.dat'), batch.join('\n') + '\n', ['stages'])).trim().split('\n').map(JSON.parse);
    if (references.length !== batch.length) throw new Error('原阶段参考数量不符');
    for (let local = 0; local < batch.length; local += 1) {
      const index = batchStart + local;
    const text = texts[index], reference = references[local];
    const recognition = recognizeTnPrefix(model, text, { keepForest: true });
    const independent = buildTnForest(recognition);
    const unpruned = buildTnForest(recognition, { prune: false });
    if (reference.status || reference.matched !== recognition.matched || reference.consumed !== recognition.consumed) mismatches.push({ text, field: 'recognition' });
    for (const stage of reference.forests) {
      const input = { root: stage.before.root, nodes: stage.before.nodes.map((node) => ({ ...node, type: node.type === 1 ? 'choice' : 'sequence' })) };
      const actual = pruneTnForest(input);
      const shape = (forest) => {
        const ids = new Map([[forest.root, 0]]), pending = [forest.root], result = [];
        for (const id of pending) {
          const node = forest.nodes[id];
          result.push([node.type === 1 || node.type === 'choice' ? 1 : 0, node.rule, node.start, node.end, node.cost,
            node.children.length ? null : (node.arc ?? node.token), node.children.map((child) => {
              if (!ids.has(child)) { ids.set(child, ids.size); pending.push(child); }
              return ids.get(child);
            })]);
        }
        return JSON.stringify(result);
      };
      if (shape(unpruned) !== shape(stage.before)) mismatches.push({ text, field: 'forestStructure' });
      const fields = (forest) => forest.nodes.map(({ children, active }) => ({ children, active }));
      if (JSON.stringify(fields(actual)) !== JSON.stringify(fields(stage.after))) mismatches.push({ text, field: 'prune' });
      const beforeOutputs = projectTnForest(model, text, { ...stage.before, nodes: stage.before.nodes.map((node) => ({ ...node, active: node.children.length })) });
      const afterOutputs = projectTnForest(model, text, stage.after);
      const finalOutputs = projectReferenceTree(reference.tree);
      const rendered = renderTnForest(model, text, independent);
      const selectedHex = Buffer.from(selectTnText(rendered), 'utf16le').swap16().toString('hex');
      if (selectedHex !== reference.normalizedHex) mismatches.push({ text, field: 'selectedText', selectedHex, expectedHex: reference.normalizedHex });
      const graph = (value, root) => {
        const ids = new Map([[root, 0]]), pending = [root], rows = [];
        for (const id of pending) {
          const n = value.nodes[id];
          rows.push([n.type, n.cost, n.textHex, n.rule, n.break, n.start, n.end, n.flag, n.scopeFlag, n.attributes,
            n.children.map((child) => { if (!ids.has(child)) { ids.set(child, ids.size); pending.push(child); } return ids.get(child); })]);
        }
        return rows;
      };
      const expectedGraph = graph(reference.tree, reference.tree.nodes[reference.tree.root].children[0]);
      const actualGraph = graph(rendered, rendered.root);
      if (JSON.stringify(actualGraph) !== JSON.stringify(expectedGraph)) mismatches.push({ text, field: 'outputGraph', actualGraph, expectedGraph });
      const independentOutputs = projectTnForest(model, text, independent);
      if (JSON.stringify(independentOutputs) !== JSON.stringify(afterOutputs)) mismatches.push({ text, field: 'independentForest', independentOutputs, afterOutputs });
      records.push({ text, forestNodes: stage.before.nodes.length, independentNodes: independent.nodes.length,
        beforeOutputs, afterOutputs, finalOutputs, independentOutputs, normalizedHex: reference.normalizedHex });
    }
  }
  }
  return { cases: texts.length, elapsedMs: performance.now() - started, mismatches, records,
    scope: '真实森林剪枝逐节点及独立构造候选比较；尚非脚本/完整TN' };
}

async function rnnPos(exe, dll, modelDirectory, chinese = false) {
  const started = performance.now(), model = chinese ? loadNativePolyphonyRnn(modelDirectory) : loadNativeRnnPos(modelDirectory), mismatches = [], random = randomGenerator();
  if (!model) throw new Error('缺少原英文RNN词性资源');
  const file = path.join(modelDirectory, chinese ? 'MSTTSLocZhCN.dat' : 'MSTTSLocEnUS.dat');
  const prefix = chinese ? 'zh-' : '';
  const crt = path.join(source, 'wine/runtime/prefix/drive_c/windows/system32/ucrtbase.dll');
  if (createHash('sha256').update(fs.readFileSync(crt)).digest('hex') !== 'fbde963fccc2ed54e63c40cab315ca0dc82d406ee0ae69d412b473f790eab24a') throw new Error('原CRT版本不符');
  const lower = (await runProbe(exe, dll, file, '', [prefix + 'lower'])).trim();
  if (lower.length !== 65536 * 4) throw new Error('原小写码元数量不符');
  for (let code = 0; code < 65536; code += 1) {
    if (parseInt(lower.slice(code * 4, code * 4 + 4), 16) !== (code >= 65 && code <= 90 ? code + 32 : code)) mismatches.push({ stage: 'lower', code });
  }
  const vocabulary = (await runProbe(exe, dll, file, '', [prefix + 'vocabulary'])).trim().split('\n').map(JSON.parse);
  const decode = (hex) => (hex.match(/.{4}/gu) || []).map((value) => String.fromCharCode(parseInt(value, 16))).join('');
  const entries = [...model.vocabulary];
  if (entries.length !== vocabulary.length) throw new Error('RNN词汇数量不符');
  vocabulary.forEach((item, index) => {
    if (decode(item.wordHex) !== entries[index][0] || item.id !== entries[index][1]) mismatches.push({ stage: 'vocabulary', index });
  });
  const texts = [
    'i read a book', 'i will record the record', 'the wind is strong', 'please wind the clock',
    'they live here', 'a live recording', 'close the door', 'a close friend', 'the lead is heavy',
    'you lead the team', 'john smith works for microsoft', 'openai makes software', 'nasa cpu gpu',
    'hello world', 'this is an unknownwordxyz test', 'a', 'the', 'running', 'read', 'read read read',
    'i have a record of the record you record', 'she is reading the book that i read yesterday'
  ].map((text) => text.split(' '));
  if (chinese) { texts.length = 0; texts.push(...['银行 行长 工作', '行 走 行 动', '难 得 糊涂', '难 以 理解', '快 乐 音 乐', '为 人 处 世', '一 个 人', '应 当 应 该', '得 到 得 得', '系 统 联 系', '空 间 天 空', '血 液 献 血'].map((text) => text.split(' '))); }
  const pool = texts.flat();
  for (let sample = 0; sample < 256; sample += 1) texts.push(Array.from({ length: 1 + random(30) }, () =>
    sample & 1 ? entries[random(entries.length)][0] : pool[random(pool.length)]));
  texts.push(Array(256).fill('read'));
  const input = texts.map((words) => [words.length, ...words.flatMap((word) => [word.length,
    ...Array.from({ length: word.length }, (_, index) => word.charCodeAt(index))])].join(' ')).join('\n') + '\n';
  const expected = (await runProbe(exe, dll, file, input, [prefix + 'predict'])).trim().split('\n').map((line) => { const value = JSON.parse(line); return { ...value, labels: value.labels.map(decode) }; });
  if (expected.length !== texts.length) throw new Error('RNN预测数量不符');
  let tokens = 0;
  for (let index = 0; index < texts.length; index += 1) {
    const trace = [], actual = model.predict(texts[index], (frame) => trace.push(frame)); tokens += texts[index].length;
    const scoreErrors = trace.map((frame, at) => Math.max(...frame.scores.map((score, label) => Math.abs(score - expected[index].scores[at][label]))));
    if (JSON.stringify(actual) !== JSON.stringify(expected[index].labels) || scoreErrors.some((value) => value > 0.00001) || trace.some((frame, at) => Math.abs(frame.confidence - expected[index].confidence[at]) > 0.000001)) mismatches.push({ stage: 'predict', words: texts[index], actual, reference: expected[index].labels, scoreErrors, trace, referenceScores: expected[index].scores });
  }
  let selectionCases = 0;
  if (chinese) {
    const cases = [];
    for (const word of [...model.thresholds.keys(), '未知', '难行']) {
      for (const label of [...model.labels, 'uni', 'o']) for (const confidence of [0, 0.69, Math.fround(0.7), 0.700001, 1]) cases.push({ word, label, confidence });
    }
    const encode = (word) => [word.length, ...word.split('').map((ch) => ch.charCodeAt(0))].join(' ');
    const input = cases.map(({ word, label, confidence }) => `${encode(word)} ${encode(label)} ${confidence}`).join('\n') + '\n';
    const selected = (await runProbe(exe, dll, file, input, ['zh-select'])).trim().split('\n').map(JSON.parse);
    if (selected.length !== cases.length) throw new Error('原多音字候选门槛输出不完整');
    cases.forEach((item, index) => {
      const actual = selectNativePolyphonyCandidate(model.thresholds, item.word, item), reference = selected[index];
      if (reference.status || (actual !== null) !== Boolean(reference.changed) || (actual ?? '') !== decode(reference.phonesHex)) mismatches.push({ stage: 'selection', ...item, actual, reference });
    });
    selectionCases = cases.length;
  }
  return { cases: texts.length, selectionCases, vocabularyCases: vocabulary.length, lowerCases: 65536, tokenCount: tokens, mismatches, elapsedMs: performance.now() - started };
}

async function posWords(exe, dll, modelDirectory, rnn = false) {
  const mismatches = [], languages = [], random = randomGenerator(), started = performance.now();
  let count = 0, tokenCount = 0;
  for (const language of rnn ? ['EnUS'] : ['ZhCN', 'EnUS']) {
    const definitions = loadNativePosDefinitions(modelDirectory, language), rules = loadNativePosRules(modelDirectory, language);
    const lexicon = loadNativeLexicon(modelDirectory, language), rnnModel = rnn ? loadNativeRnnPos(modelDirectory) : null;
    const words = language === 'ZhCN' ? ['中国', '银行', '音乐', '重庆', '长大', '行', '你好', '今天', '天气', '很好', '展览馆', '不是', '第一', '一个', '不对', '我', '你', '学习', '了', '的', '完全未登录词'] :
      ['read', 'record', 'lead', 'wind', 'live', 'close', 'unknown', 'a', 'the', 'running', 'OpenAI', 'Microsoft', 'NASA', 'CPU', 'test', 'bank', 'hello', 'world', 'John', 'Smith', 'I', 'you', 'have', 'book', 'qzxqzx'];
    const cases = [[], ...words.map((word) => [word]), words, Array.from({ length: 256 }, (_, index) => words[index % words.length])];
    for (let sample = 0; sample < 256; sample += 1) cases.push(Array.from({ length: 1 + random(30) }, () => words[random(words.length)]));
    const encode = (word) => [word.length, ...Array.from({ length: word.length }, (_, index) => word.charCodeAt(index))].join(' ');
    const input = cases.map((tokens) => [tokens.length, 1, 0, ...tokens.map((word) => `${definitions.defaultTag} 0 0 0 ${encode(word)}`)].join(' ')).join('\n') + '\n';
    const expected = (await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), input, [rnn ? 'rnn-words' : 'words'])).trim().split('\n').map(JSON.parse);
    if (expected.length !== cases.length) throw new Error('原词序列数量不符');
    const hex = (text) => text === null ? null : Array.from({ length: text.length }, (_, at) => text.charCodeAt(at).toString(16).padStart(4, '0')).join('');
    for (let index = 0; index < cases.length; index += 1) {
      const actual = analyzeNativePosWords(cases[index], lexicon, definitions, rules, rnnModel).map((token) => [token.tag, token.kind, hex(token.phones)]);
      if (expected[index].status || JSON.stringify(actual) !== JSON.stringify(expected[index].tokens)) mismatches.push({ language, words: cases[index], actual, reference: expected[index] });
    }
    count += cases.length; const tokens = cases.reduce((sum, value) => sum + value.length, 0); tokenCount += tokens;
    languages.push({ language, cases: cases.length, tokens, algorithm: rnn ? 'rnn' : 'rule-based' });
  }
  return { cases: count, tokenCount, languages, mismatches, elapsedMs: performance.now() - started };
}

async function posCandidates(exe, dll, modelDirectory, pronunciations = false) {
  const mismatches = [], languages = [], random = randomGenerator(), started = performance.now();
  let cases = 0;
  for (const language of ['ZhCN', 'EnUS']) {
    const definitions = loadNativePosDefinitions(modelDirectory, language), lexicon = loadNativeLexicon(modelDirectory, language);
    const texts = language === 'ZhCN' ? ['银行', '音乐', '重庆', '长大', '行', '你好', '今天', '天气', '很好', '欢迎', '来到', '这里', '展览馆', '不是', '第一', '一个', '不对', '很好地', '软件', '服务器', '微软', '北京', '中国'] :
      ['read', 'record', 'lead', 'wind', 'live', 'close', 'unknown', 'a', 'the', 'running', 'OpenAI', 'Microsoft', 'NASA', 'CPU', 'test', 'bank', 'hello', 'world', 'John', 'Smith', 'I', 'you', 'have', 'book'];
    const alphabet = language === 'ZhCN' ? '中国银行音乐重庆长大你好今天天气很好欢迎来到这里展览馆不是第一软件服务器微软北京' : 'abcdefghijklmnopqrstuvwxyz';
    for (let sample = 0; sample < 512; sample += 1) texts.push(Array.from({ length: 1 + random(4) }, () => alphabet[random(alphabet.length)]).join(''));
    const expected = (await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), texts.join('\n') + '\n', [pronunciations ? 'pronunciations' : 'candidates'])).trim().split('\n').map(JSON.parse);
    if (expected.length !== texts.length) throw new Error('原词典POS候选数量不符');
    for (let index = 0; index < texts.length; index += 1) {
      if (pronunciations) {
        const values = lexicon.pronunciations(texts[index]);
        const hex = (text) => Array.from({ length: text.length }, (_, at) => text.charCodeAt(at).toString(16).padStart(4, '0')).join('');
        const selected = [...definitions.attributes.map((item) => item.id), 65535].flatMap((tag) => {
          const phones = selectNativePronunciation(values, tag);
          return phones === null ? [] : [{ tag, phonesHex: hex(phones) }];
        });
        const actual = { found: lexicon.lookup(texts[index]) !== null,
          pronunciations: values.map(({ phones, flags, groups }) => ({ phonesHex: hex(phones), flags, groups })), selected };
        if (JSON.stringify(actual) !== JSON.stringify(expected[index])) mismatches.push({ language, text: texts[index], actual, reference: expected[index] });
        continue;
      }
      const actual = prepareNativePosCandidates(lexicon, texts[index], definitions), reference = expected[index];
      const found = lexicon.lookup(texts[index]) !== null;
      if (reference.found !== found || reference.prepared || reference.status !== (found ? 0 : 0x80045019) ||
          JSON.stringify(actual.variants) !== JSON.stringify(reference.variants) || JSON.stringify(actual.candidates) !== JSON.stringify(reference.candidates)) mismatches.push({ language, text: texts[index], actual, reference });
    }
    cases += texts.length; languages.push({ language, cases: texts.length, found: expected.filter((value) => value.found).length,
      absentStatuses: pronunciations ? [] : [...new Set(expected.filter((value) => !value.found).map((value) => value.status))] });
  }
  return { cases, languages, mismatches, elapsedMs: performance.now() - started };
}

async function posTagger(exe, dll, modelDirectory) {
  const mismatches = [], languages = [], random = randomGenerator(), started = performance.now();
  let count = 0;
  for (const language of ['ZhCN', 'EnUS']) {
    const definitions = loadNativePosDefinitions(modelDirectory, language), rules = loadNativePosRules(modelDirectory, language);
    const bases = definitions.entries.filter((entry) => entry.isBase).map((entry) => entry.id);
    const ids = [...definitions.entries.map((entry) => entry.id), 65535];
    const words = ['a', 'Abc', 'S-T-A-R-T', '', 'the', 'running', '银行', '音乐', '重庆', '天气', '很好', '中文'];
    const cases = [];
    for (let sample = 0; sample < 512; sample += 1) {
      const tokens = Array.from({ length: random(20) }, () => ({
        word: words[random(words.length)], tag: ids[random(ids.length)], kind: random(4),
        candidates: Array.from({ length: random(4) }, () => bases[random(bases.length)]),
        variants: Array.from({ length: random(4) }, () => ids[random(ids.length)]) }));
      cases.push({ tokens, options: { context: (sample & 1) !== 0, preserveTag: (sample & 2) !== 0 } });
    }
    // 覆盖每个真实词性定义的基础候选与变体回填，不依赖随机命中。
    for (const entry of definitions.entries) for (const kind of [0, 1, 2, 3]) cases.push({
      tokens: [{ word: 'x', tag: entry.id, kind, candidates: [entry.base], variants: [entry.id] }],
      options: { context: true, preserveTag: false } });
    const encode = (values) => [values.length, ...values].join(' ');
    const input = cases.map(({ tokens, options }) => [tokens.length, Number(options.context), Number(options.preserveTag),
      ...tokens.map((token) => [token.tag, token.kind, encode(token.candidates), encode(token.variants),
        encode(Array.from({ length: token.word.length }, (_, index) => token.word.charCodeAt(index)))].join(' '))].join('\n')).join('\n') + '\n';
    const expected = (await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), input, ['tag'])).trim().split('\n').map(JSON.parse);
    if (expected.length !== cases.length) throw new Error('原POS组合参考数量不符');
    for (let index = 0; index < cases.length; index += 1) {
      const actual = tagNativePosTokens(cases[index].tokens, definitions, rules, cases[index].options).map((token) => [token.tag, token.kind]);
      if (expected[index].status || JSON.stringify(actual) !== JSON.stringify(expected[index].tokens)) mismatches.push({ language, index, ...cases[index], actual, expected: expected[index] });
    }
    languages.push({ language, cases: cases.length }); count += cases.length;
  }
  return { cases: count, languages, mismatches, elapsedMs: performance.now() - started,
    scope: '原规则式CPosTagger对照，英文RNN和候选生成仍未接入' };
}

async function posDefinitions(exe, dll, modelDirectory) {
  const mismatches = [], languages = [], started = performance.now();
  let cases = 0;
  for (const language of ['ZhCN', 'EnUS']) {
    const definitions = loadNativePosDefinitions(modelDirectory, language);
    const expected = (await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), '')).trim().split('\n').map(JSON.parse);
    if (expected.length !== definitions.attributes.length) throw new Error('原词性属性数量不符');
    for (const reference of expected) {
      const attribute = definitions.attributes[reference.id], entry = definitions.entries.find((item) => item.id === reference.id);
      const nameHex = Buffer.from(attribute.name, 'utf16le').swap16().toString('hex');
      if (nameHex !== reference.nameHex || (reference.status === 0) !== Boolean(entry) ||
          entry && (entry.base !== reference.base || entry.hasBase !== reference.hasBase)) mismatches.push({ language, reference, attribute, entry });
    }
    cases += expected.length;
    languages.push({ language, attributes: expected.length, pos: definitions.entries.length, defaultTag: definitions.defaultTag });
  }
  return { cases, languages, mismatches, elapsedMs: performance.now() - started };
}

async function posContext(exe, dll, modelDirectory, lexical = false) {
  const cases = lexical ? posLexicalCases() : posContextCases(), random = randomGenerator();
  const resources = [];
  for (const language of ['ZhCN', 'EnUS']) {
    const rules = loadNativePosRules(modelDirectory, language);
    resources.push({ language, lexical: rules.lexical.length, context: rules.context.length });
    // 对真实规则逐项构造可触发的词/tag组合；报告仅保存本机，不提交资源内容。
    for (const rule of rules[lexical ? 'lexical' : 'context']) {
      const words = [rule.text, rule.text.slice(0, rule.arg), rule.text.slice(rule.arg), 'S-T-A-R-T'];
      const tags = [rule.from, rule.to, rule.arg, rule.text.charCodeAt(0) || 0, 65534];
      cases.push({ rules: [rule], tokens: Array.from({ length: 7 }, () => ({
        word: words[random(words.length)], tag: tags[random(tags.length)], kind: 2, candidates: [] })) });
    }
  }
  const encode = (text) => [text.length, ...Array.from({ length: text.length }, (_, index) => text.charCodeAt(index))].join(' ');
  const input = cases.map(({ tokens, rules }) => [tokens.length, rules.length,
    ...rules.map((r) => `${r.opcode} ${r.from} ${r.to} ${r.arg} ${encode(r.text)}`),
    ...tokens.map((t) => `${t.tag} ${t.kind} ${t.candidates.length} ${t.candidates.join(' ')} ${encode(t.word)}`)].join('\n')).join('\n') + '\n';
  const started = performance.now();
  const expected = (await runProbe(exe, dll, modelDirectory, input, lexical ? ['lexical'] : [])).trim().split('\n').map(JSON.parse);
  if (expected.length !== cases.length) throw new Error('原POS参考数量不符');
  const mismatches = [];
  for (let index = 0; index < cases.length; index += 1) {
    const actual = (lexical ? applyNativePosLexical : applyNativePosContext)(cases[index].tokens, cases[index].rules).map((token) => token.tag);
    if (JSON.stringify(actual) !== JSON.stringify(expected[index])) mismatches.push({ index, ...cases[index], actual, expected: expected[index] });
  }
  return { cases: cases.length, resources, mismatches, elapsedMs: performance.now() - started };
}

async function tnEnglish(exe, dll, modelDirectory) {
  const crt = path.join(source, 'wine/runtime/prefix/drive_c/windows/system32/ucrtbase.dll');
  if (createHash('sha256').update(fs.readFileSync(crt)).digest('hex') !== 'fbde963fccc2ed54e63c40cab315ca0dc82d406ee0ae69d412b473f790eab24a') throw new Error('原CRT版本不符');
  const classifications = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocEnUS.dat'), '', ['alpha'])).trim();
  if (!/^[01]{65536}$/u.test(classifications)) throw new Error('原CRT字符分类参考无效');
  const classDifferences = [];
  for (let code = 0; code < 65536; code += 1) if ((classifications[code] === '1') !== isNativeTnAlpha(code)) classDifferences.push(code);
  const model = loadNativeTnNetwork(modelDirectory, 'EnUS');
  const texts = ['hello', 'Hello', 'HELLO', 'OpenAI', 'ChatGPT', 'Microsoft', 'John Smith', 'Dr. Smith', 'USA', 'U.S.A.', 'CPU',
    'NASA', 'HTTP', 'URL', 'API', "don't", "John's", 'mother-in-law', '123', '12.5%', '12:34', '$12.50', '2026-12-04',
    'December 4, 2026', 'I read a book.', 'read the record', 'St. Louis', 'Mr. Brown', 'e.g.', 'i.e.', '12 apples', 'version 3.5'];
  const random = randomGenerator(), alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .-':/%";
  for (let sample = 0; sample < 128; sample += 1) texts.push(Array.from({ length: 1 + random(48) }, () => alphabet[random(alphabet.length)]).join(''));
  for (const word of ['OpenAI', 'iPhone', 'McDonald', 'O’Connor', 'résumé', 'école', 'Äpfel', 'İstanbul']) texts.push(word, word.toUpperCase(), word.toLowerCase());
  for (const length of [63, 64, 65, 127, 128, 129]) texts.push('A'.repeat(length));
  const mismatches = [], records = [], started = performance.now();
  for (let offset = 0; offset < texts.length; offset += 8) {
    const batch = texts.slice(offset, offset + 8);
    const expected = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocEnUS.dat'), batch.join('\n') + '\n', ['stages'])).trim().split('\n').map(JSON.parse);
    if (expected.length !== batch.length) throw new Error('原英文参考数量不符');
    for (let index = 0; index < batch.length; index += 1) {
      const text = batch[index], reference = expected[index];
      try {
        const recognition = recognizeTnPrefix(model, text, { keepForest: true });
        const forest = buildTnForest(recognition), graph = renderTnForest(model, text, forest);
        const selectedHex = Buffer.from(selectTnText(graph), 'utf16le').swap16().toString('hex');
        if (reference.status || reference.matched !== recognition.matched || reference.consumed !== recognition.consumed || selectedHex !== reference.normalizedHex) {
          mismatches.push({ text, consumed: recognition.consumed, expectedConsumed: reference.consumed, selectedHex, expectedHex: reference.normalizedHex });
        }
        records.push({ text, matched: recognition.matched, consumed: recognition.consumed, selectedHex, expectedHex: reference.normalizedHex });
      } catch (error) { mismatches.push({ text, error: error.message }); }
    }
  }
  return { cases: texts.length, elapsedMs: performance.now() - started, mismatches, records, classDifferences, characterCases: 65536, scope: '英文普通输入无词汇上下文参考；不等于服务英文前端完整复刻' };
}

async function polyphonyScopes(exe, dll, modelDirectory) {
  const started = performance.now(), mismatches = [], inputs = [];
  const values = [null, 'general', 'none', 'name', 'General', 'custom', '地址', 'a'.repeat(128)];
  for (const tagger of values) for (const word of values) inputs.push({ tagger, word });
  const input = inputs.map(({ tagger, word }) => `${tagger?.length ?? 0} ${word?.length ?? 0} ${[...(tagger ?? ''), ...(word ?? '')].map((ch) => ch.charCodeAt(0).toString(16)).join(' ')}`).join('\n') + '\n';
  const reference = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocZhCN.dat'), input, ['0', 'scopes'])).trim().split('\n').map(Number);
  if (reference.length !== inputs.length) throw new Error('原多音字作用域参考不完整');
  inputs.forEach(({ tagger, word }, index) => {
    const actual = acceptsNativePolyphonyScope(tagger, word, false);
    if (Number(actual) !== reference[index]) mismatches.push({ tagger, word, actual, reference: reference[index] });
  });
  return { cases: inputs.length, mismatches, elapsedMs: performance.now() - started, scope: '原12d608无专属映射的作用域分支；专属模型查询尚未对照' };
}

/** 原1737a0直接参考；人工组合覆盖完整词表单项及重音/边界干预。 */
/** 保留原12cce0全部选择/写回控制流，人工词典提供有界候选和状态。 */
async function rnnWritebackProbe(exe,dll,modelDirectory){
 const started=performance.now(),mismatches=[],languages=[];let cases=0;
 for(const language of ['ZhCN','EnUS']){
  const comparator=loadNativePhoneComparator(modelDirectory,language),entries=comparator.entries,ids=entries.map(x=>x.id),random=randomGenerator(),inputs=[];
  const stress=entries.filter(x=>x.flags&0x30000000).map(x=>x.id),boundaries=entries.filter(x=>x.flags&0x40000000).map(x=>x.id);
  const add=(source,status,model,candidates)=>inputs.push({source,status,model,candidates});
  for(const source of [0,1,13,20,22])for(const status of [0,0x80048017,0x80004005])for(const model of [[],[ids[0]],[ids.at(-1)],[ids[0],ids.at(-1)]])for(const candidates of [[],[[]],[[ids[0]]],[[ids.at(-1)],[ids[0]],[ids.at(-1)]]])add(source,status,model,candidates);
  for(let i=0;i<2048;i++){
   const source=[0,1,13,20,22][i%5],status=i%17===0?0x80004005:i%11===0?0x80048017:0,model=Array.from({length:random(10)},()=>ids[random(ids.length)]),candidates=Array.from({length:random(7)},()=>Array.from({length:random(10)},()=>ids[random(ids.length)]));
   if(candidates.length&&i%2===0){const copy=[...model];if(stress.length)copy.splice(random(copy.length+1),0,stress[random(stress.length)]);for(let j=0;j<copy.length;j++)if(boundaries.includes(copy[j]))copy[j]=boundaries[random(boundaries.length)];candidates[random(candidates.length)]=copy;}
   add(source,status,model,candidates);
  }
  const input=inputs.map(x=>`${x.source} ${x.status|0} ${x.model.length} ${x.candidates.length} ${x.model.join(' ')} ${x.candidates.map(v=>`${v.length} ${v.join(' ')}`).join(' ')}`).join('\n')+'\n';
  const raw=(await runProbe(exe,dll,path.join(modelDirectory,`MSTTSLoc${language}.dat`),input,['rnn-writeback'])).trim().split('\n').map(JSON.parse);
  if(raw.length!==inputs.length)throw new Error('原RNN回填参考不完整');
  inputs.forEach((x,index)=>{
   const query={status:x.status,candidates:x.status&0x80000000?null:x.candidates},actual=writeNativeRnnPronunciation(x.model,{source:x.source,ids:[ids[0]]},query,comparator),expected=raw[index];
   if(expected.queries!==1||actual.status!==expected.status||actual.source!==expected.source||JSON.stringify(actual.ids)!==JSON.stringify(expected.ids))mismatches.push({language,index,actual,expected});
  });
  cases+=inputs.length;languages.push({language,cases:inputs.length});
 }
 return {cases,mismatches,languages,elapsedMs:performance.now()-started,scope:'原12cce0人工词典查询、候选比较/顺序和CTTSWord来源21回填；真实scope及词典提供器另验收'};
}

async function phoneCompare(exe,dll,modelDirectory){
 const started=performance.now(),mismatches=[],languages=[];let cases=0;
 for(const language of ['ZhCN','EnUS']){
  const comparator=loadNativePhoneComparator(modelDirectory,language);if(!comparator)throw new Error('缺少原音素属性');
  const entries=comparator.entries,ids=entries.map(entry=>entry.id),sequences=[[],...ids.map(id=>[id])],inputs=[],random=randomGenerator();
  for(const strict of [false,true])for(const left of sequences)for(const right of sequences)inputs.push({left,right,strict});
  const stress=entries.filter(entry=>entry.flags&0x30000000).map(entry=>entry.id),boundaries=entries.filter(entry=>entry.flags&0x40000000).map(entry=>entry.id);
  for(let i=0;i<4096;i++){
   const left=Array.from({length:random(17)},()=>ids[random(ids.length)]),right=[...left];
   if(i%3===0&&stress.length)right.splice(random(right.length+1),0,stress[random(stress.length)]);
   else if(i%3===1&&boundaries.length){for(let j=0;j<right.length;j++)if(boundaries.includes(right[j]))right[j]=boundaries[random(boundaries.length)];}
   else if(right.length)right[random(right.length)]=ids[random(ids.length)];
   for(const strict of [false,true])inputs.push({left,right,strict});
  }
  const input=inputs.map(({left,right,strict})=>`${Number(strict)} ${left.length} ${right.length} ${[...left,...right].join(' ')}`).join('\n')+'\n';
  const raw=(await runProbe(exe,dll,path.join(modelDirectory,`MSTTSLoc${language}.dat`),input,['compare'])).trim().split('\n');
  if(raw.length!==inputs.length||raw.some(value=>!['0','1'].includes(value)))throw new Error('原音素比较参考不完整');
  inputs.forEach(({left,right,strict},index)=>{const actual=comparator.matches(left,right,strict);if(Number(actual)!==Number(raw[index]))mismatches.push({language,index,left,right,strict,actual,expected:Number(raw[index])});});
  cases+=inputs.length;languages.push({language,cases:inputs.length});
 }
 return {cases,mismatches,languages,elapsedMs:performance.now()-started,scope:'原1737a0默认/严格模式音素比较；不据此验收RNN查询和实际回填'};
}

async function phoneWriteback(exe, dll, modelDirectory) {
  const started = performance.now(), mismatches = [], languages = []; let cases = 0;
  for (const language of ['ZhCN', 'EnUS']) {
    const converter = loadNativePhoneConverter(modelDirectory, language), models = loadNativeCrfModels(modelDirectory, language);
    const inputs = [], probabilities = [0, 0.5, 0.5999999642372131, 0.6000000238418579, 1];
    const labels = new Set(['%', 'NO_SUCH_PHONE', 'GA%A_H%EH_H', 'X'.repeat(20)]);
    for (const model of models.values()) for (const label of model.labels) labels.add(label);
    for (const label of labels) for (const source of [0, 20, 22]) for (const confidence of probabilities) inputs.push({ label, source, confidence });
    const initial = converter.entries[0].id;
    const input = inputs.map(({ label, source, confidence }) => `${source} ${label.length} ${label.split('').map((ch) => ch.charCodeAt(0).toString(16)).join(' ')} ${confidence}`).join('\n') + '\n';
    const reference = (await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), input, ['writeback'])).trim().split('\n').map(JSON.parse);
    if (reference.length !== inputs.length) throw new Error('原CRF发音回填参考不完整');
    inputs.forEach(({ label, source, confidence }, index) => {
      const actual = writeNativeCrfPronunciation({ label, confidence }, { source, ids: [initial] }, converter), expected = reference[index];
      if (actual.status !== expected.status || actual.source !== expected.source || Math.abs(actual.confidence - expected.confidence) > 1e-8 ||
          JSON.stringify(actual.ids) !== JSON.stringify(expected.ids)) mismatches.push({ language, label, source, confidence, actual, reference: expected });
    });
    cases += inputs.length; languages.push({ language, cases: inputs.length });
  }
  return { cases, languages, mismatches, elapsedMs: performance.now() - started, scope: '真实CPhoneme和CTTSWord的CRF发音回填；上层scope及韵律尚未完成' };
}

async function phones(exe, dll, modelDirectory) {
  const started = performance.now(), mismatches = [], languages = []; let cases = 0;
  for (const language of ['ZhCN', 'EnUS']) {
    const converter = loadNativePhoneConverter(modelDirectory, language), models = loadNativeCrfModels(modelDirectory, language);
    if (!converter) throw new Error('缺少原音素转换资源');
    const inputs = [], add = (text, capacity = 385) => inputs.push({ text, capacity });
    for (const { name } of converter.entries) for (const variant of new Set([name, name.toLowerCase(), name.toUpperCase()])) add(variant);
    for (const model of models.values()) for (const label of model.labels) add(label.replaceAll('%', ' '));
    const a = converter.entries[0].name, b = converter.entries.at(-1).name;
    for (const separator of [9,10,11,12,13,32,133,160,5760,8192,8193,8199,8202,8203,8232,8233,8239,8287,12288,65279]) add(`${a}${String.fromCharCode(separator)}${b}`);
    for (const capacity of [1,2,3,16,385]) for (const text of ['', ' ', a, `${a} ${b}`, `${a} NO_SUCH_PHONE`, 'Z'.repeat(19), 'Z'.repeat(20), '\ufeff' + a]) add(text, capacity);
    const random = randomGenerator();
    for (let trial = 0; trial < 256; trial += 1) add(Array.from({ length: 1 + random(64) }, () => converter.entries[random(converter.entries.length)].name).join(trial % 2 ? ' ' : '\u0085'), [1,2,3,16,385][trial % 5]);
    const input = inputs.map(({ text, capacity }) => `${capacity} ${text.length} ${text.split('').map((ch) => ch.charCodeAt(0).toString(16)).join(' ')}`).join('\n') + '\n';
    const reference = (await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), input)).trim().split('\n').map(JSON.parse);
    if (reference.length !== inputs.length) throw new Error('原音素转换参考不完整');
    inputs.forEach((input, index) => {
      const actual = converter.convert(input.text, input.capacity), expected = reference[index];
      if (actual.status !== expected.status || JSON.stringify(actual.ids) !== JSON.stringify(expected.ids) || expected.status === 0 && !expected.terminated) mismatches.push({ language, input, actual, reference: expected });
    });
    cases += inputs.length; languages.push({ language, entries: converter.entries.length, cases: inputs.length });
  }
  return { cases, languages, mismatches, elapsedMs: performance.now() - started, scope: '原CPhoneme名称到语言音素ID；尚非韵律后声学编码器ID或完整词回填' };
}

async function polyphonyInput(exe, dll, modelDirectory) {
  const started = performance.now(), sequences = [], mismatches = [];
  for (const language of [0, 0x409, 0x404, 0x411, 0x412, 0x804, 0xc04, 0xd04, 0xe04]) {
    for (const kind of [0, 1, 2, 3, 4, 65535]) sequences.push([{ text: '难行乐Abéᾀ😀', language, kind }, { text: 'Hello', language: 0x409 }]);
  }
  for (let code = 1; code < 65536; code += 512) sequences.push([{ text: Array.from({ length: Math.min(512, 65536 - code) }, (_, at) => String.fromCharCode(code + at)).join(''), language: 0x409 }]);
  const hex = (word) => word.split('').map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const input = sequences.map((tokens) => `${tokens.length} ${tokens.map(({ text, language, kind = 0 }) => `${text.length} ${language} ${kind} ${text.split('').map((ch) => ch.charCodeAt(0).toString(16)).join(' ')}`).join(' ')}`).join('\n') + '\n';
  const reference = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocZhCN.dat'), input, ['0', 'rnn-input'])).trim().split('\n').map(JSON.parse);
  if (reference.length !== sequences.length) throw new Error('原RNN上游参考不完整');
  sequences.forEach((tokens, index) => {
    const actual = flattenNativePolyphonyTokens(tokens).symbols.map(hex);
    if (JSON.stringify(actual) !== JSON.stringify(reference[index])) mismatches.push({ index, actual, reference: reference[index] });
  });
  return { cases: sequences.length, characterCases: 65535, mismatches, elapsedMs: performance.now() - started,
    scope: '原12c80c词类型过滤、语言拆分及CRT大写；候选回填和完整scope尚未接通' };
}

async function crfSelect(exe, dll, modelDirectory) {
  const started = performance.now(), mismatches = [], inputs = [];
  const probabilities = [0, 0.1, 0.5, 0.5999999642372131, 0.6000000238418579, 0.6000000834465027, 0.99, 1];
  for (const label of ['GA%A_H%EH_H', 'a%%b%', 'O', 'UNI', 'a b', '中文', '%', 'a'.repeat(512)]) {
    for (const confidence of probabilities) inputs.push({ label, confidence });
  }
  const hex = (text) => text.split('').map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const input = inputs.map(({ label, confidence }) => `${label.length} ${label.split('').map((ch) => ch.charCodeAt(0).toString(16)).join(' ')} ${confidence}`).join('\n') + '\n';
  const reference = (await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocZhCN.dat'), input, ['0', 'select'])).trim().split('\n').map(JSON.parse);
  if (reference.length !== inputs.length) throw new Error('原CRF候选门槛参考不完整');
  inputs.forEach((input, index) => {
    const value = selectNativeCrfPronunciation(input), expected = reference[index];
    if (expected.called !== Number(value !== null) || expected.value !== hex(value ?? '')) mismatches.push({ input, value, reference: expected });
  });
  return { cases: inputs.length, mismatches, elapsedMs: performance.now() - started, scope: '原1a3c20概率门槛和转换前名称；最终音素转换器为观察桩，尚非真实发音回填' };
}

async function crfCase(exe, dll, modelDirectory) {
  const started = performance.now(), mismatches = [], filename = path.join(modelDirectory, 'MSTTSLocZhCN.dat');
  const bmp = (await runProbe(exe, dll, filename, '', ['0', 'fold'])).trim();
  const astral = (await runProbe(exe, dll, filename, '', ['0', 'fold-astral'])).trim();
  if (bmp.length !== 65536 * 4 || astral.length !== 1048576 * 8) throw new Error('原大小写参考不完整');
  const hex = (word) => word.split('').map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  for (let code = 1; code <= 0x10ffff; code += 1) {
    const expected = code < 65536 ? bmp.slice(code * 4, code * 4 + 4) : astral.slice((code - 65536) * 8, (code - 65535) * 8);
    if (hex(nativeCaseInsensitiveText(String.fromCodePoint(code))) !== expected) mismatches.push(code);
  }
  return { cases: 0x10ffff, mismatches, elapsedMs: performance.now() - started, scope: '晓晓中英词对象的大写归一化，覆盖BMP及全部补充平面；不等于缩写拆分或专名发音' };
}

async function crfContext(exe, dll, modelDirectory) {
  const started = performance.now(), mismatches = [], records = [];
  let cases = 0, tokenCases = 0, featureCases = 0;
  const hex = (word) => word.split('').map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const unhex = (word) => (word.match(/.{4}/gu) ?? []).map((unit) => String.fromCharCode(parseInt(unit, 16))).join('');
  for (const language of ['ZhCN', 'EnUS']) {
    const models = loadNativeCrfModels(modelDirectory, language), [name, model] = models.entries().next().value;
    const converter = loadNativePhoneConverter(modelDirectory, language);
    const sequences = [[name], ['', name, ''], ['南京', '', name, '行长', '来了'], ['一', '二', '三', name, '五', '六', '七'],
      ['Hello', name, 'WORLD'], ['ÉİＡ', name, '😀'], ['^', '/', name, '_B']];
    // 从词典中选实际邻词，让参考不仅覆盖未知特征，也覆盖资源中有权重的索引。
    for (let rank = 0; rank < model.featureCount && sequences.length < 160; rank += 1) {
      const feature = model.featureAt(rank);
      if (feature.startsWith('U14:') && !feature.includes('_B')) sequences.push([feature.slice(4), name, '的']);
      if (feature.startsWith('U18:') && !feature.includes('_B')) sequences.push(['的', name, feature.slice(4)]);
    }
    const input = sequences.map((words) => `${words.length} ${words.map((word) => `${word.length} ${word.split('').map((ch) => ch.charCodeAt(0).toString(16)).join(' ')}`).join(' ')}`).join('\n') + '\n';
    const reference = (await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), input, ['0', 'contexts'])).trim().split('\n').map(JSON.parse);
    if (reference.length !== sequences.length) throw new Error('原CRF上下文参考不完整');
    sequences.forEach((words, sequence) => {
      const expected = reference[sequence];
      if (expected.length !== words.length) throw new Error('原CRF词对象数量错误');
      const folded = words.map(nativeCaseInsensitiveText);
      if (JSON.stringify(folded) !== JSON.stringify(expected.map((token) => unhex(token.folded)))) mismatches.push({ stage: 'case', language, words });
      words.forEach((word, index) => {
        const actual = nativeCrfCharacterContext(words, index), item = expected[index];
        const features = nativeCrfContextFeatures(model, words, index);
        const prediction = predictNativeCrfWord(model, words, index);
        const written = writeNativeCrfPronunciation(prediction, { source: 0, ids: [converter.entries[0].id] }, converter);
        if (written.status !== item.written || written.source !== item.source || JSON.stringify(written.ids) !== JSON.stringify(item.phones)) {
          mismatches.push({ stage: 'writeback', language, words, index, written, reference: item });
        }
        if (item.decoded || prediction.index !== item.label || Math.abs(prediction.confidence - item.confidence) > 1e-8) {
          mismatches.push({ stage: 'decode', language, words, index, prediction, reference: item });
        }
        tokenCases += 1; featureCases += features.length;
        if (item.status || hex(actual.previous) !== item.previous || hex(actual.next) !== item.next ||
            JSON.stringify(features.map((feature) => feature.index)) !== JSON.stringify(item.indices)) {
          mismatches.push({ language, words, index, actual, features, reference: item });
        }
      });
      cases += 1;
    });
    records.push({ language, model: name, sequences: sequences.length });
  }
  return { cases, tokenCases, featureCases, records, mismatches, elapsedMs: performance.now() - started,
    scope: '原单词多音字CRF大小写属性、上下文窗口和模板索引；尚非完整解码与整句韵律' };
}

async function crfModels(exe, dll, modelDirectory) {
  const started = performance.now(), mismatches = [], languages = [];
  let cases = 0, featureCases = 0, scoreCases = 0;
  const hex = (word) => word.split('').map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  for (const language of ['ZhCN', 'EnUS']) {
    const models = loadNativeCrfModels(modelDirectory, language);
    if (!models) throw new Error('缺少原CRF资源');
    let index = 0;
    for (const [name, model] of models) {
      const reference = JSON.parse(await runProbe(exe, dll, path.join(modelDirectory, `MSTTSLoc${language}.dat`), '', [String(index), 'sample']));
      if (JSON.stringify(reference.labels) !== JSON.stringify(model.labels.map(hex))) mismatches.push({ stage: 'labels', language, name });
      for (const feature of reference.features) {
        featureCases += 1;
        if (feature.id !== feature.rank || model.featureIndex(model.featureAt(feature.rank)) !== feature.id || hex(model.featureAt(feature.rank)) !== feature.word || feature.matched !== feature.word.length / 4) mismatches.push({ stage: 'feature', language, name, ...feature });
      }
      for (const score of reference.scores) {
        scoreCases += 1;
        const unary = model.scoreUnigram(score.indices, score.label), binary = model.scoreBigram(score.binaryIndices, score.prior, score.label);
        const prediction = nativeCrfSinglePrediction(model.labels.map((label, at) => model.scoreUnigram(score.indices, at)), model.labels);
        if (prediction.index !== score.prediction || Math.abs(prediction.confidence - score.confidence) > 1e-8) mismatches.push({ stage: 'decode', language, name, prediction, reference: score });
        if (Math.abs(unary - score.unary) > Math.max(1e-6, Math.abs(unary) * 1e-8) || Math.abs(binary - score.binary) > Math.max(1e-6, Math.abs(binary) * 1e-8)) mismatches.push({ stage: 'score', language, name, unary, binary, reference: score });
      }
      index += 1; cases += 1;
    }
    languages.push({ language, models: models.size, features: [...models.values()].reduce((sum, model) => sum + model.featureCount, 0) });
  }
  return { cases, featureCases, scoreCases, languages, mismatches, elapsedMs: performance.now() - started, scope: 'CRF资源、特征索引、局部评分及单词标签/概率；尚非完整多词序列或发音回填' };
}

async function caseNetwork(exe, dll, modelDirectory) {
  const started=performance.now(),random=randomGenerator(),model=loadNativeCaseNetwork(modelDirectory);
  if(!model)throw new Error('缺少原大小写网络');
  const texts=['OpenAI','NASA','iPhone','AI','hello','GitHub','eBay','HTTPs','MacOS','XMLParser','WiFi','COVID19','AB12','ABC123def','fooBar','Dr.','X-Y','abc_def','A','ABC','abc','123','x99A'];
  const alphabet='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
  for(let i=0;i<512;i+=1)texts.push(Array.from({length:1+random(12)},()=>alphabet[random(alphabet.length)]).join(''));
  for(const length of [16,32,64,127])texts.push('a'.repeat(length-2)+'AB');
  const output=await runProbe(exe,dll,path.join(modelDirectory,'MSTTSLocEnUS.dat'),texts.join('\n')+'\n',['case-network']);
  const lines=output.trimEnd().split('\n');if(lines.length!==texts.length)throw new Error('原大小写网络参考数量不完整');
  const mismatches=[],unsupported=[];let matched=0;
  for(let i=0;i<texts.length;i+=1){
    const reference=JSON.parse(lines[i]);let actual;
    try{actual=model.match(texts[i]);}catch(error){
      if(/尚未实现|未覆盖|超出.{0,4}预算/u.test(error.message)){unsupported.push({index:i,reason:error.message});continue;}
      throw error;
    }
    const hex=reference.normalizedHex;if(typeof hex!=='string'||hex.length%4||!/^[0-9a-f]*$/u.test(hex))throw new Error('原大小写网络输出编码无效');
    let text='';for(let j=0;j<hex.length;j+=4)text+=String.fromCharCode(parseInt(hex.slice(j,j+4),16));
    if(reference.status!==0||reference.matched!==actual.matched||reference.consumed!==actual.consumed||text!==actual.output)mismatches.push({index:i,actual,reference:{status:reference.status,matched:reference.matched,consumed:reference.consumed,output:text}});else matched++;
  }
  return {cases:texts.length,matched,uncovered:unsupported.length,unsupported,mismatches,elapsedMs:performance.now()-started,
    scope:'原大小写网络的前缀和首输出；/SPELL 发音、整句上下文及生产验收未覆盖'};
}

async function crossCandidates(exe, dll, modelDirectory) {
  const started = performance.now(), random = randomGenerator(), texts = ['hello','world','record','read','wind','lead','live','close','the','a','unknown','bank','computer','present','OpenAI','Microsoft','NASA','CPU'];
  const alphabet = 'abcdefghijklmnopqrstuvwxyz';
  for (let i=0;i<512;i+=1) texts.push(Array.from({length:1+random(4)},()=>alphabet[random(alphabet.length)]).join(''));
  const lexicon=loadNativeLexicon(modelDirectory,'EnUS'),source=loadNativePosDefinitions(modelDirectory,'EnUS'),target=loadNativePosDefinitions(modelDirectory,'ZhCN'),mapping=loadNativeCrossPosMapping(modelDirectory);
  if (!lexicon || !source || !target || !mapping) throw new Error('跨语言词性参考资源缺失');
  const output=await runProbe(exe,dll,path.join(modelDirectory,'MSTTSLocEnUS.dat'),texts.join('\n')+'\n',[toWine(path.join(modelDirectory,'MSTTSLocZhCN.dat'))]);
  const lines=output.trimEnd().split('\n');if(lines.length!==texts.length)throw new Error('原跨语言候选参考数量不完整');
  const mismatches=[];let matched=0,uncovered=0,foundCount=0;
  for(let i=0;i<texts.length;i+=1){
    const reference=JSON.parse(lines[i]),found=lexicon.lookup(texts[i])!==null;if(found)foundCount++;let actual;
    try{actual=prepareNativeCrossPosCandidates(lexicon,texts[i],source,target,mapping);}catch(error){
      if(reference.prepared!==0){uncovered++;continue;}mismatches.push({index:i,reason:'independent rejected',reference});continue;
    }
    if(reference.found!==found||reference.status!==(found?0:0x80045019)||reference.prepared!==0||JSON.stringify(actual.variants)!==JSON.stringify(reference.variants)||JSON.stringify(actual.candidates)!==JSON.stringify(reference.candidates))mismatches.push({index:i,actual,reference});else matched++;
  }
  return {cases:texts.length,matched,uncovered,found:foundCount,mismatches,elapsedMs:performance.now()-started,scope:'英文词典跨语言候选准备；上下文词性和完整请求未覆盖'};
}

async function crossPos(exe, dll, modelDirectory) {
  const started = performance.now(), mapping = loadNativeCrossPosMapping(modelDirectory);
  if (!mapping) throw new Error('缺少原跨语言词性资源');
  const output = await runProbe(exe, dll, path.join(modelDirectory, 'MSTTSLocZhCN.dat'), '');
  const lines = output.trimEnd().split('\n'), mismatches = [];
  if (lines.length !== 256) throw new Error('原跨语言词性参考数量不完整');
  for (let code = 0; code < 256; code += 1) {
    const match = /^(\d+) (\d+) (\d+)$/u.exec(lines[code]);
    if (!match || Number(match[1]) !== code) throw new Error('原跨语言词性参考顺序无效');
    const actual = mapping.convert(code), reference = {status: Number(match[2]), value: Number(match[3])};
    const expectedValue = actual.value === null ? 0xdeadbeef : actual.status === 0 ? actual.value : (0xdead0000 | actual.value) >>> 0;
    if (actual.status !== reference.status || expectedValue !== reference.value) mismatches.push({code, actual, reference});
  }
  return {cases: lines.length, mappingEntries: mapping.size, mismatches, elapsedMs: performance.now() - started,
    scope: '原单字节跨语言词性编号与错误状态；上下文词性和完整请求未覆盖'};
}

async function main() {
  const mode = process.argv[2], actions = { 'han-fallback':(exe,dll,models)=>probeHanFallback(exe,dll,models,{runProbe,randomGenerator}), 'case-network': caseNetwork, 'cross-candidates': crossCandidates, 'cross-pos': crossPos, 'polyphony-scopes': polyphonyScopes, phones, 'phone-writeback': phoneWriteback, 'phone-compare':phoneCompare,'rnn-writeback':rnnWritebackProbe, 'rnn-polyphony-input': polyphonyInput, 'crf-select': crfSelect, 'crf-case': crfCase, 'crf-context': crfContext, 'crf-models': crfModels, 'rnn-polyphony': (exe, dll, models) => rnnPos(exe, dll, models, true), 'rnn-pos-words': (exe, dll, models) => posWords(exe, dll, models, true), 'rnn-pos': rnnPos, 'pos-words': posWords, 'pronunciations': (exe, dll, models) => posCandidates(exe, dll, models, true), 'pos-candidates': posCandidates, 'pos-tagger': posTagger, 'pos-definitions': posDefinitions, 'pos-lexical': (exe, dll, models) => posContext(exe, dll, models, true), 'pos-context': posContext, wordbreaker: wordBreaker, syllables, 'tn-network': tnNetwork, 'tn-prefix': tnPrefix, 'tn-output': tnOutput, 'tn-forest': tnForest, 'tn-stages': tnStages, 'tn-english': tnEnglish };
  if (!Object.hasOwn(actions, mode)) throw new Error(`请选择探针：${Object.keys(actions).join('、')}`);
  const modelDirectory = path.resolve(process.argv[3] || path.join(source, 'models/extracted'));
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== DLL_HASH) throw new Error('原前端 DLL 与已分析版本不符');
  const directory = fs.mkdtempSync(path.join(project, `.cache/dll-${mode}-`)), executable = path.join(directory, 'reference.exe');
  const sourceName = { 'han-fallback':'phones', 'case-network': 'tn-prefix', 'cross-candidates': 'cross-candidates', 'cross-pos': 'cross-pos', 'polyphony-scopes': 'crf', phones: 'phones', 'phone-writeback': 'phones', 'phone-compare':'phones','rnn-writeback':'phones', 'rnn-polyphony-input': 'crf', 'crf-select': 'crf', 'crf-case': 'crf', 'crf-context': 'crf', 'crf-models': 'crf', 'rnn-polyphony': 'rnn-pos', 'rnn-pos-words': 'pos-definitions', 'rnn-pos': 'rnn-pos', 'pos-words': 'pos-definitions', 'pronunciations': 'pos-definitions', 'pos-candidates': 'pos-definitions', 'pos-tagger': 'pos-definitions', 'pos-definitions': 'pos-definitions', 'pos-lexical': 'pos', 'pos-context': 'pos', syllables: 'syllable', wordbreaker: 'wordbreaker', 'tn-network': 'tn-network', 'tn-prefix': 'tn-prefix', 'tn-output': 'tn-output', 'tn-forest': 'tn-forest', 'tn-stages': 'tn-prefix', 'tn-english': 'tn-prefix' }[mode];
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, `dll-${sourceName}-reference.c`)], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('原前端参考编译失败，请检查 MinGW');
  const report = await actions[mode](executable, dll, modelDirectory);
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ dllSha256: DLL_HASH, ...report }, null, 2));
  console.log(JSON.stringify({ mode, cases: report.cases, matched: report.matched, uncovered: report.uncovered, found: report.found, characterCases: report.characterCases,
    filterCases: report.filterCases, transitionCases: report.languages?.reduce((sum, item) => sum + (item.transitions?.cases ?? 0), 0), scopeCases: report.languages?.reduce((sum, item) => sum + (item.scopes?.cases ?? 0), 0), literalCases: report.languages?.reduce((sum, item) => sum + (item.literals?.cases ?? 0), 0), unsupportedStates: report.languages?.reduce((sum, item) => sum + (item.unsupportedStates?.length ?? 0), 0), mismatches: report.mismatches.length, classDifferences: report.classDifferences?.length, elapsedMs: Math.round(report.elapsedMs), directory }));
  if (report.mismatches.length || report.classDifferences?.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
