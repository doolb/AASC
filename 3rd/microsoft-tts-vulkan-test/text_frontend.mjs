import {parseNativeSsml} from './native_ssml_parser.mjs';
import{canPrepareNativePlainRequest}from'./native_plain_request_text.mjs';
import{loadNativeSentenceLanguage}from'./native_sentence_language.mjs';
import{isNativeMixedContextText}from'./native_mixed_request_text.mjs';
/** 独立 CPU 中英文音素和韵律前端；模型质量仍需持续对照验收。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinyin } from '../../src/apps/web-mediacenter/ui/public/js/vendor/pinyin-pro/3.29.5/dist/esm/index.mjs';
import { normalizeText } from './text_normalizer.mjs';
import { englishToPhones } from './english_frontend.mjs';
import { loadChineseToneData } from './language_resources.mjs';
import { loadNativeLts } from './native_lts.mjs';
import { loadNativeLexicon } from './native_lexicon.mjs';
import { loadNativeSyllables } from './native_syllables.mjs';
import {NativeHanFrontendClient} from './native_han_frontend_client.mjs';
import {isNativeHanContextText,isNativeNormalizedHanText}from'./native_han_request_text.mjs';
import {isNativeEnglishPhraseText}from'./native_english_request_text.mjs';
import { contextualReadings, resourceNeutralPositions, wordTones, chineseWords, splitProsodyText } from './prosody.mjs';

const project = path.dirname(fileURLToPath(import.meta.url));
const syllables = JSON.parse(fs.readFileSync(path.join(project, 'data/zh-syllables.json'), 'utf8'));
const english = JSON.parse(fs.readFileSync(path.join(project, 'data/en-words.json'), 'utf8'));
const pitch = { 0: ['m', 'm'], 1: ['h', 'h'], 2: ['l', 'h'], 3: ['l', 'l'], 4: ['h', 'l'], 5: ['m', 'm'] };
const punctuation = new Map([
  ['，', 'punc,'], [',', 'punc,'], ['。', 'punc。'], ['.', 'punc.'],
  ['！', 'punc!'], ['!', 'punc!'], ['？', 'punc?'], ['?', 'punc?'],
  [';', 'punc;'], [':', null], ['、', 'punc、'], ['…', 'punc.']
]);
const sentenceEnds = new Set(['。', '.', '！', '!', '？', '?']);
const resources = new WeakMap();

export function parsePhoneTable(content) {
  const table = new Map();
  for (const line of content.split(/\r?\n/u)) {
    if (!line) continue;
    const separator = line.lastIndexOf(':');
    const name = line.slice(0, separator);
    const rawId = line.slice(separator + 1);
    if (separator < 1 || !/^\d+$/u.test(rawId) || table.has(name)) throw new Error('模型音素表格式无效');
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id < 0 || id >= 192) throw new Error('模型音素编号超出词表');
    table.set(name, id);
  }
  // 正式音素表存在指向同一编号的别名（例如省略号），允许不同名称共用编号。
  if (!table.size) throw new Error('模型音素表为空');
  return table;
}

export function loadPhoneTable(modelDir) {
  const table = parsePhoneTable(fs.readFileSync(path.join(modelDir, 'phones.txt'), 'utf8'));
  resources.set(table, { tone: loadChineseToneData(modelDir), nativeLexicon: loadNativeLexicon(modelDir), nativeLts: loadNativeLts(modelDir),
    nativeSyllables: loadNativeSyllables(modelDir),modelDirectory:path.resolve(modelDir),hanContext:null,sentenceLanguage:null });
  return table;
}

/** 回收本地音素表拥有的前处理线程；已取消请求不会遗留活跃模型。 */
export async function closePhoneTable(table){
  const local=resources.get(table);if(!local)return;
  local.closed=true;await local.hanContext?.close();
}

function wordPhones(word, readings, neutral = []) {
  const characters = Array.from(word);
  if (readings.length !== characters.length) throw new Error('中文拼音数量与输入不一致');
  const items = wordTones(word, readings.map((reading) => {
    const match = /^([a-zv]+)([0-5])$/u.exec(reading);
    if (!match || !syllables[match[1]]) throw new Error(`未验证拼音：${reading}`);
    return { spelling: match[1], tone: Number(match[2]) };
  }));
  return items.flatMap((item, index) => {
    // 使用已对照原 DLL 的组内声调状态机；词组边界仍由独立前端决定。
    const tone = neutral[index] ? 0 : item.tone;
    const [initial, first, last] = syllables[item.spelling];
    const result = [initial, `${first}_${pitch[tone][0]}`, `${last}_${pitch[tone][1]}`];
    return index ? ['-', ...result] : result;
  });
}

function languageSpans(normalized) {
  const atom = "(?:[+$€£-]?\\d+(?:[,:./-]\\d+)*(?:%|\\p{Script=Latin}+)?|\\p{Script=Latin}+(?:['’-][\\p{Script=Latin}0-9]+)*)";
  return normalized.match(new RegExp(`\\p{Script=Han}+|${atom}(?:[ \\t]+${atom})*|[^\\p{Script=Han}\\p{Script=Latin}0-9]`, 'gu')) || [];
}

function normalizedToPhonemes(normalized, table, resolvedEnglish = new Map()) {
  if (!(table instanceof Map)) throw new Error('必须提供模型音素表');
  if (typeof Intl.Segmenter !== 'function') throw new Error('运行环境不支持中文分词');
  const segments = [];
  for (const span of languageSpans(normalized)) {
    if (/^\s+$/u.test(span)) continue;
    if (!/^\p{Script=Han}+$/u.test(span)) { segments.push({ text: span, phones: resolvedEnglish.get(span) }); continue; }
    const readings = contextualReadings(span, pinyin(span, { type: 'array', toneType: 'num', v: true, toneSandhi: true }));
    const neutral = resourceNeutralPositions(span, resources.get(table)?.tone);
    let position = 0;
    for (const segment of chineseWords(span)) {
      const length = [...segment].length;
      segments.push({ text: segment, readings: readings.slice(position, position + length),
        neutral: Array.from({ length }, (_, index) => neutral.has(position + index)) });
      position += length;
    }
  }
  const result = ['-bos-'];
  // 数词在 chineseWords 中已按完整语义分组；这里只修复经参考确认的分词差异。
  for (let index = 0; index < segments.length - 1; index += 1) {
    const item = segments[index];
    const next = segments[index + 1];
    if (!item.readings || !next.readings) continue;
    const join = item.text + next.text === '语速';
    if (!join) continue;
    item.text += next.text;
    item.readings.push(...next.readings);
    item.neutral.push(...next.neutral);
    segments.splice(index + 1, 1);
    index -= 1;
  }
  let previousWord = false;
  let needStart = true;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index].text;
    if (/^\p{Script=Han}+$/u.test(segment) || /^[+$€£-]?[\p{Script=Latin}0-9]/u.test(segment)) {
      if (needStart) result.push('br0');
      else if (previousWord) result.push('br1');
      const words = segment.trim().split(/\s+/u);
      const known = words.every((word) => Object.hasOwn(english, word.toLowerCase())) ? words.flatMap((word, position) =>
        position ? ['br1', ...english[word.toLowerCase()]] : english[word.toLowerCase()]) : null;
      const phones = segments[index].readings ? wordPhones(segment, segments[index].readings, segments[index].neutral) : (segments[index].phones || known);
      if (!phones) throw new Error('英文片段需要异步发音转换');
      result.push(...phones);
      previousWord = true;
      needStart = false;
      continue;
    }
    if (!punctuation.has(segment)) throw new Error(`实验前处理暂不支持：${segment}`);
    // 重复和前置标点作为边界，不凭空生成没有语音内容的句子。
    if (!previousWord) continue;
    const final = index === segments.length - 1;
    result.push(final || sentenceEnds.has(segment) ? 'br4' : 'br3');
    if (punctuation.get(segment)) result.push(punctuation.get(segment));
    previousWord = false;
    needStart = true;
  }
  if (result.length === 1) throw new Error('文本没有可朗读内容');
  if (previousWord) result.push('br4');
  result.push('~');
  return result.map((name) => {
    if (!table.has(name)) throw new Error(`模型音素表缺少：${name}`);
    return table.get(name);
  });
}

export function textToPhonemes(text, table) {
  return normalizedToPhonemes(normalizeText(text), table);
}

/** 按句末或最长 80 字分块，限制解码器重复计算历史的成本；不会丢弃文字。 */
function splitChunks(normalized) {
  const chunks = splitProsodyText(normalized);
  const readable = chunks.filter((chunk) => /[\p{Script=Han}\p{Script=Latin}]/u.test(chunk));
  for (const chunk of chunks) {
    if (!/[\p{Script=Han}\p{Script=Latin}]/u.test(chunk) && [...chunk].some((char) => !/\s/u.test(char) && !punctuation.has(char))) {
      throw new Error('实验前处理暂不支持该字符');
    }
  }
  if (!readable.length) throw new Error('文本没有可朗读内容');
  return readable;
}

export function textToPhonemeChunks(text, table) {
  return chunksToIds(splitChunks(normalizeText(text)), table);
}

function chunksToIds(chunks, table, resolved) {
  const result = chunks.map((chunk) => normalizedToPhonemes(chunk, table, resolved));
  if (result.reduce((count, ids) => count + ids.length, 0) > 4096) throw new Error('音素总数超过 4096');
  return result;
}

export async function textToPhonemeChunksAsync(text, table, options = {}) {
  const local=resources.get(table);
  if(local?.closed)throw Object.assign(new Error('文本前处理已关闭'),{status:503});
  if(local?.modelDirectory&&(isNativeHanContextText(text)||isNativeNormalizedHanText(text)||isNativeEnglishPhraseText(text)||isNativeMixedContextText(text))){
    local.hanContext??=new NativeHanFrontendClient(local.modelDirectory);
    return [await local.hanContext.prepare(text,options)];
  }
  if(local?.modelDirectory&&canPrepareNativePlainRequest(text,local.sentenceLanguage??=loadNativeSentenceLanguage(local.modelDirectory))){
    local.hanContext??=new NativeHanFrontendClient(local.modelDirectory);
    return local.hanContext.prepareChunks(text,options);
  }
  const chunks = splitChunks(normalizeText(text));
  if (chunks.some((chunk) => /[^\p{Script=Han}\p{Script=Latin}0-9\s'.,!?;:。、…+$€£/%-]/u.test(chunk))) {
    throw new Error('实验前处理暂不支持该字符');
  }
  const resolved = new Map();
  const spans = new Set(chunks.flatMap(languageSpans).filter((span) => /^[+$€£-]?[\p{Script=Latin}0-9]/u.test(span)));
  const native = resources.get(table);
  for (const span of spans) resolved.set(span, await englishToPhones(span, { ...native, ...options }));
  return chunksToIds(chunks, table, resolved);
}

/** 显式 SSML 只进入统一原生工作线程，保持 text 接口的 plain 校验契约。 */
export async function ssmlToPhonemeChunksAsync(ssml, table, options = {}) {
  parseNativeSsml(ssml);
  const local = resources.get(table);
  if (local?.closed) throw Object.assign(new Error('文本前处理已关闭'), { status: 503 });
  if (!local?.modelDirectory) throw new Error('SSML 需要本地原生模型资源');
  local.hanContext ??= new NativeHanFrontendClient(local.modelDirectory);
  return local.hanContext.prepareSsml(ssml, options);
}

/** 返回音素、显式静音和段级语速；旧的音素数组接口保持兼容。 */
export async function ssmlToSynthesisPlanAsync(ssml, table, options = {}) {
  parseNativeSsml(ssml);
  const local = resources.get(table);
  if (local?.closed) throw Object.assign(new Error('文本前处理已关闭'), { status: 503 });
  if (!local?.modelDirectory) throw new Error('SSML 需要本地原生模型资源');
  local.hanContext ??= new NativeHanFrontendClient(local.modelDirectory);
  return local.hanContext.prepareSsmlRequest(ssml, options);
}
