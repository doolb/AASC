/** 人工配置对照原候选全部缓存模式及查询/评分错误；不加载模型或授权。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createNativeCompoundCandidate } from './native_compound_candidate.mjs';
async function main() {
  const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原候选 DLL 指纹不符');
  const directory=fs.mkdtempSync(path.join(project,'.cache/dll-candidate-')),exe=path.join(directory,'candidate-reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-compound-candidate-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0){fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原候选探针编译失败');}
  const words=['','cat','cats','CATS','fooer','barly','foobared','x'.repeat(17)],cases=[];
  for(const text of words)for(let first=0;first<2;first++)for(let second=0;second<2;second++)for(let state=0;state<5;state++)for(let mode=0;mode<3;mode++)for(let oracle=0;oracle<6;oracle++)for(let lists=0;lists<3;lists++)for(let scoring=0;scoring<6;scoring++)cases.push({text,before:[first,second,state],mode,oracle,lists,scoring});
  const input=cases.map(sample=>[...sample.before,sample.mode,sample.oracle,sample.lists,sample.scoring,Buffer.from(sample.text).toString('hex')||'-'].join(' ')).join('\n')+'\n',toWine=file=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false,pipeError=false;
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原候选参考超时')),60000);
    child.on('error',()=>finish(new Error('原候选 Wine 不可用')));child.stdin.on('error',()=>{pipeError=true;});child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{content+=chunk;if(content.length>16*1024*1024)finish(new Error('原候选输出过大'));});
    child.on('close',status=>finish(status===0&&!pipeError?null:new Error('原候选调用失败，状态 '+status)));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原候选输出不完整');
  const mismatches=[];let passed=0,queries=0;
  for(let i=0;i<cases.length;i++) {
    const sample=cases[i],tokens=rows[i].split(' '),status=Number(tokens.shift()),after=tokens.splice(0,3).map(Number),bits=tokens.shift(),count=Number(tokens.shift());
    if(![0,1].includes(status)||after.some(value=>!Number.isInteger(value)||value<0)||!/^[0-9a-f]{16}$/u.test(bits)||!Number.isInteger(count)||count!==tokens.length||count>32||tokens.some(token=>token!=='-'&&!/^(?:[0-9a-f]{2})+$/u.test(token)))throw new Error('原候选输出格式无效');
    const bytes=Buffer.alloc(8);bytes.writeBigUInt64LE(BigInt('0x'+bits));const score=bytes.readDoubleLE(),expectedQueries=tokens.map(token=>token==='-'?'':Buffer.from(token,'hex').toString('ascii'));let calls=0;
    const lookup=()=>{const index=calls++;return{status:[1,0,index?0:1,-2147467259,index>1?-2147467259:1,2][sample.oracle]};};
    const scores=sample.scoring?{lookup:()=>({status:sample.scoring===1?1:sample.scoring===5?-2147467259:0,score:sample.scoring===2?0.5:sample.scoring===3?0.97:1.1})}:null;
    const native=createNativeCompoundCandidate({lookup,scores,excluded:sample.lists===2?['cats']:[],suffixes:sample.lists?[['s','er','ly'],['ly','s','ed']]:[[],[]]});
    const actual=native.check(sample.text,sample.before,sample.mode,0.42),actualQueries=actual.queries.map(query=>query.word);
    passed+=status;queries+=count;
    if(actual.status!==status||JSON.stringify(actual.after)!==JSON.stringify(after)||!Object.is(actual.score,score)||JSON.stringify(actualQueries)!==JSON.stringify(expectedQueries))mismatches.push({sample,status,after,score,expectedQueries,actual});
  }
  fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,passed,queries,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,passed,queries,mismatches:mismatches.length,scope:'人工查询与评分的原候选组件；搜索未覆盖'}));
  if(mismatches.length){console.log(JSON.stringify({examples:mismatches.slice(0,3)}));process.exitCode=1;}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
