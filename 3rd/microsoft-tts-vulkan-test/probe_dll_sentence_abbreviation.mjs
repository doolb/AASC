/** 原缩写识别空词表/空Unicode元音配置对照；真实非空配置单独恢复。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {createNativeSentenceAbbreviation} from './native_sentence_abbreviation.mjs';
import {buildSentenceAbbreviationSamples,encodeSentenceAbbreviationSamples} from './sentence_abbreviation_samples.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const toWine=value=>`Z:${value.replace(/\//gu,'\\')}`;
try{
 if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原DLL版本不一致');
 fs.mkdirSync(path.join(project,'.cache'),{recursive:true});const directory=fs.mkdtempSync(path.join(project,'.cache/dll-sentence-abbreviation-')),exe=path.join(directory,'reference.exe');
 const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-sentence-abbreviation-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
 if(build.status!==0)throw new Error('原缩写参考编译失败');
 const words=buildSentenceAbbreviationSamples();
 const run=spawnSync('wine',[toWine(exe),toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},input:encodeSentenceAbbreviationSamples(words,{header:false}),encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
 fs.writeFileSync(path.join(directory,'reference.txt'),run.stdout??'');
 if(run.status!==0||!run.stdout.endsWith('\n'))throw new Error('原缩写参考执行失败');
 const lines=run.stdout.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');if(lines.length!==words.length)throw new Error('原缩写参考不完整');
 const encoder=createNativeSentenceAbbreviation({otherListsAbsent:true,language:2052,unicodeVowel:null}),failures=[];
 for(let index=0;index<words.length;index++){
  const match=/^([01]) ([01])$/u.exec(lines[index]);if(!match)throw new Error('原缩写参考格式无效');
  const actual=encoder.prepare(words[index]),expected={matched:match[1]==='1',caps:match[2]==='1'};
  if(JSON.stringify(actual)!==JSON.stringify(expected))failures.push({index,text:words[index],actual,expected});
 }
 fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:words.length,failures},null,2));
 if(failures.length)throw new Error(`原缩写差异${failures.length}项，报告${directory}`);
 console.log(JSON.stringify({cases:words.length,bmpCodeUnits:65535,matched:true,scope:'晓晓空额外词表及人工空Unicode元音配置；真实元音配置和词内状态另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
