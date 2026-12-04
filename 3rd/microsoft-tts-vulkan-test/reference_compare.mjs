/** 只读比较隔离参考与独立前端；不加载模型、不启动 Wine，报告由调用者留在忽略缓存。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { loadPhoneTable, textToPhonemeChunksAsync } from './text_frontend.mjs';

export function readReferencePhones(directory) {
  const chunks = [];
  const lastRuns = new Map();
  // 编码器可为一个请求执行多次，不能只比较第一句；根据元数据识别输入而非固定会话编号。
  const files = fs.readdirSync(directory).filter((name) => /^s\d+-r\d+-i00\.json$/u.test(name)).sort();
  for (const name of files) {
    const meta = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
    if (meta.name !== 'inputs') continue;
    // 代理每个会话只保存前十次，触及上限不能证明后续没有被省略。
    const [, session, runText] = /^s(\d+)-r(\d+)-i00\.json$/u.exec(name);
    const run = Number(runText);
    // 不同会话的文件名不能表示跨会话的真实调用顺序。
    if (lastRuns.size && !lastRuns.has(session)) throw new Error('参考存在多个编码器会话，无法确认调用顺序');
    if (run >= 10) throw new Error('参考编码器触及采集上限，完整性未知');
    if (run !== (lastRuns.get(session) || 0) + 1) throw new Error('参考编码器运行序号不连续');
    lastRuns.set(session, run);
    const count = meta.shape?.[1];
    if (meta.type !== 6 || meta.shape?.length !== 2 || meta.shape[0] !== 1 ||
        !Number.isInteger(count) || count < 1 || count > 4096 || meta.bytes !== count * 4) {
      throw new Error('参考编码器输入格式无效');
    }
    const file = path.join(directory, name.replace(/\.json$/u, '.bin'));
    if (fs.statSync(file).size !== meta.bytes) throw new Error('参考编码器输入长度无效');
    const bytes = fs.readFileSync(file);
    const ids = Array.from({ length: count }, (_, index) => bytes.readInt32LE(index * 4));
    if (ids.some((id) => id < 0 || id >= 192)) throw new Error('参考音素越界');
    chunks.push(ids);
  }
  if (!chunks.length || chunks.flat().length > 4096) throw new Error('参考缺少有界编码器输入');
  return chunks;
}

export function comparePhones(actual, expected, names = new Map()) {
  if (actual.length > 4096 || expected.length > 4096) throw new Error('比较音素数超过上限');
  const width = expected.length + 1;
  const directions = new Uint8Array((actual.length + 1) * width);
  let previous = Uint16Array.from({ length: width }, (_, index) => index);
  for (let row = 1; row <= actual.length; row += 1) {
    const current = new Uint16Array(width);
    current[0] = row;
    for (let col = 1; col < width; col += 1) {
      const replace = previous[col - 1] + Number(actual[row - 1] !== expected[col - 1]);
      const remove = previous[col] + 1;
      const insert = current[col - 1] + 1;
      current[col] = Math.min(replace, remove, insert);
      directions[row * width + col] = current[col] === replace ? 0 : (current[col] === remove ? 1 : 2);
    }
    previous = current;
  }
  const edits = [];
  const display = (id) => id === undefined ? null : (names.get(id) || String(id));
  const classify = (edit) => {
    const values = [edit.actual, edit.reference].filter((name) => name !== null);
    if (values.every((name) => /^(?:-bos-|~|-|br\d+|punc.)/u.test(name))) return 'boundary';
    if (values.length === 2 && values[0].replace(/_[lmh]$/u, '') === values[1].replace(/_[lmh]$/u, '')) return 'tone';
    return 'phone';
  };
  let row = actual.length, col = expected.length;
  while (row || col) {
    const direction = !row ? 2 : (!col ? 1 : directions[row * width + col]);
    if (direction === 0) {
      row -= 1; col -= 1;
      if (actual[row] !== expected[col]) edits.push({ actualIndex: row, referenceIndex: col,
        actual: display(actual[row]), reference: display(expected[col]) });
    } else if (direction === 1) {
      row -= 1;
      edits.push({ actualIndex: row, referenceIndex: col, actual: display(actual[row]), reference: null });
    } else {
      col -= 1;
      edits.push({ actualIndex: row, referenceIndex: col, actual: null, reference: display(expected[col]) });
    }
  }
  const categories = { boundary: 0, tone: 0, phone: 0 };
  for (const edit of edits) { edit.kind = classify(edit); categories[edit.kind] += 1; }
  return { exact: edits.length === 0, distance: previous[width - 1], categories,
    actualCount: actual.length, referenceCount: expected.length, edits: edits.reverse() };
}

/** 拼平差分用于定位音素差异，实际验收还必须保留每次编码器调用的分句。 */
export function comparePhoneChunks(actual, expected, names = new Map()) {
  const result = comparePhones(actual.flat(), expected.flat(), names);
  const chunksExact = actual.length === expected.length && actual.every((chunk, index) =>
    chunk.length === expected[index].length);
  return { ...result, exact: result.exact && chunksExact, chunksExact };
}

async function main() {
  const [manifest, modelDirectory, output] = process.argv.slice(2);
  if (!manifest || !modelDirectory) throw new Error('用法：npm run compare:reference -- references.json model-dir [report.json]');
  const entries = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (!Array.isArray(entries) || !entries.length || entries.length > 100) throw new Error('参考列表必须包含 1 到 100 项');
  const table = loadPhoneTable(modelDirectory);
  const names = new Map([...table].map(([name, id]) => [id, name]));
  const report = { cases: [] };
  for (const { text, directory } of entries) {
    const begin = performance.now();
    try {
      const reference = readReferencePhones(directory);
      const actual = await textToPhonemeChunksAsync(text, table);
      const result = comparePhoneChunks(actual, reference, names);
      report.cases.push({ text, directory, ...result, actualChunks: actual.length, referenceChunks: reference.length,
        frontendMs: performance.now() - begin });
      const chunkNote = actual.length !== reference.length ? '（分句数不同）' :
        (!result.chunksExact && result.distance === 0 ? '（分句边界不同）' : '');
      console.log(`${result.exact ? '匹配' : '差异'} ${result.distance}${chunkNote} ${text}`);
    } catch (error) {
      report.cases.push({ text, directory, exact: false, error: error.message });
      console.log(`失败 ${text}：${error.message}`);
    }
  }
  report.exact = report.cases.filter((item) => item.exact).length;
  report.total = report.cases.length;
  if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2));
  console.log(`完整匹配 ${report.exact}/${report.total}`);
  // 参考差异属于尚未通过的质量项，自动化调用必须能判断失败。
  process.exitCode = report.exact === report.total ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
