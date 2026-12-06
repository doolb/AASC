/** 人工ASCII词表与上下文直接对照原特殊词匹配。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {matchNativeSentenceSpecial} from './native_sentence_special.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const toWine=(value)=>`Z:${value.replace(/\//gu,'\\')}`;
try{
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project,'.cache'),{recursive:true});const directory=fs.mkdtempSync(path.join(project,'.cache/dll-sentence-special-')),executable=path.join(directory,'reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',executable,path.join(project,'dll-sentence-special-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0)throw new Error('句子特殊词参考编译失败，请检查 MinGW');
  const words=['A','A!','A.','A.B','AB','A_B','Ab','B','Ba','a','ab'],extra=['x','xy','z'],alphabet='ABab_.()xyz',texts=[];
  for(const a of alphabet){texts.push(a);for(const b of alphabet){texts.push(a+b);for(const c of alphabet)texts.push(a+b+c);}}
  texts.push('A(x)','A(x)!','A(x)foo','A(xyz)','AB(xy)!','A_B!','A__','Ab.z','ab(xy)z','A.!','A.B!','A.BC','A!x');
  const masks=[0,1,2,3,7,15,31,85,170,255,511,1023,2047],altMasks=[0,1,3,7],cases=[];
  for(const mask of masks)for(const extraMask of altMasks)for(let minPrefix=0;minPrefix<=3;minPrefix++)for(const text of texts)cases.push({mask,extraMask,minPrefix,text,index:0});
  for(const mask of masks)for(const extraMask of altMasks)for(let minPrefix=0;minPrefix<=3;minPrefix++)for(const text of texts.slice(-13))cases.push({mask,extraMask,minPrefix,text:`!${text}`,index:1});
  for(let code=1;code<=65535;code++){
    const unit=String.fromCharCode(code);
    for(const text of [`A${unit}`,`A${unit}!`,`A(${unit})`])cases.push({mask:2047,extraMask:7,minPrefix:1,text,index:0});
  }
  const hex=(text)=>Array.from({length:text.length},(_,i)=>text.charCodeAt(i).toString(16).padStart(4,'0')).join('');
  const input=cases.map(({mask,extraMask,minPrefix,text,index})=>`${mask} ${extraMask} ${minPrefix} ${index} ${hex(text)}`).join('\n')+'\n';
  const run=spawnSync('wine',[toWine(executable),toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},input,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024});
  if(run.status!==0)throw new Error('句子特殊词参考函数失败或 Wine 不可用');const lines=run.stdout.trim().split(/\r?\n/u);if(lines.length!==cases.length)throw new Error('句子特殊词参考数量不完整');
  for(let i=0;i<cases.length;i++){
    if(!/^\d+$/u.test(lines[i]))throw new Error('句子特殊词参考格式无效');const {mask,extraMask,minPrefix,text,index}=cases[i],entries=words.filter((_,bit)=>mask&(1<<bit)),alternatives=extra.filter((_,bit)=>extraMask&(1<<bit));
    const actual=matchNativeSentenceSpecial(text.slice(index),{entries,alternatives,minPrefix}),expected=Number(lines[i]);
    if(actual!==expected)throw new Error(`原特殊词不一致：样本 ${i} ${JSON.stringify(cases[i])} 预期 ${expected} 实际 ${actual}`);
  }
  console.log(JSON.stringify({cases:cases.length,bmpCodeUnits:65535,matched:true,scope:'人工词表及全非零BMP边界上下文；实际模型词表和完整词元另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
