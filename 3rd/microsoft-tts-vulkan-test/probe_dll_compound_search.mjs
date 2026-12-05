/** 原完整搜索的人工候选对照，比较片段、窗口、缓存及原查询顺序。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { searchNativeCompound } from './native_compound_search.mjs';
async function main() {
  const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原搜索 DLL 指纹不符');
  const directory=fs.mkdtempSync(path.join(project,'.cache/dll-search-')),exe=path.join(directory,'search-reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-compound-search-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0){fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原搜索探针编译失败');}
  const cases=[],words=['a','foobarish','foobarly','helloworld','abcdefghijklmno'];let seed=0x20261205;
  const random=maximum=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%maximum;};
  for(let i=0;i<300;i++)words.push(Array.from({length:1+random(32)},()=>String.fromCharCode(97+random(26))).join(''));
  for(const text of words)for(let profile=0;profile<6;profile++)for(let scoring=0;scoring<2;scoring++)cases.push({text,minimum:1+random(6),maximumLongParts:random(4),profile,scoring,seed:random(1024)});
  const input=cases.map(sample=>[sample.minimum,sample.maximumLongParts,sample.scoring,sample.seed,sample.profile,sample.text].join(' ')).join('\n')+'\n',toWine=file=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false,pipeError=false;
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原搜索参考超时')),60000);
    child.on('error',()=>finish(new Error('原搜索 Wine 不可用')));child.stdin.on('error',()=>{pipeError=true;});child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{content+=chunk;if(content.length>32*1024*1024)finish(new Error('原搜索输出过大'));});
    child.on('close',status=>finish(status===0&&!pipeError?null:new Error('原搜索调用失败，状态 '+status)));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原搜索输出不完整');
  const mismatches=[];let parts=0,queries=0;
  const hex=text=>Buffer.from(text).toString('hex')||'-';
  const bits=value=>{const bytes=Buffer.alloc(8);bytes.writeDoubleLE(value);return bytes.readBigUInt64LE().toString(16).padStart(16,'0');};
  for(let i=0;i<cases.length;i++) {
    const sample=cases[i],tokens=rows[i].split(' '),status=Number(tokens.shift()),count=Number(tokens.shift()),queryCount=Number(tokens.shift()),expectedParts=tokens.splice(0,count);
    if(status!==0||!Number.isInteger(count)||count<1||count>128||!Number.isInteger(queryCount)||queryCount!==tokens.length||queryCount>8192)throw new Error('原搜索输出格式无效');
    const check=(text,before,mode,oldScore)=>{
      let hash=sample.seed;for(const char of text)hash=(Math.imul(hash,33)+char.charCodeAt(0))>>>0;
      const status=[0,1,Number(hash%3!==0),Number(text.length<=4&&text.length>=2),Number(mode===1&&hash%2===0),Number(mode===2&&hash%5!==0)][sample.profile];
      return {status,after:before[2]?before:[hash%2,Number(hash%3===0),1+hash%3],score:status?(hash%7+1)/10:oldScore};
    };
    const actual=searchNativeCompound(sample.text,{check,minimum:sample.minimum,maximumLongParts:sample.maximumLongParts,scoring:Boolean(sample.scoring)});
    const actualParts=actual.parts.map(hex),actualQueries=actual.queries.map(query=>[query.mode,...query.before,bits(query.oldScore),hex(query.text)].join(','));parts+=count;queries+=queryCount;
    if(actual.status!==status||JSON.stringify(actualParts)!==JSON.stringify(expectedParts)||JSON.stringify(actualQueries)!==JSON.stringify(tokens))mismatches.push({sample,status,expectedParts,expectedQueries:tokens,actual:{parts:actualParts,queries:actualQueries}});
  }
  fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,parts,queries,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,parts,queries,mismatches:mismatches.length,scope:'人工候选的原完整搜索；入口与后处理未覆盖'}));
  if(mismatches.length){console.log(JSON.stringify({examples:mismatches.slice(0,3)}));process.exitCode=1;}

}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
