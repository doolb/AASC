/** 原19b558的有序上下文发音覆盖；只读取本地语言数据，不调用SDK或参考进程。 */
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativeFcsTable} from './native_kind_table.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
const invalid=()=>new Error('原上下文发音规则输入无效或未覆盖');
const uncovered=()=>Object.assign(new Error('原上下文发音属性未覆盖'),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
const FCS_TYPE='1be649e8760dee41bb54e3250cfd21c3',FCS_INSTANCE='9e693c4a5842584f81d2b7361b927eff';
const DOMAIN_CONTAINERS=Object.freeze([['address','ZhCN.address.dat'],['name','ZhCN.name.dat'],['message','ZhCN.message.dat']]);
export function loadNativePronunciationRules(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocZhCN.dat',FCS_TYPE,FCS_INSTANCE,4*1024*1024);
  if(!bytes)return null;const table=parseNativeFcsTable(bytes,{resultType:1});
  if(table.attributeCount!==27)throw invalid();
  // 原 0x18019b495 [rbx+0x1958] 域专属 FCS 发音规则表（address/name/message）。
  const scoped=new Map();
  for(const [domain,container] of DOMAIN_CONTAINERS){
    const domainBytes=loadLanguageResource(directory,container,FCS_TYPE,FCS_INSTANCE,4*1024*1024);
    if(!domainBytes)continue;
    const domainTable=parseNativeFcsTable(domainBytes,{resultType:1});
    if(domainTable.attributeCount!==27)throw invalid();
    scoped.set(domain,domainTable);
  }
  // 仅新属性14–16实际求值时加载候选，既有普通文本/音素属性不增加词典查询。
  let lexicon;
  const pronunciations=(text)=>{
    if(lexicon===undefined)lexicon=loadNativeLexicon(directory,'ZhCN');
    if(!lexicon)throw uncovered();
    return lexicon.pronunciations(text);
  };
  return Object.freeze({...table,scoped,pronunciations});
}
/** 原19b720的27项FCS属性；来源候选及原对象字段必须由调用方准确提供。 */
export function createNativePronunciationAttributes(words,current,definitions,phoneNames=null,pronunciations=null){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(current)||current<0||current>=words.length||
    !definitions||!Array.isArray(definitions.entries)||!Number.isInteger(definitions.defaultTag)||words.some(word=>!word||typeof word.text!=='string'||!word.text.length||word.text.length>127||word.text.includes('\0')||!Number.isInteger(word.tag)||word.tag<0||word.tag>65535))throw invalid();
  const names=new Map(definitions.entries.map(entry=>[entry.id,entry.name]));
  const text=(at)=>words[at]?.text??'';
  const pos=(at)=>{const value=names.get(words[at]?.tag??definitions.defaultTag);if(typeof value!=='string')throw invalid();return value;};
  const span=(start,end)=>words.slice(start,end).map(word=>' '+word.text).join('')+' ';
  const gap=(left,right)=>{
    const a=words[left],b=words[right];if(!a||!b)return 0;
    if(a.scope||b.scope||![a.start,a.length,b.start].every(value=>Number.isInteger(value)&&value>=0&&value<=0xffffffff))throw uncovered();
    return Number(((a.start+a.length)>>>0)<b.start);
  };
  const previousPhones=()=>{
    const previous=words[current-1];if(!previous)return [];
    if(previous.english===true&&previous.englishSourceReady!==true)throw uncovered();
    if(!Object.hasOwn(previous,'phones'))throw uncovered();
    const phone=previous.phones;if(phone===null||phone==='')return [];
    if(typeof phone!=='string'||!(phoneNames instanceof Map))throw uncovered();
    return [...phone].map(unit=>{const name=phoneNames.get(unit.charCodeAt(0));if(typeof name!=='string')throw uncovered();return name;});
  };
  // 新属性单独读取UTF-16源编号，保留属性19/20既有提供器和英文就绪校验行为。
  const sourcePhones=(word)=>{
    if(!word)return null;
    if(word.english===true&&word.englishSourceReady!==true)throw uncovered();
    if(!Object.hasOwn(word,'phones'))throw uncovered();
    if(word.phones===null)return null;
    if(typeof word.phones!=='string'||word.phones.length>384)throw uncovered();
    return word.phones.split('\0',1)[0];
  };
  const phoneName=(id)=>{
    const name=phoneNames instanceof Map?phoneNames.get(id):null;
    if(typeof name!=='string')throw uncovered();
    return name;
  };
  // 原19bdd4：后词无发音指针时查编号0x20；空串指针则查编号0。
  // 原19be3d在输出缓冲区第二个WORD写零，因此只返回名称的首码元，不能返回整个音素标签。
  const nextInitial=()=>{
    const phones=sourcePhones(words[current+1]);
    return phoneName(phones===null?0x20:phones.charCodeAt(0)||0).slice(0,1);
  };
  // 原19b906/19beae：前后词缺失、空指针或首码元为零均返回空串；21是后词全部音素名。
  const nextPhones=()=>{
    const phones=sourcePhones(words[current+1]);
    if(!phones)return '';
    return Array.from({length:phones.length},(_,index)=>phoneName(phones.charCodeAt(index))).join(' ');
  };
  const attributeNames=new Map((definitions.attributes??definitions.entries).map(entry=>[entry.id,entry.name]));
  // 原19c528 -> 175150先按源音素串精确找到首个候选，175460按组序展开属性。
  // 19c638只取每个DWORD的高16位属性ID，以当前语言属性定义取名；每项后追加一个空格。
  // 不使用当前POS猜组、不合并同音素后续候选，也不去重或删除最后的空格。
  const pronunciationAttributes=(at)=>{
    const word=words[at];
    if(!word)throw invalid(); // 原19c553/19c562拒绝空词指针，错误直接上返。
    let candidates=word.pronunciations;
    if(candidates===undefined){
      if(typeof pronunciations!=='function')throw uncovered();
      candidates=pronunciations(word.text);
    }
    if(candidates===null)return '';
    if(!Array.isArray(candidates)||candidates.length>512)throw uncovered();
    const phones=sourcePhones(word);
    if(phones===null)return '';
    const candidate=candidates.find(entry=>entry&&entry.phones===phones);
    if(!candidate)return '';
    if(!Array.isArray(candidate.groups)||candidate.groups.length>512)throw uncovered();
    const output=[];
    for(const group of candidate.groups){
      if(!Array.isArray(group)||group.length>512)throw uncovered();
      for(const id of group){
        const name=attributeNames.get(id);
        if(!Number.isInteger(id)||id<0||id>65535||typeof name!=='string')throw uncovered();
        output.push(name,' ');
      }
    }
    return output.join('');
  };
  // 原虚表+0x230 -> 0x0f9010读取CTTSWord+0x384；22/23/24分别为前/当前/后词。
  // fcsFlag显式承载该32位字段，普通初始化为0；不能用kind、normalSkip或发音是否存在替代。
  const fcsFlag=(at)=>{
    const value=words[at]?.fcsFlag??0;
    if(!Number.isInteger(value)||value<-0x80000000||value>0xffffffff)throw uncovered();
    return Number(value!==0);
  };
  const isUpper=(ch)=>/^\p{Lu}$/u.test(ch),isLower=(ch)=>/^\p{Ll}$/u.test(ch);
  // 原 18019c2c8 词大小写类别：0xffffffff空、120全大写、110大写+末小写、90首大写混合、70首大写其余小写、50全小写、30首小写混合、5其他。
  const caseClass=(word)=>{
    if(!word)return 0xffffffff;
    let i=0;
    if(isUpper(word[0])){
      while(i<word.length&&isUpper(word[i]))i++;
      if(i===word.length)return 120;
      if(i===word.length-1&&isLower(word[i]))return 110;
      if(i>1)return 90;
      while(i<word.length&&isLower(word[i]))i++;
      return i===word.length?70:90;
    }
    if(isLower(word[0])){
      while(i<word.length&&isLower(word[i]))i++;
      return i===word.length?50:30;
    }
    return 5;
  };
  const providers={0:()=>text(current),1:()=>caseClass(text(current)),2:()=>pos(current),
    3:()=>text(current-1),4:()=>caseClass(text(current-1)),5:()=>pos(current-1),
    6:()=>text(current+1),7:()=>caseClass(text(current+1)),8:()=>pos(current+1),
    9:nextInitial,10:()=>span(0,words.length),11:()=>1,12:()=>span(0,current),13:()=>span(current+1,words.length),
    14:()=>pronunciationAttributes(current),15:()=>pronunciationAttributes(current-1),16:()=>pronunciationAttributes(current+1),
    17:()=>gap(current-1,current),18:()=>gap(current,current+1),19:()=>previousPhones().at(-1)??'',20:()=>previousPhones().join(' '),
    21:nextPhones,22:()=>fcsFlag(current-1),23:()=>fcsFlag(current),24:()=>fcsFlag(current+1),25:()=>text(current-2),26:()=>text(current+2)};
  return (attribute)=>{if(!Number.isInteger(attribute)||!Object.hasOwn(providers,attribute))throw uncovered();return providers[attribute]();};
}
export function createNativePronunciationRuleEngine({table,definitions,converter}={}){
  if(!table||table.attributeCount!==27||typeof table.lookup!=='function'||typeof table.findRule!=='function'||!definitions||!converter||typeof converter.convert!=='function')throw invalid();
  return Object.freeze({prepare(words,tagged){
    if(!Array.isArray(words)||!Array.isArray(tagged)||words.length!==tagged.length||!words.length||words.length>1024)throw invalid();
    const working=words.map((word,index)=>({...word,phones:tagged[index]?.phones})),phoneNames=Array.isArray(converter.entries)?new Map(converter.entries.map(entry=>[entry.id,entry.name])):null;
    return words.map((word,index)=>{
      const initial=tagged[index];
      if(!word||!initial||initial.word!==word.text||initial.tag!==word.tag||initial.phones!==null&&typeof initial.phones!=='string'||word.language!==2052||![0,1].includes(word.kind)||word.normalSkip!==0||word.sourceSpanNodes!==0)throw invalid();
      const domain=word.kind===0&&typeof word.attribute==='string'&&word.attribute.startsWith('sp:')?word.attribute.slice(3):null;
      const scopedTable=domain&&table.scoped instanceof Map?table.scoped.get(domain)??null:null;
      const scopedKey=scopedTable?scopedTable.lookup(word.text):-1;
      const activeTable=scopedKey>=0?scopedTable:table;
      const activeKey=scopedKey>=0?scopedKey:(word.kind===0?table.lookup(word.text):-1);
      const activeSource=scopedKey>=0?14:13;
      const attributes=[],base={word:word.text,tag:word.tag,initialPhones:Object.hasOwn(initial,'initialPhones')?initial.initialPhones:initial.phones,phones:initial.phones,source:initial.source??null,...(initial.fallback?{fallback:initial.fallback}:{}),ruleIndex:null,attributes};
      const finish=value=>Object.freeze({...value,attributes:Object.freeze(attributes)});
      if(word.kind!==0||activeKey<0)return finish(base);
      const provider=createNativePronunciationAttributes(working,index,definitions,phoneNames,table.pronunciations);
      const rule=activeTable.findRule(activeKey,(attribute)=>{const value=provider(attribute);attributes.push(Object.freeze({attribute,value}));return value;});
      if(!rule)return finish(base);
      if(rule.value===''){
        working[index].phones=null;
        return finish({...base,phones:null,source:activeSource,ruleIndex:rule.index});
      }
      const converted=converter.convert(rule.value,384);
      if(!converted||converted.status!==0||converted.truncated||!Array.isArray(converted.ids)||!converted.ids.length||converted.ids.length>383||converted.ids.some(id=>!Number.isInteger(id)||id<1||id>65535))throw invalid();
      const phones=String.fromCharCode(...converted.ids);working[index].phones=phones;
      return finish({...base,phones,source:activeSource,ruleIndex:rule.index});
    });
  }});
}
