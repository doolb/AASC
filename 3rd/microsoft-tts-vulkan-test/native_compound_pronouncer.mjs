/** 原21a9a0受限片段发音组合；多候选选择和溢出兼容尚未开放。 */
import { loadNativeCompoundSegment } from './native_compound_segment.mjs';
import { loadNativeLexicon } from './native_lexicon.mjs';
import { loadNativePronunciationSelector } from './native_pronunciation_selector.mjs';
import { loadNativePhoneConverter } from './native_phone_converter.mjs';
import { loadLanguageResource } from './language_resources.mjs';
const invalid=()=>new Error('原复合词发音组合输入或分支未覆盖');
export function createNativeCompoundPronouncer({segment,pronounce,selector=null,flags:inputFlags,delimiter,capacity=384}) {
  if(typeof segment!=='function'||typeof pronounce!=='function'||selector&&typeof selector.select!=='function'||!(inputFlags instanceof Map)||!Number.isInteger(delimiter)||!inputFlags.has(delimiter)||!Number.isInteger(capacity)||capacity<1||capacity>384)throw invalid();
  const flags=new Map(inputFlags);
  for(const [id,value] of flags)if(!Number.isInteger(id)||id<1||id>65535||!Number.isInteger(value)||value<0||value>0xffffffff)throw invalid();
  return Object.freeze({
    prepare(text) {
      const split=segment(text);if(!split||![0,1].includes(split.status))throw invalid();
      if(split.status!==0)return{status:split.status,phones:[],fragments:[]};
      if(!Array.isArray(split.parts)||!split.parts.length||split.parts.length>128)throw invalid();
      const fragments=[];let combined='';
      for(const word of split.parts) {
        if(typeof word!=='string'||!word.length||word.length>127)throw invalid();
        const result=pronounce(word);
        if(!result||!Number.isInteger(result.status)||result.status<-2147483648||result.status>2147483647||result.status===-2147024774)throw invalid();
        const phones=result.phones??'';
        if(typeof phones!=='string'||result.status===0&&!phones.length||result.status!==0&&phones.length||phones.length>128||[...phones].some(ch=>!flags.has(ch.charCodeAt(0))))throw invalid();
        // 原函数在发音失败后仍执行筛选，筛选拒绝可覆盖原错误；当前只接受失败空缓冲。
        if(selector){const accepted=selector.select(word,phones);if(![0,1].includes(accepted))throw invalid();if(!accepted)return{status:1,phones:[],fragments};}
        if(result.status!==0)return{status:result.status,phones:[],fragments};
        const count=[...phones].reduce((sum,ch)=>sum+Number(!(flags.get(ch.charCodeAt(0))&0x70000000)),0);
        if(count>word.length+3)return{status:1,phones:[],fragments};
        const next=combined+(combined?String.fromCharCode(delimiter):'')+phones;
        // 默认两段单候选在此上界内；原截断恢复到分界的行为仍需单独验证。
        if(next.length>=capacity)throw invalid();combined=next;fragments.push({word,phones});
      }
      return{status:0,phones:Array.from(combined,ch=>ch.charCodeAt(0)),fragments};
    }
  });
}
export function loadNativeCompoundPronouncer(directory) {
  const segment=loadNativeCompoundSegment(directory),lexicon=loadNativeLexicon(directory,'EnUS'),selector=loadNativePronunciationSelector(directory),converter=loadNativePhoneConverter(directory,'EnUS');
  const bytes=loadLanguageResource(directory,'MSTTSLocEnUS.dat','4b58a5296f5a4d4dbc817b524468fe8c','641b3f15ac812e4c8eab132a1aef81c3',65536);
  if(!segment||!lexicon||!selector||!converter||!bytes)return null;const flags=new Map();
  for(let index=0;index<bytes.readUInt32LE(4);index++)flags.set(bytes.readUInt16LE(8+index*52),bytes.readUInt32LE(8+index*52+48));
  return createNativeCompoundPronouncer({segment:text=>segment.segment(text),selector,flags,delimiter:converter.lookup('&'),pronounce:word=>{
    const candidates=lexicon.pronunciations(word);if(candidates.length!==1)throw invalid();return{status:0,phones:candidates[0].phones};
  }});
}
