/** 有界普通英文单句；未知缩写标点和结构化输入不能伪装成普通词链。 */
export function isNativeEnglishPhraseText(text){
  return typeof text==='string'&&text.length>0&&text.length<=127&&/^[A-Za-z]+(?:(?: |, )[A-Za-z]+)*(?:[.!?])?$/u.test(text);
}
