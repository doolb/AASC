/** 受控五词链样本，不含模型资源。 */
const states=Object.freeze([{kind:0,subtype:8},{kind:1,subtype:0},{kind:1,subtype:1},{kind:1,subtype:2},{kind:1,subtype:3},{kind:1,subtype:4},{kind:4,subtype:8}]);
export const kindSegmentSequenceCount=7**5;
export const kindSegmentCount=3*kindSegmentSequenceCount*5;
export function nativeKindSegmentSample(index){
  if(!Number.isInteger(index)||index<0||index>=kindSegmentCount)throw new Error('类别句段样本无效');
  const current=index%5,group=Math.floor(index/5),sequence=group%kindSegmentSequenceCount,mode=Math.floor(group/kindSegmentSequenceCount);
  let remaining=sequence;const words=Array.from({length:5},(_,i)=>{
    const state=states[remaining%7];remaining=Math.floor(remaining/7);
    const groupFirst=mode===1&&i>=1&&i<=2?1:mode===2?(i<=2?0:3):-1;
    return {...state,text:'x',groupFirst};
  });
  return {words,current};
}
