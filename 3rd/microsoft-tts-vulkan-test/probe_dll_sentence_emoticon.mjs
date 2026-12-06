/** 对ASCII组合及逐字中英混合输入核对原表情预识别。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {matchNativeSentenceEmoticon,nativeSentenceEmoticonPunctuation} from './native_sentence_emoticon.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const toWine=(value)=>`Z:${value.replace(/\//gu,'\\')}`;
try{
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project,'.cache'),{recursive:true});const directory=fs.mkdtempSync(path.join(project,'.cache/dll-sentence-emoticon-')),executable=path.join(directory,'reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',executable,path.join(project,'dll-sentence-emoticon-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0)throw new Error('句子表情参考编译失败，请检查 MinGW');
  const cases=[];for(const first of ':;8%>}x'){
    cases.push({text:first,index:0});for(let b=1;b<=127;b++){cases.push({text:first+String.fromCharCode(b),index:0});for(let c=1;c<=127;c++)cases.push({text:first+String.fromCharCode(b,c),index:0});}
  }
  for(const lead of [':',';','8','%','>:', '}:','>8','}8','>%','}%'])for(const nose of ['', '-', '^'])for(let code=32;code<=126;code++)for(const tail of ['', 'a','1','!',')','(','ab','a!']){
    const text=lead+nose+String.fromCharCode(code)+tail;cases.push({text,index:0},{text:`x${text}`,index:1});
  }
  for(let code=0x4e00;code<=0x9fa5;code++){
    const han=String.fromCharCode(code);
    for(const [text,index] of [[`${han}:)`,1],[`:D${han}`,0],[`:)${han}`,0],[`:))${han}`,0],[`:\\${han}`,0],[`:D${han}甲`,0],[`${han}:D${han}`,1],[`:${han})`,0],[`8/${han}`,0]])cases.push({text,index});
  }
  for(let code=0x4e00;code<=0x9fa5;code++){
    const han=String.fromCharCode(code);
    for(const [text,index] of [[`${han}:) ，`,1],[`:D${han}。`,0],[`:)${han}，`,0],[`${han}:))！`,1],[`${han}:\\。`,1]])cases.push({text,index});
  }
  for(const code of nativeSentenceEmoticonPunctuation)for(const han of ['甲','乙','一','国']){
    const mark=String.fromCharCode(code);
    for(const [text,index] of [[`${han}:)${mark}`,1],[`:D${han}${mark}`,0],[`${mark}:)${han}`,1],[`:))${mark}`,0],[`:\\${mark}`,0]])cases.push({text,index});
  }
  const fullwidth=[...Array.from({length:10},(_,i)=>0xff10+i),...Array.from({length:26},(_,i)=>0xff21+i),...Array.from({length:26},(_,i)=>0xff41+i)];
  for(const code of fullwidth){const wide=String.fromCharCode(code);
    for(const [text,index] of [[`:${wide}a`,0],[`:D${wide}甲`,0],[`:)${wide}！`,0],[`:)${wide}甲`,0],[`:\\${wide}`,0],[`8/${wide}`,0],[`甲:)${wide}。`,1],[`${wide}:)甲`,1]])cases.push({text,index});
  }
  for(const text of [':-))','x:-) ','x://a','x:12','x:DA','x>:) ','x8/2','x;-)!'])cases.push({text,index:1});
  // 全码元边界覆盖旧版字母/数字与补充平面代理单元；不依赖宿主Unicode推断。
  for(let code=1;code<=65535;code++){
    const unit=String.fromCharCode(code);
    for(const text of [`:D${unit}a`,`:D${unit}!`,`:\\${unit}`,`:${unit}2`,`8/${unit}`,`:)${unit}`])cases.push({text,index:0});
  }
  const hex=(text)=>Array.from({length:text.length},(_,i)=>text.charCodeAt(i).toString(16).padStart(4,'0')).join('');
  const input=cases.map(({text,index})=>`${index} ${hex(text)}`).join('\n')+'\n';
  const run=spawnSync('wine',[toWine(executable),toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},input,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024});
  if(run.status!==0)throw new Error('句子表情参考函数失败或 Wine 不可用');const lines=run.stdout.trim().split(/\r?\n/u);if(lines.length!==cases.length)throw new Error('句子表情参考数量不完整');
  for(let i=0;i<cases.length;i++){
    const m=/^([01]) (\d+)$/u.exec(lines[i]);if(!m)throw new Error('句子表情参考格式无效');const expected=Number(m[1])?Number(m[2]):0,actual=matchNativeSentenceEmoticon(cases[i].text,cases[i].index);
    if(actual!==expected)throw new Error(`原句子表情不一致：样本 ${i} 输入 ${JSON.stringify(cases[i])} 预期 ${expected} 实际 ${actual}`);
  }
  console.log(JSON.stringify({cases:cases.length,bmpCodeUnits:65535,matched:true,scope:'原表情预识别及全部非零BMP码元上下文；完整词元和句界另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
