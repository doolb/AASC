/** 原语言前端至后端音素映射；资源只在内存读取，不使用 DLL。 */
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativeTnNetwork} from './native_tn_network.mjs';
const TYPE='5bb4a3fe01e9f1408e0b20e5466aa361',INSTANCE='01078deafdb34642983625c15b96230d';
const invalid=()=>new Error('原音素映射资源或输入无效');
const BAD_ARGUMENT=0x80070057,NO_MAPPING=0x80004005;
/** 创建有界单码元映射；复制输入，避免外部修改影响已验证映射。 */
export function createNativePhoneMapping(pairs){
  if(!Array.isArray(pairs)||!pairs.length||pairs.length>255)throw invalid();const map=new Map();
  for(const pair of pairs){
    if(!Array.isArray(pair)||pair.length!==2||!Number.isInteger(pair[0])||pair[0]<1||pair[0]>255||
      !Number.isInteger(pair[1])||pair[1]<1||pair[1]>65535||map.has(pair[0]))throw invalid();
    map.set(pair[0],pair[1]);
  }
  return Object.freeze({size:map.size,convert(codes,capacity=385){
    if(!Array.isArray(codes)||codes.some((code)=>!Number.isInteger(code)||code<1||code>255)||!Number.isInteger(capacity)||capacity<0||capacity>4096)throw invalid();
    if(!codes.length||codes.length>384||capacity===0)return {status:BAD_ARGUMENT,ids:[],truncated:false};
    const ids=[];let truncated=false;for(const code of codes){
      if(!map.has(code))return {status:NO_MAPPING,ids,truncated};
      if(ids.length<capacity-1)ids.push(map.get(code));else truncated=true;
    }
    return {status:0,ids,truncated};
  }});
}
/** 从指定原规则提取已核验单字符键值；不导出或持久化资源内容。 */
export function parseNativePhoneMappingPairs(bytes,{language='Native'}={}){
  if(!['Native','en-US'].includes(language))throw invalid();
  const network=parseNativeTnNetwork(bytes,'ZhCN',{expectedVersion:0});
  const name=language==='Native'?'PhoneMapping_Frontend2Backend':'PhoneMapping_en-US';
  const matches=Array.from({length:network.counts[0]},(_,index)=>({index,...network.ruleOutput(index)}))
    .filter((rule)=>rule.name===name&&rule.scope===language);
  if(matches.length!==1||network.stateCount(matches[0].index)!==1)throw invalid();
  const rule=matches[0].index,inputs=network.literalInputs(rule,0),pairs=[];
  if(!inputs.length||inputs.length>255)throw invalid();
  for(const input of inputs){
    if(input.length!==1||input.charCodeAt(0)<0x1000)throw invalid();
    const found=network.matchLiterals(rule,0,input).entries;if(found.length!==1||found[0].consumed!==1||found[0].target!==65535)throw invalid();
    const group=network.outputGroupForArc(rule,found[0].arc),items=network.listAt(network.record(3,group).readUInt32LE(0));
    if(items.length!==1)throw invalid();const item=network.record(4,items[0]);
    if(item.readUInt32LE(0)!==0||item.readUInt32LE(4)!==1||item.readUInt16LE(20)===65535||item.readUInt32LE(24)!==0xffffffff)throw invalid();
    const output=network.outputGroup(group,input,0,1);
    if(output.type!==0||output.children.length!==0||output.text.length!==1||output.text.charCodeAt(0)<0x1000)throw invalid();
    const inputId=(input.charCodeAt(0)+0xf000)&0xffff,outputId=(output.text.charCodeAt(0)+0xf000)&0xffff;
    // Native 构建器反向使用弧；跨语言识别器按输入到输出使用。
    pairs.push(language==='Native'?[outputId,inputId]:[inputId,outputId]);
  }
  return pairs;
}
export function parseNativePhoneMapping(bytes){return createNativePhoneMapping(parseNativePhoneMappingPairs(bytes));}
export function loadNativePhoneMapping(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocZhCN.dat',TYPE,INSTANCE,1024*1024);
  return bytes?parseNativePhoneMapping(bytes):null;
}
