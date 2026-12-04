/** 人工词对象及配置，不含模型资源。 */
const values = [[-1,0,3,4,2147483647],[0,1],[0,1],[0,-1],[0,-1],[null,'CoMmA','other'],[[],['comma'],['other'],['COMMA']],[false,true]];
export const PUNCTUATION_BREAK_CASES = values.reduce((count, group) => count * group.length, 1);
export function punctuationBreakSample(index) {
  if (!Number.isInteger(index) || index < 0 || index >= PUNCTUATION_BREAK_CASES) throw new Error('标点样本编号无效');
  const [state,guardA,guardB,punctuationStatus,previousStatus,attribute,table,absent] = values.map((group) => {const value=group[index%group.length];index=Math.floor(index/group.length);return value;});
  return { punctuation:{flag:0,setStatus:punctuationStatus,attribute}, previous:absent?null:{state,guardA,guardB,level:2,setStatus:previousStatus}, table };
}
