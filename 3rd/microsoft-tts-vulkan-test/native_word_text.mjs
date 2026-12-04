/** 原0684f4与1e4e74的普通词文本变换；按UTF16处理，不依赖DLL或捕获数据。 */
const invalid=()=>new Error('原普通词文本无效或未覆盖');
// 原表仅包含这些拉丁字母组合，不等同于对任意输入做Unicode NFC。
const composed='ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿ';
const pairs=new Map(Array.from(composed,(value)=>[value.normalize('NFD'),value]));
const ligatures=['ff','fi','fl','ffi','ffl','st','st'];
const singleQuotes=new Set([0x2b9,0x2bc,0x2018,0x2019,0x2032,0xff07]);
const doubleQuotes=new Set([0x2ba,0x2ee,0x201c,0x201d,0x2033,0xff02]);
export function transformNativeWordText(text) {
  if(typeof text!=='string'||!text.length||text.length>512||text.includes('\0'))throw invalid();
  let result='';
  for(let index=0;index<text.length;index++){
    const code=text.charCodeAt(index);
    if(code===0xad)continue;
    if(code>=0xfb00&&code<=0xfb06){result+=ligatures[code-0xfb00];continue;}
    const pair=pairs.get(text.slice(index,index+2));
    if(pair){result+=pair;index++;continue;}
    result+=singleQuotes.has(code)?"'":doubleQuotes.has(code)?'"':text[index];
  }
  return result;
}
