/** 直接隔离调用原末尾词元与EOF；不加载模型或授权。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {nativeSentenceSpecialCodeUnits,projectNativeSentenceToken} from './native_sentence_token.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const toWine=(value)=>`Z:${value.replace(/\//gu,'\\')}`;
try{
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project,'.cache'),{recursive:true});const directory=fs.mkdtempSync(path.join(project,'.cache/dll-sentence-token-')),executable=path.join(directory,'reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',executable,path.join(project,'dll-sentence-token-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0)throw new Error('句子词元参考编译失败，请检查 MinGW');
  const cases=nativeSentenceSpecialCodeUnits.flatMap((code)=>[0,1].map((index)=>({code,index}))),input=cases.map(({code,index})=>`${code.toString(16)} ${index}`).join('\n')+'\n';
  const run=spawnSync('wine',[toWine(executable),toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},input,encoding:'utf8',timeout:60000,maxBuffer:200000});
  if(run.status!==0)throw new Error('句子词元参考函数失败或 Wine 不可用');const lines=run.stdout.trim().split(/\r?\n/u);if(lines.length!==cases.length)throw new Error('句子词元参考数量不完整');
  for(let i=0;i<cases.length;i++){
    const m=/^([0-9a-f]{4}) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+)$/u.exec(lines[i]);if(!m||parseInt(m[1],16)!==cases[i].code||Number(m[2])!==cases[i].index)throw new Error('句子词元参考格式无效');
    const [status,type,start,length,attribute,flags,end]=m.slice(3).map(Number),expected={status,type,start,length,attribute,flags,end};
    if(JSON.stringify(projectNativeSentenceToken(String.fromCharCode(cases[i].code),cases[i].index))!==JSON.stringify(expected))throw new Error(`原句子词元不一致：样本 ${i}`);
  }
  console.log(JSON.stringify({cases:cases.length,matched:true,scope:'单码元句末标点和EOF；其他词元与完整扫描仍未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
