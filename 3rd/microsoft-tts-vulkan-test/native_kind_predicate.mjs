/** 原词类别表使用的受限谓词；不负责构造上下文属性。 */
const invalid=()=>new Error('原类别谓词输入无效或未覆盖');
const uncoveredCase=()=>Object.assign(new Error('原类别谓词非ASCII大小写未覆盖'),{code:'NATIVE_KIND_CASE_UNCOVERED'});
const signedOrUnsigned32=(value)=>Number.isInteger(value)&&value>=-2147483648&&value<=0xffffffff;
/** 原1a82e0按空格跳过候选词，星号匹配至空格或斜线；不是正则或常规glob。 */
function nativeWordPattern(value,pattern){
  let inputIndex=0,matched=0,matchedLast=false,wordStart=0,patternIndex=0,scan=0;
  if(!value.length)return false;
  do{
    if(patternIndex>=pattern.length)break;
    const expected=pattern[patternIndex];
    if(value[inputIndex]===expected)inputIndex++;
    else if(expected==='*'){
      while(inputIndex<value.length&&value[inputIndex]!==' '&&value[inputIndex]!=='/')inputIndex++;
    }else{
      matchedLast=false;
      while(scan<value.length&&value[scan]!==' '){wordStart++;scan++;}
      inputIndex=wordStart+1;scan++;matched=0;patternIndex=0;wordStart=inputIndex;
      continue;
    }
    matchedLast=true;matched++;patternIndex++;
  }while(inputIndex<value.length);
  return matchedLast&&pattern.length<=matched;
}
export function applyNativeKindPredicate(operator,value,constant){
  if(operator>=1&&operator<=5){
    if(!signedOrUnsigned32(value)||!signedOrUnsigned32(constant))throw invalid();
    const left=value|0,right=constant|0;
    return [null,()=>left===right,()=>left<right,()=>left<=right,()=>left>right,()=>left>=right][operator]();
  }
  if(![6,7,8,9,10,11,12,13,14,15,20,21].includes(operator)||typeof value!=='string'||typeof constant!=='string'||
      value.length>2047||constant.length>2047||value.includes('\0')||constant.includes('\0'))throw invalid();
  if(operator===11&&(value.length!==constant.length||value===constant))return value===constant;
  if(operator===12&&(constant.length>value.length||value.startsWith(constant)))return value.startsWith(constant);
  if(operator===13&&(!constant.length||constant.length>value.length||value.includes(constant)))return constant.length>0&&value.includes(constant);
  if(operator===14&&(!value.length||value.length>constant.length||constant.includes(value)))return value.length>0&&constant.includes(value);
  if(operator===21&&(constant.length>value.length||value.endsWith(constant)))return value.endsWith(constant);
  // 基本汉字无大小写变化；仅让ASCII参与折叠，其他非ASCII仍保留原未覆盖保护。
  if([11,12,13,14,21].includes(operator)&&(/[^\x00-\x7f\u4e00-\u9fff]/u.test(value)||/[^\x00-\x7f\u4e00-\u9fff]/u.test(constant)))throw uncoveredCase();
  const operations={
    6:()=>value===constant,
    7:()=>value.startsWith(constant),
    8:()=>value.endsWith(constant),
    9:()=>constant.length>0&&value.includes(constant),
    10:()=>value.length>0&&constant.includes(value),
    11:()=>value.toLowerCase()===constant.toLowerCase(),
    12:()=>value.toLowerCase().startsWith(constant.toLowerCase()),
    13:()=>constant.length>0&&value.toLowerCase().includes(constant.toLowerCase()),
    14:()=>value.length>0&&constant.toLowerCase().includes(value.toLowerCase()),
    15:()=>value!==constant,
    20:()=>nativeWordPattern(value,constant),
    21:()=>value.toLowerCase().endsWith(constant.toLowerCase())
  };
  return operations[operator]();
}
