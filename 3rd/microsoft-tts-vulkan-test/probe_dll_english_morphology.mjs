/** 隔离对照原完整词形控制流；人工命中不代替实际词典和文本验收。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
import { loadNativeEnglishInflections } from './native_english_inflections.mjs';
import { loadNativeEnglishMorphologyRules } from './native_english_morphology_rules.mjs';
import { createNativeEnglishMorphology } from './native_english_morphology.mjs';
async function main() {
  const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),models=path.resolve(process.argv[2]||path.join(source,'models/extracted'));
  const dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原词形 DLL 指纹不符');
  const inflections=loadNativeEnglishInflections(models),loaded=loadNativeEnglishMorphologyRules(models),definitions=loadLanguageResource(models,'MSTTSLocEnUS.dat','4b58a5296f5a4d4dbc817b524468fe8c','641b3f15ac812e4c8eab132a1aef81c3',65536);
  if(!inflections||!loaded||!definitions)throw new Error('缺少原词形语言定义');
  const rules=loaded.map(rule=>({...rule,transitions:[{from:1,to:1}]})),phoneNames=parseNativePhoneDefinitions(definitions),byName=new Map([...phoneNames].map(([id,name])=>[name.toUpperCase(),id]));
  const phones=names=>names.split(' ').map(name=>{const id=byName.get(name);if(!id)throw new Error('人工发音定义缺失');return String.fromCharCode(id);}).join('');
  const variants=['K AE T S','T AX L','S IY IY IY','K AX L ER','K L L L','K T T D'].map(phones);
  const directory=fs.mkdtempSync(path.join(project,'.cache/dll-morphology-')),exe=path.join(directory,'morphology-reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-english-morphology-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0){fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原词形探针编译失败');}
  const suffixes=['er','est','ing','able','ible','ably','ibly','ically','ily','ly','y','ment','or','ness','less','icize','ize','iz','icism','icise','ism','ed',"'s",'s',"'",'age','hood','ful','like','wise','ish','ship','some'];
  const words=new Set(['cats','classes','tries','boxes','dying','happily','probably','logically','publicism','publicize','publicise','ss','yy','cat','ABC']);
  for(const stem of ['cat','foo','bel','happi','classes','doubb','assy','nove','abba','zigg','ww','xx'])for(const suffix of suffixes)words.add(stem+suffix);
  let seed=0x20261205;const random=maximum=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%maximum;};
  for(let i=0;i<1200;i++)words.add(['foo','qux','bar','happi','nove','zz','ABC'][random(7)]+Array.from({length:2+random(3)},()=>suffixes[random(suffixes.length)]).join(''));
  const cases=[];
  for(const word of words)for(const hit of [-1,0,1,2,3,5])cases.push({word,hit,status:hit===2&&random(4)===0?-2147467259:random(2),phones:variants[random(variants.length)]});
  const hex=text=>[...text].map(ch=>ch.charCodeAt(0).toString(16).padStart(4,'0')).join('');
  const input=cases.map(sample=>sample.hit+' '+sample.status+' '+sample.word+' '+hex(sample.phones)).join('\n')+'\n',toWine=file=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll),toWine(path.join(models,'MSTTSLocEnUS.dat'))],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false;
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原词形参考超时')),60000);
    child.on('error',()=>finish(new Error('原词形 Wine 不可用')));child.stdin.on('error',()=>finish(new Error('原词形通信失败')));child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{content+=chunk;if(content.length>16*1024*1024)finish(new Error('原词形输出过大'));});
    child.on('close',status=>finish(status===0?null:new Error('原词形调用失败')));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原词形输出不完整');
  const mismatches=[];let totalQueries=0,successes=0,errors=0;
  for(let i=0;i<cases.length;i++){
    const sample=cases[i],tokens=rows[i].split(' '),status=Number(tokens.shift()),count=Number(tokens.shift()),queryCount=Number(tokens.shift());
    if(!Number.isInteger(status)||!Number.isInteger(count)||count<0||count>5||!Number.isInteger(queryCount)||queryCount<0||queryCount>128||tokens.length!==count+queryCount)throw new Error('原词形输出格式无效');
    const expected=tokens.splice(0,count).map(token=>{if(!/^\d+:(?:[0-9a-f]{4})+$/u.test(token))throw new Error('原词形发音格式无效');const[attribute,value]=token.split(':');return{attribute:Number(attribute),hex:value};});
    if(tokens.some(token=>!/^(?:[0-9a-f]{2})+$/u.test(token)))throw new Error('原词形查询格式无效');
    const expectedQueries=tokens.map(token=>Buffer.from(token,'hex').toString('ascii'));let called=0;
    const native=createNativeEnglishMorphology({rules,inflections,phoneNames,lookup:()=>{const hit=called++===sample.hit;return{status:hit?sample.status:-2147188713,kept:hit&&sample.status>=0?[{attribute:1,phones:sample.phones}]:[]};}});
    const actual=native.derive(sample.word),values=actual.outputs.map(item=>({attribute:item.attribute,hex:hex(item.phones)})),queries=actual.queries.map(query=>query.word);
    totalQueries+=queryCount;if(status>=0)successes++;else if(status!==-2147188713)errors++;
    if(status!==actual.status||JSON.stringify(expected)!==JSON.stringify(values)||JSON.stringify(expectedQueries)!==JSON.stringify(queries))mismatches.push({sample:{...sample,phones:hex(sample.phones)},status,expected,expectedQueries,actual:{...actual,outputs:values}});
  }
  fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,totalQueries,successes,errors,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,totalQueries,successes,errors,mismatches:mismatches.length,scope:'人工词根的原词形控制流；真实词典和文本链未覆盖'}));
  if(mismatches.length){console.log(JSON.stringify({examples:mismatches.slice(0,4)}));process.exitCode=1;}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
