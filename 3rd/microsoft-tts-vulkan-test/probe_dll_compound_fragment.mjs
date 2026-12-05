/** 隔离原127478模式1；人工候选仅供控制流与容量对照，不进入独立运行时。 */
import fs from 'node:fs';import path from 'node:path';import{fileURLToPath}from'node:url';
import{createHash}from'node:crypto';import{spawn,spawnSync}from'node:child_process';
import{createNativeCompoundFragment}from'./native_compound_fragment.mjs';
async function main(){
  const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server');
  const dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原片段DLL指纹不符');
  const directory=fs.mkdtempSync(path.join(project,'.cache/dll-fragment-')),exe=path.join(directory,'reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-compound-fragment-reference.c'),'-lole32'],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0){fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原片段探针编译失败');}
  let seed=0x20261205;const random=max=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%max;};
  const cases=[],add=(length,capacity,count)=>{const phones=Array.from({length},()=>String.fromCharCode(1+random(255))).join('');for(let mode=0;mode<10;mode++)cases.push({mode,capacity,count,phones});};
  for(const length of [1,2,3,127,128,129,382,383,384])for(const capacity of [1,2,3,127,128,383,384])for(const count of [1,2,5])add(length,capacity,count);
  for(let i=0;i<500;i++)add(1+random(384),1+random(384),1+random(5));
  const hex=text=>Array.from(text,ch=>ch.charCodeAt(0).toString(16).padStart(4,'0')).join('')||'-';
  const input=cases.map(c=>[c.mode,c.capacity,c.count,hex(c.phones),'00ff0001'].join(' ')).join('\n')+'\n';
  const output=await new Promise((resolve,reject)=>{
    const toWine=file=>'Z:'+file.replace(/\//gu,'\\');
    const child=spawn('wine',[exe,toWine(dll)],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',done=false;const finish=error=>{if(done)return;done=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原片段参考超时')),60000);
    child.on('error',()=>finish(new Error('原片段Wine不可用')));child.stdin.on('error',()=>finish(new Error('原片段通信失败')));child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{content+=chunk;if(content.length>16*1024*1024)finish(new Error('原片段输出过大'));});
    child.on('close',status=>finish(status===0?null:new Error('原片段调用失败')));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原片段参考不完整');
  const mismatches=[];let successful=0,truncated=0;
  for(let i=0;i<cases.length;i++){
    const fields=rows[i].split(' '),status=Number(fields[0]),queries=Number(fields[1]),indexes=Number(fields[2]),sample=cases[i];
    if(fields.length!==4||!Number.isInteger(status)||!/^(-|(?:[0-9a-f]{4})+)$/u.test(fields[3]))throw new Error('原片段参考格式无效');
    let calls=0;const native=createNativeCompoundFragment({lookup:()=>{calls++;
      if([1,2,4].includes(sample.mode))return{status:sample.mode===1?-2147188713:-2147467259};
      const first=[5,6].includes(sample.mode)?{status:-2147467259}:sample.mode===7?{phones:null}:{phones:sample.mode===9?'':sample.phones};
      return{status:sample.mode===3?1:0,outputs:sample.mode===8?[]:[first,...Array.from({length:sample.count-1},()=>({phones:'\xff\x01'}))]};
    }}).prepare('sample',sample.capacity);
    const expectedIndexes=[0,3,5,6,7,9].includes(sample.mode)?1:0;
    if(native.status!==status||hex(native.phones)!==fields[3]||calls!==queries||indexes!==expectedIndexes)mismatches.push({sample,expected:rows[i],native,calls});
    successful+=Number(status===0);truncated+=Number(status===0&&sample.mode!==9&&sample.phones.length>=sample.capacity);
  }
  fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify({cases:cases.length,successful,truncated,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,successful,truncated,mismatches:mismatches.length,directory,scope:'人工候选的原模式1状态、索引0及容量复制；真实组合提供器另行对照'}));
  if(mismatches.length)process.exitCode=1;
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
