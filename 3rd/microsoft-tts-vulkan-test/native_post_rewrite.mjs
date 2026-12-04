/** 原后分词词链替换的研究实现，只承诺已验证的六个词字段。 */
import { findNativePostRule } from './native_post_rule.mjs';
import { validateNativePostWords } from './native_post_validation.mjs';
const invalid = () => new Error('原后分词替换输入无效或未覆盖');
export function rewriteNativePostWords(model, matcher, input, forbiddenTag, { maximumSteps = 8192 } = {}) {
  if (!model || typeof model.replacementAt !== 'function' || !Array.isArray(input) || !input.length || input.length > 1024 ||
      !Number.isInteger(maximumSteps) || maximumSteps < 1 || maximumSteps > 65536) throw invalid();
  const fields = ['text','kind','tag','start','sourceLength','hasAttribute'];
  const words = input.map((word) => {
    if (!word || Object.keys(word).some((key) => !fields.includes(key))) throw invalid();
    validateNativePostWords('x', [word], forbiddenTag);
    return { text:word.text, kind:word.kind, tag:word.tag, start:word.start,
      sourceLength:word.sourceLength, hasAttribute:word.hasAttribute };
  });
  let position=0,steps=0,replacements=0;
  while (position<words.length) {
    if (++steps>maximumSteps) throw invalid();
    const rule=findNativePostRule(model,matcher,words.slice(position,position+5),forbiddenTag);
    if (!rule) { position++; continue; }
    const consumed=rule.pattern.split(',').length, raw=model.replacementAt(rule.index);
    if (typeof raw!=='string' || !raw.length || raw.length>512 || raw.includes('\0')) throw invalid();
    const parts=raw.split(',');
    if (parts.length>5 || parts.some((part)=>!part) || words.length-consumed+parts.length>1024) throw invalid();
    const textParts=parts.map((part)=>part.replace(/\/([1-9])/gu,(_,capture)=>{
      const value=rule.captures[Number(capture)-1];
      if (typeof value!=='string' || !value.length) throw invalid();
      return value;
    }));
    if (textParts.some((text)=>!text.length || text.length>512 || text.includes('\0'))) throw invalid();
    const first=words[position]; let start=first.start;
    const changed=textParts.map((text)=>{
      const word={text,kind:first.kind,tag:first.tag,start,sourceLength:text.length,hasAttribute:first.hasAttribute};
      start=(start+text.length)>>>0; return word;
    });
    words.splice(position,consumed,...changed); replacements++; position++;
  }
  return Object.freeze({ words:Object.freeze(words.map((word)=>Object.freeze(word))), replacements });
}
