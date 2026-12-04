/** 只采集原白名单输出供独立实现对照；不调用声学模型、授权或 CPU 服务。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadNativeFstNerHeader, loadNativeFstNerProperties, loadNativeFstNerAlphabet, loadNativeFstNerGraph, readNativeFstInteger, readNativeFstSymbols, readNativeFstObject } from './native_fst_ner.mjs';
import { createNativeFstWhitelist } from './native_fst_whitelist.mjs';

const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const model = path.join(path.resolve(process.argv[2] || path.join(source, 'models/extracted')), 'MSTTSLocZhCN.dat');
const digest = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (value) => `Z:${value.replace(/\//gu, '\\')}`;

async function main() {
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== digest) throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project, '.cache'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-fst-ner-'));
  const executable = path.join(directory, 'reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, 'dll-fst-ner-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('白名单参考编译失败，请检查 MinGW');
  const texts = ['今天天气很好，欢迎来到这里。', '来到这里', '你好。', '来到这里，来到这里。',
    '你好吗？欢迎来到这里！', 'Hello world, CPU 123.', '中英OpenAI混合文本', '😀来到这里。',
    '    北京欢迎你。', '一二三四五六七八九十', '来到这里来到这里来到这里'];
  const chars = [...'我你他今天明天这里那里来到去哪里欢迎北京上海1234567 abc,。!?😀'];
  let seed = 0x20261204;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  for (let index = 0; index < 128; index++) texts.push(Array.from({ length: 1 + random(120) }, () => chars[random(chars.length)]).join(''));
  const fixedCases = texts.length;
  // 当前已分析资源使用位置修正；原参考输出后再次验证上下文及完整符号表。
  const parsedAlphabet = loadNativeFstNerAlphabet(path.dirname(model), { positionDependent: true });
  const graph = loadNativeFstNerGraph(path.dirname(model), { positionDependent: true });
  const matcher = createNativeFstWhitelist(graph, parsedAlphabet);
  for (let attempt = 0; attempt < 50000 && texts.length < fixedCases + 600; attempt++) {
    let state = 0, word = '';
    for (let step = 0; step < 32; step++) {
      const first = graph.firstArc[state], count = graph.degrees[state], edges = [];
      let terminal = false;
      for (let index = first; count && index < first + count; index++) {
        const label = graph.labels[index], target = graph.targets[index];
        if (label === matcher.end) { terminal = true; continue; }
        if (label === matcher.alt) { edges.push({ alt: true, target }); continue; }
        const code = parsedAlphabet.node.items[parsedAlphabet.pairs[label][1] - 2].codes[0];
        if (code && code !== 10 && code !== 13) edges.push({ code, target });
      }
      if (terminal && word && (random(4) === 0 || !edges.length)) {
        const variant = (texts.length - fixedCases) % 4;
        texts.push([word, `😀${word}。`, `${word}，${word}`, `前${word}后`][variant]);
        break;
      }
      if (!edges.length) break;
      const alternatives = edges.filter((edge) => edge.alt);
      const edge = alternatives.length && random(4) === 0 ? alternatives[random(alternatives.length)] : edges[random(edges.length)];
      if (!edge.alt) word += String.fromCodePoint(edge.code);
      state = edge.target;
    }
  }
  if (texts.length !== fixedCases + 600) throw new Error('模型生成的白名单对照样本不足');
  const output = await new Promise((resolve, reject) => {
    const child = spawn('wine', [toWine(executable), toWine(dll), toWine(model)], {
      cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let text = '', settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) { child.kill('SIGKILL'); reject(error); } else resolve(text.replace(/\r/gu, ''));
    };
    const timer = setTimeout(() => finish(new Error('白名单参考采集超时')), 60000);
    child.on('error', () => finish(new Error('白名单参考 Wine 不可用')));
    child.stdin.on('error', () => finish(new Error('白名单参考通信失败')));
    child.stderr.on('data', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (part) => { text += part; if (text.length > 16 * 1024 * 1024) finish(new Error('白名单参考输出过大')); });
    child.on('close', (code) => finish(code === 0 ? null : new Error('白名单参考函数失败')));
    child.stdin.end(texts.join('\n') + '\n');
  });
  const records = output.trim().split('\n').map(JSON.parse);
  const { header } = records.shift() || {};
  const independent = loadNativeFstNerHeader(path.dirname(model));
  if (!independent || JSON.stringify(independent) !== JSON.stringify(header)) throw new Error('白名单 FST 头与原 DLL 不一致');
  const { integers } = records.shift() || {};
  if (!Array.isArray(integers) || integers.length !== 128 + 16384 + 2048) throw new Error('原 FST 整数参考不完整');
  const encoded = [];
  for (let first = 0; first < 128; first++) encoded.push(Buffer.from([first]));
  for (let first = 0; first < 128; first++) for (let tail = 0; tail < 128; tail++) encoded.push(Buffer.from([first | 0x80, tail]));
  let integerSeed = 0x20261204;
  const integerRandom = () => { integerSeed ^= integerSeed << 13; integerSeed ^= integerSeed >>> 17; integerSeed ^= integerSeed << 5; return integerSeed >>> 0; };
  for (let index = 0; index < 2048; index++) {
    const width = 3 + index % 3;
    encoded.push(Buffer.from(Array.from({ length: width }, (_, at) => (integerRandom() & 0x7f) | (at + 1 < width ? 0x80 : 0))));
  }
  for (let index = 0; index < encoded.length; index++) {
    const actual = readNativeFstInteger(encoded[index]);
    if (integers[index]?.[0] !== actual.value || integers[index]?.[1] !== actual.next) throw new Error(`FST 整数与原 DLL 不一致：${index}`);
  }
  const { strings } = records.shift() || {};
  if (!Array.isArray(strings) || strings.length !== 1024) throw new Error('原 FST 字符串参考不完整');
  const writeInteger = (value) => {
    let magnitude = Math.abs(value), tail = [];
    while (magnitude > 0x3f) { tail.push(magnitude & 0x7f); magnitude = Math.floor(magnitude / 128); }
    const result = [magnitude | (value < 0 ? 0x40 : 0) | (tail.length ? 0x80 : 0)];
    while (tail.length) { const item = tail.pop(); result.push(item | (tail.length ? 0x80 : 0)); }
    return result;
  };
  let stringSeed = 0x7a11babe;
  const stringRandom = () => { stringSeed ^= stringSeed << 13; stringSeed ^= stringSeed >>> 17; stringSeed ^= stringSeed << 5; return stringSeed >>> 0; };
  for (let index = 0; index < strings.length; index++) {
    const positionDependent = Boolean(index & 1), compression = index & 2 ? 0x15 : 0x13;
    const start = index * 17 % 256, count = index % 9, input = [];
    let position = start;
    const appendAdjusted = (value) => {
      const delta = position & 0x7f;
      const data = writeInteger(positionDependent ? value + (delta < 64 ? delta : -delta) : value);
      input.push(...data); position += data.length;
    };
    appendAdjusted(count);
    for (let at = 0; at < count; at++) {
      const value = stringRandom() & 0xffff;
      if (compression === 0x15) appendAdjusted(value);
      else { input.push(value >> 8, value & 0xff); position += 2; }
    }
    const actual = readNativeFstSymbols(Buffer.from(input), 0, { position: start, compression, positionDependent });
    if (actual.position !== strings[index].position || actual.next !== strings[index].consumed ||
        JSON.stringify(actual.codes) !== JSON.stringify(strings[index].codes)) throw new Error(`FST 字符串与原 DLL 不一致：${index}`);
  }
  const { objects } = records.shift() || {};
  if (!Array.isArray(objects) || objects.length !== 512) throw new Error('原 FST 属性参考不完整');
  for (let index = 0; index < objects.length; index++) {
    const positionDependent = Boolean(index & 1), compression = index & 2 ? 0x15 : 0x13;
    const start = index * 17 % 256, input = [];
    let position = start;
    const append = (value, adjusted = false) => {
      const delta = position & 0x7f;
      const number = adjusted && positionDependent ? value + (delta < 64 ? delta : -delta) : value;
      const encodedInteger = writeInteger(number); input.push(...encodedInteger); position += encodedInteger.length;
    };
    const appendObject = (serial, depth, forced = -1) => {
      const type = forced < 0 ? serial % 7 : forced;
      if (forced < 0) append(type);
      if (type === 0) {
        const value = serial * 37 % 100000; append(serial & 1 ? -value : value);
      } else if (type === 1) {
        const value = serial * 107 % 65536; input.push(value >> 8, value & 0xff); position += 2;
      } else if (type === 2 || type === 3) {
        const count = serial % 5; append(count, true);
        for (let at = 0; at < count; at++) {
          const value = (serial * 13 + at * 127) % 65536;
          if (compression === 0x15) append(value, true);
          else { input.push(value >> 8, value & 0xff); position += 2; }
        }
      } else if (type === 4 || type === 5) {
        const count = depth ? serial % 3 : 0, childType = serial % 4 ? serial % 7 : -1;
        append(count); append(childType);
        for (let at = 0; at < count; at++) appendObject(serial * 7 + at + 3, depth - 1, childType);
      } else {
        const count = serial % 7; append(count);
        for (let at = 0; at < count; at++) input.push((serial + at * 37) & 0xff);
      }
    };
    appendObject(index + 1, 3);
    const actual = readNativeFstObject(Buffer.from(input), 0, { position: start, compression, positionDependent });
    if (actual.position !== objects[index].position || actual.next !== objects[index].consumed ||
        JSON.stringify(actual.value) !== JSON.stringify(objects[index].node)) throw new Error(`FST 属性节点与原 DLL 不一致：${index}`);
  }
  const { network } = records.shift() || {};
  if (!network || network.positionDependent !== true) throw new Error('真实 FST 网络上下文与本次样本不符');
  const properties = loadNativeFstNerProperties(path.dirname(model), { positionDependent: network.positionDependent });
  if (!properties || JSON.stringify(network.prefix) !== JSON.stringify(properties.prefix) ||
      !Array.isArray(network.properties) || network.properties.length !== properties.properties.length) throw new Error('真实 FST 网络属性参考不完整');
  for (let index = 0; index < network.properties.length; index++) {
    if (JSON.stringify(properties.properties[index]) !== JSON.stringify(network.properties[index])) throw new Error(`真实 FST 网络属性与原 DLL 不一致：${index}`);
  }
  const { alphabet } = records.shift() || {};
  if (!alphabet || !parsedAlphabet) throw new Error('真实 FST 符号表参考不完整');
  const { next: alphabetEnd, ...comparableAlphabet } = parsedAlphabet;
  if (!Number.isInteger(alphabetEnd) || JSON.stringify(comparableAlphabet) !== JSON.stringify(alphabet)) throw new Error('真实 FST 符号表与原 DLL 不一致');
  const { graph: originalGraph } = records.shift() || {};
  if (!originalGraph || typeof originalGraph.packed !== 'string' || !graph) throw new Error('真实 FST 状态图参考不完整');
  const packed = Buffer.from(originalGraph.packed, 'base64');
  if (packed.length !== (graph.labels.length + 1) * 8 || (packed.readUInt32LE(0) & 0x7ffffff) !== 0 ||
      packed.readUInt32LE(4) >>> 3 !== graph.firstArc[0] + 2) throw new Error('真实 FST 根状态与原 DLL 不一致');
  for (let index = 0; index < graph.labels.length; index++) {
    const low = packed.readUInt32LE((index + 1) * 8), high = packed.readUInt32LE((index + 1) * 8 + 4);
    const start = graph.firstArc[graph.targets[index]], target = start === 0xffffffff ? 0 : start + 2;
    // 局部索引映射及符号分类仅对当前资源逐条验证，不假设其他模型一致。
    if ((low & 0x7ffffff) !== graph.labels[index] + 2 || low >>> 27 !== matcher.classification(graph.labels[index]) ||
        high >>> 3 !== target || (high & 7) !== graph.flags[index]) {
      throw new Error(`真实 FST 转移与原 DLL 不一致：${index}`);
    }
  }
  const results = records;
  if (results.length !== texts.length) throw new Error('白名单参考数量不完整');
  let totalMatches = 0;
  for (let index = 0; index < results.length; index++) {
    const result = results[index];
    if (result.status !== 0 || !Array.isArray(result.matches)) throw new Error('白名单原函数返回错误');
    let end = 0;
    for (const item of result.matches) {
      if (!Array.isArray(item) || item.length !== 2 || !item.every(Number.isInteger) ||
          item[0] < end || item[1] < 1 || item[0] + item[1] > texts[index].length) throw new Error('白名单参考跨度无效');
      end = item[0] + item[1]; totalMatches++;
    }
    if (JSON.stringify(matcher.findMatches(texts[index])) !== JSON.stringify(result.matches)) throw new Error(`白名单匹配与原 DLL 不一致：${index}`);
  }
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ dllSha256: digest, header, integerCases: integers.length, stringCases: strings.length, objectCases: objects.length, propertyCases: network.properties.length, alphabetCases: alphabet.pairs.length, states: graph.firstArc.length, arcCases: graph.labels.length,
    generatedCases: texts.length - fixedCases, scope: '当前资源FST图全部转移及独立白名单跨度对照；不代表完整前处理', cases: texts.slice(0, fixedCases).map((text, index) => ({ text, ...results[index] })) }, null, 2));
  console.log(JSON.stringify({ cases: results.length, totalMatches, headerMatched: true, integerCases: integers.length, stringCases: strings.length, objectCases: objects.length, propertyCases: network.properties.length, alphabetCases: alphabet.pairs.length, states: graph.firstArc.length, arcCases: graph.labels.length,
    generatedCases: texts.length - fixedCases, scope: '当前资源图及白名单匹配跨度已对照，完整词链和前处理仍待实现', directory }));
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
