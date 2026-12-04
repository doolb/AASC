/** 独立复刻本机 embedded.tts.dll 的第三声状态机；来源及验证范围见组件 spec。 */
export function thirdToneSandhi(tones, wordLengths = [tones.length]) {
  if (!Array.isArray(tones) || !tones.length || tones.length > 4096 ||
      tones.some((tone) => !Number.isInteger(tone) || tone < 0 || tone > 5) ||
      !Array.isArray(wordLengths) || !wordLengths.length || wordLengths.some((size) => !Number.isInteger(size) || size < 1) ||
      wordLengths.reduce((sum, size) => sum + size, 0) !== tones.length) {
    throw new Error('第三声输入或词组长度无效');
  }
  const result = [...tones];
  let end = result.length;
  for (let word = wordLengths.length - 1; word >= 0; word -= 1) {
    const start = end - wordLengths[word];
    let consecutive = -1, wasThird = true;
    for (let index = end - 1; index >= start; index -= 1) {
      const previousWasThird = wasThird;
      if (result[index] === 3) {
        wasThird = true;
        consecutive = previousWasThird ? consecutive + 1 : 0;
        result[index] = 3 - consecutive % 2;
      } else wasThird = false;
      // 原状态机专门处理恰好三个连续第三声，不能用整段从左逐对替代。
      if (consecutive === 2) {
        if (!wasThird) { result[index + 1] = 2; consecutive = 0; }
        else if (index === start) { result[index] = 2; break; }
      }
    }
    if (word !== wordLengths.length - 1 && result[end - 1] === 3 && result[end] === 3) result[end - 1] = 2;
    end = start;
  }
  return result;
}
