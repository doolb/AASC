/** 原0f0350/0f2100/0f2284的本地声学标点资源及连续消费；不读取DLL或参考。 */
import fs from'node:fs';import path from'node:path';
import{isNativeSentenceCrtSpace}from'./native_sentence_character.mjs';
const invalid=()=>new Error('原声学标点输入或资源未覆盖');
const trim=text=>{let start=0,end=text.length;while(start<end&&isNativeSentenceCrtSpace(text.charCodeAt(start)))start++;while(end>start&&isNativeSentenceCrtSpace(text.charCodeAt(end-1)))end--;return text.slice(start,end);};
export function parseNativeAcousticPunctuation(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length>1024*1024||bytes.includes(0))throw invalid();
 const table=[];let start=0;
 for(let end=0;end<=bytes.length;end++){
  if(end<bytes.length&&bytes[end]!==10)continue;
  let line=bytes.subarray(start,end);start=end+1;if(end<bytes.length&&line.at(-1)===13)line=line.subarray(0,line.length-1);
  // 原每行仅检查首字节EF便删除前三字节，不能改成只识别完整UTF-8 BOM。
  if(line[0]===0xef)line=line.subarray(3);
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(line);}catch{throw invalid();}
  const tokens=text.split(' ').filter(value=>value.length);if(!tokens.length)continue;
  const input=trim(tokens[0]),output=trim('punc'+(tokens[1]??tokens[0]));
  const number=tokens[2]?.match(/^[\t\r\n\v\f ]*([+-]?\d+)/u);
  let priority=tokens[2]===undefined?99:number?Number(number[1]):0;
  if(!Number.isInteger(priority)||priority<-2147483648||priority>2147483647||input.length>1024||output.length>1024||table.length>=1024)throw invalid();
  table.push(Object.freeze({input,output,priority}));
 }
 return Object.freeze(table);
}
export function createNativeAcousticPunctuation(table){
 if(!Array.isArray(table)||table.length>1024||table.some(row=>!row||typeof row.input!=='string'||typeof row.output!=='string'||row.input.length>1024||row.output.length>1024||row.input.includes('\0')||row.output.includes('\0')||!Number.isInteger(row.priority)||row.priority<-2147483648||row.priority>2147483647))throw invalid();
 const rows=Object.freeze(table.map(row=>Object.freeze({...row})));
 const map=text=>{
  if(typeof text!=='string'||text.length>1024||text.includes('\0'))throw invalid();
  const selected=rows.find(row=>row.input===text);
  return Object.freeze({output:rows.length?selected?.output??'':'punc'+text,priority:rows.length?selected?.priority??99:99});
 };
 return Object.freeze({table:rows,map,consume(words,start){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(start)||start<0||start>=words.length)throw invalid();
  const first=map(words[start]?.text);let output=first.output,end=start;
  while(end+1<words.length&&words[end+1]?.kind===1){
   end++;const next=map(words[end].text);
   // 原始首项与各后项比较，不累计更新priority，也不保留中间最优项。
   output=next.priority<=first.priority?next.output:first.output;
  }
  return Object.freeze({output,end});
 }});
}
export function loadNativeAcousticPunctuation(directory){
 return createNativeAcousticPunctuation(parseNativeAcousticPunctuation(fs.readFileSync(path.join(directory,'punc.txt'))));
}
