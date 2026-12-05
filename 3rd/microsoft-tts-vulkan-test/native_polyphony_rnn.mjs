/** 原中文多音字RNN资源封装；输出只是候选标签，上层阈值与词属性回填仍须单独验证。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativeRnnModel } from './native_rnn_pos.mjs';
const invalid = () => new Error('原中文多音字RNN资源格式无效');
export function loadNativePolyphonyRnn(directory) {
  const bytes = loadLanguageResource(directory, 'MSTTSLocZhCN.dat', '861fe06da80d234a830b3730f0325198',
    '2b8289ed982de94cb1e786809e76e276', 16 * 1024 * 1024);
  return bytes ? parseNativePolyphonyRnn(bytes) : null;
}
/** CRF优先级仅需要门槛索引，避免为查表构造整套RNN权重与词表。 */
export function loadNativePolyphonyThresholds(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocZhCN.dat','861fe06da80d234a830b3730f0325198','2b8289ed982de94cb1e786809e76e276',16*1024*1024);
  return bytes?parseNativePolyphonyThresholds(bytes):null;
}
export function parseNativePolyphonyThresholds(bytes){return readPolyphonyHeader(bytes).thresholds;}
function readPolyphonyHeader(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32 || bytes.length > 16 * 1024 * 1024) throw invalid();
  const modelOffset = bytes.readUInt32LE(), count = bytes.readUInt32LE(4), strings = 8 + count * 8;
  if (count > 256 || strings > modelOffset || modelOffset > bytes.length - 128) throw invalid();
  const thresholds = new Map();
  for (let index = 0; index < count; index += 1) {
    const threshold = bytes.readFloatLE(8 + index * 4), offset = bytes.readUInt32LE(8 + count * 4 + index * 4);
    if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1 || offset % 2 || strings + offset >= modelOffset) throw invalid();
    let end = strings + offset;
    while (end + 2 <= modelOffset && bytes.readUInt16LE(end)) end += 2;
    if (end + 2 > modelOffset || end - strings - offset > 128) throw invalid();
    const label = bytes.toString('utf16le', strings + offset, end);
    if (!label || thresholds.has(label)) throw invalid();
    thresholds.set(label, threshold);
  }
  return {modelOffset,thresholds};
}
export function parseNativePolyphonyRnn(bytes){
  const {modelOffset,thresholds}=readPolyphonyHeader(bytes);
  return Object.freeze({ ...parseNativeRnnModel(bytes.subarray(modelOffset), 'polyphony'), thresholds });
}

/** 原12d2e0的候选门槛；尚未经过词scope与CRF选择的输入不能直接覆盖整句发音。 */
export function selectNativePolyphonyCandidate(thresholds, word, prediction) {
  if (!(thresholds instanceof Map) || typeof word !== 'string' || !word.length || word.length > 384 ||
      !prediction || typeof prediction.label !== 'string' || !prediction.label.length || prediction.label.length > 64 ||
      !Number.isFinite(prediction.confidence) || prediction.confidence < 0 || prediction.confidence > 1) throw invalid();
  const threshold = thresholds.get(word), label = prediction.label;
  if (threshold === undefined || threshold === 0 || /^(?:UNI|O)$/iu.test(label)) return null;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw invalid();
  if (Math.fround(prediction.confidence) < Math.fround(threshold)) return null;
  return label.replaceAll('%', ' ');
}

/** 原12c80c的词到模型序列展开；跨度用于把逐字符预测映射回原词。 */
export function flattenNativePolyphonyTokens(tokens) {
  if (!Array.isArray(tokens) || tokens.length > 4096) throw new Error('原多音字词序列无效');
  const symbols = [], spans = [], characterLanguages = new Set([0x404, 0x411, 0x412, 0x804, 0xc04, 0xd04, 0xe04]);
  for (const token of tokens) {
    const { text, language = 0x804, kind = 0 } = token ?? {};
    if (typeof text !== 'string' || !text.length || text.length > 512 || text.includes('\0') ||
        !Number.isInteger(language) || language < 0 || language > 65535 ||
        !Number.isInteger(kind) || kind < 0 || kind > 65535) throw new Error('原多音字词属性无效');
    const start = symbols.length;
    if (kind !== 3) {
      const words = characterLanguages.has(language) ? text.split('') : [text];
      for (const word of words) symbols.push(word.replace(/[a-z]/gu, (unit) => String.fromCharCode(unit.charCodeAt(0) - 32)));
    }
    if (symbols.length > 65536) throw new Error('原多音字模型输入过长');
    spans.push({ start, count: symbols.length - start });
  }
  return { symbols, spans };
}
