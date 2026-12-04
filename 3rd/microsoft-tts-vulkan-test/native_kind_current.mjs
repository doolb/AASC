/** 按原候选规则计算当前词的类别和子类；不处理前词联动。 */
export function classifyNativeKindCurrent(table,word,provider){
  if(!table||!Number.isInteger(table.attributeCount)||table.attributeCount<1||table.attributeCount>256||typeof table.lookup!=='function'||typeof table.findRule!=='function'||!word||typeof word.text!=='string'||!word.text.length||
      ![0,1,4].includes(word.kind)||!Number.isInteger(word.subtype)||word.subtype<0||word.subtype>0xffffffff||typeof provider!=='function')throw new Error('原类别当前词输入无效或未覆盖');
  const key=table.lookup(word.text);if(key<0)return Object.freeze({status:1,kind:word.kind,subtype:word.subtype});
  // 原分类器把资源表最后一个槽位设为常量，不能使用同编号的上下文属性。
  const rule=table.findRule(key,(id)=>id===table.attributeCount-1?'W':provider(id)),subtype=rule?.value??8;
  return Object.freeze({status:0,kind:rule&&subtype!==8?1:word.kind,subtype});
}

/** 受限单次分类的整链状态投影；词对象字段仍由调用方构造。 */
export function classifyNativeKindChain(table,words,index,provider){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(index)||index<0||index>=words.length||
    words.some((word)=>!word||![0,1,4].includes(word.kind)||!Number.isInteger(word.subtype)||word.subtype<0||word.subtype>0xffffffff))throw new Error('原类别词链无效或未覆盖');
  const current=classifyNativeKindCurrent(table,words[index],provider),result=words.map(({kind,subtype})=>({kind,subtype}));
  if(current.status===0){
    result[index]={kind:current.kind,subtype:current.subtype};
    if(current.subtype!==8&&index>0&&words[index-1].kind===0)result[index-1].subtype=current.subtype;
  }
  return {status:current.status,words:result};
}
