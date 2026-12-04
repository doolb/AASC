/** 直接穷举原句子空白谓词；Wine仅用于隔离参考。 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {isNativeSentenceSpace} from './native_sentence_space.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server');
const dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const toWine=(value)=>`Z:${value.replace(/\//gu,'\\')}`;
try{
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project,'.cache'),{recursive:true});const directory=fs.mkdtempSync(path.join(project,'.cache/dll-sentence-space-')),executable=path.join(directory,'reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',executable,path.join(project,'dll-sentence-space-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0)throw new Error('句子空白参考编译失败，请检查 MinGW');
  const run=spawnSync('wine',[toWine(executable),toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},encoding:'utf8',timeout:60000,maxBuffer:200000});
  if(run.status!==0)throw new Error('句子空白参考函数失败或 Wine 不可用');const original=run.stdout.trim();
  if(original.length!==65536||/[^01]/u.test(original))throw new Error('句子空白参考不完整');
  for(let code=0;code<=65535;code++)if(Number(isNativeSentenceSpace(code))!==Number(original[code]))throw new Error(`句子空白与原 DLL 不一致：${code}`);
  console.log(JSON.stringify({codeUnits:65536,matched:true,scope:'句子空白谓词；分词和句界状态机仍未覆盖'}));
}catch(error){console.error(error.message);process.exitCode=1;}
