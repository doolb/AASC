/** 逐例比较原候选选择的状态、排名、规则键与捕获。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativePostWordbreaker } from './native_post_wordbreaker.mjs';
import { findNativePostRule } from './native_post_rule.mjs';
import { readPostRuleReference } from './post_rule_reference.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory=path.resolve(process.argv[2]);
  readReferenceCapture(directory,{requireComplete:true});
  const records=readPostRuleReference(directory), model=loadNativePostWordbreaker(path.resolve(process.argv[3] || path.join(project,'../tts-server/models/extracted')));
  if (!model) throw new Error('缺少原中文后分词资源');
  const matcher=model.createTemplateMatcher(); let hits=0,captures=0;
  for (let index=0; index<records.length; index++) {
    const { first,second,mode,result }=records[index], text=mode===5 ? 'ABC' : first;
    const words=[
      { text,kind:0,tag:65535,start:100,sourceLength:text.length,hasAttribute:mode===6 },
      { text:second,kind:mode===4?1:0,tag:mode===3?85:65535,start:100+text.length+(mode===1?1:0),sourceLength:second.length,hasAttribute:mode===2 },
      { text:'。',kind:0,tag:65535,start:100+text.length+second.length,sourceLength:1,hasAttribute:false }
    ];
    const actual=findNativePostRule(model,matcher,words,85);
    if (JSON.stringify(actual)!==JSON.stringify(result)) throw new Error(`原后分词候选结果不一致：${index}`);
    if (actual) { hits++; captures+=actual.captures.length; }
  }
  console.log(JSON.stringify({ cases:records.length,hits,captures,matched:true,
    scope:'已验证的后分词候选选择；不代表词链改写或完整前端' }));
} catch (error) { console.error(error.message); process.exitCode=1; }
