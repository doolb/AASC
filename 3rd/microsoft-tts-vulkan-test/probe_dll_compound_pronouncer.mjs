/** 原片段发音组合的人工对照，保留真实音素计数和追加。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
import { createNativeCompoundPronouncer } from './native_compound_pronouncer.mjs';
async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url)), source = path.resolve(project,'../tts-server'), models = path.resolve(process.argv[2] || path.join(source,'models/extracted'));
  const dll = path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5') throw new Error('原组合 DLL 指纹不符');
  const definitions = loadLanguageResource(models,'MSTTSLocEnUS.dat','4b58a5296f5a4d4dbc817b524468fe8c','641b3f15ac812e4c8eab132a1aef81c3',65536);
  if (!definitions) throw new Error('缺少原音素定义');
  const names=parseNativePhoneDefinitions(definitions),ids=[...names.keys()],flags=new Map();
  for(let index=0;index<names.size;index++)flags.set(definitions.readUInt16LE(8+index*52),definitions.readUInt32LE(8+index*52+48));
  const delimiter=[...names].find(([,name])=>name==='&')?.[0];if(!delimiter)throw new Error('原分隔定义缺失');
  const directory = fs.mkdtempSync(path.join(project,'.cache/dll-compose-')), exe = path.join(directory,'compose-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-compound-pronouncer-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if (build.status !== 0) { fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原组合探针编译失败'); }
  const cases=[];let seed=0x20261205;
  const random=maximum=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%maximum;};
  const add=(codes1,codes2,length1,length2)=>{for(let policy=0;policy<4;policy++)for(let pronunciation=0;pronunciation<4;pronunciation++)cases.push({phones:[String.fromCharCode(...codes1),String.fromCharCode(...codes2)],lengths:[length1,length2],policy,pronunciation});};
  for(const id of ids)for(const length of [1,6,32])add(Array(length).fill(id),[id],1,3);
  for(let i=0;i<500;i++)add(Array.from({length:1+random(128)},()=>ids[random(ids.length)]),Array.from({length:1+random(128)},()=>ids[random(ids.length)]),1+random(32),1+random(32));
  const hex=text=>[...text].map(ch=>ch.charCodeAt(0).toString(16).padStart(4,'0')).join('')||'-';
  const input=cases.map(sample=>[sample.policy,sample.pronunciation,sample.lengths[0],hex(sample.phones[0]),sample.lengths[1],hex(sample.phones[1])].join(' ')).join('\n')+'\n';
  const toWine=(file)=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll),toWine(path.join(models,'MSTTSLocEnUS.dat'))],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false;
    const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原组合参考超时')),60000);
    child.on('error',()=>finish(new Error('原组合 Wine 不可用')));child.stdin.on('error',()=>finish(new Error('原组合通信失败')));child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',(chunk)=>{content+=chunk;if(content.length>16*1024*1024)finish(new Error('原组合输出过大'));});
    child.on('close',(status)=>finish(status===0?null:new Error('原组合调用失败')));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原组合输出不完整');
  const mismatches=[];let passed=0;
  for(let i=0;i<cases.length;i++) {
    const tokens=rows[i].split(' '),status=Number(tokens[0]),pronounced=Number(tokens[1]),filtered=Number(tokens[2]),expected=tokens[3];
    if(tokens.length!==4||!Number.isInteger(status)||!Number.isInteger(pronounced)||!Number.isInteger(filtered)||!/^(-|(?:[0-9a-f]{4})+)$/u.test(expected))throw new Error('原组合输出格式无效');
    const sample=cases[i],parts=sample.lengths.map(length=>'a'.repeat(length));let count=0,filters=0;
    const pronounce=()=>{const index=count++,status=sample.pronunciation===1&&!index||sample.pronunciation===2&&index?1:sample.pronunciation===3&&index?-2147467259:0;return{status,phones:status===0?sample.phones[index]:''};};
    const selector=sample.policy?{select:()=>{const index=filters++;return sample.policy===2||sample.policy===3&&index?0:1;}}:null;
    const native=createNativeCompoundPronouncer({segment:()=>({status:0,parts}),pronounce,selector,flags,delimiter});
    const actual=native.prepare(parts.join('')),value=hex(String.fromCharCode(...actual.phones));passed+=Number(status===0);
    if(actual.status!==status||count!==pronounced||filters!==filtered||value!==expected)mismatches.push({sample:{...sample,phones:sample.phones.map(hex)},status,pronounced,filtered,expected,actual:{...actual,phones:value},count,filters});
  }
  fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,passed,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,passed,mismatches:mismatches.length,scope:'人工发音/筛选的原片段组合；真实词典选择需另验收'}));
  if(mismatches.length){console.log(JSON.stringify({examples:mismatches.slice(0,3)}));process.exitCode=1;}

}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
