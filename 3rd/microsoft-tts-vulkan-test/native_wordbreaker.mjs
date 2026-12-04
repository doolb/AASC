/** 原中文 BLSTM 分词：只读用户已有语言资源，前向状态跨 20 帧保留，后向每批重置。 */
import { loadLanguageResource } from './language_resources.mjs';

const TYPE = 'd9109000cf9a884a82307dc350c7794d';
const invalid = () => new Error('原中文分词资源格式无效');
const f = Math.fround;
const rounded = (value) => Math.ceil(value / 64) * 64;

/** 原字符分类以 UTF16 单元工作；不能用 Unicode 脚本正则替换它的边界。 */
export function nativeCharacterClass(code) {
  if (!Number.isInteger(code) || code < 0 || code > 65535) throw new Error('分词字符无效');
  const range = (start, end) => code >= start && code <= end;
  const mask = (start, end, bits) => range(start, end) && (bits >> BigInt(code - start) & 1n) !== 0n;
  if (range(0x4e00, 0x9fcc)) return 1;
  if (range(0x30, 0x39) || range(0x2460, 0x249b) || range(0x24ea, 0x24ff) || range(0xff10, 0xff19)) return 2;
  if (mask(0x41, 0x7a, 0x3ffffff03ffffffn) || mask(0xc0, 0xf6, 0x7fffffff7fffffn) ||
      range(0xf8, 0x24f) || range(0x249c, 0x24e9) || range(0xff21, 0xff3a) || range(0xff41, 0xff5a)) return 3;
  if (mask(0x20, 0x40, 0x1fc00ffffn) || mask(0x5b, 0x7e, 0xf0000003fn) ||
      range(0xa1, 0xbf) || code === 0xd7 || code === 0xf7 || range(0x2012, 0x2027) ||
      mask(0x2030, 0x2064, 0x1c7fffffffffffn) || range(0x3001, 0x302f) || code === 0x30fb ||
      range(0xfe50, 0xfe6b) || mask(0xff01, 0xff40, 0xfc000000fe007fffn) || range(0xff5b, 0xff65)) return 4;
  return 5;
}

const isSpace = (code) => code < 0x20 || code >= 0x80 && code < 0xa0 ||
  code >= 0x2000 && code < 0x200c || [0x20, 0x7f, 0x3000].includes(code);

/** 0x2543e0 的标签修复及字符类边界，不把字母/数字拆成逐字的中文词。 */
export function nativeWordsFromLabels(text, predicted) {
  if (typeof text !== 'string' || text.length > 1024 || !Array.isArray(predicted) ||
      predicted.length !== text.length || predicted.some((value) => !Number.isInteger(value) || value < 0 || value > 3)) {
    throw new Error('分词边界输入无效');
  }
  const labels = [...predicted], result = [];
  let start = 0, size = 0, previous = 0;
  const flush = () => { const word = text.slice(start, start + size).replace(/^[\u0000-\u0020\u007f-\u009f\u2000-\u200b\u3000]+|[\u0000-\u0020\u007f-\u009f\u2000-\u200b\u3000]+$/gu, ''); if (word) result.push(word); start += size; size = 0; };
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index), category = nativeCharacterClass(code);
    if (index + 1 < labels.length && [1, 2].includes(labels[index + 1])) {
      if (labels[index] === 2) labels[index] = 1;
      else if (labels[index] === 3) labels[index] = 0;
    }
    if (isSpace(code) && size) { flush(); labels[index] = 3; }
    const before = text.charCodeAt(index - 1), after = text.charCodeAt(index + 1);
    if (!size) {
      if (index + 1 < text.length && category === 4 && code === after && [0x2d, 0x2e, 0x2026, 0x2014, 0x2015].includes(code)) labels[index] = 0;
      else if (index + 1 < text.length && [2, 3, 5].includes(category)) labels[index] = 0;
    } else {
      const same = (kind) => { labels[index] = Number(previous === kind); };
      switch (category) {
        case 1:
          if (previous !== 1) flush();
          break;
        case 2:
          if (previous === 4) labels[index] = Number(before === 0x25 || before === 0x2e);
          else same(2);
          break;
        case 3:
          if (previous === 4) labels[index] = Number([0x27, 0x2d].includes(before) && /[A-Za-z]/u.test(text[index]));
          else same(3);
          break;
        case 5:
          if (previous === 4) labels[index] = Number([0x27, 0x2d].includes(before));
          else same(5);
          break;
        case 4: {
          const joinLetter = previous === 3 && [0x27, 0x2d].includes(code) && index + 1 < text.length && nativeCharacterClass(after) === 3;
          const joinDigit = previous === 2 && code === 0x2e && index + 1 < text.length && nativeCharacterClass(after) === 2;
          const repeat = previous === 4 && code === before && [0x2d, 0x2e, 0x2026, 0x2014, 0x2015].includes(code);
          const punctuationRules = {
            1: 0, 2: code === 0x25 ? 2 : joinDigit ? 1 : 3,
            3: joinLetter ? 1 : 3, 4: code !== before ? 0 : repeat ? 1 : 3, 5: 0
          };
          labels[index] = punctuationRules[previous];
          break;
        }
      }
      if ([0, 3].includes(labels[index]) && size) flush();
    }
    size += 1;
    if ([2, 3].includes(labels[index])) flush();
    previous = category;
  }
  if (size) flush();
  return result;
}

// 原 SSE 浮点矩阵分四路累加后归并；每次加乘单独收敛为 float32，不使用量化饱和算法。
function dense(weights, input, bias, rows) {
  const output = new Float32Array(rows), width = input.length;
  for (let row = 0; row < rows; row += 1) {
    let a = 0, b = 0, c = 0, d = 0;
    for (let column = 0; column < width; column += 4) {
      const offset = row * width + column;
      a = f(a + f(weights[offset] * input[column]));
      b = f(b + f(weights[offset + 1] * input[column + 1]));
      c = f(c + f(weights[offset + 2] * input[column + 2]));
      d = f(d + f(weights[offset + 3] * input[column + 3]));
    }
    output[row] = f(f(f(f(a + b) + c) + d) + bias[row]);
  }
  return output;
}
const sigmoid = (value) => f(1 / f(1 + f(Math.exp(-value))));
const tanh = (value) => f(Math.tanh(value));

function step(model, input, hidden, cell) {
  const combined = new Float32Array(model.inputStride);
  combined.set(input); combined.set(hidden, model.input);
  const gates = dense(model.weights, combined, model.bias, model.size * 4);
  const nextHidden = new Float32Array(model.output), nextCell = new Float32Array(model.size);
  for (let index = 0; index < model.size; index += 1) {
    const inputGate = sigmoid(f(gates[index] + f(cell[index] * model.inputPeephole[index])));
    const forgetGate = sigmoid(f(gates[index + model.size] + f(cell[index] * model.forgetPeephole[index])));
    nextCell[index] = f(f(forgetGate * cell[index]) + f(inputGate * tanh(gates[index + model.size * 2])));
    const outputGate = sigmoid(f(gates[index + model.size * 3] + f(nextCell[index] * model.outputPeephole[index])));
    nextHidden[index] = f(outputGate * tanh(nextCell[index]));
  }
  return [nextHidden, nextCell];
}

export function loadNativeWordBreaker(modelDirectory) {
  const bytes = loadLanguageResource(modelDirectory, 'MSTTSLocZhCN.dat', TYPE, TYPE, 8 * 1024 * 1024);
  return bytes ? parseNativeWordBreaker(bytes) : null;
}

export function parseNativeWordBreaker(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 128 || bytes.length > 8 * 1024 * 1024) throw invalid();
  const range = (offset, length) => {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > bytes.length) throw invalid();
  };
  const u32 = (offset) => { range(offset, 4); return bytes.readUInt32LE(offset); };
  const u16 = (offset) => { range(offset, 2); return bytes.readUInt16LE(offset); };
  const floats = (offset, count) => {
    range(offset, count * 4);
    const values = new Float32Array(count);
    for (let index = 0; index < count; index += 1) {
      const value = bytes.readFloatLE(offset + index * 4);
      if (!Number.isFinite(value) || Math.abs(value) > 1e6) throw invalid();
      values[index] = value;
    }
    return values;
  };
  const network = u32(0), networkBytes = u32(4), embedding = u32(8), vocabulary = u32(12), dimension = u32(16);
  if (network !== 24 || networkBytes < 64 || network + networkBytes > embedding || dimension !== 64 ||
      vocabulary < 20947 || vocabulary > 65536 || embedding + vocabulary * dimension * 4 > bytes.length ||
      bytes.toString('hex', network, network + 16) !== '3a9b05bf4a74a44982143e46368344b5' || u32(network + 16) !== 3) throw invalid();
  const table = network + u32(network + 24);
  if (u32(table) !== 2) throw invalid();
  const bidirectional = table + u32(table + 4), linear = table + u32(table + 8);
  const checkLayer = (offset, minimum, size = u32(offset + 16)) => {
    if (offset < network || size < minimum || offset + size > network + networkBytes) throw invalid();
    return (field, count) => { const start = offset + u32(offset + field); if (start < offset || start + count * 4 > offset + size) throw invalid(); return floats(start, count); };
  };
  if (u16(bidirectional) !== dimension || u16(bidirectional + 2) !== 128 || u16(bidirectional + 4) !== 0x103 || u32(bidirectional + 12) !== 20) throw invalid();
  checkLayer(bidirectional, 32, u32(bidirectional + 8));
  const child = (offset) => {
    const read = checkLayer(offset, 112, u32(offset + 100)), input = u16(offset), output = u16(offset + 2), size = u16(offset + 10);
    // 本机授权模型为两组纯浮点 peephole LSTM；其他模型布局必须另行对照，不能猜测执行。
    if (input !== 64 || output !== 64 || size !== 64 || u16(offset + 4) !== 0x100 ||
        u16(offset + 14) !== 1 || u16(offset + 76) !== 512 || u32(offset + 80) !== 0 || u16(offset + 84) !== 0) throw invalid();
    return { input, output, size, inputStride: rounded(input + output),
      initialCell: floats(offset + 16, 1)[0], initialHidden: floats(offset + 20, 1)[0],
      weights: read(64, 4 * size * rounded(input + output)), bias: read(56, 4 * size),
      inputPeephole: read(88, size), forgetPeephole: read(92, size), outputPeephole: read(96, size) };
  };
  const forward = child(bidirectional + u32(bidirectional + 16));
  const backward = child(bidirectional + u32(bidirectional + 20));
  if (u16(linear) !== 128 || u16(linear + 2) !== 4 || u16(linear + 4) !== 1 || u16(linear + 6) !== 1 || u16(linear + 8) !== 512) throw invalid();
  checkLayer(linear, 28);
  const outputWeights = floats(linear + 28 + u16(linear + 10), 512);
  const outputBias = floats(linear + 28 + u16(linear + 12), 4);
  const vectors = floats(embedding, vocabulary * dimension);
  const initial = (model) => [new Float32Array(model.output).fill(model.initialHidden), new Float32Array(model.size).fill(model.initialCell)];
  const predict = (text) => {
    if (typeof text !== 'string' || !text.length || text.length > 1024 || /\u0000/u.test(text)) throw new Error('分词文本无效');
    const ids = [0];
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index), category = nativeCharacterClass(code);
      ids.push(category === 1 ? code - 0x4e00 + 6 : category);
    }
    ids.push(1);
    while (ids.length % 20) ids.push(1);
    let [hidden, cell] = initial(forward);
    const labels = [];
    for (let offset = 0; offset < ids.length; offset += 20) {
      const inputs = ids.slice(offset, offset + 20).map((id) => vectors.subarray(id * dimension, (id + 1) * dimension));
      const left = [], right = [];
      for (let index = 0; index < 20; index += 1) { [hidden, cell] = step(forward, inputs[index], hidden, cell); left.push(hidden); }
      let [backHidden, backCell] = initial(backward);
      for (let index = 19; index >= 0; index -= 1) { [backHidden, backCell] = step(backward, inputs[index], backHidden, backCell); right[index] = backHidden; }
      for (let index = 0; index < 20; index += 1) {
        const joined = new Float32Array(128); joined.set(left[index]); joined.set(right[index], 64);
        const scores = dense(outputWeights, joined, outputBias, 4);
        let best = 0;
        for (let label = 1; label < 4; label += 1) if (scores[label] > scores[best]) best = label;
        labels.push(best);
      }
    }
    return labels.slice(1, text.length + 1);
  };
  return Object.freeze({ predict, segment(text) { return nativeWordsFromLabels(text, predict(text)); } });
}
