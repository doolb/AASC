/** 有界的 SSML 子集解析器，生成 0d7d40 使用的顺序节点及其继承属性。 */
const MAX_XML_LENGTH = 16_384;
const MAX_DEPTH = 32;
const SSML_NAMESPACE = 'http://www.w3.org/2001/10/synthesis';
const MSTTS_NAMESPACE = 'https://www.w3.org/2001/mstts';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
const XML_CHAR = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const XML_SPACE = /^[ \t\r\n]*$/u;
const XML_DECLARATION = /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(['"])1\.0\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(['"])[A-Za-z][A-Za-z0-9._-]*\2)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(['"])(?:yes|no)\3)?[ \t\r\n]*\?>/u;
const ENTITIES = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]
]);
// 原 DLL 44b940/44b970 的名称与整数表。-7 是无 strength/time 的原始默认标记。
const BREAK_STRENGTHS = new Map([
  ['none', -1], ['x-weak', -2], ['weak', -3], ['medium', -4], ['strong', -5], ['x-strong', -6]
]);
const ATTRIBUTE_FIELDS = new Map([
  ['speak', ['version']], ['voice', ['name']], ['p', []], ['s', []],
  ['break', ['strength', 'time']], ['prosody', ['rate']], ['say-as', ['interpret-as']],
  ['phoneme', ['alphabet', 'ph']], ['mstts:express-as', ['style']]
]);
const TEXT = 0;
const BREAK = 1;
const SPELL_OUT = 4;
const SENTENCE = 6;
const PARAGRAPH = 7;
const PHONEME = 9;
// 060e6c 仅将这四种 say-as 文本从 kind=0 改为 kind=4。
const SPELL_OUT_MODES = new Set(['characters', 'spell-out', 'spell', 'letters']);
const UNSET = Symbol();

function invalid(reason, offset) {
  return new SyntaxError(`SSML ${reason}（位置 ${offset}）`);
}

/** 只解码固定实体与合法 XML 码点，不重复解释替换后的字符。 */
function decodeXml(value, offset) {
  return value.replace(/&([^&;<]*)(;?)/gu, (entity, name, semicolon, index) => {
    if (semicolon && ENTITIES.has(name)) return ENTITIES.get(name);
    if (semicolon && /^#(?:[0-9]+|x[0-9a-fA-F]+)$/u.test(name)) {
      const code = name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (code <= 0x10ffff) {
        const character = String.fromCodePoint(code);
        if (!XML_CHAR.test(character)) return character;
      }
    }
    throw invalid('实体或字符引用无效', offset + index);
  });
}

/** 070f8c 用单精度转成毫秒并四舍五入，06f0d4 将时长限制在 uint16 范围。 */
function readBreak(attributes, offset) {
  const strength = attributes.has('strength') ? BREAK_STRENGTHS.get(attributes.get('strength')) : -7;
  if (strength === undefined) throw invalid('break strength 无效', offset);
  if (!attributes.has('time')) return { strength, timeMs: null, boundary: 0 };
  const match = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(ms|s)$/u.exec(attributes.get('time'));
  if (!match) throw invalid('break time 必须是非负数并带 ms 或 s 单位', offset);
  const value = Math.fround(Number(match[0].slice(0, -match[1].length)));
  if (!Number.isFinite(value)) throw invalid('break time 超出范围', offset);
  const ms = match[1] === 's' ? Math.fround(value * 1000) : value;
  const timeMs = Math.min(0xffff, Math.floor(Math.fround(ms + 0.5)));
  return { strength, timeMs, boundary: 0 };
}

/** 解析命名空间声明与属性名。允许独立片段使用约定的 mstts 前缀。 */
function resolveTag(qualifiedName, attributes, inheritedNamespaces, offset) {
  const namespaces = new Map(inheritedNamespaces);
  for (const [name, value] of attributes) {
    if (name !== 'xmlns' && !name.startsWith('xmlns:')) continue;
    const prefix = name === 'xmlns' ? '' : name.slice(6);
    if (prefix === 'xmlns' || value === XMLNS_NAMESPACE || (prefix && !value) ||
        (prefix === 'xml') !== (value === XML_NAMESPACE)) {
      throw invalid('命名空间声明无效', offset);
    }
    namespaces.set(prefix, value);
  }
  const colon = qualifiedName.indexOf(':');
  const prefix = colon < 0 ? '' : qualifiedName.slice(0, colon);
  const localName = qualifiedName.slice(colon + 1);
  const uri = namespaces.get(prefix);
  let tag;
  if (uri === SSML_NAMESPACE || (!prefix && !uri)) tag = localName;
  if (uri === MSTTS_NAMESPACE && localName === 'express-as') tag = 'mstts:express-as';
  if (!ATTRIBUTE_FIELDS.has(tag)) throw invalid(`标签 <${qualifiedName}> 不受支持`, offset);
  for (const name of attributes.keys()) {
    if (name === 'xmlns' || name.startsWith('xmlns:') || name === 'xml:lang') continue;
    if (!ATTRIBUTE_FIELDS.get(tag).includes(name)) throw invalid(`属性 ${name} 不受支持`, offset);
  }
  return { tag, namespaces };
}

function inheritAttributes(parent, tag, attributes, offset) {
  const context = { ...parent };
  if (attributes.has('xml:lang')) context.lang = attributes.get('xml:lang');
  switch (tag) {
    case 'voice':
      context.voice = attributes.get('name') ?? null;
      break;
    case 'p':
      context.paragraph = offset;
      context.sentence = null;
      break;
    case 's':
      context.sentence = offset;
      break;
    case 'prosody':
      context.rate = attributes.get('rate') ?? context.rate;
      break;
    case 'say-as':
      context.interpretAs = attributes.get('interpret-as') ?? null;
      break;
    case 'phoneme':
      context.alphabet = attributes.get('alphabet') ?? null;
      context.ph = attributes.get('ph') ?? null;
      break;
    case 'mstts:express-as':
      context.style = attributes.get('style') ?? null;
      context.styleScope = offset;
      break;
  }
  return context;
}

/**
 * 返回按源顺序排列的节点数组。start/length 是解码后的 UTF-16 位置和长度，
 * sourceStart 是原始 XML 的 UTF-16 位置。文本和停顿节点携带当前语言、音色及韵律属性。
 * 段/句起点使用 7/6，显式停顿 DOM 使用 1，拼读使用 4，音素文本使用 9，其余文本使用 0。
 */
export function parseNativeSsml(xml) {
  if (typeof xml !== 'string') throw new TypeError('SSML 必须是字符串');
  if (xml.length > MAX_XML_LENGTH) throw new RangeError('SSML 输入超过 16384 字符');
  if (XML_CHAR.test(xml)) throw invalid('含非法 XML 字符', xml.search(XML_CHAR));

  const nodes = [];
  const stack = [];
  const defaultNamespaces = new Map([['xml', XML_NAMESPACE], ['mstts', MSTTS_NAMESPACE]]);
  // 标签与属性都只接受单个冒号分隔的限定名。用局部 sticky 正则固定在当前游标解读。
  const namePattern = /[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?/uy;
  const spacePattern = /[ \t\r\n]*/uy;
  let cursor = Number(xml.charCodeAt(0) === 0xfeff);
  let start = 0;
  let seenRoot = false;
  let lastParagraph = UNSET;
  let lastSentence = UNSET;
  const declaration = XML_DECLARATION.exec(xml.slice(cursor));
  if (declaration) cursor += declaration[0].length;

  function emit(kind, text, sourceStart, context, extra = {}) {
    const length = text?.length ?? 0;
    nodes.push({ kind, length, attribute: 0, text, start, sourceStart, ...context, ...extra });
    start += length;
  }

  function emitBoundaries(context, sourceStart, paragraphOnly = false) {
    if (lastParagraph !== context.paragraph) {
      emit(PARAGRAPH, null, sourceStart, context);
      lastParagraph = context.paragraph;
      lastSentence = UNSET;
    }
    if (!paragraphOnly && lastSentence !== context.sentence) {
      emit(SENTENCE, null, sourceStart, context);
      lastSentence = context.sentence;
    }
  }

  function readName() {
    namePattern.lastIndex = cursor;
    const match = namePattern.exec(xml);
    if (!match) throw invalid('标签或属性名无效', cursor);
    cursor = namePattern.lastIndex;
    return match[0];
  }

  function skipSpace() {
    spacePattern.lastIndex = cursor;
    spacePattern.exec(xml);
    const consumed = spacePattern.lastIndex - cursor;
    cursor = spacePattern.lastIndex;
    return consumed;
  }

  function readAttributes() {
    const attributes = new Map();
    while (true) {
      const separated = skipSpace();
      if (xml[cursor] === '>' || xml.startsWith('/>', cursor)) return attributes;
      if (!separated) throw invalid('属性之间必须有空白，且标签必须闭合', cursor);
      const attrStart = cursor;
      const name = readName();
      if (attributes.has(name)) throw invalid(`属性 ${name} 重复`, attrStart);
      skipSpace();
      if (xml[cursor] !== '=') throw invalid('属性缺少等号', cursor);
      cursor += 1;
      skipSpace();
      const quote = xml[cursor];
      if (quote !== '"' && quote !== "'") throw invalid('属性值必须加引号', cursor);
      const valueStart = cursor + 1;
      const end = xml.indexOf(quote, valueStart);
      if (end === -1) throw invalid('属性值未闭合', cursor);
      const raw = xml.slice(valueStart, end);
      if (raw.includes('<')) throw invalid('属性值含未转义的 <', valueStart);
      attributes.set(name, decodeXml(raw.replace(/\r\n|[\r\n\t]/gu, ' '), valueStart));
      cursor = end + 1;
    }
  }

  function readText(raw, offset, cdata = false) {
    const frame = stack.at(-1);
    if (!frame) {
      if (cdata || !XML_SPACE.test(raw)) throw invalid('根元素以外须为空白', offset);
      return;
    }
    if (!cdata && raw.includes(']]>')) throw invalid('文本中出现非法的 ]]>', offset);
    // 与已核对的 plain worker 一样，原始 CR 逐码元换成空格，LF 和实体值保持原样。
    const normalized = raw.replace(/\r/gu, ' ');
    const value = cdata ? normalized : decodeXml(normalized, offset);
    if (frame.tag === 'break' && value.length > 0) throw invalid('break 必须为空元素', offset);
    if (value.length === 0) return;
    const { context } = frame;
    emitBoundaries(context, offset);
    let kind = TEXT;
    if (SPELL_OUT_MODES.has(context.interpretAs)) kind = SPELL_OUT;
    if (context.ph !== null) kind = PHONEME;
    emit(kind, value, offset, context);
  }

  const rootContext = { lang: null, voice: null, rate: null, interpretAs: null,
    alphabet: null, ph: null, style: null, styleScope: null, paragraph: null, sentence: null };
  let lastRootContext = rootContext;
  while (cursor < xml.length) {
    const offset = cursor;
    if (xml[cursor] !== '<') {
      const end = xml.indexOf('<', cursor);
      cursor = end === -1 ? xml.length : end;
      readText(xml.slice(offset, cursor), offset);
      continue;
    }
    if (xml.startsWith('<!--', cursor)) {
      const end = xml.indexOf('--', cursor + 4);
      if (end === -1 || xml[end + 2] !== '>') throw invalid('XML 注释无效', offset);
      cursor = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', cursor)) {
      const end = xml.indexOf(']]>', cursor + 9);
      if (end === -1) throw invalid('CDATA 未闭合', offset);
      readText(xml.slice(cursor + 9, end), cursor + 9, true);
      cursor = end + 3;
      continue;
    }
    if (xml[cursor + 1] === '!' || xml[cursor + 1] === '?') {
      throw invalid('不允许 DOCTYPE、ENTITY 或处理指令', offset);
    }
    if (xml.startsWith('</', cursor)) {
      cursor += 2;
      const name = readName();
      skipSpace();
      if (xml[cursor] !== '>' || stack.at(-1)?.name !== name) throw invalid('闭合标签不匹配', offset);
      stack.pop();
      cursor += 1;
      continue;
    }

    if (stack.length >= MAX_DEPTH) throw new RangeError('SSML 嵌套超过 32 层');
    const parent = stack.at(-1);
    if (parent?.tag === 'break') throw invalid('break 必须为空元素', offset);
    cursor += 1;
    const name = readName();
    const attributes = readAttributes();
    const { tag, namespaces } = resolveTag(name, attributes, parent?.namespaces ?? defaultNamespaces, offset);
    if (parent ? tag === 'speak' : (seenRoot || tag !== 'speak')) {
      throw invalid('文档必须只有一个 speak 根元素', offset);
    }
    const context = inheritAttributes(parent?.context ?? rootContext, tag, attributes, offset);
    if (!parent) {
      seenRoot = true;
      lastRootContext = context;
    }
    if (tag === 'p' || tag === 's') emitBoundaries(context, offset, tag === 'p');
    if (tag === 'break') {
      emitBoundaries(context, offset);
      emit(BREAK, null, offset, context, { explicitBreak: readBreak(attributes, offset) });
    }
    const selfClosing = xml[cursor] === '/';
    cursor += selfClosing ? 2 : 1;
    if (!selfClosing) stack.push({ name, tag, namespaces, context });
  }
  if (!seenRoot || stack.length) throw invalid('speak 根元素缺失或标签未闭合', cursor);
  if (nodes.length === 0) emitBoundaries(lastRootContext, cursor);
  return nodes;
}
