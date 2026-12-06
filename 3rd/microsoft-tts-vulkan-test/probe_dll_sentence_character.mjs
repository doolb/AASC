/** 全UTF16码元逐项核对原扫描分支使用的字符位和符号，不将参考带入运行时。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {nativeSentenceCharacter,isNativeSentenceSymbol,isNativeSentenceDelimiter,isNativeSentenceCrtDigit,isNativeSentenceCrtSpace} from './native_sentence_character.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const toWine=value=>`Z:${value.replace(/\//gu,'\\')}`;
try{
 if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原DLL版本不一致');
 fs.mkdirSync(path.join(project,'.cache'),{recursive:true});const directory=fs.mkdtempSync(path.join(project,'.cache/dll-sentence-character-')),exe=path.join(directory,'reference.exe');
 const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-sentence-character-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
 if(build.status!==0)throw new Error('原句子字符参考编译失败');
 const run=spawnSync('wine',[toWine(exe),toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
 fs.writeFileSync(path.join(directory,'reference.txt'),run.stdout??'');
 if(run.status!==0||!run.stdout.endsWith('\n'))throw new Error('原句子字符参考执行失败');
 const lines=run.stdout.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');if(lines.length!==65536)throw new Error('原句子字符参考不完整');
 for(let code=0;code<lines.length;code++){
  const record=/^([0-9a-f]{4}) (\d+) ([01]) ([01]) ([01]) ([01])$/u.exec(lines[code]);if(!record||parseInt(record[1],16)!==code)throw new Error('原句子字符参考顺序无效');
  const expected=record.slice(2).map(Number),actual=[nativeSentenceCharacter(code),Number(isNativeSentenceSymbol(code)),Number(isNativeSentenceDelimiter(code)),Number(isNativeSentenceCrtDigit(code)),Number(isNativeSentenceCrtSpace(code))];
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error(`原句子字符不一致：码元${code.toString(16)}`);
 }
 console.log(JSON.stringify({codeUnits:65536,values:327680,matched:true,scope:'原扫描所用字符位及1b5bc4/1b5c6c符号谓词；完整词元/句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
