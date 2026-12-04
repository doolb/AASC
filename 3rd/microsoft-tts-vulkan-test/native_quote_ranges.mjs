/** 原成对符号范围构造与本地语言资源读取。 */
import { loadLanguageResource } from './language_resources.mjs';
const TYPE='e39044b50b05664f9c0176bf4e35a648',INSTANCE='a41dc8e4dfe9d64ab13b0eb491a81b45';
export function parseNativeQuotePatterns(bytes,expectedLanguage){
  if(!Buffer.isBuffer(bytes)||bytes.length<8||!Number.isInteger(expectedLanguage)||bytes.readUInt32LE(0)!==expectedLanguage)throw new Error('原范围资源无效');
  const count=bytes.readUInt32LE(4);if(count<1||count>128||bytes.length!==8+count*8)throw new Error('原范围资源无效');
  const patterns=Array.from({length:count},(_,index)=>{const offset=8+index*8;return {left:bytes.readUInt16LE(offset),right:bytes.readUInt16LE(offset+2),flag:bytes.readUInt32LE(offset+4)};});
  for(let i=0;i<patterns.length;i++){
    const item=patterns[i];
    if(!item.left||!item.right||(!item.flag&&item.left!==item.right)||
      (item.flag&&patterns.findIndex((other)=>other.left===item.right||other.right===item.right)!==i))throw new Error('原范围资源校验失败');
  }
  return patterns;
}
export function loadNativeQuotePatterns(directory,language='ZhCN'){
  const ids={ZhCN:0x804,EnUS:0x409};if(!Object.hasOwn(ids,language))throw new Error('原范围语言未覆盖');
  const bytes=loadLanguageResource(directory,`MSTTSLoc${language}.dat`,TYPE,INSTANCE,65536);
  if(!bytes)throw new Error('缺少原范围资源');return parseNativeQuotePatterns(bytes,ids[language]);
}

export function buildNativeQuoteRanges(words,patterns){
  if(!Array.isArray(words)||words.length>1024||!Array.isArray(patterns)||patterns.length>128)throw new Error('原范围输入无效');
  for(const word of words)if(!word||!Number.isInteger(word.kind)||word.kind<0||word.kind>0xffffffff||typeof word.text!=='string'||word.text.length>512||word.text.includes('\0'))throw new Error('原范围词字段无效');
  for(const pattern of patterns)if(!pattern||!Number.isInteger(pattern.left)||pattern.left<1||pattern.left>0xffff||!Number.isInteger(pattern.right)||pattern.right<1||pattern.right>0xffff||!Number.isInteger(pattern.flag)||pattern.flag<0||pattern.flag>0xffffffff)throw new Error('原范围符号表无效');
  const firstFor=(code)=>patterns.findIndex((item)=>item.left===code||item.right===code),stack=[],groups=[];
  for(let index=0;index<words.length;index++){
    const word=words[index];if((word.kind!==0&&word.kind!==1)||word.text.length!==1)continue;
    const patternIndex=firstFor(word.text.charCodeAt(0));if(patternIndex<0)continue;
    const pattern=patterns[patternIndex],expected=pattern.flag?firstFor(pattern.right):patternIndex;
    let match=stack.length-1;while(match>=0&&stack[match].pattern!==expected)match--;
    if(match<0){stack.push({pattern:patternIndex,start:index});continue;}
    const start=stack[match].start;stack.length=match;groups.push({start,end:index});
  }
  return groups;
}
