/** 从本地授权语言资源查找分隔符，并从已音节化码序列计数。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
const TYPE='4b58a5296f5a4d4dbc817b524468fe8c',INSTANCE='641b3f15ac812e4c8eab132a1aef81c3';
export function loadNativeSyllableDelimiters(directory,language='ZhCN'){
  if(!['ZhCN','EnUS'].includes(language))throw new Error('原音节语言未覆盖');
  const definitions=loadLanguageResource(directory,`MSTTSLoc${language}.dat`,TYPE,INSTANCE,65536);
  if(!definitions)throw new Error('缺少原音素定义');
  const names=parseNativePhoneDefinitions(definitions),hyphens=[...names].filter(([,name])=>name==='-').map(([id])=>id);
  if(hyphens.length!==1)throw new Error('原音节分隔符无效');
  const count=definitions.readUInt32LE(4),ids=[];
  for(let index=0;index<count;index++){
    const offset=8+index*52,id=definitions.readUInt16LE(offset);
    if((definitions.readUInt32LE(offset+48)&0x40000000)!==0)ids.push(id);
  }
  if(!ids.includes(hyphens[0])||new Set(ids).size!==ids.length)throw new Error('原音节分隔属性无效');
  return ids;
}
export function countNativeSyllables(codes,delimiters){
  if(!Array.isArray(codes)||codes.length>4096||!Array.isArray(delimiters)||!delimiters.length||
    delimiters.some((code)=>!Number.isInteger(code)||code<1||code>0xffff)||new Set(delimiters).size!==delimiters.length||
    codes.some((code)=>!Number.isInteger(code)||code<1||code>0xffff))throw new Error('原音节码序列无效');
  if(!codes.length)return 0;
  const separators=new Set(delimiters);
  if(separators.has(codes[0])||separators.has(codes.at(-1)))throw new Error('原音节边界未覆盖');
  let count=1;
  for(let index=1;index<codes.length;index++)if(separators.has(codes[index])){
    if(separators.has(codes[index-1]))throw new Error('原音节边界未覆盖');count++;
  }
  return count;
}
export function buildNativeQuoteWords(words,delimiters){
  if(!Array.isArray(words)||words.length>1024)throw new Error('原引号词链无效');
  return words.map((word)=>({...word,syllables:countNativeSyllables(word.pronCodes,delimiters)}));
}
