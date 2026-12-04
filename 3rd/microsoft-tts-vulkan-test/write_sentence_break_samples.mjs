/** 在隔离目录写入人工句子样本；不写入模型或授权。 */
import fs from 'node:fs';
import path from 'node:path';
import {buildSentenceBreakSamples,encodeSentenceBreakSamples} from './sentence_break_samples.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const rows=buildSentenceBreakSamples();
  fs.writeFileSync(path.join(path.resolve(process.argv[2]),'sentence-break-input.txt'),encodeSentenceBreakSamples(rows));
  console.log(`人工句子样本：${rows.length} 组`);
}catch(error){console.error(error.message);process.exitCode=1;}
