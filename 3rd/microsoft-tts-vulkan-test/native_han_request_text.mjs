/** 当前已核验普通中文单段语法；各入口共用以免准入与线程能力不一致。 */
export function isNativeHanContextText(text){
  return typeof text==='string'&&text.length>0&&text.length<=127&&/^[\u4e00-\u9fa5]+(?:[,，;；:：、][\u4e00-\u9fa5]+)*(?:[。！？.!?,，;；:：、])?$/u.test(text);
}

/** 原TN处理的普通数字单句；排除中途句点和结构化语法。 */
export function isNativeNormalizedHanText(text){
  if(typeof text!=='string'||text.length<1||text.length>127||!/[0-9\uff10-\uff19]/u.test(text)||!/^[\u4e00-\u9fa50-9\uff10-\uff19.,，;；:：、/+%－+\-]+(?:[。！？!?])?$/u.test(text))return false;
  for(let index=0;index+1<text.length;index++)if(text[index]==='.'&&(!/[0-9\uff10-\uff19]/u.test(text[index-1]??'')||!/[0-9\uff10-\uff19]/u.test(text[index+1])))return false;
  return true;
}
