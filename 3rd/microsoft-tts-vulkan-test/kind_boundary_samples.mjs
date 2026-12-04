/** 受控边界样本，不含模型资源。 */
export const kindBoundaryStarts=Object.freeze([0,1,3,0xfffffffe,0xffffffff]);
export const kindBoundaryLengths=Object.freeze([0,1,2,0xffffffff]);
export const kindBoundaryAttributes=Object.freeze([null,'','sp:default','entity']);
export const kindBoundaryCount=kindBoundaryStarts.length**2*kindBoundaryLengths.length*kindBoundaryAttributes.length**2+3;
export function nativeKindBoundarySample(index){
  if(!Number.isInteger(index)||index<0||index>=kindBoundaryCount)throw new Error('类别边界样本无效');
  const combinations=kindBoundaryCount-3;if(index>=combinations){const word={start:0,length:1,attribute:null};return index===combinations?[null,null]:index===combinations+1?[null,word]:[word,null];}
  let value=index;const rightAttribute=kindBoundaryAttributes[value%4];value=Math.floor(value/4);const leftAttribute=kindBoundaryAttributes[value%4];value=Math.floor(value/4);
  const length=kindBoundaryLengths[value%4];value=Math.floor(value/4);const right=kindBoundaryStarts[value%5];value=Math.floor(value/5);const left=kindBoundaryStarts[value];
  return [{start:left,length,attribute:leftAttribute},{start:right,length:0,attribute:rightAttribute}];
}
