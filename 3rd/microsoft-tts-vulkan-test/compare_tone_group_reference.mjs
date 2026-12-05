/** 对照真实原调用的组长度及第三声数组，不输出原始模型数据。 */
import {readReferenceCapture} from './reference_compare.mjs';
import {readToneGroupReference, assertToneQuoteSingleGroups} from './tone_group_reference.mjs';
import {readQuoteChainReference} from './quote_chain_reference.mjs';
import {thirdToneSandhi} from './chinese_tone.mjs';

try {
  if (!process.argv[2] || process.argv.slice(3).some((option) => option !== '--quote-single-group') || process.argv.slice(3).length > 1) throw new Error('请提供同次隔离参考目录及可选 --quote-single-group');
  const directory = process.argv[2];
  readReferenceCapture(directory, {requireComplete: true});
  const calls = readToneGroupReference(directory);
  for (const call of calls) {
    if (call.status !== 0 || JSON.stringify(thirdToneSandhi(call.before, call.lengths)) !== JSON.stringify(call.after)) throw new Error('真实第三声组与独立状态机不一致');
  }
  const quoteMatched = process.argv[3] === '--quote-single-group';
  if (quoteMatched) assertToneQuoteSingleGroups(calls, readQuoteChainReference(directory));
  console.log(JSON.stringify({calls: calls.length, groups: calls.reduce((sum, call) => sum + call.lengths.length, 0), syllables: calls.reduce((sum, call) => sum + call.before.length, 0), quoteMatched, matched: true}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
