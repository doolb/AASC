/** 核验受控标点参考的结束计数与全部输出。 */
import fs from 'node:fs';
import path from 'node:path';
import { PUNCTUATION_BREAK_CASES } from './punctuation_break_samples.mjs';
const invalid = () => new Error('原标点参考无效或不完整');
export function readPunctuationBreakReference(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.punctuationBreakTrace;
  if (!trace || trace.calls !== 1 || trace.saved !== 1 || trace.failed !== 0) throw invalid();
  const file = path.join(directory, 'punctuation-break-reference.txt'), stat = fs.statSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 1024 * 1024) throw invalid();
  const text = fs.readFileSync(file, 'utf8');
  if (!text.endsWith('\n')) throw invalid();
  const lines = text.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
  if (lines.length !== PUNCTUATION_BREAK_CASES) throw invalid();
  return lines.map((line, index) => {
    const match = /^(\d+) (-?\d+) (\d+) (-?\d+) (\d+)$/u.exec(line);
    if (!match || Number(match[1]) !== index) throw invalid();
    return match.slice(2).map(Number);
  });
}
