/** 显式隔离参考：原分词/音节化与独立实现比较；所有模型和报告只留本机。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadNativeWordBreaker, nativeCharacterClass, nativeWordsFromLabels } from './native_wordbreaker.mjs';
import { loadNativeSyllables } from './native_syllables.mjs';
import { pruneTnForest } from './native_tn_forest.mjs';
import { tnForestCases } from './tests/fixtures/tn_forest_cases.mjs';
import { collectTnRawCandidates } from './native_tn_output.mjs';
import { recognizeTnPrefix } from './native_tn_matcher.mjs';
import { loadNativeTnNetwork, isNativeTnSpace } from './native_tn_network.mjs';
import { loadNativeLts } from './native_lts.mjs';
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';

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
    const [status, ...expected] = reference[index].split(' ').map(Number), actual = model.splitIds(inputs[index]);
    const generatedIndex = index - (inputs.length - generated.length);
    const namesMatch = generatedIndex < 0 || JSON.stringify(model.syllabify(generated[generatedIndex])) === JSON.stringify(expected.map((code) => names.get(code)));
    if (status || JSON.stringify(actual) !== JSON.stringify(expected) || !namesMatch) mismatches.push({ input: inputs[index], actual, expected });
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

/** 验证完整普通输入网络的前缀范围；不把跨度相同当作输出树或最终读法相同。 */
async function tnPrefix(exe, dll, modelDirectory) {
  const model = loadNativeTnNetwork(modelDirectory, 'ZhCN');
  if (!model) throw new Error('缺少原中文规范化网络');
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
      const outputs = collectTnRawCandidates(model, texts[index], actual);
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
    scope: '中文网络普通输入、mode=2、sp:default的前缀匹配范围；独立脚本前候选与原函数结果树的非禁用候选集合比较；不保证原树结构/排序、属性继承和完整规范化' };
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

async function main() {
  const mode = process.argv[2], actions = { wordbreaker: wordBreaker, syllables, 'tn-network': tnNetwork, 'tn-prefix': tnPrefix, 'tn-output': tnOutput, 'tn-forest': tnForest };
  if (!Object.hasOwn(actions, mode)) throw new Error('请选择 wordbreaker、syllables 、tn-network、tn-prefix 、tn-output 或 tn-forest 探针');
  const modelDirectory = path.resolve(process.argv[3] || path.join(source, 'models/extracted'));
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== DLL_HASH) throw new Error('原前端 DLL 与已分析版本不符');
  const directory = fs.mkdtempSync(path.join(project, `.cache/dll-${mode}-`)), executable = path.join(directory, 'reference.exe');
  const sourceName = { syllables: 'syllable', wordbreaker: 'wordbreaker', 'tn-network': 'tn-network', 'tn-prefix': 'tn-prefix', 'tn-output': 'tn-output', 'tn-forest': 'tn-forest' }[mode];
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, `dll-${sourceName}-reference.c`)], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('原前端参考编译失败，请检查 MinGW');
  const report = await actions[mode](executable, dll, modelDirectory);
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ dllSha256: DLL_HASH, ...report }, null, 2));
  console.log(JSON.stringify({ mode, cases: report.cases, characterCases: report.characterCases,
    filterCases: report.filterCases, transitionCases: report.languages?.reduce((sum, item) => sum + (item.transitions?.cases ?? 0), 0), scopeCases: report.languages?.reduce((sum, item) => sum + (item.scopes?.cases ?? 0), 0), literalCases: report.languages?.reduce((sum, item) => sum + (item.literals?.cases ?? 0), 0), unsupportedStates: report.languages?.reduce((sum, item) => sum + (item.unsupportedStates?.length ?? 0), 0), mismatches: report.mismatches.length, classDifferences: report.classDifferences?.length, elapsedMs: Math.round(report.elapsedMs), directory }));
  if (report.mismatches.length || report.classDifferences?.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
