/** 核验隔离追踪的原替换表，不加载 DLL，也不保存资源。 */
import fs from 'node:fs';
import path from 'node:path';

const invalid = () => new Error('原后分词追踪无效或不完整');
export function parsePostWordbreakerTrace(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4 || bytes.length > 32 * 1024 * 1024) throw invalid();
  const count = bytes.readUInt32LE(0);
  if (!count || count > 1000000 || count * 4 > bytes.length - 4) throw invalid();
  const words = new Array(count); let at = 4;
  for (let index = 0; index < count; index += 1) {
    if (at + 4 > bytes.length) throw invalid();
    const length = bytes.readUInt32LE(at); at += 4;
    if (length > 512 || at + length * 2 > bytes.length) throw invalid();
    words[index] = bytes.toString('utf16le', at, at + length * 2); at += length * 2;
  }
  if (at !== bytes.length) throw invalid();
  return words;
}

export function readPostWordbreakerTraces(directory) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.postWordbreakerTrace;
  if (!trace || !Number.isInteger(trace.calls) || trace.calls < 1 || trace.calls > 1024 ||
      trace.saved !== trace.calls || trace.failed !== 0) throw invalid();
  return Array.from({ length: trace.calls }, (_, index) => {
    const file = path.join(directory, `post-wordbreaker-${index + 1}.bin`);
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw invalid();
    return parsePostWordbreakerTrace(fs.readFileSync(file));
  });
}
