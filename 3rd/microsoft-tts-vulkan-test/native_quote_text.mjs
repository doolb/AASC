/** 范围构造对类别0和1采用同一分支，文本可构造等效输入；不代表真实词类别。 */
export function buildNativeQuoteWordsFromText(words, sentinelIndex=0) {
  if(!Array.isArray(words)||words.length<1||words.length>1023||!Number.isInteger(sentinelIndex)||sentinelIndex<0||sentinelIndex>words.length||words.some((text)=>
    typeof text!=='string'||!text.length||text.length>512||text.includes('\0')))throw new Error('原范围文本输入无效或未覆盖');
  const result=words.map((text)=>({kind:0,text}));result.splice(sentinelIndex,0,{kind:3,text:' '});return result;
}
