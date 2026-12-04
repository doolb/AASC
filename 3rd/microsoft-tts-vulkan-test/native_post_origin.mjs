/** 把有来源跨度的初始词映射为已验证的后分词字段。 */
import {transformNativeWordText} from './native_word_text.mjs';
const numberLike=/[\p{Nd}\u00b2\u00b3\u00b9\u2070\u2074-\u2089]/u;
const invalid=()=>new Error('原后分词初始词输入无效或未覆盖');
export function buildNativePostOrigin(source,chain,{base=0}={}) {
  if(typeof source!=='string' || !source.length || source.length>4096 || !Array.isArray(chain) || !chain.length || chain.length>1024 ||
      !Number.isInteger(base) || base<0 || base>0xffffffff) throw invalid();
  let previous=0;
  return chain.map((word)=>{
    if(!word || ![0,1].includes(word.type) || typeof word.text!=='string' || !word.text.length || word.text.length>512 ||
       typeof word.category!=='string' || (word.type===0 ? word.category!=='' : !word.category) ||
       !Number.isInteger(word.tag) || word.tag<0 || word.tag>65535 ||
       !Number.isInteger(word.start) || word.start<previous || !Number.isInteger(word.length) || word.length!==word.text.length ||
       word.start+word.length>source.length || source.slice(word.start,word.start+word.length)!==word.text) throw invalid();
    previous=word.start+word.length;
    const text=transformNativeWordText(word.text);
    if(!text || text.length>512 || (text!==word.text && (word.type!==0 || numberLike.test(word.text))))throw invalid();
    return {text,kind:0,tag:word.tag,start:(base+word.start)>>>0,sourceLength:word.length,hasAttribute:word.type===1};
  });
}
