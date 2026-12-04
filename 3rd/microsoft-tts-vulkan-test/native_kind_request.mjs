/** 普通中文请求到类别词链的研究组合；来源起始偏移由调用方提供。 */
import {prepareNativeInputText} from './native_input_prepare.mjs';
import {loadNativePostPipeline} from './native_post_pipeline.mjs';
import {loadNativeLexicon} from './native_lexicon.mjs';
import {loadNativePosDefinitions,analyzeNativePosWords} from './native_pos_definitions.mjs';
import {loadNativePosRules} from './native_pos_rules.mjs';
import {loadNativeKindTable} from './native_kind_table.mjs';
import {classifyNativeKindSentence} from './native_kind_sentence.mjs';
const invalid=()=>new Error('请求到类别词链输入无效或未覆盖');
export function loadNativeKindRequestPipeline(directory,{additionalMappingsAbsent=false,otherRecognizersInactive=false,normalizerAttributesAbsent=false}={}){
  if(additionalMappingsAbsent!==true||otherRecognizersInactive!==true||normalizerAttributesAbsent!==true)throw invalid();
  const post=loadNativePostPipeline(directory,{otherRecognizersInactive:true}),lexicon=loadNativeLexicon(directory,'ZhCN');
  const definitions=loadNativePosDefinitions(directory,'ZhCN'),rules=loadNativePosRules(directory,'ZhCN'),table=loadNativeKindTable(directory,'ZhCN');
  if(!post||!lexicon||!definitions||!rules||!table)throw invalid();
  return Object.freeze({modelSize:table.byteLength,defaultTag:definitions.defaultTag,run(raw,{base}={}){
    if(typeof raw!=='string'||!raw.length||raw.length>1024||!/^[\p{Script=Han}\p{P}\s]+$/u.test(raw)||!Number.isInteger(base)||base<0||base>0xffffffff)throw invalid();
    const source=prepareNativeInputText(raw,{additionalMappingsAbsent:true});
    const result=post.prepareProsody(source,{normalizerAttributesAbsent:true});
    if(result.normalizations.length||result.after.length!==result.prosodyWords.length||result.after.some((word,i)=>word.hasAttribute||word.kind!==0||word.tag!==65535||word.text!==result.prosodyWords[i]))throw invalid();
    const tagged=analyzeNativePosWords(result.prosodyWords,lexicon,definitions,rules);
    const words=result.after.map((word,i)=>({text:word.text,language:2052,kind:0,subtype:8,tag:tagged[i].tag,
      start:(base+word.start)>>>0,length:word.sourceLength,attribute:null,groupFirst:-1,normalSkip:0,sourceSpanNodes:0,pronNonempty:0}));
    return {source,words,classification:classifyNativeKindSentence(table,definitions,words)};
  }});
}
