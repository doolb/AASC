/** 范围构造对类别0和1采用同一分支，文本可构造等效输入；不代表真实词类别。 */
export function buildNativeQuoteWordsFromText(words) {
  if(!Array.isArray(words)||words.length<1||words.length>1023||words.some((text)=>
    typeof text!=='string'||!text.length||text.length>512||text.includes('\0')))throw new Error('原范围文本输入无效或未覆盖');
  return [{kind:3,text:' '},...words.map((text)=>({kind:0,text}))];
}
