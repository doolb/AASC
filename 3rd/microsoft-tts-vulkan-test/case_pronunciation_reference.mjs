/** 验证隔离大小写发音追踪的结束清单及字段边界。 */
import fs from 'node:fs';
import path from 'node:path';
const invalid=()=>new Error('原大小写发音追踪无效或不完整');
const decode=(hex)=>{
  if(typeof hex!=='string'||hex.length%4||hex.length>4096||!/^[0-9a-f]*$/u.test(hex))throw invalid();
  let text='';for(let i=0;i<hex.length;i+=4){const code=parseInt(hex.slice(i,i+4),16);if(!code)throw invalid();text+=String.fromCharCode(code);}return text;
};
export function parseCasePronunciationTrace(raw,count){
  if(typeof raw!=='string'||!Number.isInteger(count)||count<0||count>65536||raw.length>8*1024*1024)throw invalid();
  if(count===0){if(raw!=='')throw invalid();return [];}
  if(!raw.endsWith('\n'))throw invalid();const lines=raw.replace(/\r\n/gu,'\n').slice(0,-1).split('\n');if(lines.length!==count)throw invalid();
  return lines.map((line)=>{
    const m=/^call=([0-9]|1[0-9]|2[0-4]) status=(-?\d+) flags=(\d+) lex=(-?\d+) auxiliary=(-?\d+) caller=(-?\d+) rules=(-?\d+) text=([0-9a-f]*) scope=([0-9a-f]*) phones=([0-9a-f]*) sample=([0-9a-f]*)$/u.exec(line);if(!m)throw invalid();
    const [call,status,flags,lex,auxiliary,caller,rules]=m.slice(1,8).map(Number);
    if(!Number.isInteger(status)||status< -2147483648||status>2147483647||!Number.isInteger(flags)||flags<0||flags>0xffffffff||
      ![lex,auxiliary,caller].every((n)=>Number.isInteger(n)&&n>=-1&&n<0x5b0000))throw invalid();
    if(!Number.isInteger(rules)||rules< -1||rules>65535||![4,5,6,9].includes(call)&&rules!==-1||call===9&&![0,1].includes(rules))throw invalid();
    const phoneText=decode(m[10]);if(phoneText.length>384||call<3&&phoneText.length||call>=3&&call!==8&&status!==0&&phoneText.length||[8,9].includes(call)&&decode(m[9]).length>384||call===9&&phoneText.length)throw invalid();
    if(call===15){const text=decode(m[8]),scope=decode(m[9]);if(!text||!scope||scope.split(' ').some(part=>!part)||scope.replace(/ /gu,'')!==text||auxiliary!==0x0df6f0||flags<1||flags>384||status===0&&!phoneText)throw invalid();}
    if(call===16&&(flags>65535||lex!==-1||auxiliary!==-1||m[8]||m[9])||call===17&&(flags!==0||lex!==-1||auxiliary!==-1||m[8]||m[9])||call===18&&(lex<0||auxiliary<0))throw invalid();
    if(call===19){
      if(flags>27||!m[8]||phoneText.length)throw invalid();
      const value=decode(m[9]);
      if(status===0){
        if(![0,1].includes(lex)||![0,1].includes(auxiliary)||lex===0&&(auxiliary!==1||!/^(0|[1-9]\d*)$/u.test(value)||Number(value)>0xffffffff)||lex===1&&auxiliary===0&&value.length)throw invalid();
      }else if(lex!==-1||auxiliary!==-1||value.length)throw invalid();
    }
    if(call===20&&(status!==0||flags>1||![0,1].includes(lex)||auxiliary!==-1||caller!==0x12ceb5||m[8]||decode(m[9]).length>384))throw invalid();
    if(call===21&&(!m[8]||!m[9]||decode(m[9]).length>384||flags>30||lex<0||lex>30||auxiliary!==-1))throw invalid();
    if(call===22&&(flags!==65535||auxiliary!==2052||caller!==0x21354e||!m[8]||m[9]))throw invalid();
    if([23,24].includes(call)&&(status!==0||flags>65535||lex<0||lex>3||auxiliary<0||auxiliary>256||!m[8]||phoneText.length!==auxiliary||decode(m[9]).length>256))throw invalid();
    const sample=m[11];if(call===9||call===13){const method=sample.slice(0,8);if(sample.length!==(call===9?8:40)||parseInt(method,16)>=0x5b0000&&method!=='ffffffff')throw invalid();}
    else if(sample.length!==0&&(call!==5||sample.length!==80||rules<2))throw invalid();
    const phones=Array.from({length:phoneText.length},(_,i)=>phoneText.charCodeAt(i));
    return {call,status,flags,lex,auxiliary,caller,rules,text:decode(m[8]),scope:decode(m[9]),phones,sample};
  });
}
export function readCasePronunciationReference(directory){
  const manifest=JSON.parse(fs.readFileSync(path.join(directory,'capture-complete.json'),'utf8')),trace=manifest.casePronunciationTrace;
  if(!trace||!Number.isInteger(trace.calls)||trace.calls<0||trace.calls>65536||trace.saved!==trace.calls||trace.failed!==0)throw invalid();
  const file=path.join(directory,'case-pronunciation-trace.txt');
  if(trace.calls===0){if(fs.existsSync(file))throw invalid();return [];}
  const stat=fs.statSync(file);if(!stat.isFile()||stat.size<1||stat.size>8*1024*1024)throw invalid();
  return parseCasePronunciationTrace(fs.readFileSync(file,'utf8'),trace.calls);
}
