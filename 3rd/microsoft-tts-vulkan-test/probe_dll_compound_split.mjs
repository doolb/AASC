/** 原分割点选择的人工候选对照，比较窗口、评分并列和完整查询顺序。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { selectNativeCompoundSplit } from './native_compound_split.mjs';
async function main() {
  const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原分割 DLL 指纹不符');
  const directory=fs.mkdtempSync(path.join(project,'.cache/dll-split-')),exe=path.join(directory,'split-reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-compound-split-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0){fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原分割探针编译失败');}
  const cases=[];
  for(let length=1;length<=32;length++)for(const low of new Set([0,Math.floor(length/3)]))for(const high of new Set([length-1,Math.max(low,Math.floor(length*2/3))]))for(let minimum=1;minimum<=8;minimum++)for(let profile=0;profile<5;profile++)for(let scoring=0;scoring<2;scoring++)for(const seed of [0,1,103,255])cases.push({length,low,high,minimum,profile,scoring,seed});
  const input=cases.map(sample=>[sample.length,sample.low,sample.high,sample.minimum,sample.scoring,sample.seed,sample.profile].join(' ')).join('\n')+'\n',toWine=file=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false,pipeError=false;
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原分割参考超时')),60000);
    child.on('error',()=>finish(new Error('原分割 Wine 不可用')));child.stdin.on('error',()=>{pipeError=true;});child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{content+=chunk;if(content.length>32*1024*1024)finish(new Error('原分割输出过大'));});
    child.on('close',status=>finish(status===0&&!pipeError?null:new Error('原分割调用失败，状态 '+status)));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原分割输出不完整');
  const mismatches=[];let found=0,queries=0;
  for(let i=0;i<cases.length;i++) {
    const sample=cases[i],tokens=rows[i].split(' ').map(Number),status=tokens.shift(),low=tokens.shift(),high=tokens.shift(),count=tokens.shift();
    if(![0,1].includes(status)||![low,high,count,...tokens].every(Number.isInteger)||count!==tokens.length||count>1024)throw new Error('原分割输出格式无效');
    const values=[0,0.5,0.97,1,2,32,1000,100,0.25,4,8],records=Array.from({length:sample.length},(_,index)=>Object.fromEntries(['left','right'].map((side,number)=>[side,{index,side:number,score:values[(index*17+number*11+sample.seed)%11]}])));
    const check=record=>{const hash=record.index*17+record.side*11+sample.seed;return [0,1,Number(hash%3!==0),Number(hash%5===0),(hash^(hash>>2))%2][sample.profile];};
    const actual=selectNativeCompoundSplit(records,sample.low,sample.high,{minimum:sample.minimum,scoring:Boolean(sample.scoring),check});
    const actualQueries=actual.queries.map(query=>query.index*2+Number(query.side==='right'));found+=status;queries+=count;
    if(actual.found!==Boolean(status)||actual.low!==low||actual.high!==high||JSON.stringify(actualQueries)!==JSON.stringify(tokens))mismatches.push({sample,status,low,high,expectedQueries:tokens,actual});
  }
  fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,found,queries,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,found,queries,mismatches:mismatches.length,scope:'人工候选的原分割点选择；完整搜索未覆盖'}));
  if(mismatches.length){console.log(JSON.stringify({examples:mismatches.slice(0,3)}));process.exitCode=1;}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
