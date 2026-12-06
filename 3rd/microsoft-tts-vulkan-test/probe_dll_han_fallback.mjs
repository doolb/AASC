/** 固定原2132ac人工词典对照；只用于隔离参考。 */
import path from 'node:path';
import {loadNativePhoneConverter} from './native_phone_converter.mjs';
import {segmentNativeHanPronunciation} from './native_han_lexical_fallback.mjs';
export async function probeHanFallback(exe,dll,directory,{runProbe,randomGenerator}={}){
  const converter=loadNativePhoneConverter(directory,'ZhCN'),separator=converter.entries.find(entry=>entry.name==='-')?.id;
  const phone=converter.entries.find(entry=>entry.name==='A_H')?.id,random=randomGenerator(),cases=[];
  if(!separator||!phone)throw new Error('原中文音素缺失');
  const text='甲乙丙丁';
  for(const capacity of [0,1,2,3,4,5,6,7,8,384])for(const entries of [[],[['甲乙',0,[phone]],['丙丁',0,[phone]]],[['甲乙丙丁',0,[]]],[['甲乙丙',0,[phone]],['丁',0,[phone]]],[['乙',0,[phone]]],[['甲乙丙丁',0x80004005,[]]],[['甲',0,[phone]],['乙丙丁',0,[phone]]]])cases.push({text,capacity,entries});
  for(let trial=0;trial<512;trial++){
    const value=Array.from({length:1+random(12)},()=>text[random(text.length)]).join(''),entries=new Map();
    for(let index=0;index<1+random(12);index++){
      const start=random(value.length),end=start+1+random(value.length-start),part=value.slice(start,end);
      entries.set(part,[part,0,Array.from({length:random(6)},()=>phone)]);
    }
    cases.push({text:value,capacity:[0,1,2,3,4,8,16,384][random(8)],entries:[...entries.values()]});
  }
  for(const capacity of [0,1,383,384,385])cases.push({text:'甲乙',capacity,entries:[['甲',0,Array(383).fill(phone)],['乙',0,[phone]]]});
  cases.push({text:'',capacity:384,entries:[]});
  const codes=text=>Array.from({length:text.length},(_,index)=>text.charCodeAt(index));
  const input=cases.map(item=>[item.text.length,item.capacity,item.entries.length,...codes(item.text),...item.entries.flatMap(([text,status,ids])=>[text.length,status|0,ids.length,...codes(text),...ids])].join(' ')).join('\n')+'\n';
  const started=performance.now(),output=await runProbe(exe,dll,path.join(directory,'MSTTSLocZhCN.dat'),input,['han-fallback']);
  const lines=output.trim().split('\n');if(lines.length!==cases.length)throw new Error('原中文回退参考数量不完整');
  const mismatches=[];
  for(let index=0;index<cases.length;index++){
    const item=cases[index],dictionary=new Map(item.entries.map(([text,status,ids])=>[text,{status,ids:status?null:ids}]));
    const actual=segmentNativeHanPronunciation(item.text,{separator,secondaryBoundary:1,capacity:item.capacity,query:text=>dictionary.get(text)??{status:0x80048017,ids:null}}),reference=JSON.parse(lines[index]);
    if(actual.status!==reference.status||JSON.stringify(actual.ids)!==JSON.stringify(reference.ids)||JSON.stringify(actual.queries.map(query=>codes(query.text)))!==JSON.stringify(reference.queries))mismatches.push({index,item,actual,reference});
  }
  return {cases:cases.length,matched:cases.length-mismatches.length,mismatches,elapsedMs:performance.now()-started,scope:'普通中文、空scope的原2132ac；人工词典首候选、最长前缀、跳过缺字、错误与容量；完整提供器未覆盖'};
}
