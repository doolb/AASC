/** 原句尾回退阶段的普通模式。 */
export function applyNativeSentenceEnd(words,endMode){
  if(!Array.isArray(words)||words.length<1||words.length>1024||endMode!==0)throw new Error('原句尾阶段输入未覆盖');
  const result=words.map((word)=>{
    if(!word||![0,1].includes(word.skip)||![0,1].includes(word.pronPointer)||
      !Number.isInteger(word.kind)||!Number.isInteger(word.state)||!Number.isInteger(word.level)||!Number.isInteger(word.boundary)||!Number.isInteger(word.boundaryLocked)||!Number.isInteger(word.stateLocked))throw new Error('原句尾词字段未覆盖');
    return {...word};
  });
  let index=result.length-1;
  while(index>0 && (result[index].skip!==0 || result[index].pronPointer===0))index-=1;
  if(result[index].stateLocked===0)result[index].state=5;result[index].level=7;if(result[index].boundaryLocked===0)result[index].boundary=1002;
  return result;
}
