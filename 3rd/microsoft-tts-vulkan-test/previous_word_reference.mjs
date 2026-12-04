/** 核验隔离前词查找参考的完整性，拒绝缺失或截断的样本。 */
import fs from 'node:fs';
import path from 'node:path';
import { PREVIOUS_WORD_CASES } from './previous_word_samples.mjs';
const invalid = () => new Error('原前词查找参考无效或不完整');
export function readPreviousWordReference(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.previousWordTrace;
  if (!trace || trace.calls !== 1 || trace.saved !== 1 || trace.failed !== 0) throw invalid();
  const file = path.join(directory, 'previous-word-reference.txt'), stat = fs.statSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 2 * 1024 * 1024) throw invalid();
  const text = fs.readFileSync(file, 'utf8');
  if (!text.endsWith('\n')) throw invalid();
  const lines = text.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
  if (lines.length !== PREVIOUS_WORD_CASES) throw invalid();
  return lines.map((line, index) => {
    const match = /^(\d+) (-1|[0-2])$/u.exec(line);
    if (!match || Number(match[1]) !== index) throw invalid();
    return Number(match[2]);
  });
}
