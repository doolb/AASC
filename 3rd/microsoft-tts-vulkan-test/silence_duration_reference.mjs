/** 核验隔离停顿时长参考的完整性，拒绝缺失或截断的样本。 */
import fs from 'node:fs';
import path from 'node:path';
import { SILENCE_DURATION_CASES } from './silence_duration_samples.mjs';
const invalid = () => new Error('原停顿时长参考无效或不完整');
export function readSilenceDurationReference(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.silenceDurationTrace;
  if (!trace || trace.calls !== 1 || trace.saved !== 1 || trace.failed !== 0) throw invalid();
  const file = path.join(directory, 'silence-duration-reference.txt'), stat = fs.statSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 2 * 1024 * 1024) throw invalid();
  const text = fs.readFileSync(file, 'utf8');
  if (!text.endsWith('\n')) throw invalid();
  const lines = text.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
  if (lines.length !== SILENCE_DURATION_CASES) throw invalid();
  return lines.map((line, index) => {
    const match = /^(\d+) (\d+)$/u.exec(line);
    if (!match || Number(match[1]) !== index || Number(match[2]) > 0xffffffff) throw invalid();
    return Number(match[2]);
  });
}
