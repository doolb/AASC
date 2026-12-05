/** 人工片段对照原分解入口、短段合并与最终验证，不加载模型和授权。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createNativeCompoundSegment } from './native_compound_segment.mjs';
async function main() {
  const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原分解 DLL 指纹不符');
  const directory=fs.mkdtempSync(path.join(project,'.cache/dll-segment-')),exe=path.join(directory,'segment-reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-compound-segment-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0){fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原分解探针编译失败');}
  const fixtures=[['abc','def'],['a','bc','def'],['ab','cde','fgh'],['ABC','DEF'],['Abc','Def'],['Abc','def'],['abc','DEF'],['a-b','def'],['foo_','bar'],["foo'",'bar'],['hello'],['abcdefg','hijklmnopqr'],['AB','CD','EF'],['ab','cd','ef']];let seed=0x20261205;
  const random=maximum=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%maximum;};
  for(let i=0;i<60;i++)fixtures.push(Array.from({length:1+random(6)},()=>Array.from({length:1+random(12)},()=>String.fromCharCode(97+random(26))).join('')));
  const cases=[];for(const parts of fixtures)for(let minimum=1;minimum<=4;minimum++)for(let maximumParts=1;maximumParts<=4;maximumParts++)for(let oracle=0;oracle<4;oracle++)for(let scoring=0;scoring<5;scoring++)cases.push({parts,minimum,maximumParts,oracle,scoring});
  const input=cases.map(sample=>[sample.minimum,sample.maximumParts,sample.oracle,sample.scoring,sample.parts.join(',')].join(' ')).join('\n')+'\n',toWine=file=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false,pipeError=false;
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原分解参考超时')),60000);
    child.on('error',()=>finish(new Error('原分解 Wine 不可用')));child.stdin.on('error',()=>{pipeError=true;});child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{content+=chunk;if(content.length>16*1024*1024)finish(new Error('原分解输出过大'));});
    child.on('close',status=>finish(status===0&&!pipeError?null:new Error('原分解调用失败，状态 '+status)));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原分解输出不完整');
  const mismatches=[];let passed=0,searched=0;
  for(let i=0;i<cases.length;i++) {
    const sample=cases[i],tokens=rows[i].split(' '),status=Number(tokens.shift()),count=Number(tokens.shift()),called=Number(tokens.shift());
    if(![0,1].includes(status)||!Number.isInteger(count)||count!==tokens.length||count>128||![0,1].includes(called))throw new Error('原分解输出格式无效');
    const expectedParts=tokens.map(token=>Buffer.from(token,'hex').toString('ascii'));let calls=0;
    const lookup=text=>{let hash=0;for(const char of text)hash=(Math.imul(hash,33)+char.charCodeAt(0))>>>0;return{status:[0,1,Number(hash%3===0),-2147467259][sample.oracle]};};
    const score=sample.scoring?()=>({status:sample.scoring===4?-2147467259:0,score:sample.scoring===1?0.5:sample.scoring===2?0.97:1.2}):null;
    const native=createNativeCompoundSegment({search:()=>{calls++;return{status:0,parts:sample.parts};},lookup,score,minimum:sample.minimum,maximumParts:sample.maximumParts});
    const actual=native.segment(sample.parts.join(''));passed+=Number(status===0);searched+=called;
    if(actual.status!==status||calls!==called||JSON.stringify(actual.parts)!==JSON.stringify(expectedParts))mismatches.push({sample,status,expectedParts,called,actual,calls});
  }
  fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,passed,searched,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,passed,searched,mismatches:mismatches.length,scope:'人工片段的原入口、合并及最终验证；完整发音未覆盖'}));
  if(mismatches.length){console.log(JSON.stringify({examples:mismatches.slice(0,3)}));process.exitCode=1;}

}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
