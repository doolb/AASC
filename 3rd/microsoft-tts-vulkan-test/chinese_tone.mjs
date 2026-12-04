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

/** 原0665c4的BMP大小写类别；额外四项由CRT分类对照确认。 */
export function isNativeCasedCharacter(character) {
  return typeof character === 'string' && character.length === 1 && /[\p{Lu}\p{Ll}\p{Lt}ªºⁱⁿ]/u.test(character);
}

/** 原224a40：音节已完成第三声处理，再按原词上下文处理一、不。 */
export function yiBuToneSandhi(words, tones, followingTone = 0) {
  const invalid = () => new Error('一不变调输入无效');
  if (!Array.isArray(words) || !words.length || words.length > 4096 ||
      !Array.isArray(tones) || !tones.length || tones.length > 4096 ||
      tones.some((tone) => !Number.isInteger(tone) || tone < 0 || tone > 5) ||
      !Number.isInteger(followingTone) || followingTone < 0 || followingTone > 5) throw invalid();
  const characters = [], owners = [];
  for (const word of words) {
    if (!word || typeof word.text !== 'string' || !word.text.length || word.text.length > 384 ||
        /[\u0000-\u0020\ud800-\udfff]/u.test(word.text) ||
        !Number.isInteger(word.type ?? 0) || (word.type ?? 0) < 0 || (word.type ?? 0) > 65535 ||
        !Number.isInteger(word.language ?? 0x804) || (word.language ?? 0x804) < 0 || (word.language ?? 0x804) > 65535 ||
        typeof (word.scope ?? '') !== 'string') throw invalid();
    for (let index = 0; index < word.text.length; index += 1) { characters.push(word.text[index]); owners.push(word); }
  }
  if (characters.length !== tones.length) throw invalid();
  const result = [...tones], digits = '零一二三四五六七八九十';
  const addressSuffixes = ['路', '马路', '支路', '段', '街', '村', '巷', '弄', '区', '环', '线', '道', '条', '坊', '横', '苑'];
  const matches = (index, values) => index >= 0 && index < characters.length && values.includes(characters[index]);
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index], word = owners[index];
    if (character !== '一' && character !== '不') continue;
    if (word.type === 13 || word.type === 14) continue;
    if (character === '一' && (word.language ?? 0x804) === 0x804) {
      if (word.scope === 'name') continue;
      if (word.scope === 'address' && (addressSuffixes.some((suffix) => word.text.endsWith(suffix)) ||
          isNativeCasedCharacter(characters[index + 1]))) continue;
    }
    const nextTone = result[index + 1] ?? 0;
    if (character === '不') { result[index] = nextTone === 4 ? 2 : 4; continue; }
    const fixed = matches(index - 1, `第${digits}百千万亿`) || matches(index + 1, `月日号${digits}`) ||
      (matches(index + 1, '点點') && matches(index + 2, digits)) ||
      (matches(index - 1, '点點') && matches(index - 2, digits));
    if (fixed) { result[index] = 1; continue; }
    const effectiveTone = nextTone || followingTone;
    if (effectiveTone === 4 || (effectiveTone === 5 && matches(index + 1, '個个'))) { result[index] = 2; continue; }
    result[index] = effectiveTone >= 1 && effectiveTone <= 3 ? 4 : 1;
  }
  return result;
}
