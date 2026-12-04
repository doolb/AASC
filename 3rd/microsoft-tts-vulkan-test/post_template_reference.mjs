/** 核验隔离模板探针输入输出、结束清单和捕获区间。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid = () => new Error('原模板参考无效或不完整');
function readLines(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 16 * 1024 * 1024) throw invalid();
  const content = fs.readFileSync(file, 'utf8');
  if (!content.endsWith('\n')) throw invalid();
  return content.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
}
function decode(hex) {
  if (!hex.length || hex.length % 4 || hex.length > 2048 || /[^0-9a-f]/u.test(hex)) throw invalid();
  let text = '';
  for (let at = 0; at < hex.length; at += 4) text += String.fromCharCode(parseInt(hex.slice(at, at + 4), 16));
  if (text.includes('\0') || text.includes('*')) throw invalid();
  return text;
}
export function readPostTemplateReference(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.postTemplateTrace;
  if (!trace || !Number.isInteger(trace.calls) || trace.calls < 1 || trace.calls > 20000 ||
      trace.saved !== trace.calls || trace.failed !== 0) throw invalid();
  const inputs = readLines(path.join(directory, 'post-template-input.txt'));
  const outputs = readLines(path.join(directory, 'post-template-reference.txt'));
  if (inputs.length !== trace.calls || outputs.length !== trace.calls) throw invalid();
  return outputs.map((line, position) => {
    const match = /^key=([0-9a-f]+) index=(-?\d+) consumed=(\d+) count=(\d+)((?: span=\d+:\d+)*)$/u.exec(line);
    if (!match || match[1] !== inputs[position]) throw invalid();
    const key = decode(match[1]), index = Number(match[2]), consumed = Number(match[3]);
    const captures = [...match[5].matchAll(/ span=(\d+):(\d+)/gu)].map((item) => ({ start: Number(item[1]), end: Number(item[2]) }));
    if (!Number.isSafeInteger(index) || index < -1 || index > 1000000 || !Number.isSafeInteger(consumed) ||
        consumed > key.length || captures.length !== Number(match[4]) || captures.length > 1 ||
        captures.some(({ start, end }) => !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end || end > consumed) ||
        (index < 0 ? consumed !== 0 || captures.length !== 0 : consumed === 0)) throw invalid();
    return Object.freeze({ key, result: index < 0 ? null : { index, consumed, captures } });
  });
}
