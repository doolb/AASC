/** 从固定公开标准文件生成旧版字符属性；不读取DLL、模型或采集结果。 */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';
const sources=Object.freeze([
 {name:'UnicodeData-3.0.0.txt',sha256:'f41d967bc458ee106f0c3948bfad71cd0860d96c49304e3fd02eaf2bbae4b6d9'},
 {name:'PropList-3.0.0.txt',sha256:'8d45653521335fa55522ab939465486255408d42bd299f944183f772a1ce3d34'}
]);
const invalid=()=>new Error('Unicode3.0公开属性输入无效或摘要不一致');
export function buildSentenceUnicode(unicodeData,propList){
 const texts=[unicodeData,propList].map((bytes,index)=>{
  if(!Buffer.isBuffer(bytes)||bytes.length>1024*1024||createHash('sha256').update(bytes).digest('hex')!==sources[index].sha256)throw invalid();return bytes.toString('utf8');
 });
 const upper=new Set(),lower=new Set();let first=null;
 const add=(code,category)=>{if(category==='Lu'||category==='Lt')upper.add(code);if(category==='Ll'||category==='Lt')lower.add(code);};
 for(const line of texts[0].trimEnd().split(/\r?\n/u)){
  const fields=line.split(';'),code=parseInt(fields[0],16);if(fields.length!==15||!Number.isInteger(code)||code<0||code>65535)throw invalid();
  if(fields[1].endsWith(', First>')){if(first)throw invalid();first={code,category:fields[2]};continue;}
  if(fields[1].endsWith(', Last>')){if(!first||first.code>=code||first.category!==fields[2])throw invalid();for(let at=first.code;at<=code;at++)add(at,first.category);first=null;continue;}
  if(first)throw invalid();add(code,fields[2]);
 }
 if(first)throw invalid();const properties=new Map();let active=null;
 for(const line of texts[1].split(/\r?\n/u)){
  const heading=/^Property dump for: 0x[0-9A-Fa-f]+ \((.+)\)$/u.exec(line);
  if(heading){active=new Set();if(properties.has(heading[1]))throw invalid();properties.set(heading[1],active);continue;}
  const range=/^([0-9A-F]{4})(?:\.\.([0-9A-F]{4}))?(?:\s|$)/u.exec(line);if(!range)continue;
  const start=parseInt(range[1],16),end=parseInt(range[2]??range[1],16);if(!active||start>end)throw invalid();for(let code=start;code<=end;code++)active.add(code);
 }
 const take=name=>{const value=properties.get(name);if(!value?.size)throw invalid();return value;};
 const ranges=set=>{const result=[];for(const code of [...set].sort((a,b)=>a-b)){if(result.at(-1)?.[1]===code-1)result.at(-1)[1]=code;else result.push([code,code]);}return result;};
 return {version:'3.0.0',sources:sources.map(item=>({...item,url:`https://www.unicode.org/Public/3.0-Update/${item.name}`})),
  upper:ranges(upper),lower:ranges(lower),alphabetic:ranges(new Set([...take('Alphabetic'),...take('Ideographic')])),digit:ranges(take('Decimal Digit')),space:ranges(take('White space'))};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  if(process.argv.length!==4)throw invalid();const result=buildSentenceUnicode(...process.argv.slice(2).map(file=>fs.readFileSync(file)));
  const output=path.join(path.dirname(fileURLToPath(import.meta.url)),'data/unicode-3-sentence-properties.json');fs.writeFileSync(output,JSON.stringify(result)+'\n');
  console.log(JSON.stringify({version:result.version,rangeCounts:Object.fromEntries(['upper','lower','alphabetic','digit','space'].map(name=>[name,result[name].length]))}));
 }catch(error){console.error(error.message);process.exitCode=1;}
}
