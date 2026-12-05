/** 隔离规则快照完整性校验；此文件不能用作独立运行时的规则来源。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid = () => new Error('原筛选规则参考无效或不完整');
function decode(hex) {
  if (hex === '-') return '';
  if (!hex || !/^[0-9a-f]+$/u.test(hex) || hex.length % 4 || hex.length > 512) throw invalid();
  let text = '';
  for (let i = 0; i < hex.length; i += 4) { const code = parseInt(hex.slice(i, i + 4), 16); if (!code) throw invalid(); text += String.fromCharCode(code); }
  return text;
}
export function parseCompoundSelectorRules(raw) {
  if (typeof raw !== 'string' || raw.length > 3 * 1024 * 1024 || !raw.endsWith('\n')) throw invalid();
  const lines = raw.replace(/\r/gu, '').split('\n'); lines.pop();
  const header = /^rules=(\d+)$/u.exec(lines[0]); if (!header || Number(header[1]) > 64) throw invalid();
  const count = Number(header[1]), rules = []; let position = 1;
  for (let i = 0; i < count; i++) {
    const match = /^rule=(\d+) weight=(-?\d+) length=(\d+) choices=(\d+) pattern=([-0-9a-f]+)$/u.exec(lines[position++] || '');
    if (!match || Number(match[1]) !== i || Number(match[3]) > 128 || Number(match[4]) > 64) throw invalid();
    const weight = Number(match[2]); if (!Number.isInteger(weight) || weight < -2147483648 || weight > 2147483647) throw invalid();
    const pattern = decode(match[5]); if (pattern.length !== Number(match[3])) throw invalid();
    const choices = [];
    for (let j = 0; j < Number(match[4]); j++) {
      const entry = /^choice=(\d+),(\d+) text=([-0-9a-f]+)$/u.exec(lines[position++] || '');
      if (!entry || Number(entry[1]) !== i || Number(entry[2]) !== j) throw invalid(); choices.push(decode(entry[3]));
    }
    rules.push({ pattern, weight, choices });
  }
  if (lines[position] !== 'end=' + count || position + 1 !== lines.length) throw invalid(); return rules;
}
export function readCompoundSelectorRules(directory) {
  const filename = path.join(directory, 'compound-selector-rules.txt'), stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.size < 1 || stat.size > 3 * 1024 * 1024) throw invalid(); return parseCompoundSelectorRules(fs.readFileSync(filename, 'utf8'));
}
