/** 从本机授权规则生成单个隔离词链样本，不提交生成的数据。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadNativePostWordbreaker } from './native_post_wordbreaker.mjs';
import { findNativePostRule } from './native_post_rule.mjs';
const project=path.dirname(fileURLToPath(import.meta.url));
try {
  if (!process.argv[2] || !/^(?:[0-9]|1[0-5])$/u.test(process.argv[3] || '')) throw new Error('隔离样本编号必须为0到15');
  const directory=path.resolve(process.argv[2]), model=loadNativePostWordbreaker(path.join(project,'../tts-server/models/extracted'));
  if (!model) throw new Error('缺少原中文后分词资源');
  const matcher=model.createTemplateMatcher();
  const words=(a,b)=>[
    {text:a,start:100,sourceLength:a.length,kind:0,tag:65535,hasAttribute:false},
    {text:b,start:100+a.length,sourceLength:b.length,kind:0,tag:65535,hasAttribute:false},
    {text:'。',start:100+a.length+b.length,sourceLength:1,kind:0,tag:65535,hasAttribute:false}
  ];
  const multi=[],templates=[];
  for (let index=0;index<model.count;index++) {
    const replacement=model.replacementAt(index);
    if (!replacement.includes(',') || replacement.includes('/')) continue;
    const key=model.keyAt(index),parts=key.split(',');
    if (parts.length!==2 || key.includes('*')) continue;
    if (findNativePostRule(model,matcher,words(...parts),85)?.index===index) multi.push(parts);
  }
  for (const pattern of matcher.templateKeys()) {
    const parts=pattern.split(',');
    if (parts.length!==2) continue;
    const values=parts.map((part)=>part.replace('*','甲'));
    if (findNativePostRule(model,matcher,words(...values),85)?.pattern.includes('*')) templates.push(values);
  }
  if (multi.length<8 || templates.length<8) throw new Error('原规则缺少足够的隔离样本');
  const index=Number(process.argv[3]), choices=index<8 ? multi : templates;
  const sample=choices[Math.floor((index%8)*choices.length/8)];
  const hex=(text)=>Array.from({length:text.length},(_,at)=>text.charCodeAt(at).toString(16).padStart(4,'0')).join('');
  if (sample.some((word)=>!word || word.length>100 || word.includes('\0'))) throw new Error('原词链隔离样本超出范围');
  fs.writeFileSync(path.join(directory,'post-rewrite-input.txt'),sample.map(hex).join('\t')+'\n');
  console.log(`原词链隔离样本：${index<8?'多词输出':'通配替换'}`);
} catch(error) { console.error(error.message); process.exitCode=1; }
