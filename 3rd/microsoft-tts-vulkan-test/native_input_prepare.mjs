/** 原DLL普通文本前置映射，仅覆盖确认没有额外映射表的运行时。 */
import {isNativeTnSpace} from './native_tn_network.mjs';
const invalid=()=>new Error('原输入前置处理输入无效或未覆盖');
const source='！＠＃＄％￥＾＆＊＿－＋＝｛｝＜＞，．：；？＇’‘｀｜￤／（）─～〜‧○\u3000';
const target="!@#$%¥^&*_-+={}<>,.:;?'''`||/()—~~·〇 ";
const replacements=new Map(Array.from({length:source.length},(_,index)=>[source.charCodeAt(index),target.charCodeAt(index)]));
const spaceMask=0x2000000003e3n;
const isHan=(code)=>code>=0x4e00 && code<=0x9fa5;
export function mapNativeInputCodeUnit(code,{additionalMappingsAbsent=false}={}) {
  if(additionalMappingsAbsent!==true || !Number.isInteger(code) || code<1 || code>65535)throw invalid();
  let value=code;
  if(code>=0xff10 && code<=0xff19 || code>=0xff21 && code<=0xff3a || code>=0xff41 && code<=0xff5a) value=(code+0x120)&0xffff;
  else if(code===0xa0 || code>=0x2002 && code<=0x202f && ((spaceMask>>BigInt(code-0x2002))&1n)!==0n)value=0x20;
  return replacements.get(value)??value;
}
export function replaceNativeHanSpaces(text) {
  if(typeof text!=='string' || text.length>500 || text.includes('\0'))throw invalid();
  const codes=Array.from({length:text.length},(_,index)=>text.charCodeAt(index));
  for(let index=1;index+1<codes.length;index++) {
    if(!isHan(codes[index-1]) || !isNativeTnSpace(codes[index]))continue;
    let next=index+1;
    while(next<codes.length && isNativeTnSpace(codes[next]))next++;
    if(next===codes.length)break;
    if(isHan(codes[next]))codes[index]=0x2c;
    index=next;
  }
  return String.fromCharCode(...codes);
}
export function prepareNativeInputText(text,{additionalMappingsAbsent=false}={}) {
  if(additionalMappingsAbsent!==true || typeof text!=='string' || text.length>500 || text.includes('\0'))throw invalid();
  const codes=Array.from({length:text.length},(_,index)=>mapNativeInputCodeUnit(text.charCodeAt(index),{additionalMappingsAbsent:true}));
  return replaceNativeHanSpaces(String.fromCharCode(...codes));
}
