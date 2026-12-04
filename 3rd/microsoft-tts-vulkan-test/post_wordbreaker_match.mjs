/** 验证原后分词逐调用追踪及独立结束计数。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid = () => new Error('原后分词匹配追踪无效或不完整');
const decode = (hex) => {
  if (hex.length % 4 || hex.length > 4096 || /[^0-9a-f]/u.test(hex)) throw invalid();
  let value = '';
  for (let at = 0; at < hex.length; at += 4) value += String.fromCharCode(parseInt(hex.slice(at, at + 4), 16));
  return value;
};
export function readPostMatchTrace(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.postMatchTrace;
  if (!trace || !Number.isInteger(trace.calls) || trace.calls < 1 || trace.calls > 65536 ||
      trace.saved !== trace.calls || trace.failed !== 0) throw invalid();
  const file = path.join(directory, 'post-wordbreaker-match.txt');
  if (fs.statSync(file).size > 16 * 1024 * 1024) throw invalid();
  const text = fs.readFileSync(file, 'utf8');
  if (!text.endsWith('\n')) throw invalid();
  const lines = text.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
  if (lines.length !== trace.calls) throw invalid();
  return lines.map((line) => {
    const match = /^key=([0-9a-f]+) status=(-?\d+) index=(-?\d+) pattern=([0-9a-f]*)$/u.exec(line);
    if (!match || !['0', '1'].includes(match[2])) throw invalid();
    const key = decode(match[1]), pattern = decode(match[4]), index = Number(match[3]);
    if (!key || key.length > 512 || !Number.isSafeInteger(index) || index < -1 || index > 1000000 ||
        key.includes('\0') || pattern.includes('\0')) throw invalid();
    return Object.freeze({ key, status: Number(match[2]), index, pattern });
  });
}
