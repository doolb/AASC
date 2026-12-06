/** 原词类别表使用的受限谓词；不负责构造上下文属性。 */
const invalid=()=>new Error('原类别谓词输入无效或未覆盖');
const signedOrUnsigned32=(value)=>Number.isInteger(value)&&value>=-2147483648&&value<=0xffffffff;
// 原1a812c/1a83xx逐码元调用CRT towlower；当前C locale仅折叠ASCII。
// 中文标点、非ASCII字母和代理对均保持原值，不能使用Unicode整串小写。
const fold=(value)=>value.replace(/[A-Z]/gu,(unit)=>String.fromCharCode(unit.charCodeAt(0)+32));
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
  const operations={
    6:()=>value===constant,
    7:()=>value.startsWith(constant),
    8:()=>value.endsWith(constant),
    9:()=>constant.length>0&&value.includes(constant),
    10:()=>value.length>0&&constant.includes(value),
    11:()=>fold(value)===fold(constant),
    12:()=>fold(value).startsWith(fold(constant)),
    13:()=>constant.length>0&&fold(value).includes(fold(constant)),
    14:()=>value.length>0&&fold(constant).includes(fold(value)),
    15:()=>value!==constant,
    20:()=>nativeWordPattern(value,constant),
    21:()=>fold(value).endsWith(fold(constant))
  };
  return operations[operator]();
}
