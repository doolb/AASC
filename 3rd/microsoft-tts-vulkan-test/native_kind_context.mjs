/** 原类别提供者的直接相邻词文本；其他上下文属性仍由调用方提供。 */
export function getNativeKindNeighbors(words,index){
  if(!Array.isArray(words)||!words.length||words.length>1024||!Number.isInteger(index)||index<0||index>=words.length||
      words.some((word)=>!word||typeof word.text!=='string'||!word.text.length||word.text.length>2047||word.text.includes('\0')))throw new Error('原类别相邻词输入无效或未覆盖');
  return Object.freeze({12:words[index-1]?.text??'',13:words[index+1]?.text??''});
}

/** 原提供者按相邻词编号查词性名称；编号应由上游产生。 */
export function getNativeKindNeighborPos(words,index,definitions){
  getNativeKindNeighbors(words,index);
  if(!definitions||!Array.isArray(definitions.attributes)||!Number.isInteger(definitions.defaultTag)||definitions.defaultTag<0||definitions.defaultTag>65535)throw new Error('原类别邻词性定义无效');
  const name=(word)=>getNativeKindPosName(definitions,word===undefined?definitions.defaultTag:word.tag);
  return Object.freeze({16:name(words[index-1]),17:name(words[index+1])});
}

/** 原词性编号到本地词性名称的受限映射。 */
export function getNativeKindPosName(definitions,tag){
  if(!definitions||!Array.isArray(definitions.attributes)||!Number.isInteger(tag)||tag<0||tag>65535)throw new Error('原类别词性编号无效');
  const value=definitions.attributes[tag]?.name;if(typeof value!=='string'||!value.length||value.includes('\0'))throw new Error('原类别词性编号未覆盖');return value;
}

/** 原提供者跨两个节点取文本；缺失的节点映射为空串。 */
export function getNativeKindSecondNeighbors(words,index){
  getNativeKindNeighbors(words,index);
  return Object.freeze({19:words[index-2]?.text??'',20:words[index+2]?.text??''});
}
