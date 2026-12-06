/** 在隔离目录写入人工句子样本；不写入模型或授权。 */
import fs from 'node:fs';
import path from 'node:path';
import {buildSentenceBreakSamples,encodeSentenceBreakSamples} from './sentence_break_samples.mjs';
import {buildSentenceAbbreviationSamples,encodeSentenceAbbreviationSamples} from './sentence_abbreviation_samples.mjs';
import {buildSentenceScannerSamples} from './sentence_scanner_samples.mjs';
import {buildSentenceWordSamples} from './sentence_word_samples.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const rows=buildSentenceBreakSamples();
  fs.writeFileSync(path.join(path.resolve(process.argv[2]),'sentence-break-input.txt'),encodeSentenceBreakSamples(rows));
  const abbreviations=buildSentenceAbbreviationSamples();
  fs.writeFileSync(path.join(path.resolve(process.argv[2]),'sentence-abbreviation-input.txt'),encodeSentenceAbbreviationSamples(abbreviations));
  console.log(`人工句子样本：${rows.length} 组`);
  console.log(`人工缩写样本：${abbreviations.length} 组`);
  const words=buildSentenceWordSamples();
  fs.writeFileSync(path.join(path.resolve(process.argv[2]),'sentence-word-input.txt'),encodeSentenceAbbreviationSamples(words));
  console.log(`人工词内样本：${words.length} 组`);
  const scanners=buildSentenceScannerSamples();
  fs.writeFileSync(path.join(path.resolve(process.argv[2]),'sentence-scanner-input.txt'),encodeSentenceBreakSamples(scanners));
  console.log(`人工句界专项：${scanners.length} 组`);
}catch(error){console.error(error.message);process.exitCode=1;}
