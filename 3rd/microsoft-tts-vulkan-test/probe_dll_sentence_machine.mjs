/** 原词元入口的人工空资源对照；完整词内状态和真实资源链另行验收。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {projectNativeSentenceTokenMachine} from './native_sentence_token_machine.mjs';
import {createNativeSentenceAbbreviation} from './native_sentence_abbreviation.mjs';
import {buildSentenceWordSamples} from './sentence_word_samples.mjs';
import {nativeSentenceCharacter} from './native_sentence_character.mjs';
const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const toWine=value=>`Z:${value.replace(/\//gu,'\\')}`;
try{
 if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原DLL版本不一致');
 fs.mkdirSync(path.join(project,'.cache'),{recursive:true});const directory=fs.mkdtempSync(path.join(project,'.cache/dll-sentence-machine-')),exe=path.join(directory,'reference.exe');
 const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-sentence-machine-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
 if(build.status!==0)throw new Error('原词元入口参考编译失败');
 const cases=[];if(process.argv.includes('--words')){
  for(const text of buildSentenceWordSamples())cases.push({text,index:0,groupBrackets:true});
 }else{
 for(let code=0;code<=65535;code++)for(const groupBrackets of [false,true]){
  const unit=String.fromCharCode(code);cases.push({text:unit,index:0,groupBrackets},{text:`x${unit}y`,index:1,groupBrackets});
 }
 for(const text of ['', 'abc','ABC','ǅǅ','甲乙。','A 12','A,B','12','12A','x_','x__','x_y','...','....','. . .','. . . . . . .','\r\n','\r\u008d','\u008d\r','😀hello','a'.repeat(501)])for(const groupBrackets of [false,true])cases.push({text,index:0,groupBrackets});
 for(const index of [499,500,501])cases.push({text:'a'.repeat(501),index,groupBrackets:false});
 // 数字词的分隔/回退与字母转入，使用独立人工组合而非参考输出筛选。
 const numericParts=['0','1','.',',','-',':'];
 for(const prefix of ['1','12','\u0661\u0662','\u00b9']){
  let tails=[''];for(let length=1;length<=4;length++){
   tails=tails.flatMap(tail=>numericParts.map(part=>tail+part));for(const tail of tails)cases.push({text:prefix+tail,index:0,groupBrackets:false});
  }
 }
 for(let code=1;code<=65535;code++)if(nativeSentenceCharacter(code)&20)cases.push({text:`12${String.fromCharCode(code)}`,index:0,groupBrackets:false});
 }
 const hex=text=>text?Array.from({length:text.length},(_,index)=>text.charCodeAt(index).toString(16).padStart(4,'0')).join(''):'-';
 const run=spawnSync('wine',[toWine(exe),toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},input:cases.map(row=>`${row.index} 0 ${Number(row.groupBrackets)} ${hex(row.text)}`).join('\n')+'\n',encoding:'utf8',timeout:60000,maxBuffer:16*1024*1024});
 fs.writeFileSync(path.join(directory,'reference.txt'),run.stdout??'');
 if(run.status!==0||!run.stdout.endsWith('\n'))throw new Error('原词元入口参考执行失败');
 const lines=run.stdout.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');if(lines.length!==cases.length)throw new Error('原词元入口参考不完整');
 const failures=[],abbreviation=createNativeSentenceAbbreviation({otherListsAbsent:true,language:2052,unicodeVowel:null});let uncovered=0;
 for(let index=0;index<lines.length;index++){
  const line=lines[index];if(!/^\d+(?: \d+){8}$/u.test(line))throw new Error('原词元入口参考格式无效');
  const [status,type,start,length,attribute,flags,end,upper,lower]=line.split(' ').map(Number),state={upper:0,lower:0},row=cases[index];
  try{
   const actual=projectNativeSentenceTokenMachine(row.text,row.index,{special:{entries:[],alternatives:[]},groupBrackets:row.groupBrackets,caseState:state,abbreviation,otherListsAbsent:true}),expected={status,type,start,length,attribute,flags,end};
   if(JSON.stringify(actual)!==JSON.stringify(expected)||state.upper!==upper||state.lower!==lower)failures.push({index,...row,actual,expected,caseState:state,expectedCaseState:{upper,lower}});
  }catch(error){if(error.code!=='NATIVE_SENTENCE_MACHINE_UNCOVERED')throw error;uncovered++;failures.push({index,...row,error:error.message});}
 }
 fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,uncovered,failures},null,2));
 if(failures.length)throw new Error(`原词元入口不一致${failures.length}项，未覆盖${uncovered}项；报告${directory}`);
 console.log(JSON.stringify({cases:cases.length,bmpCodeUnits:65536,matched:true,scope:'人工空资源的入口/固定符号/普通字符及边界；复杂词内状态和真实模型资源另验收'}));
}catch(error){console.error(error.message);process.exitCode=1;}
