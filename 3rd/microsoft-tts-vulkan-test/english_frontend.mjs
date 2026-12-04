/** 英语原词典/LTS 优先；兼容分支只取 IPA，实际声音始终由独立 CPU 模型合成。 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const overrides = JSON.parse(fs.readFileSync(new URL('./data/en-words.json', import.meta.url)));
const consonants = new Map(Object.entries({
  p: 'ph', b: 'b', t: 'tt', d: 'dd', k: 'kk', ɡ: 'gg', g: 'gg', f: 'ff', v: 'v',
  θ: 'th', ð: 'dh', s: 's', z: 'zz', ʃ: 'ssh', ʒ: 'zzh', h: 'hh', m: 'm', n: 'n',
  ŋ: 'ng', l: 'l', ɫ: 'l', r: 'rr', ɹ: 'rr', w: 'wu', j: 'yi', tʃ: 'tsh', dʒ: 'jh', ɾ: 'dd', ʔ: 'tt'
}));
const vowels = new Map(Object.entries({
  ɑ: 'aa', ɒ: 'aa', æ: 'ae', ʌ: 'ah', ə: 'ax', ɐ: 'ax', ɪ: 'ih', ᵻ: 'ih', ɨ: 'ih',
  i: 'iy', ɜ: 'er', ɛ: 'eh', e: 'eh', ɔ: 'ao', o: 'ow', ʊ: 'uh', u: 'uw',
  eɪ: 'ey', aɪ: 'ay', ɔɪ: 'oy', aʊ: 'aw', oʊ: 'ow', əʊ: 'ow', ɚ: 'ax', ɝ: 'er'
}));
const onsets = new Set(['ph rr', 'b rr', 'tt rr', 'dd rr', 'kk rr', 'gg rr', 'ff rr', 'th rr',
  'ph l', 'b l', 'kk l', 'gg l', 'ff l', 's l', 's m', 's n', 's ph', 's tt', 's kk',
  's ph rr', 's tt rr', 's kk rr', 's ph l', 's kk l', 'kk wu', 'gg wu', 's wu', 'tt wu',
  'ph yi', 'b yi', 'ff yi', 'v yi', 'm yi', 'kk yi', 'hh yi']);
const cache = new Map();
let active = 0;
const waiting = [];
const nativeNames = new Map(Object.entries({
  AA: 'aa', AE: 'ae', AH: 'ah', AO: 'ao', AW: 'aw', AX: 'ax', AY: 'ay',
  B: 'b', CH: 'tsh', D: 'dd', DH: 'dh', EH: 'eh', ER: 'er', EY: 'ey',
  F: 'ff', G: 'gg', H: 'hh', IH: 'ih', IY: 'iy', JH: 'jh', K: 'kk', L: 'l',
  M: 'm', N: 'n', NG: 'ng', OW: 'ow', OY: 'oy', P: 'ph', R: 'rr', S: 's',
  SH: 'ssh', T: 'tt', TH: 'th', UH: 'uh', UW: 'uw', V: 'v', W: 'wu', Y: 'yi', Z: 'zz', ZH: 'zzh'
}));
const nativeVowels = new Set('AA AE AH AO AW AX AY EH ER EY IH IY OW OY UH UW'.split(' '));

/** 原词典自带音节和重音；缺原音节化资源时才使用兼容算法，二者不能混用边界。 */
export function nativeEnglishToPhones(names, inferSyllables = false) {
  const items = [];
  for (const name of names) {
    if (name === '-' || name === '&') { items.push({ phone: name === '-' ? '-' : 'br1' }); continue; }
    if (/^[12]$/u.test(name)) {
      if (!items.at(-1)?.vowel) throw new Error('原英文发音重音位置无效');
      items.at(-1).phone += name;
      continue;
    }
    const match = /^([a-z]+)([12]?)$/iu.exec(name), key = match?.[1].toUpperCase();
    if (!key || !nativeNames.has(key) || (match[2] && !nativeVowels.has(key))) throw new Error('原英文发音包含未映射音素');
    items.push({ phone: nativeNames.get(key) + match[2], vowel: nativeVowels.has(key) });
  }
  if (!items.length) throw new Error('原英文发音为空');
  return inferSyllables ? syllabify(items) : items.map((item) => item.phone);
}

async function acquire(signal) {
  if (signal?.aborted) throw new Error('英文前处理已取消');
  if (active < 2) { active += 1; return; }
  if (waiting.length >= 128) throw Object.assign(new Error('英文前处理队列已满'), { status: 503 });
  await new Promise((resolve, reject) => {
    const entry = { resolve: () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); resolve(); } };
    const cancel = () => {
      const index = waiting.indexOf(entry);
      if (index >= 0) waiting.splice(index, 1);
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(new Error('英文前处理已取消'));
    };
    const timer = setTimeout(cancel, 20000);
    signal?.addEventListener('abort', cancel, { once: true });
    waiting.push(entry);
  });
}

function release() {
  const next = waiting.shift();
  if (next) next.resolve(); else active -= 1;
}

export const englishPhoneNames = [...new Set([...consonants.values(), ...[...vowels.values()].flatMap((phone) =>
  [phone, `${phone}1`, `${phone}2`])])];

function syllabify(items) {
  const vowelsAt = items.flatMap((item, index) => item.vowel ? [index] : []);
  const boundaries = new Set();
  for (let index = 1; index < vowelsAt.length; index += 1) {
    const left = vowelsAt[index - 1], right = vowelsAt[index];
    let boundary = right;
    // 最大合法声母组；卷舌元音附带的 rr 保留在前一个音节内。
    for (let start = left + 1; start < right; start += 1) {
      const cluster = items.slice(start, right);
      if (cluster.some((item) => item.coda)) continue;
      if (cluster.length === 1 || onsets.has(cluster.map((item) => item.phone).join(' '))) { boundary = start; break; }
    }
    boundaries.add(boundary);
  }
  return items.flatMap((item, index) => boundaries.has(index) ? ['-', item.phone] : [item.phone]);
}

function ipaItems(ipa, stress) {
  if (/[nlm]\u0329/u.test(ipa)) ipa = ipa.replace(/([nlm])\u0329/gu, 'ə$1');
  const items = [];
  const symbols = [...new Set([...vowels.keys(), ...consonants.keys()])].sort((a, b) => b.length - a.length);
  let pendingStress = stress;
  while (ipa) {
    const symbol = symbols.find((candidate) => ipa.startsWith(candidate));
    if (!symbol) throw new Error(`英文前处理遇到未映射音素：${ipa}`);
    if (vowels.has(symbol)) {
      items.push({ phone: vowels.get(symbol) + pendingStress, vowel: true });
      pendingStress = '';
      if (/[ɚɝɜ]/u.test(symbol)) items.push({ phone: 'rr', vowel: false, coda: true });
    } else if (!(symbol === 'ɹ' && items.at(-1)?.phone === 'rr' && items.at(-1)?.coda)) {
      items.push({ phone: consonants.get(symbol), vowel: false, coda: symbol === 'ɹ' && items.at(-1)?.vowel });
    }
    ipa = ipa.slice(symbol.length);
  }
  return items;
}

export function ipaToPhones(output) {
  const result = [];
  for (const word of output.trim().split(/\s+/u)) {
    if (!word) continue;
    const items = [];
    for (const raw of word.split('|').filter(Boolean)) {
      const stress = raw.includes('ˈ') ? '1' : (raw.includes('ˌ') ? '2' : '');
      const ipa = raw.replace(/[ˈˌːˑ\u200d\u0361\u035c\u0303]/gu, '');
      items.push(...ipaItems(ipa, stress));
    }
    if (!items.length) continue;
    if (result.length) result.push('br1');
    result.push(...syllabify(items));
  }
  if (!result.length) throw new Error('英文前处理没有产生音素');
  return result;
}

function knownPhrase(text) {
  const words = text.trim().split(/\s+/u);
  if (!words.every((word) => Object.hasOwn(overrides, word.toLowerCase()))) return null;
  return words.flatMap((word, index) => index ? ['br1', ...overrides[word.toLowerCase()]] : overrides[word.toLowerCase()]);
}

export async function englishToPhones(text, options = {}) {
  if (options.signal?.aborted) throw new Error('英文前处理已取消');
  const known = knownPhrase(text);
  if (known) return known;
  if (options.nativeLexicon || options.nativeLts) {
    const result = [];
    for (const word of text.trim().split(/\s+/u)) {
      if (options.signal?.aborted) throw new Error('英文前处理已取消');
      let phones = knownPhrase(word);
      if (!phones && options.nativeLexicon && word.length <= 127) {
        const native = options.nativeLexicon.firstPronunciation(word);
        if (native) phones = nativeEnglishToPhones(native);
      }
      if (!phones && options.nativeLts && /^[A-Za-z'-]{1,127}$/u.test(word)) {
        const names = options.nativeLts.pronounce(word).trim().split(/\s+/u);
        phones = options.nativeSyllables ? nativeEnglishToPhones(options.nativeSyllables.syllabify(names)) : nativeEnglishToPhones(names, true);
      }
      // 原 LTS 会略过未知字符，独立路径保留明确的兼容处理，避免悄悄吞掉重音字母。
      if (!phones) phones = await resolveEnglish(word, options);
      if (result.length) result.push('br1');
      result.push(...phones);
    }
    return result;
  }
  // 已验证词的覆盖在普通句子里同样生效；未知连续片段整体执行 G2P，保留其上下文。
  const words = text.trim().split(/\s+/u);
  if (words.some((word) => Object.hasOwn(overrides, word.toLowerCase()))) {
    const groups = [];
    let pending = [];
    const flush = () => { if (pending.length) { groups.push(pending.join(' ')); pending = []; } };
    for (const word of words) {
      if (Object.hasOwn(overrides, word.toLowerCase())) { flush(); groups.push(word); }
      else pending.push(word);
    }
    flush();
    const result = [];
    for (const group of groups) {
      const phones = knownPhrase(group) || await resolveEnglish(group, options);
      if (result.length) result.push('br1');
      result.push(...phones);
    }
    return result;
  }
  return resolveEnglish(text, options);
}

async function resolveEnglish(text, options) {
  const executable = options.executable || process.env.TTS_CPU_ESPEAK || 'espeak-ng';
  const key = `${executable}\0${text}`;
  if (cache.has(key)) { const result = cache.get(key); cache.delete(key); cache.set(key, result); return [...result]; }
  if (options.signal?.aborted) throw new Error('英文前处理已取消');
  await acquire(options.signal);
  let output;
  try {
    if (options.signal?.aborted) throw new Error('英文前处理已取消');
    output = await new Promise((resolve, reject) => {
      let settled = false, content = '';
      const child = spawn(executable, ['-q', '-b', '1', '-v', 'en-us', '--ipa=1', '--sep=|', '--stdin'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
        if (error) { error.status = 503; child.kill('SIGKILL'); reject(error); } else resolve(content);
      };
      const abort = () => finish(new Error('英文前处理已取消'));
      const timer = setTimeout(() => finish(new Error('英文前处理超时')), 3000);
      options.signal?.addEventListener('abort', abort, { once: true });
      child.once('error', () => finish(new Error('英文前处理不可用，请检查 eSpeak NG')));
      child.stdin.once('error', () => finish(new Error('英文前处理通信失败')));
      child.stderr.on('data', () => {});
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        content += chunk;
        if (Buffer.byteLength(content) > 65536) finish(new Error('英文前处理输出过大'));
      });
      child.once('close', (code) => finish(code === 0 ? null : new Error('英文前处理失败')));
      // eSpeak 的逐行读取路径需要行终止符，否则部分版本会截掉末字母/小数尾部。
      child.stdin.end(`${text}\n`);
    });
  } finally { release(); }
  const result = ipaToPhones(output);
  cache.set(key, result);
  if (cache.size > 512) cache.delete(cache.keys().next().value);
  return [...result];
}
