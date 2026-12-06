/** 普通混语单句入口；中途句界、引号结构和未知连字符词不能伪装成单段。 */
const digit=character=>/[0-9\uff10-\uff19]/u.test(character??'');
const letter=character=>/[A-Za-z]/u.test(character??'');
export function isNativeMixedContextText(text){
 if(typeof text!=='string'||text.length<1||text.length>127||!/[A-Za-z]/u.test(text)||!/^[A-Za-z\u4e00-\u9fa50-9\uff10-\uff19 ,，;；:：、/$%+\-.'’\t]+(?:[。！？!?])?$/u.test(text))return false;
 for(let index=0;index<text.length;index++){
  const char=text[index],previous=text[index-1],next=text[index+1];
  if(char==='.'&&index+1<text.length&&!(digit(previous)&&digit(next)))return false;
  if((char==="'"||char==='’')&&!(letter(previous)&&letter(next)))return false;
  if(char==='-'&&!digit(previous)&&!digit(next))return false;
 }
 return true;
}
