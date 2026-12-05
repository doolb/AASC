/** 原规则应用直接对照：人工属性覆盖多候选、多规则与全部32类别。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
import { loadNativeEnglishInflections } from './native_english_inflections.mjs';
import { loadNativeEnglishMorphologyRules } from './native_english_morphology_rules.mjs';
import { applyNativeCompoundRules } from './native_compound_apply.mjs';
async function main() {
  const project=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(project,'../tts-server'),models=path.resolve(process.argv[2]||path.join(source,'models/extracted'));
  const dll=path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if(createHash('sha256').update(fs.readFileSync(dll)).digest('hex')!=='83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5')throw new Error('原规则应用 DLL 指纹不符');
  const inflections=loadNativeEnglishInflections(models),loaded=loadNativeEnglishMorphologyRules(models),definitions=loadLanguageResource(models,'MSTTSLocEnUS.dat','4b58a5296f5a4d4dbc817b524468fe8c','641b3f15ac812e4c8eab132a1aef81c3',65536);
  if(!inflections||!loaded||!definitions)throw new Error('缺少原规则应用语言定义');
  const rules=loaded.map(rule=>({...rule,transitions:[{from:1,to:1},{from:2,to:2}]})),ids=[...parseNativePhoneDefinitions(definitions).keys()];
  const directory=fs.mkdtempSync(path.join(project,'.cache/dll-apply-')),exe=path.join(directory,'apply-reference.exe');
  const build=spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-compound-apply-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if(build.status!==0){fs.writeFileSync(path.join(directory,'compile-error.txt'),build.stderr||'');throw new Error('原规则应用探针编译失败');}
  const cases=[];
  for(let kind=0;kind<32;kind++)for(const id of ids)for(let profile=0;profile<5;profile++)cases.push({kinds:[kind],profile,phones:String.fromCharCode(id)});
  let seed=0x20261205;const random=maximum=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%maximum;};
  for(let i=0;i<5000;i++)cases.push({kinds:Array.from({length:2+random(3)},()=>random(32)),profile:random(5),phones:String.fromCharCode(...Array.from({length:1+random(48)},()=>ids[random(ids.length)]))});
  const hex=text=>[...text].map(ch=>ch.charCodeAt(0).toString(16).padStart(4,'0')).join('');
  const input=cases.map(sample=>sample.profile+' '+sample.kinds.join(',')+' '+hex(sample.phones)).join('\n')+'\n',toWine=file=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll),toWine(path.join(models,'MSTTSLocEnUS.dat'))],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false;
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原规则应用参考超时')),60000);
    child.on('error',()=>finish(new Error('原规则应用 Wine 不可用')));child.stdin.on('error',()=>finish(new Error('原规则应用通信失败')));child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{content+=chunk;if(content.length>16*1024*1024)finish(new Error('原规则应用输出过大'));});
    child.on('close',status=>finish(status===0?null:new Error('原规则应用调用失败')));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原规则应用输出不完整');
  const profiles=[[1],[2,1],[8,9],[1,1],[8,1]],mismatches=[];let fallback=0,multi=0;
  for(let i=0;i<cases.length;i++){
    const sample=cases[i],tokens=rows[i].split(' '),status=Number(tokens.shift()),count=Number(tokens.shift());
    if(!Number.isInteger(status)||!Number.isInteger(count)||count!==tokens.length||count>5||tokens.some(token=>!/^\d+:(?:[0-9a-f]{4})+$/u.test(token)))throw new Error('原规则应用输出格式无效');
    const expected=tokens.map(token=>{const [attribute,phones]=token.split(':');return{attribute:Number(attribute),hex:phones};});
    const roots=profiles[sample.profile].map((attribute,index)=>({attribute,phones:index?[...sample.phones].reverse().join(''):sample.phones}));
    const actual=applyNativeCompoundRules(roots,sample.kinds,rules,inflections),values=actual.outputs.map(item=>({attribute:item.attribute,hex:hex(item.phones)}));
    if(actual.fallback)fallback++;if(sample.kinds.length>1)multi++;
    if(status!==actual.status||JSON.stringify(expected)!==JSON.stringify(values))mismatches.push({sample:{...sample,phones:hex(sample.phones)},status,expected,actual:{...actual,outputs:values}});
  }
  fs.writeFileSync(path.join(directory,'comparison.json'),JSON.stringify({cases:cases.length,multi,fallback,mismatches},null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,multi,fallback,mismatches:mismatches.length,scope:'人工属性的原规则应用；完整词形搜索未覆盖'}));
  if(mismatches.length){console.log(JSON.stringify({examples:mismatches.slice(0,3)}));process.exitCode=1;}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
