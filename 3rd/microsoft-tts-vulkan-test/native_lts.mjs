/** 原 DLL 英语 LTS 的独立实现：只读本机资源，决策树与候选搜索不调用 Wine/SDK。 */
import { loadLanguageResource } from './language_resources.mjs';

const TYPE = 'cfef4aac8c6db148af0ebeb0e640bae7';
const INSTANCE = 'ec2583d1a8f006488c662ec22a4752da';
const invalid = () => new Error('原生英文发音资源格式无效');
const f32 = Math.fround;

// 按本机 Wine ucrtbase.dll 的 qsort 分区/短排序还原，同分不能使用 JS 稳定排序。
function sortCandidates(values) {
  const compare = (left, right) => values[right].probability - values[left].probability;
  const swap = (left, right) => { [values[left], values[right]] = [values[right], values[left]]; };
  const sort = (low, high) => {
    if (high <= low) return;
    if (high - low < 8) {
      for (let last = high; last > low; last -= 1) {
        let worst = low;
        for (let index = low + 1; index <= last; index += 1) if (compare(index, worst) > 0) worst = index;
        swap(last, worst);
      }
      return;
    }
    let middle = low + Math.floor((high - low + 1) / 2);
    if (compare(low, middle) > 0) swap(low, middle);
    if (compare(low, high) > 0) swap(low, high);
    if (compare(middle, high) > 0) swap(middle, high);
    let left = low + 1, right = high - 1;
    while (true) {
      while (left <= right && (left === middle || compare(left, middle) <= 0)) left += 1;
      while (right !== middle && compare(right, middle) > 0) right -= 1;
      if (right < left) break;
      swap(left, right);
      if (right === middle) middle = left;
      left += 1; right -= 1;
    }
    while (low < right && (right === middle || compare(right, middle) === 0)) right -= 1;
    sort(low, right); sort(left, high);
  };
  sort(0, values.length - 1);
}

export function loadNativeLts(modelDirectory) {
  const bytes = loadLanguageResource(modelDirectory, 'MSTTSLocEnUS.dat', TYPE, INSTANCE, 4 * 1024 * 1024);
  return bytes ? parseNativeLts(bytes) : null;
}

export function parseNativeLts(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32 || bytes.length > 4 * 1024 * 1024) throw invalid();
  let position = 0;
  const span = (start, count, end = bytes.length) => {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || start < 0 || count < 0 || start + count > end) throw invalid();
    return bytes.subarray(start, start + count);
  };
  const u32 = (at, end = bytes.length) => { span(at, 4, end); return bytes.readUInt32LE(at); };
  const block = () => {
    const start = position, size = u32(start);
    if (size < 8 || size % 4) throw invalid();
    span(start, size); position += size;
    return { start, end: position };
  };
  const strings = () => {
    const { start, end } = block(), count = u32(start + 4, end);
    if (count < 2 || count > 1024) throw invalid();
    const size = u32(start + 8 + count * 4, end), data = start + 12 + count * 4;
    if (size % 2 || end - data - size < 0 || end - data - size > 3) throw invalid();
    span(data, size, end);
    return Array.from({ length: count }, (_, index) => {
      const offset = u32(start + 8 + index * 4, end) * 2;
      let last = data + offset;
      span(last, 2, data + size);
      while (last + 2 <= data + size && bytes.readUInt16LE(last) !== 0) last += 2;
      if (last + 2 > data + size || last - data - offset > 2048) throw invalid();
      return bytes.toString('utf16le', data + offset, last);
    });
  };
  const graphemes = strings(), labels = strings();
  if (graphemes.length > 128 || labels.length > 1024 ||
      graphemes.some((value) => value.length !== 1) || new Set(graphemes).size !== graphemes.length) throw invalid();
  const sets = [graphemes, labels].map((symbols) => {
    const count = u32(position), width = u32(position + 4);
    if (count < 1 || count > 1024 || width !== Math.ceil(symbols.length / 32)) throw invalid();
    const data = span(position + 8, count * width * 4);
    position += 8 + data.length;
    return { count, width, data };
  });
  const conditionBlock = block(), conditionCount = u32(conditionBlock.start + 4, conditionBlock.end);
  if (conditionCount < 1 || conditionCount > 1024 || conditionBlock.end - conditionBlock.start - 8 - conditionCount * 2 > 3) throw invalid();
  const conditions = span(conditionBlock.start + 8, conditionCount * 2, conditionBlock.end);
  for (let index = 0; index < conditionCount; index += 1) {
    const value = conditions.readUInt16LE(index * 2);
    if ((value & 0x1ff) >= sets[(value >>> 14) & 1].count) throw invalid();
  }
  const trees = [null];
  for (let letter = 1; letter < graphemes.length; letter += 1) {
    const { start, end } = block(), count = u32(start + 4, end);
    if (count < 1 || count > 65535) throw invalid();
    const nodes = span(start + 8, count * 4, end);
    const distributionBytes = u32(start + 8 + nodes.length, end);
    if (distributionBytes % 4) throw invalid();
    const distributions = span(start + 12 + nodes.length, distributionBytes, end);
    const questionBytes = u32(start + 12 + nodes.length + distributionBytes, end);
    if (questionBytes % 2) throw invalid();
    const questions = span(start + 16 + nodes.length + distributionBytes, questionBytes, end);
    if (end - start - 16 - nodes.length - distributionBytes - questionBytes > 3) throw invalid();
    for (let index = 0; index < questions.length / 2; index += 1) {
      const value = questions.readUInt16LE(index * 2), operation = value >>> 13, skip = (value >>> 10) & 7;
      if ((value & 1023) >= conditionCount || operation > 6 ||
          (operation < 5 && (!skip || index + skip + (operation === 0 ? 1 : 0) >= questions.length / 2))) throw invalid();
    }
    for (let index = 0; index < count; index += 1) {
      const jump = nodes.readUInt16LE(index * 4) & 0x3fff, value = nodes.readUInt16LE(index * 4 + 2);
      if (jump) {
        if (index + jump + 1 >= count || value * 2 >= questions.length) throw invalid();
      } else if (value < 1024) {
        if (value >= labels.length) throw invalid();
      } else {
        const offset = (value - 1024) * 4;
        if (offset + 4 > distributions.length) throw invalid();
        const length = distributions.readUInt16LE(offset) & 63;
        if (!length || offset + length * 4 > distributions.length) throw invalid();
        let total = 0;
        for (let item = 0; item < length; item += 1) {
          if (distributions.readUInt16LE(offset + item * 4) >>> 6 >= labels.length) throw invalid();
          total += distributions.readUInt16LE(offset + item * 4 + 2);
        }
        if (!total) throw invalid();
      }
    }
    trees.push({ nodes, distributions, questions });
  }
  if (position !== bytes.length) throw invalid();
  const alphabet = new Map(graphemes.map((value, index) => [value, index]));

  // RVA 0x203f38：条件可取前后字符或已经生成的标签；边界值为零，当前标签为一。
  const predict = (letters, generated, at, budget) => {
    const tree = trees[letters[at]];
    let node = 0;
    const read16 = (data, offset) => {
      if (--budget.left < 0 || offset < 0 || offset + 2 > data.length) throw invalid();
      return data.readUInt16LE(offset);
    };
    while (true) {
      const jump = read16(tree.nodes, node * 4) & 0x3fff;
      if (!jump) return { tree, value: read16(tree.nodes, node * 4 + 2) };
      let question = read16(tree.nodes, node * 4 + 2), yes;
      while (yes === undefined) {
        const code = read16(tree.questions, question * 2), conditionIndex = code & 1023;
        if (conditionIndex >= conditionCount) throw invalid();
        const descriptor = conditions.readUInt16LE(conditionIndex * 2);
        const output = (descriptor & 0x4000) !== 0;
        const distance = (descriptor >>> 9) & 15, direction = descriptor & 0x2000 ? 1 : -1;
        let index = at;
        const symbolAt = (offset) => output ? (offset === at ? 1 : generated[offset - 1] || 0) : letters[offset] || 0;
        for (let step = 0; step < distance && symbolAt(index); step += 1) index += direction;
        const symbol = symbolAt(index), set = sets[output ? 1 : 0];
        const offset = ((descriptor & 511) * set.width + (symbol >>> 5)) * 4;
        if (offset + 4 > set.data.length) throw invalid();
        const member = (set.data.readUInt32LE(offset) >>> (symbol & 31)) & 1;
        const operation = code >>> 13, skip = (code >>> 10) & 7;
        if (operation > 6) throw invalid();
        const action = (member ? ['skip', 'skip', 'skip', true, false, true, false] :
          ['next', true, false, 'skip', 'skip', false, true])[operation];
        if (typeof action === 'boolean') yes = action;
        else question += skip + (action === 'next' ? 1 : 0);
      }
      node += jump + (yes ? 0 : 1);
    }
  };

  return Object.freeze({
    /** 返回原 LTS 音素字符串；未知字符明确拒绝，不仿照原函数跳过字符造成内容丢失。 */
    pronounce(word) {
      if (typeof word !== 'string' || !word.length || word.length > 127 || !/^[A-Za-z'-]+$/u.test(word)) {
        throw new Error('原生英文发音只接受至多 127 字符的英文单词');
      }
      const letters = [0, ...[...word.toLowerCase()].map((value) => alphabet.get(value)), 0];
      if (letters.slice(1, -1).some((value) => !value)) throw new Error('原生英文发音字符未映射');
      let beam = [{ probability: 1, generated: [] }];
      const budget = { left: 200000 };
      for (let at = 1; at < letters.length - 1; at += 1) {
        const next = [];
        let worst = 0;
        const insert = (candidate) => {
          if (next.length === 32) {
            if (candidate.probability <= next[worst].probability) return;
            next[worst] = candidate;
          } else next.push(candidate);
          if (next.length === 32) {
            worst = 0;
            for (let index = 1; index < next.length; index += 1) {
              if (next[index].probability < next[worst].probability) worst = index;
            }
          }
        };
        for (const state of beam) {
          const { tree, value } = predict(letters, state.generated, at, budget);
          if (value < 1024) { insert({ probability: state.probability, generated: [...state.generated, value] }); continue; }
          const start = (value - 1024) * 4, count = tree.distributions.readUInt16LE(start) & 63;
          let total = 0;
          for (let index = 0; index < count; index += 1) total += tree.distributions.readUInt16LE(start + index * 4 + 2);
          const scale = f32(1 / total);
          for (let index = 0; index < count; index += 1) {
            const weight = tree.distributions.readUInt16LE(start + index * 4 + 2);
            insert({ probability: f32(f32(weight * state.probability) * scale),
              generated: [...state.generated, tree.distributions.readUInt16LE(start + index * 4) >>> 6] });
          }
        }
        beam = next;
      }
      let total = 0;
      for (const state of beam) total = f32(total + state.probability);
      const scale = total ? f32(1 / total) : 100;
      for (const state of beam) state.probability = f32(state.probability * scale);
      sortCandidates(beam);
      if (beam.length > 10) {
        let sum = 0;
        for (const state of beam.slice(0, 10)) sum = f32(sum + state.probability);
        for (const state of beam.slice(0, 10)) state.probability = f32(f32(1 / sum) * state.probability);
      }
      if (!beam.length || beam[0].probability < f32(0.005)) throw new Error('原生英文发音没有有效候选');
      // 每个标签后追加空格；原输出删除 # 后一个字符，把 & 变为空格，最后去掉一个空格。
      const result = beam[0].generated.map((id) => labels[id] + ' ').join('').replace(/#./gu, '').replace(/&/gu, ' ').slice(0, -1);
      if (!result.trim()) throw new Error('原生英文发音没有有效音素');
      return result;
    }
  });
}
