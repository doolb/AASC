/** 原静音阶段前置候选；上下文分支仍由调用方显式确认。 */
export function nativeSilenceCandidates(words){
  if(!Array.isArray(words)||!words.length||words.length>1024)throw new Error('原静音候选词链无效');
  const result=[];
  for(let index=0;index<words.length;index++){
    const word=words[index];
    if(!word||![0,1].includes(word.skip)||![0,1].includes(word.pronPointer)||!Number.isInteger(word.language)||word.language<0||word.language>0xffff)throw new Error('原静音候选字段未覆盖');
    if(word.skip===0&&word.pronPointer===1&&word.language!==0)result.push(index);
  }
  return result;
}
