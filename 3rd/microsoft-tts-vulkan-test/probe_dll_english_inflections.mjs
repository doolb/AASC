/** 原 S/D 特殊追加隔离直接探针，独立模块不运行 Wine 或 DLL。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
import { loadNativeEnglishInflections } from './native_english_inflections.mjs';
async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url)), source = path.resolve(project,'../tts-server'), models = path.resolve(process.argv[2] || path.join(source,'models/extracted'));
  const dll = path.join(source,'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5') throw new Error('原特殊追加 DLL 指纹不符');
  const native = loadNativeEnglishInflections(models), definitions = loadLanguageResource(models,'MSTTSLocEnUS.dat','4b58a5296f5a4d4dbc817b524468fe8c','641b3f15ac812e4c8eab132a1aef81c3',65536);
  if (!native || !definitions) throw new Error('缺少原音素定义');
  const names = parseNativePhoneDefinitions(definitions), ids = [...names.keys()], byName = new Map([...names].map(([id,name])=>[name.toUpperCase(),id]));
  const directory = fs.mkdtempSync(path.join(project,'.cache/dll-inflections-')), exe = path.join(directory,'inflections-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc',['-O2','-Wall','-Wextra','-Werror','-o',exe,path.join(project,'dll-english-inflections-reference.c')],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
  if (build.status !== 0) throw new Error('原特殊追加探针编译失败');
  const cases = [], markers = ['-','&','-SIL-','1','2'].map((name)=>byName.get(name));
  if (markers.some((id)=>!id)) throw new Error('原末标记定义不完整');
  const add = (codes) => { for (const kind of ['S','D']) cases.push({kind,phones:String.fromCharCode(...codes)}); };
  add([]);
  for (const id of ids) { add([id]); for (const marker of markers) { add([id,marker]); add([marker,id,marker]); } add([id,...markers]); }
  let seed = 0x20261205;
  const random = (maximum) => {seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%maximum;};
  for (let i=0;i<2500;i++) add(Array.from({length:random(128)},()=>ids[random(ids.length)]));
  for (const id of ids) for (const length of [382,383,384]) add(Array(length).fill(id));
  const hex = (text)=>[...text].map(ch=>ch.charCodeAt(0).toString(16).padStart(4,'0')).join('')||'-';
  const input=cases.map(({kind,phones})=>(kind==='S'?0:1)+' '+hex(phones)).join('\n')+'\n';
  const toWine=(file)=>'Z:'+file.replace(/\//gu,'\\');
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('wine',[exe,toWine(dll),toWine(path.join(models,'MSTTSLocEnUS.dat'))],{cwd:path.join(source,'wine/bin'),env:{...process.env,WINEPREFIX:path.join(source,'wine/runtime/prefix'),WINEDEBUG:'-all'},stdio:['pipe','pipe','pipe']});
    let content='',settled=false;
    const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(content);};
    const timer=setTimeout(()=>finish(new Error('原特殊追加参考超时')),60000);
    child.on('error',()=>finish(new Error('原特殊追加 Wine 不可用')));child.stdin.on('error',()=>finish(new Error('原特殊追加通信失败')));child.stderr.on('data',()=>{});child.stdout.setEncoding('utf8');
    child.stdout.on('data',(chunk)=>{content+=chunk;if(content.length>16*1024*1024)finish(new Error('原特殊追加输出过大'));});
    child.on('close',(status)=>finish(status===0?null:new Error('原特殊追加调用失败')));child.stdin.end(input);
  });
  const rows=output.replace(/\r/gu,'').trimEnd().split('\n');if(rows.length!==cases.length)throw new Error('原特殊追加输出不完整');
  let mismatches=0;const examples=[];
  for(let i=0;i<cases.length;i++){
    const match=/^(\d+) (\d+) (-|[0-9a-f]+)$/u.exec(rows[i]);if(!match||match[3]!=='-'&&match[3].length%4)throw new Error('原特殊追加输出格式无效');
    const sample=cases[i],actual=native.append(sample.phones,sample.kind),last=native.last(sample.phones);
    if(actual.status!==Number(match[1])||last!==Number(match[2])||hex(actual.phones)!==match[3]){mismatches++;if(examples.length<4)examples.push({kind:sample.kind,length:sample.phones.length,last,expectedLast:Number(match[2]),status:actual.status,expectedStatus:Number(match[1])});}
  }
  console.log(JSON.stringify({cases:cases.length,mismatches,scope:'原末音素与S/D特殊追加；上层词形状态机未覆盖'}));if(mismatches){console.log(JSON.stringify({examples}));process.exitCode=1;}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
