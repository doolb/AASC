/** 原词性候选与发音语言必须分开：这里仅限定可进入外语提供器的词形。 */
export function isNativeEnglishPronunciationWord(text){
 return typeof text==='string'&&text.length>0&&text.length<=127&&/^(?:\p{Script=Latin}\p{M}*)+(?:['-](?:\p{Script=Latin}\p{M}*)+)*$/u.test(text);
}
/** 原始文本的已验证跨语言POS条件；规范化子词由调用方固定主语言。 */
export function isNativeEnglishPosWord(text){
 return typeof text==='string'&&/^[A-Za-z]+(?:'[A-Za-z]+)*$/u.test(text);
}
