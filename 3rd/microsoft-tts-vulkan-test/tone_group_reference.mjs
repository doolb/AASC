/** 严格读取隔离采集的第三声组，拒绝缺失或不完整的参考。 */
import fs from 'node:fs';
import path from 'node:path';

const invalid = () => new Error('原第三声组参考无效或不完整');
export function readToneGroupReference(directory, {allowEmpty = false} = {}) {
  const trace = JSON.parse(fs.readFileSync(path.join(directory, 'capture-complete.json'), 'utf8')).toneGroupTrace;
  if (!trace || !Number.isInteger(trace.calls) || trace.calls < (allowEmpty === true ? 0 : 1) || trace.calls > 1024 || trace.saved !== trace.calls || trace.failed !== 0) throw invalid();
  const files = fs.readdirSync(directory).filter((name) => /^tone-group-\d+\.txt$/u.test(name));
  if (files.length !== trace.calls) throw invalid();
  return Array.from({length: trace.calls}, (_, index) => {
    const filename = path.join(directory, `tone-group-${index + 1}.txt`), stat = fs.statSync(filename);
    if (!stat.isFile() || stat.size < 1 || stat.size > 100000) throw invalid();
    const raw = fs.readFileSync(filename, 'utf8');
    if (!raw.endsWith('\n')) throw invalid();
    const lines = raw.replace(/\r\n/gu, '\n').slice(0, -1).split('\n');
    if (lines.length !== 3 || !/^groups(?: \d+)+$/u.test(lines[0]) || !/^before(?: \d+)+$/u.test(lines[1]) || !/^after -?\d+(?: \d+)+$/u.test(lines[2])) throw invalid();
    const [count, total, ...lengths] = lines[0].split(' ').slice(1).map(Number);
    const before = lines[1].split(' ').slice(1).map(Number), [status, ...after] = lines[2].split(' ').slice(1).map(Number);
    if (!Number.isInteger(count) || count < 1 || count > 1024 || !Number.isInteger(total) || total < 1 || total > 4096 || lengths.length !== count ||
      lengths.some((length) => !Number.isInteger(length) || length < 1 || length > total) || lengths.reduce((sum, length) => sum + length, 0) !== total ||
      before.length !== total || after.length !== total || [...before, ...after].some((tone) => !Number.isInteger(tone) || tone < 0 || tone > 5) || !Number.isSafeInteger(status)) throw invalid();
    return {lengths, before, after, status};
  });
}

/** 仅供已限定单组中文句使用；不能将此样本关系推广到其他语言或韵律。 */
export function assertToneQuoteSingleGroups(calls, quotes) {
  if (!Array.isArray(calls) || !calls.length || !Array.isArray(quotes) || !quotes.length ||
    calls.some((call) => !Array.isArray(call.lengths) || call.lengths.length !== 1) ||
    quotes.some((quote) => !Array.isArray(quote.before))) throw invalid();
  const lengths = calls.map((call) => call.lengths[0]);
  const syllables = quotes.flatMap((quote) => quote.before.filter((word) => word.kind === 0 && word.pronNonempty).map((word) => word.syllables));
  if (syllables.some((value) => !Number.isInteger(value) || value < 1) || JSON.stringify(lengths) !== JSON.stringify(syllables)) throw invalid();
}
