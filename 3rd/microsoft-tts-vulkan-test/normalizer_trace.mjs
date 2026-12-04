/** 只读核验原规范化调用追踪的结束计数，不加载DLL或模型。 */
import fs from 'node:fs';
import path from 'node:path';

export function readNormalizerTraceLines(directory, { allowEmpty = false } = {}) {
  const completion = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8'));
  const trace = completion.normalizerTrace;
  if (typeof allowEmpty !== 'boolean' || !trace || !Number.isInteger(trace.calls) || trace.calls < (allowEmpty ? 0 : 1) || trace.calls > 1024 ||
      trace.saved !== trace.calls || trace.failed !== 0) throw new Error('规范化追踪结束清单无效');
  const file = path.join(directory, 'normalizer-trace.txt');
  if (trace.calls === 0) {
    if (fs.existsSync(file)) throw new Error('规范化追踪存在多余记录');
    return [];
  }
  const content = fs.readFileSync(file, 'utf8');
  if (!content.endsWith('\n')) throw new Error('规范化追踪末尾不完整');
  const lines = content.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
  if (lines.length !== trace.calls) throw new Error('规范化追踪数量不完整');
  return lines;
}
