/** 隔离词形规则完整性校验，不参与独立推理。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid = () => new Error('原英语词形规则参考无效或不完整');
export function parseCompoundMorphologyRules(raw) {
  if (typeof raw !== 'string' || raw.length > 65536 || !raw.endsWith('\n')) throw invalid();
  const lines = raw.replace(/\r/gu, '').split('\n'); lines.pop(); if (lines[0] !== 'rules=32') throw invalid();
  const rules = []; let position = 1;
  for (let i = 0; i < 32; i++) {
    const match = /^rule=(\d+) flags=(\d+) transitions=(\d+) phones=([-0-9a-f]+)$/u.exec(lines[position++] || '');
    if (!match || Number(match[1]) !== i || Number(match[2]) > 31 || Number(match[3]) > 4) throw invalid();
    const hex = match[4]; let phones = '';
    if (hex !== '-') {
      if (!/^[0-9a-f]+$/u.test(hex) || hex.length % 4 || hex.length > 80) throw invalid();
      for (let j = 0; j < hex.length; j += 4) { const id = parseInt(hex.slice(j, j + 4), 16); if (!id) throw invalid(); phones += String.fromCharCode(id); }
    }
    const transitions = [];
    for (let j = 0; j < Number(match[3]); j++) {
      const entry = /^transition=(\d+),(\d+) from=(\d+) to=(\d+)$/u.exec(lines[position++] || '');
      if (!entry || Number(entry[1]) !== i || Number(entry[2]) !== j || Number(entry[3]) >= 65535 || Number(entry[4]) >= 65535) throw invalid();
      transitions.push({ from: Number(entry[3]), to: Number(entry[4]) });
    }
    rules.push({ kind: i, flags: Number(match[2]), phones, transitions });
  }
  if (lines[position] !== 'end=32' || position + 1 !== lines.length) throw invalid(); return rules;
}
export function readCompoundMorphologyRules(directory) {
  const filename = path.join(directory, 'compound-morphology-rules.txt'), stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.size < 1 || stat.size > 65536) throw invalid(); return parseCompoundMorphologyRules(fs.readFileSync(filename, 'utf8'));
}
