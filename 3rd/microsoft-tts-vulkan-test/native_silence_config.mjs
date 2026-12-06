/** 从模型目录 2052.INI 的 [SilenceLength] 区段独立加载原停顿时长配置。 */
import fs from 'node:fs';
import path from 'node:path';

const invalid = () => new Error('原停顿配置 2052.INI 无效或不完整');
const REQUIRED_KEYS = [
  'WordBoundary',
  'IntermPhraseBoundary',
  'NonPuncIntonationPhraseBoundary',
  'ParalStructIntonationPhraseBoundary',
  'IntonationPhraseBoundary',
  'SentenceBoundary',
  'SpeakSessionStart',
  'SpeakSessionEnd'
];

/** 解析 [SilenceLength] 文本并构造与原 0fb704 对齐的停顿配置对象。 */
export function parseNativeSilenceConfig(text) {
  if (typeof text !== 'string' || !text.length || text.length > 256 * 1024 || text.includes('\0')) throw invalid();
  let inSection = false;
  const entries = new Map();
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const section = /^\[([^\]]+)\]$/u.exec(line);
    if (section) {
      inSection = section[1].trim() === 'SilenceLength';
      continue;
    }
    if (!inSection) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) throw invalid();
    const key = line.slice(0, eq).trim();
    const rawValue = line.slice(eq + 1).trim();
    if (!/^\d{1,10}$/u.test(rawValue)) throw invalid();
    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw invalid();
    entries.set(key, value);
  }
  for (const key of REQUIRED_KEYS) {
    if (!entries.has(key)) throw invalid();
  }
  const start = entries.get('SpeakSessionStart');
  const end = entries.get('SpeakSessionEnd');
  const values = Object.freeze([
    entries.get('WordBoundary'),
    entries.get('IntermPhraseBoundary'),
    10000,
    entries.get('NonPuncIntonationPhraseBoundary'),
    entries.get('ParalStructIntonationPhraseBoundary'),
    entries.get('SentenceBoundary'),
    entries.get('IntonationPhraseBoundary'),
    entries.get('SentenceBoundary'),
    0
  ]);
  return Object.freeze({
    start,
    end,
    values,
    durations: Object.freeze(values.slice(0, 8)),
    scalePercent: start,
    overrideDuration: 0
  });
}

export function loadNativeSilenceConfig(directory, filename = '2052.INI') {
  if (typeof directory !== 'string' || !directory || typeof filename !== 'string' || !filename) throw invalid();
  const filePath = path.join(directory, filename);
  if (!fs.existsSync(filePath)) throw invalid();
  return parseNativeSilenceConfig(fs.readFileSync(filePath, 'utf8'));
}
