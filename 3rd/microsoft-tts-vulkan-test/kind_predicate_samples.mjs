/** 可公开的受控谓词样本，不含模型资源。 */
export const kindPredicateValues=(()=>{
  const values=[''],alphabet=['a','b',' ','/','*'];
  for(let length=1;length<=3;length++)for(let index=0;index<5**length;index++){
    let value=index,text='';for(let at=0;at<length;at++){text+=alphabet[value%5];value=Math.floor(value/5);}values.push(text);
  }
  values.push('A','Ab','ABC','aB','B','中','中文','甲文','乙文','é','É');return Object.freeze(values);
})();
export const kindPredicateOperators=Object.freeze([6,9,10,11,12,13,15,20]);
export const kindPredicateNumbers=Object.freeze([-2147483648,-1,0,1,2147483647]);
export const kindPredicateCount=kindPredicateValues.length**2*kindPredicateOperators.length+kindPredicateNumbers.length**2;

export const extendedKindPredicateOperators=Object.freeze([6,7,8,9,10,11,12,13,14,15,20,21]);
