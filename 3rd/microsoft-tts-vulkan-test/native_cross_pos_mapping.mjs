/** 从本机原语言资源内存恢复英文到中文的词性编号转换。 */
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativeTnNetwork} from './native_tn_network.mjs';
const TYPE='3caa58771fb09e4583793884189aa909',INSTANCE='01078deafdb34642983625c15b96230d';
const invalid=()=>new Error('原跨语言词性映射资源或输入无效');
export function createNativeCrossPosMapping(pairs){
  if(!Array.isArray(pairs)||!pairs.length||pairs.length>255)throw invalid();
  const map=new Map();
  for(const pair of pairs){
    if(!Array.isArray(pair)||pair.length!==2||pair.some((value)=>!Number.isInteger(value)||value<1||value>255)||map.has(pair[0]))throw invalid();
    map.set(pair[0],pair[1]);
  }
  return Object.freeze({size:map.size,convert(code){
    if(!Number.isInteger(code)||code<0||code>255)throw invalid();
    if(code===0)return {status:0x80070057,value:null};
    return map.has(code)?{status:0,value:map.get(code)}:{status:0x80004005,value:0};
  }});
}
export function parseNativeCrossPosMapping(bytes){
  const n=parseNativeTnNetwork(bytes,'ZhCN',{expectedVersion:0});
  const found=Array.from({length:n.counts[0]},(_,index)=>({index,...n.ruleOutput(index)})).filter((rule)=>rule.name==='POSConvertion_EnUS2ZhCN'&&rule.scope==='Native');
  if(found.length!==1||n.stateCount(found[0].index)!==1)throw invalid();
  const rule=found[0].index,inputs=[...new Set(n.literalInputs(rule,0))],pairs=[];
  if(!inputs.length||inputs.length>255)throw invalid();
  for(const input of inputs){
    if(input.length!==1||input.charCodeAt(0)<0x1001||input.charCodeAt(0)>0x10ff)throw invalid();
    const entries=n.matchLiterals(rule,0,input).entries;if(!entries.length)throw invalid();
    for(const entry of entries){
      if(entry.consumed!==1||entry.target!==65535||entry.cost!==1)throw invalid();
      const group=n.outputGroupForArc(rule,entry.arc),items=n.listAt(n.record(3,group).readUInt32LE(0));if(items.length!==1)throw invalid();
      const item=n.record(4,items[0]);
      if(item.readUInt32LE(0)!==0||item.readUInt32LE(4)!==1||item.readUInt16LE(20)!==1||item.readUInt32LE(24)!==0xffffffff)throw invalid();
      const output=n.outputGroup(group,input,0,1);
      if(output.type!==0||output.children.length||output.attributes.length||output.text.length!==1||output.text.charCodeAt(0)<0x1001||output.text.charCodeAt(0)>0x10ff)throw invalid();
      // 原转换器读取网络时反向使用弧，允许多个英文词性指向同一中文词性。
      pairs.push([output.text.charCodeAt(0)-0x1000,input.charCodeAt(0)-0x1000]);
    }
  }
  return createNativeCrossPosMapping(pairs);
}
export function loadNativeCrossPosMapping(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocZhCN.dat',TYPE,INSTANCE,1024*1024);
  return bytes?parseNativeCrossPosMapping(bytes):null;
}
