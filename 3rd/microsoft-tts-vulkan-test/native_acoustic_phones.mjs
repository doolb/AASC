/** 原0eff4c的实际声学词表解析；独立保留冒号strtok及有序首匹配语义。 */
import fs from'node:fs';import path from'node:path';
const invalid=()=>new Error('原声学词表格式无效或未覆盖');
export function parseNativeAcousticPhones(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length>1024*1024||bytes.includes(0))throw invalid();
 const rows=[];let start=0;
 for(let end=0;end<=bytes.length;end++){
  if(end<bytes.length&&bytes[end]!==10)continue;
  let line=bytes.subarray(start,end);start=end+1;if(end<bytes.length&&line.at(-1)===13)line=line.subarray(0,line.length-1);if(!line.length)continue;
  if(line[0]===0xef)line=line.subarray(3);
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(line);}catch{throw invalid();}
  if(!text)continue;const tokens=text.split(':').filter(value=>value.length);if(tokens.length<2)throw invalid();
  const name=tokens[0].replace(/[A-Z]/gu,char=>String.fromCharCode(char.charCodeAt(0)+32)),number=tokens[1].match(/^[\t\r\n\v\f ]*([+-]?\d+)/u),id=number?Number(number[1]):0;
  if(!name.length||name.length>1024||!Number.isInteger(id)||id<0||id>=192||rows.length>=1024)throw invalid();rows.push(Object.freeze({name,id}));
 }
 return Object.freeze(rows);
}
export function loadNativeAcousticPhones(directory){
 const rows=parseNativeAcousticPhones(fs.readFileSync(path.join(directory,'phones.txt'))),table=new Map();
 for(const row of rows)if(!table.has(row.name))table.set(row.name,row.id);
 return Object.freeze({rows,table});
}
