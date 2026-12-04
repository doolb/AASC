/** 原类别提供者的直接相邻词文本；其他上下文属性仍由调用方提供。 */
export function getNativeKindNeighbors(words,index){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(index)||index<0||index>=words.length||
      words.some((word)=>!word||typeof word.text!=='string'||!word.text.length||word.text.length>2047||word.text.includes('\0')))throw new Error('原类别相邻词输入无效或未覆盖');
  return Object.freeze({12:words[index-1]?.text??'',13:words[index+1]?.text??''});
}
