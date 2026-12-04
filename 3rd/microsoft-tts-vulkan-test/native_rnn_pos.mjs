/** 原英文RNN词性资源与浮点推理；不加载DLL或平台SDK。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativeVocabTrie } from './native_vocab_trie.mjs';

const invalid = () => new Error('原RNN词性资源格式无效');
const f = Math.fround;
/** 原276fb8以指数位近似exp；数学库exp会改变临界词性的预测。 */
export function nativeRnnExp(value) {
  const bounded = value >= -700 ? Math.min(700, value) : -700;
  const high = Math.trunc(bounded * 1512775.3951077673 + 1072632447);
  return 2 ** ((high >>> 20) - 1023) * (1 + (high & 0xfffff) / 1048576);
}
export function loadNativeRnnPos(directory) {
  const bytes = loadLanguageResource(directory, 'MSTTSLocEnUS.dat', '23b93532b6c8ed47af978f763924db13',
    '442785b88897eb49b8082e7334ae7884', 16 * 1024 * 1024);
  return bytes ? parseNativeRnnPos(bytes) : null;
}

export function parseNativeRnnPos(input) { return parseNativeRnnModel(input); }

/** 共享资源结构；中文模式仅由独立多音字加载器显式选择。 */
export function parseNativeRnnModel(input, purpose = 'pos') {
  if (!['pos', 'polyphony'].includes(purpose)) throw invalid();
  if (!Buffer.isBuffer(input) || input.length < 128 || input.length > 16 * 1024 * 1024) throw invalid();
  const bytes = Buffer.from(input); let position = 0;
  const take = (count) => {
    if (!Number.isSafeInteger(count) || count < 0 || position + count > bytes.length) throw invalid();
    const result = bytes.subarray(position, position + count); position += count; return result;
  };
  const u32 = () => take(4).readUInt32LE();
  const header = Array.from({ length: 5 }, u32), features = {};
  if (header[0] < 3 || header[0] > 1000000 || (purpose === 'pos' ? header[1] !== 0 : header[1] > 4096) || header[2] || header[3] < 2 || header[3] > 256 || header[4]) throw invalid();
  const featureCount = u32(); if (featureCount > 6) throw invalid();
  for (let index = 0; index < featureCount; index += 1) {
    const length = u32(); if (!length || length > 16) throw invalid();
    const text = take(length + 1), name = text.toString('ascii', 0, length).split('\0')[0], count = u32();
    if (text[length] || !['WORD', 'SLOT', 'CXTWORD', 'PSLOT', ...(purpose === 'polyphony' ? ['AUXO'] : [])].includes(name) || Object.hasOwn(features, name) || count > 16) throw invalid();
    features[name] = Array.from({ length: count }, () => take(4).readInt32LE());
    if (features[name].some((value) => Math.abs(value) > 32)) throw invalid();
  }
  // 原2384c4移除SLOT最后一项；本机模型只有当前输出项，移除后为空。
  if (!features.SLOT?.length || !features.WORD?.length) throw invalid();
  features.SLOT = features.SLOT.slice(0, -1);
  if (features.SLOT.length) throw invalid();
  const labelCount = u32(), labelBytes = u32();
  if (labelCount !== header[3] || labelBytes > 65536 || labelBytes % 2) throw invalid();
  const labelRecords = take(labelCount * 8), labelData = take(labelBytes);
  const labels = Array.from({ length: labelCount }, (_, index) => {
    const offset = labelRecords.readUInt32LE(index * 8); let end = offset;
    if (offset % 2 || offset >= labelBytes) throw invalid();
    while (end + 2 <= labelBytes && labelData.readUInt16LE(end)) end += 2;
    if (end + 2 > labelBytes || end - offset > 64) throw invalid();
    const value = labelData.toString('utf16le', offset, end);
    if (purpose === 'pos' && (!/^(?:O|\d{1,5})$/u.test(value) || value !== 'O' && Number(value) > 65535)) throw invalid();
    if (purpose === 'polyphony' && !/^(?:O|UNI|[a-z]+(?:_[hlm])?(?:%[a-z]+(?:_[hlm])?){2})$/u.test(value)) throw invalid();
    return value;
  });
  const vocabularyCount = u32(), trieSize = u32(), indexBytes = u32(), skipped = u32();
  if (vocabularyCount !== header[0] || indexBytes !== vocabularyCount * 8 || skipped) throw invalid();
  const trie = parseNativeVocabTrie(take(trieSize)), ids = take(indexBytes), vocabulary = new Map();
  if (trie.count !== vocabularyCount) throw invalid();
  const budget = { left: 20000000 };
  for (let index = 0; index < vocabularyCount; index += 1) {
    const word = trie.wordAt(index, budget), id = ids.readUInt32LE(index * 8);
    if (id >= vocabularyCount || vocabulary.has(word)) throw invalid();
    vocabulary.set(word, id);
  }
  for (const word of ['<unk>', '<s>', '</s>']) if (!vocabulary.has(word)) throw invalid();
  const special = u32(), hiddenSize = u32();
  if (special || !hiddenSize || hiddenSize > 512) throw invalid();
  const matrices = Array.from({ length: 5 }, () => {
    const columns = u32(), rows = u32(), stride = u32();
    if (stride < columns || stride > columns + 3 || stride % 4 || rows > 512 || rows * stride > 4000000) throw invalid();
    const raw = take(rows * stride * 4), values = new Float32Array(rows * stride);
    for (let index = 0; index < values.length; index += 1) {
      values[index] = raw.readFloatLE(index * 4);
      if (!Number.isFinite(values[index]) || Math.abs(values[index]) > 1e6) throw invalid();
    }
    return { columns, rows, stride, values };
  });
  const dimension = (features.WORD?.length ? vocabularyCount : 0) + (features.CXTWORD?.length ?? 0) * vocabularyCount + (features.PSLOT?.length ?? 0) * labelCount + (features.AUXO?.length ?? 0) * header[1];
  const shapes = [[dimension, hiddenSize], [hiddenSize, hiddenSize], [0, hiddenSize], [0, labelCount], [hiddenSize, labelCount]];
  const auxiliary = [];
  if (header[1]) {
    const count = u32(); if (!count || count > 64) throw invalid();
    const bases = Array.from({ length: count }, u32);
    for (let index = 0; index < count; index += 1) {
      const nameLength = u32(); if (!nameLength || nameLength > 64) throw invalid();
      const nameBytes = take((nameLength + 1) * 2);
      if (nameBytes.readUInt16LE(nameLength * 2)) throw invalid();
      const name = nameBytes.toString('utf16le', 0, nameLength * 2);
      // 原276740支持多种属性与向量；当前只接本机实际Word.Text索引向量，其他明确拒绝。
      const kind = u32(), size = u32(), trieBytes = u32(), vectorBytes = u32(), skipped = u32();
      if (name !== 'Word.Text' || kind !== 2 || !size || size > 65536 || vectorBytes !== size * 4 || skipped) throw invalid();
      const trie = parseNativeVocabTrie(take(trieBytes)), values = take(vectorBytes), entries = new Map();
      if (trie.count !== size || bases[index] >= header[1]) throw invalid();
      const budget = { left: 2000000 };
      for (let at = 0; at < size; at += 1) {
        const word = trie.wordAt(at, budget), id = values.readUInt32LE(at * 4) + bases[index];
        if (id >= header[1] || entries.has(word)) throw invalid();
        entries.set(word, id);
      }
      if (!entries.has('<unk>')) throw invalid();
      auxiliary.push(entries);
    }
  }
  if (position !== bytes.length || matrices.some((matrix, index) => matrix.columns !== shapes[index][0] || matrix.rows !== shapes[index][1])) throw invalid();
  const model = { vocabulary, labels, features, matrices, hiddenSize, vocabularyCount, auxiliary, auxiliarySize: header[1] };
  return Object.freeze({ ...model, predict: (words, onFrame) => predictNativeRnnPos(model, words, onFrame),
    predictDetails: (words) => predictNativeRnnDetails(model, words) });
}

/** 原239c5c逐词循环：稀疏词特征按ID排序计数，前一隐状态初值为1。 */
export function predictNativeRnnPos(model, words, onFrame = null) {
  if (!Array.isArray(words) || words.length > 4096 || words.some((word) => typeof word !== 'string' || !word.length || word.length > 512 || /\u0000/u.test(word))) throw new Error('RNN词序列输入无效');
  if (onFrame !== null && typeof onFrame !== 'function') throw new Error('RNN跟踪回调无效');
  if (!words.length) return [];
  const { vocabulary, vocabularyCount, labels, features, matrices, hiddenSize } = model;
  const framed = words[0] === '<s>' ? words : ['<s>', ...words, '</s>'];
  const ids = framed.map((word) => vocabulary.get(word) ?? vocabulary.get('<unk>'));
  const predictions = new Array(ids.length).fill(0), result = [];
  let hidden = new Float32Array(hiddenSize).fill(1);
  const clampIndex = (index) => Math.max(0, Math.min(ids.length - 1, index));
  const dense = (matrix, input) => Float32Array.from({ length: matrix.rows }, (_, row) => {
    let sum = 0;
    for (let column = 0; column < matrix.columns; column += 1) sum = f(sum + f(matrix.values[row * matrix.stride + column] * input[column]));
    return sum;
  });
  for (let position = 0; position < ids.length; position += 1) {
    const counts = new Map();
    for (const offset of features.WORD || []) {
      const id = ids[clampIndex(position + offset)]; counts.set(id, (counts.get(id) || 0) + 1);
    }
    const sparse = [...counts].sort((left, right) => left[0] - right[0]);
    let base = features.WORD?.length ? vocabularyCount : 0;
    for (const offset of features.CXTWORD || []) { sparse.push([base + ids[clampIndex(position + offset)], 1]); base += vocabularyCount; }
    for (const offset of features.AUXO || []) {
      const word = framed[clampIndex(position + offset)], values = new Map();
      for (const entries of model.auxiliary || []) values.set(entries.get(word) ?? entries.get('<unk>'), 1);
      for (const [id, value] of [...values].sort((left, right) => left[0] - right[0])) sparse.push([base + id, value]);
      base += model.auxiliarySize;
    }
    for (const offset of features.PSLOT || []) { sparse.push([base + predictions[clampIndex(position + offset)], 1]); base += labels.length; }
    const next = dense(matrices[1], hidden);
    for (let row = 0; row < hiddenSize; row += 1) {
      let sum = 0;
      for (const [id, value] of sparse) sum = f(sum + f(matrices[0].values[row * matrices[0].stride + id] * value));
      next[row] = f(1 / (1 + nativeRnnExp(-Math.max(-50, Math.min(50, f(next[row] + sum))))));
    }
    hidden = next;
    const scores = dense(matrices[4], hidden).map((value) => Math.max(-50, Math.min(50, value)));
    let best = 0;
    for (let index = 1; index < scores.length; index += 1) if (scores[index] > scores[best]) best = index;
    let total = 0;
    for (const score of scores) total = f(total + f(nativeRnnExp(f(score - scores[best]))));
    const confidence = f(nativeRnnExp(0) * (1 / total));
    if (onFrame) onFrame({ position, confidence, ids: [...ids], sparse: sparse.map((entry) => [...entry]), hidden: [...hidden], scores: [...scores] });
    predictions[position] = best;
    if (position && position < ids.length - 1) result.push(labels[best]);
  }
  return result;
}

/** 保留原获胜标签及概率，给上层候选阈值选择；与普通预测共用同一次推理。 */
export function predictNativeRnnDetails(model, words) {
  const frames = [];
  const labels = predictNativeRnnPos(model, words, ({ confidence }) => frames.push(confidence));
  return labels.map((label, index) => ({ label, confidence: frames[index + 1] }));
}
