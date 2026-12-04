/** 原标点边界赋值的受限词链路径。 */
export function applyNativeBoundaryChain(words,language){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(language)||language<0||language>0xffff)throw new Error('原边界阶段输入无效');
  const result=words.map((word)=>{
    if(!word||!Number.isInteger(word.kind)||![0,1].includes(word.pronNonempty)||!Number.isInteger(word.marker)||word.marker<0||word.marker>0xffffffff||
      !Number.isInteger(word.boundary)||!Number.isInteger(word.boundaryLocked)||!Number.isInteger(word.strength))throw new Error('原边界词字段无效');
    return {...word};
  });
  let previous=-1;
  for(let i=0;i<result.length;i++){
    const word=result[i];
    if(previous<0){if(word.pronNonempty)previous=i;continue;}
    if(word.marker!==0){
      const value=word.marker===1||word.marker===2||word.marker===7?1002:
        word.marker===3||word.marker===5?1004:word.marker===4||word.marker===6?(language===0x804?1004:1002):1003;
      if(result[previous].boundaryLocked===0)result[previous].boundary=value;
      result[previous].strength=word.marker===1||word.marker>7?5:10;
    }
    if(word.pronNonempty&&word.kind!==3)previous=i;
  }
  return result;
}
