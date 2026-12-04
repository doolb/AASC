/** 原161e60的相邻词来源跨度投影；字段由调用方提供。 */
const invalid=()=>new Error('原类别来源边界无效或未覆盖');
const uint=(value)=>Number.isInteger(value)&&value>=0&&value<=0xffffffff;
export function nativeKindBoundary(previous,next){
  for(const word of [previous,next])if(word!==null&&(!word||!uint(word.start)||!uint(word.length)||
      !(word.attribute===null||typeof word.attribute==='string'&&word.attribute.length<=512&&!word.attribute.includes('\0'))))throw invalid();
  if(previous===null||next===null)return 0;
  if(previous.attribute!==null&&next.attribute!==null&&previous.start===next.start&&previous.attribute!=='sp:default')return 1;
  return ((previous.start+previous.length)>>>0)<next.start?1:0;
}
export function getNativeKindBoundaries(words,index){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(index)||index<0||index>=words.length)throw invalid();
  return Object.freeze({14:nativeKindBoundary(words[index-1]??null,words[index]),15:nativeKindBoundary(words[index],words[index+1]??null)});
}
