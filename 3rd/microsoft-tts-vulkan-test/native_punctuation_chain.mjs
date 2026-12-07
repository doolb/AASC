/** 原 0dd1ec 的受限词链分支：从已构造词对象开始，不代替上游前端。 */
import { previousPronounceableWord } from './native_previous_pronounceable.mjs';
import { applyNativePunctuationBreak } from './native_punctuation_break.mjs';
export function applyNativePunctuationChain(words, options) {
  if (!Array.isArray(words) || words.length < 1 || words.length > 1024 || !options || options.tableCount !== 0 ||
      ![0,1].includes(options.sentenceType) || options.endMode !== 0) throw new Error('原标点阶段配置未覆盖');
  const result = words.map((word) => ({ ...word }));
  for (const word of result) {
    if (!word || ![0,1,3,4].includes(word.kind) || !Number.isInteger(word.subtype) || ![0,1].includes(word.skip) ||
        ![0,1].includes(word.hasPron) || word.special !== 0 || ![0,1].includes(word.guardA) || ![0,1].includes(word.guardB) ||
        ![0,1].includes(word.stateLocked) || word.guardB !== word.stateLocked || !Number.isInteger(word.state) || !Number.isInteger(word.level) || !Number.isInteger(word.marker) ||
        ((word.kind === 0 || word.kind === 4) && ![-1,0].includes(word.attributeType))) throw new Error('原标点阶段词对象未覆盖');
  }
  for (let index = 0; index < result.length; index += 1) {
    const word = result[index];
    if (word.kind !== 1) continue;
    const previousIndex = previousPronounceableWord(result.map((item) => ({kind:item.kind,text:item.hasPron?'x':null})), index);
    const previous = previousIndex < 0 ? null : result[previousIndex];
    const terminal = result.slice(index + 1).every((item) => item.skip !== 0);
    const middle = () => {
      const p = { flag:word.marker, setStatus:0, attribute:null };
      const w = previous && {state:previous.state,guardA:previous.guardA,guardB:previous.guardB,level:previous.level,setStatus:0};
      const changed = applyNativePunctuationBreak(p,w,[]);
      word.marker = changed.punctuation.flag;
      if(previous){previous.state=changed.previous.state;previous.level=changed.previous.level;}
    };
    const ending = (marker) => {
      word.marker = marker;
      if(previous && previous.guardB === 0){previous.state=5;previous.level=7;}
    };
    if ([1,2,3,7].includes(word.subtype)) {
      if(terminal) ending(7); else middle();
    } else if (word.subtype === 4) {
      if(terminal) ending(7);
    } else if (word.subtype === 5 || word.subtype === 6) {
      if(terminal){
        const type=options.sentenceType;
        ending(word.subtype===5?2:type===1?3:type===6?5:type===7?6:4);
      } else if(previous) middle();
    } else if(word.subtype !== 0) throw new Error('原标点子类未覆盖');
  }
  return result;
}
