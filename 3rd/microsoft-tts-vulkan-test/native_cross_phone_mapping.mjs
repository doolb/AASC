/** 晓晓中文资源中的 en-US 到后端音素转换；不加载 DLL 或导出资源。 */
import {loadLanguageResource} from './language_resources.mjs';import {parseNativePhoneMappingPairs} from './native_phone_mapping.mjs';
const TYPE='5bb4a3fe01e9f1408e0b20e5466aa361',INSTANCE='01078deafdb34642983625c15b96230d';
const invalid=()=>new Error('原跨语言音素映射资源或输入无效');
const BAD_ARGUMENT=0x80070057,INSUFFICIENT_BUFFER=0x8007007a;
export function createNativeCrossPhoneMapping(pairs){
  if(!Array.isArray(pairs)||!pairs.length||pairs.length>255)throw invalid();const map=new Map();
  for(const pair of pairs){if(!Array.isArray(pair)||pair.length!==2||!Number.isInteger(pair[0])||pair[0]<1||pair[0]>255||!Number.isInteger(pair[1])||pair[1]<1||pair[1]>65535||map.has(pair[0]))throw invalid();map.set(pair[0],pair[1]);}
  return Object.freeze({size:map.size,convert(codes,capacity=385){
    if(!Array.isArray(codes)||codes.length>385||codes.some((code)=>!Number.isInteger(code)||code<1||code>255)||!Number.isInteger(capacity)||capacity<0||capacity>4096)throw invalid();
    if(!codes.length)return {status:BAD_ARGUMENT,ids:[],truncated:false};
    // 原跨语言识别器跳过未映射项，再复制到固定的 385 码元中间缓冲区。
    const output=codes.filter((code)=>map.has(code)).map((code)=>map.get(code));
    if(output.length>384)return {status:INSUFFICIENT_BUFFER,ids:[],truncated:true};
    if(capacity===0)return {status:BAD_ARGUMENT,ids:[],truncated:false};
    const truncated=output.length>=capacity,ids=output.slice(0,capacity-1);
    return {status:truncated?INSUFFICIENT_BUFFER:0,ids,truncated};
  }});
}
export function parseNativeCrossPhoneMapping(bytes){return createNativeCrossPhoneMapping(parseNativePhoneMappingPairs(bytes,{language:'en-US'}));}
export function loadNativeCrossPhoneMapping(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocZhCN.dat',TYPE,INSTANCE,1024*1024);return bytes?parseNativeCrossPhoneMapping(bytes):null;
}
