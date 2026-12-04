/** 原时长选择后的标记动作；只覆盖已进入时长函数的词。 */
export function selectNativeSilenceAction(duration, hasMarker, following) {
  if (!Number.isInteger(duration) || duration < 0 || duration > 0xffffffff || typeof hasMarker !== 'boolean' ||
      !Array.isArray(following) || following.length > 1024) throw new Error('原静音标记输入无效');
  for (const word of following) {
    if (!word || !Number.isInteger(word.kind) || word.kind < 0 || word.kind > 0xffffffff ||
        typeof word.hasPron !== 'boolean' || typeof word.special !== 'boolean') throw new Error('原后续词状态无效');
  }
  if (duration === 0) return 'none';
  if (hasMarker) return 'update';
  const first = following.find((word) => (word.kind !== 0 && word.kind !== 4) || word.hasPron);
  return first?.special ? 'none' : 'insert';
}
