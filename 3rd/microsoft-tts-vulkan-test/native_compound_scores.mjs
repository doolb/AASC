/** 只读解析本机复合词评分 Trie 和 float64 数组；不保存或导出模型。 */
import {loadLanguageResource} from './language_resources.mjs';
import {parseNativeVocabTrie} from './native_vocab_trie.mjs';
const TYPE='d92470fb658580479da1da52186ac12c',INSTANCE='890f1a8b76fdb04db7d1dcd49dff6ce6';
const invalid=()=>new Error('原复合词评分资源无效或未覆盖');
/** 仅覆盖上游已进入原评分阶段且资源已加载的候选。 */
export function passesNativeCompoundScore(result,threshold){
  if(!result||![0,1].includes(result.status)||!Number.isFinite(threshold)||result.status===0&&!Number.isFinite(result.score)||result.status===1&&result.score!==null)throw invalid();
  return result.status===0&&result.score<threshold;
}
export function createNativeCompoundScoreLookup(trie,input){
  if(!trie||typeof trie.lookup!=='function'||!Number.isInteger(trie.count)||trie.count<1||trie.count>1000000||!Buffer.isBuffer(input)||input.length!==trie.count*8)throw invalid();
  const scores=Buffer.from(input);
  return Object.freeze({count:trie.count,lookup(text){
    if(typeof text!=='string'||text.length<1||text.length>500||!/^[a-z]+$/u.test(text))throw invalid();
    const result=trie.lookup(text);if(!result||!Number.isInteger(result.index)||!Number.isInteger(result.matched)||result.matched<0||result.matched>text.length)throw invalid();
    if(result.index<0||result.matched!==text.length)return {status:1,score:null};
    if(result.index>=trie.count)throw invalid();const score=scores.readDoubleLE(result.index*8);if(!Number.isFinite(score))throw invalid();
    return {status:0,score};
  }});
}
export function parseNativeCompoundScores(input){
  if(!Buffer.isBuffer(input)||input.length<64||input.length>16*1024*1024)throw invalid();
  const bytes=Buffer.from(input),trieStart=bytes.readUInt32LE(0),trieBytes=bytes.readUInt32LE(4),scoreStart=bytes.readUInt32LE(8),count=bytes.readUInt32LE(12);
  if(trieStart!==16||trieBytes<48||trieStart+trieBytes!==scoreStart||!count||count>1000000||scoreStart+count*8!==bytes.length)throw invalid();
  const trie=parseNativeVocabTrie(bytes.subarray(trieStart,scoreStart));if(trie.count!==count)throw invalid();
  return createNativeCompoundScoreLookup(trie,bytes.subarray(scoreStart));
}
export function loadNativeCompoundScores(directory){
  const bytes=loadLanguageResource(directory,'MSTTSLocEnUS.dat',TYPE,INSTANCE,16*1024*1024);return bytes?parseNativeCompoundScores(bytes):null;
}
