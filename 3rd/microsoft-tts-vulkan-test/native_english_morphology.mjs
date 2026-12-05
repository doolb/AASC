/** 原1f32d4词形状态机研究；查询提供器独立注入，不加载DLL。 */
import { findNativeEnglishSuffix } from './native_english_suffix.mjs';
import { applyNativeCompoundRules } from './native_compound_apply.mjs';
import { loadNativeCompoundStem } from './native_compound_stem.mjs';
import { loadNativeEnglishMorphologyRules } from './native_english_morphology_rules.mjs';
import { loadNativeEnglishInflections } from './native_english_inflections.mjs';
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
const MISS = -2147188713;
const invalid = () => new Error('原英语词形状态机输入或边界未覆盖');
export function createNativeEnglishMorphology({ lookup, rules: inputRules, inflections, phoneNames }) {
  if (typeof lookup !== 'function' || !Array.isArray(inputRules) || inputRules.length !== 32 || !inflections ||
      typeof inflections.append !== 'function' || typeof inflections.replaceFinalWithS !== 'function' || !(phoneNames instanceof Map)) throw invalid();
  const rules=inputRules.map(rule=>{
    if(!rule||!Number.isInteger(rule.flags)||rule.flags<0||rule.flags>31||!Array.isArray(rule.transitions))throw invalid();
    return {...rule,transitions:rule.transitions.map(pair=>({...pair}))};
  });
  const byName = new Map([...phoneNames].map(([id,name]) => [name.toUpperCase(),id]));
  const encode = (...names) => names.map(name => { const id=byName.get(name);if(!id)throw invalid();return String.fromCharCode(id); }).join('');
  const axl=encode('AX','L'),l=encode('L'),iy=encode('IY'),axler=encode('AX','L','ER'),ler=encode('L','ER');
  const undoubleBlocked = new Set('oaefhiksuwyz');
  return Object.freeze({
    derive(word) {
      if(typeof word!=='string'||!word.length||word.length>127||!/^[A-Za-z']+$/u.test(word))throw invalid();
      const queries=[],kinds=[];let length=word.length,status=0,active=true,roots=[];
      // 原函数只在未命中时继续；其余HRESULT保留，防止把运行错误误当成下一条规则。
      const query = (text,transform=null) => {
        if(queries.length>=128||text.length>127)throw invalid();
        const result=lookup(text);if(!result||!Number.isInteger(result.status)||result.status<-2147483648||result.status>2147483647)throw invalid();
        queries.push({word:text,status:result.status});status=result.status;
        if(status>=0){
          if(!Array.isArray(result.kept)||!result.kept.length||result.kept.length>16)throw invalid();
          roots=result.kept.map(root=>({attribute:root.attribute,phones:transform?transform(root.phones):root.phones}));
        }
        if(status<0&&status!==MISS)active=false;
        return status>=0;
      };
      const appendE = () => query(word.slice(0,length)+'e',phones=>word[length-1]==='l'&&phones.length>=2&&phones.endsWith(axl)?phones.slice(0,-2)+l:phones);
      const appendY = () => query(word.slice(0,length)+'y',phones=>phones.endsWith(iy)?phones.slice(0,-1):phones);
      const appendL = () => query(word.slice(0,length)+'l',phones=>phones.endsWith(l)?phones.slice(0,-1):phones);
      const iToY = () => word[length-1]==='i'&&query(word.slice(0,length-1)+'y');
      const ieToY = () => length>=2&&word.slice(length-2,length)==='ie'&&query(word.slice(0,length-2)+'y');
      const ordinary = (kind,previous) => {
        status=previous;
        const last=word[length-1],flags=rules[kind].flags;
        if((status>=0||status===MISS)&&(flags&1)&&!['o','w','y'].includes(last)&&(last!=='e'||kind===1)) {
          if(appendE())return true;if(!active)return false;
        }
        if(kind===11&&last==='y'){active=false;status=MISS;kinds.shift();return false;}
        if(status<0&&status!==MISS)return false;
        if(query(word.slice(0,length)))return true;if(!active)return false;
        if((flags&2)&&iToY())return true;if(!active)return false;
        if((flags&4)&&length>=2&&!undoubleBlocked.has(last)&&last===word[length-2]&&query(word.slice(0,length-1)))return true;
        if(!active)return false;
        if((flags&16)&&appendL())return true;
        return false;
      };
      const plural = () => {
          if(word[length-1]==='s'){active=false;status=MISS;kinds.shift();return false;}
          let found=query(word.slice(0,length));
          if(!found&&active&&word[length-1]==='e') {
            found=ieToY();
            if(!found&&active)found=query(word.slice(0,length-1));
          }
          return found;
      };
      const icDerived = (kind) => {
          const found=query(word.slice(0,length+2),kind===26?null:phones=>inflections.replaceFinalWithS(phones));
          if(!found&&active)length+=2;
          return found;
      };
      const ablyDerived = () => {
          let found=query(word.slice(0,length+3)+'e',phones=>phones.length>2&&phones.endsWith(axl)?phones.slice(0,-2)+l:phones);
          // 原1607dc只弹出链首，外层规则仍要依次应用，不能清空整个链。
          if(found){kinds[0]=11;}else if(active)found=ordinary(24,MISS);
          return found;
      };
      const handlers=new Map([[0,plural],[24,ablyDerived],[28,appendY],...[26,29,30,31].map(kind=>[kind,()=>icDerived(kind)])]);
      let found=false;
      for(let step=0;active;step++) {
        if(step>=64||kinds.length>=16)throw invalid();
        const previous=status;status=0;
        const suffix=findNativeEnglishSuffix(word,length);length=suffix.length;const kind=suffix.kind;
        if(kind<0){status=MISS;active=false;break;}kinds.unshift(kind);
        found=handlers.has(kind)?handlers.get(kind)():ordinary(kind,previous);
        if(found)break;
      }
      if(!found)return{status,queries,kinds,outputs:[]};
      const applied=applyNativeCompoundRules(roots,kinds,rules,inflections);
      // 原尾部检查按源拼写位置保留a/e后的AX，其他匹配尾部去除AX，不改动中间音素。
      const index=word.length-(word[word.length-4]==='l'?5:4);
      const outputs=applied.outputs.map(root=>({...root,phones:word.length>4&&root.phones.endsWith(axler)&&!['a','e'].includes(word[index])?root.phones.slice(0,-axler.length)+ler:root.phones}));
      return {status:applied.status,queries,kinds,outputs};
    }
  });
}
export function loadNativeEnglishMorphology(directory) {
  const stem=loadNativeCompoundStem(directory),rules=loadNativeEnglishMorphologyRules(directory),inflections=loadNativeEnglishInflections(directory);
  const bytes=loadLanguageResource(directory,'MSTTSLocEnUS.dat','4b58a5296f5a4d4dbc817b524468fe8c','641b3f15ac812e4c8eab132a1aef81c3',65536);
  if(!stem||!rules||!inflections||!bytes)return null;
  return createNativeEnglishMorphology({lookup:word=>stem.lookup(word.toLowerCase()),rules,inflections,phoneNames:parseNativePhoneDefinitions(bytes)});
}
