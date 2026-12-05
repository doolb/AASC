/** 原21d048的窗口分割点选择；完整21c900搜索另行连接。 */
export function selectNativeCompoundSplit(records,low,high,{minimum=3,scoring=true,check}={}) {
  const invalid=()=>new Error('原复合词分割输入或边界未覆盖');
  if(!Array.isArray(records)||!records.length||records.length>127||!Number.isInteger(low)||!Number.isInteger(high)||low<0||high<low||high>=records.length||!Number.isInteger(minimum)||minimum<1||minimum>127||typeof scoring!=='boolean'||typeof check!=='function')throw invalid();
  for(const record of records)for(const side of ['left','right'])if(!record||!record[side]||!Number.isFinite(record[side].score))throw invalid();
  const originalLow=low,originalHigh=high,queries=[];
  const ask=(index,side)=>{
    if(queries.length>=1024)throw invalid();const result=check(records[index][side],2);
    if(![0,1].includes(result)||!Number.isFinite(records[index][side].score))throw invalid();
    queries.push({index,side,mode:2,status:result});return result===1;
  };
  const both=index=>ask(index,'left')&&ask(index,'right');
  const result=index=>({found:index>=0,low:index>=0?index:originalLow,high:index>=0?index:originalHigh,queries});
  // 原初始乘积上界为1000；严格小于才更新，同分保留逆序遍历先遇到的分割点。
  let best=1000,chosen=-1;
  for(let index=high-minimum;index>=low+minimum-1;index--) {
    if(index===high||index===low-1||!both(index))continue;
    if(!scoring)return result(index);
    const product=records[index].left.score*records[index].right.score;if(!Number.isFinite(product))throw invalid();
    if(product<best){best=product;chosen=index;}
  }
  if(chosen>=0)return result(chosen);
  // 普通窗口没有选择时，原函数先试短右段，再试短左段；两轮不比较评分。
  for(let index=high-1;index>high-minimum&&index>=low;index--)if(both(index))return result(index);
  if(minimum>1)for(let index=Math.min(low+minimum-2,high-minimum-1);index>=low;index--)if(both(index))return result(index);
  return result(-1);
}
