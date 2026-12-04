/** 与授权数据无关的人工成对符号及五词组合。 */
const symbols=['x','"',"'",'(',')','[',']'];
const tables=[
  [{left:34,right:34,flag:0},{left:39,right:39,flag:0},{left:40,right:41,flag:1},{left:91,right:93,flag:1}],
  [{left:34,right:34,flag:0},{left:40,right:41,flag:1},{left:41,right:93,flag:1},{left:91,right:93,flag:1}]
];
const sequenceCount=symbols.length**5;
export const QUOTE_RANGES_CASES=sequenceCount*tables.length*2;
export function quoteRangesSample(index){
  if(!Number.isInteger(index)||index<0||index>=QUOTE_RANGES_CASES)throw new Error('原范围样本编号无效');
  const sequence=index%sequenceCount,tableIndex=Math.floor(index/sequenceCount)%tables.length,mode=Math.floor(index/(sequenceCount*tables.length));
  let value=sequence;const words=[];
  for(let position=0;position<5;position++){
    const text=symbols[value%symbols.length];value=Math.floor(value/symbols.length);
    const kind=mode===0?1:[3,0,1][(sequence+position)%3];words.push({kind,text});
  }
  return {words,patterns:tables[tableIndex]};
}
