/** 原英文大小写/缩写网络的受限匹配；不调用 DLL 或保存资源。 */
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativeTnNetwork} from './native_tn_network.mjs';
import {recognizeTnPrefix} from './native_tn_matcher.mjs';
import {buildTnForest,renderTnForest,selectTnText} from './native_tn_builder.mjs';
const TYPE='9a56a6191fbf8d4ea13ef2daf57dd66b',INSTANCE='01078deafdb34642983625c15b96230d';
const invalid=()=>new Error('原大小写网络输入或资源无效');
export function parseNativeCaseNetwork(bytes){
  const network=parseNativeTnNetwork(bytes,'EnUS',{expectedVersion:0});
  if(network.counts[0]!==37||network.ruleOutput(0).name!=='OverallToplevel')throw invalid();
  return Object.freeze({ruleCount:network.counts[0],match(text){
    if(typeof text!=='string'||!text.length||text.length>127||text.includes('\0'))throw invalid();
    const recognition=recognizeTnPrefix(network,text,{mode:0,scope:null,ruleMask:1,keepForest:true});
    const output=recognition.matched?selectTnText(renderTnForest(network,text,buildTnForest(recognition))):'';
    return {matched:recognition.matched,consumed:recognition.consumed,output};
  }});
}
export function loadNativeCaseNetwork(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocEnUS.dat',TYPE,INSTANCE,1024*1024);
  return bytes?parseNativeCaseNetwork(bytes):null;
}
