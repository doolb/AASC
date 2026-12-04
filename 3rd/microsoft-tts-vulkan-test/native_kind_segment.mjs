/** 原160a08句段起点及类别属性10/11/18；词状态和组关系由调用方提供。 */
import {getNativeKindPosName} from './native_kind_context.mjs';
const invalid=()=>new Error('原类别句段输入无效或未覆盖');
export function getNativeKindSegment(words,index){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(index)||index<0||index>=words.length)throw invalid();
  for(let i=0;i<words.length;i++){
    const word=words[i];if(!word||![0,1,4].includes(word.kind)||!Number.isInteger(word.subtype)||word.subtype<0||word.subtype>0xffffffff||
      typeof word.text!=='string'||!word.text.length||word.text.length>2047||word.text.includes('\0')||
      !Number.isInteger(word.groupFirst)||word.groupFirst < -1||word.groupFirst>i)throw invalid();
  }
  let start=words[index].kind===0?index:null;
  for(let position=index-1;position>=0;position--){
    const first=words[position].groupFirst;if(first>=0&&first!==position)position=first;
    const word=words[position];if(word.kind===1&&word.subtype>=1&&word.subtype<=3)break;
    if(word.kind===0)start=position;
  }
  let count=0,text=' ';
  if(start!==null)for(let position=start;position<words.length;position++){
    const word=words[position];if(word.kind===0||word.kind===4)count++;
    if(word.kind===0)text+=`${word.text} `;
    if(text.length>65536)throw invalid();
  }
  return Object.freeze({start,10:count,11:text});
}

/** 依据本地词性定义生成原句段词/词性字符串，空结果映射为空指针。 */
export function getNativeKindSegmentPos(words,index,definitions){
  if(!definitions||!Array.isArray(definitions.attributes))throw invalid();
  const {start}=getNativeKindSegment(words,index);let text='';
  if(start!==null)for(let position=start;position<words.length;position++){
    const word=words[position];if(word.kind!==0)continue;
    text+=`${word.text}/${getNativeKindPosName(definitions,word.tag)} `;if(text.length>65536)throw invalid();
  }
  return text||null;
}

/** 句段起点的词文本和词性名称，无起点时使用原默认词性。 */
export function getNativeKindSegmentAnchor(words,index,definitions){
  if(!definitions||!Number.isInteger(definitions.defaultTag))throw invalid();
  const {start}=getNativeKindSegment(words,index),word=start===null?null:words[start];
  return Object.freeze({6:word?.text??'',7:getNativeKindPosName(definitions,word===null?definitions.defaultTag:word.tag)});
}
