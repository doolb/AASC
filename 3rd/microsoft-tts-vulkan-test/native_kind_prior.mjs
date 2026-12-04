/** 原160864/160918词选择，辅助跳过标志由调用方提供。 */
import {getNativeKindPosName} from './native_kind_context.mjs';
const invalid=()=>new Error('原类别前词选择无效或未覆盖');
export function getNativeKindPriorIndices(words,index){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(index)||index<0||index>=words.length||
      words.some((word)=>!word||![0,1,4].includes(word.kind)||![0,1].includes(word.secondarySkip)))throw invalid();
  let first=null,position=index-1;
  while(position>=0){
    if(words[position].kind===0)first=position;
    position--;while(position>=0&&words[position].secondarySkip===1)position--;
  }
  let second=null;
  if(first!==null)for(let i=first+1;i<words.length;i++){
    if(words[i].secondarySkip===1)continue;
    if(words[i].kind===0&&i!==index){second=i;break;}
  }
  return Object.freeze({first,second});
}
export function getNativeKindPriorAttributes(words,index,definitions){
  if(!definitions||!Number.isInteger(definitions.defaultTag))throw invalid();
  const {first,second}=getNativeKindPriorIndices(words,index);
  const values=(selected)=>{
    if(selected===null)return ['',getNativeKindPosName(definitions,definitions.defaultTag)];
    const word=words[selected];if(typeof word.text!=='string'||!word.text.length||word.text.length>2047||word.text.includes('\0'))throw invalid();
    return [word.text,getNativeKindPosName(definitions,word.tag)];
  };
  const [text1,pos1]=values(first),[text2,pos2]=values(second);return Object.freeze({2:text1,3:pos1,4:text2,5:pos2});
}
