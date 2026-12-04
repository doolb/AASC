/** 核验隔离原词对象检查的结束计数和全部人工样本结果。 */
import fs from 'node:fs';
import path from 'node:path';
import { POST_VALIDATION_CASES } from './post_validation_samples.mjs';
const invalid = () => new Error('原词对象检查参考无效或不完整');
export function readPostValidationReference(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.postValidationTrace;
  if (!trace || trace.calls !== POST_VALIDATION_CASES || trace.saved !== trace.calls || trace.failed !== 0) throw invalid();
  const file = path.join(directory, 'post-validation-reference.txt'), stat = fs.statSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 128 * 1024) throw invalid();
  const text = fs.readFileSync(file, 'utf8');
  if (!text.endsWith('\n')) throw invalid();
  const lines = text.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
  if (lines.length !== POST_VALIDATION_CASES) throw invalid();
  return lines.map((line, index) => {
    const match = /^(\d+) ([01])$/u.exec(line);
    if (!match || Number(match[1]) !== index) throw invalid();
    return Number(match[2]);
  });
}
