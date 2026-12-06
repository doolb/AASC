/** 原句子特殊词表匹配；词边界使用原旧版字符类，词表由调用方提供。 */
import {nativeSentenceCharacter} from './native_sentence_character.mjs';
const invalid=()=>new Error('原句子特殊词表输入无效或未覆盖');
const alphaNumeric=(code)=>Number.isInteger(code)&&code>=0&&code<=65535&&(nativeSentenceCharacter(code)&20)!==0;
const validatedEntries=new WeakSet();
function validateEntries(entries){
  if(Array.isArray(entries)&&Object.isFrozen(entries)&&validatedEntries.has(entries))return;
  if(!Array.isArray(entries)||entries.length>1024)throw invalid();
  for(let i=0;i<entries.length;i++)if(typeof entries[i]!=='string'||!entries[i].length||entries[i].length>128||entries[i].includes('\0')||i>0&&entries[i-1]>=entries[i])throw invalid();
  if(Object.isFrozen(entries))validatedEntries.add(entries);
}
/** 原二分搜索会保存候选区间，并按找到的区间扫描；不能简单选最长前缀。 */
function baseMatch(text,entries,minPrefix){
  let lower=0,upper=entries.length-1;
  while(true){
    let resume=0,savedUpper=-1,low=lower;
    while(low<=upper){
      const mid=Math.floor((upper+low)/2),entry=entries[mid];let matched=0,order=0;
      while(matched<text.length&&matched<entry.length){
        const difference=text.charCodeAt(matched)-entry.charCodeAt(matched);
        if(difference){order=difference;break;}matched++;
      }
      if(order<0){upper=mid-1;continue;}
      if(order>0){
        const next=text.charCodeAt(matched);
        if(savedUpper===-1&&matched>=minPrefix&&next!==0x5f&&!alphaNumeric(next)){savedUpper=mid-1;resume=low;}
        low=mid+1;continue;
      }
      if(matched===text.length){if(matched===entry.length)return {value:matched,scanned:false};upper=mid-1;continue;}
      if(matched<minPrefix){low=mid+1;continue;}
      let at=mid,result=0;
      while(at<=upper){
        const next=text.charCodeAt(matched);if(next!==0x5f&&!alphaNumeric(next))result=matched;
        if(at===upper)break;at++;const following=entries[at];matched=0;
        while(matched<text.length&&matched<following.length&&text.charCodeAt(matched)===following.charCodeAt(matched))matched++;
        if(matched===following.length){if(matched===text.length){result=matched;break;}}
        else if(matched===text.length||text.charCodeAt(matched)<=following.charCodeAt(matched))break;
      }
      return {value:result,scanned:true};
    }
    upper=savedUpper;lower=resume;if(lower>upper)return {value:0,scanned:false};
  }
}
export function matchNativeSentenceSpecial(text,{entries,alternatives=[],minPrefix=1}={}){
  if(typeof text!=='string'||!text.length||text.length>65536||text.includes('\0')||!Number.isInteger(minPrefix)||minPrefix<0||minPrefix>128)throw invalid();
  validateEntries(entries);validateEntries(alternatives);
  const found=baseMatch(text,entries,minPrefix);let result=found.value;
  if(found.scanned&&alternatives.length&&text.length>=result+3&&text.charCodeAt(result)===0x28){
    const inner=baseMatch(text.slice(result+1,-1),alternatives,1).value;
    if(inner&&text.charCodeAt(result+inner+1)===0x29)result+=inner+2;
  }
  return result;
}
