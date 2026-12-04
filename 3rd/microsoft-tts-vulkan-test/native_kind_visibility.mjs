/** 原词辅助跳过标志的受限投影；入口字段须由调用方独立提供。 */
export function getNativeKindSecondarySkip({kind,normalSkip,sourceSpanNodes,pronNonempty}){
  if(!Number.isInteger(kind)||kind<0||kind>0xffffffff||![0,1].includes(normalSkip)||
     !Number.isInteger(sourceSpanNodes)||sourceSpanNodes<0||sourceSpanNodes>1024||![0,1].includes(pronNonempty)){
    throw new Error('原词辅助跳过入口无效或未覆盖');
  }
  return normalSkip===0&&kind!==1&&sourceSpanNodes>0&&pronNonempty===1?0:1;
}
