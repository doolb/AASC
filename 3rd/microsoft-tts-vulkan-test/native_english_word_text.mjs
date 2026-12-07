/** 原词性候选与发音语言必须分开：这里仅限定可进入外语提供器的词形。 */
export function isNativeEnglishPronunciationWord(text){
 return typeof text==='string'&&text.length>0&&text.length<=127&&/^(?:\p{Script=Latin}\p{M}*)+(?:['-](?:\p{Script=Latin}\p{M}*)+)*$/u.test(text);
}
/** 原始文本的跨语言POS条件（含拉丁与希腊字母词，如 α；排除罗马数字等 \p{N}）；规范化子词由调用方固定主语言。 */
export function isNativeEnglishPosWord(text){
 return typeof text==='string'&&!/\p{N}/u.test(text)&&/^(?:[\p{Script=Latin}\p{Script=Greek}]\p{M}*)+(?:'(?:[\p{Script=Latin}\p{Script=Greek}]\p{M}*)+)*$/u.test(text);
}
