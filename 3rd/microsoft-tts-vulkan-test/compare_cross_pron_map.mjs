/** 与同次原跨语言函数和原词对象比较英文音素转换，不打印资源或音素内容。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readReferenceCapture} from './reference_compare.mjs';import {readPronMapReference,pronMapProbeCase} from './pron_map_reference.mjs';import {readQuoteChainReference} from './quote_chain_reference.mjs';
import {loadNativeCrossPhoneMapping} from './native_cross_phone_mapping.mjs';import {loadNativeLexicon} from './native_lexicon.mjs';import {loadNativePosDefinitions,analyzeNativePosWords} from './native_pos_definitions.mjs';import {loadNativePosRules} from './native_pos_rules.mjs';
try{
  if(!process.argv[2])throw new Error('请提供隔离参考目录');const directory=path.resolve(process.argv[2]);readReferenceCapture(directory,{requireComplete:true});
  const models=path.resolve(process.argv[3]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../tts-server/models/extracted'));
  const mapping=loadNativeCrossPhoneMapping(models),reference=readPronMapReference(directory),quotes=readQuoteChainReference(directory),request=JSON.parse(fs.readFileSync(path.join(directory,'request.json'),'utf8'));
  if(!mapping||!reference.cross||typeof request.text!=='string'||!/^[a-z]+$/u.test(request.text))throw new Error('仅覆盖小写单英文词请求');
  const lexicon=loadNativeLexicon(models,'EnUS'),definitions=loadNativePosDefinitions(models,'EnUS'),rules=loadNativePosRules(models,'EnUS');
  const word=analyzeNativePosWords([request.text],lexicon,definitions,rules)[0],phones=word.phones;
  if(typeof phones!=='string'||JSON.stringify(Array.from({length:phones.length},(_,i)=>phones.charCodeAt(i)))!==JSON.stringify(reference.source))throw new Error('独立英文词典候选与原转换入口不一致或未覆盖');
  const actual=mapping.convert(reference.source);if(actual.status!==0||actual.truncated||JSON.stringify(actual.ids)!==JSON.stringify(reference.target))throw new Error('独立跨语言映射与原词对象写入不一致');
  const quoteWords=quotes.flatMap((call)=>call.before.filter((item)=>item.kind===0));
  if(quoteWords.length!==1||JSON.stringify(quoteWords[0].pronCodes)!==JSON.stringify(reference.target))throw new Error('原韵律入口与同次词对象不一致');
  for(let i=0;i<reference.cases.length;i++){
    const input=pronMapProbeCase(i,reference.source[0],{cross:true}),result=mapping.convert(input.codes,input.capacity),expected=reference.cases[i];
    if(result.status!==expected.status||JSON.stringify(result.ids)!==JSON.stringify(expected.ids))throw new Error(`原跨语言音素映射不一致：样本 ${i}`);
  }
  console.log(JSON.stringify({mappingEntries:mapping.size,cases:reference.cases.length,sourceLength:reference.source.length,targetLength:reference.target.length,matched:true,scope:'单码元英文到晓晓后端映射及一个同次词典候选；完整英文规范化、韵律与声学输入未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
