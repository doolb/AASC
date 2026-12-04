/** 人工五词链，枚举类别和辅助跳过标志。 */
export const kindPriorSequenceCount=6**5;
export const kindPriorCount=kindPriorSequenceCount*5;
export function nativeKindPriorSample(index){
  if(!Number.isInteger(index)||index<0||index>=kindPriorCount)throw new Error('类别前词样本无效');
  const current=index%5;let value=Math.floor(index/5);
  const words=Array.from({length:5},()=>{const state=value%6;value=Math.floor(value/6);return {kind:[0,1,4][Math.floor(state/2)],secondarySkip:state%2};});
  return {words,current};
}
