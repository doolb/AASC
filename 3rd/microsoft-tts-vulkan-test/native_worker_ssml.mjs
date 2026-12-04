/** 原Windows工作者的SSML文本起始位置；调用方提供已解析的完整音色名。 */
export function nativeWorkerSsmlTextOffset(voice,speed){
  if(typeof voice!=='string'||!voice.length||voice.length>256||voice.includes('\0')||!Number.isInteger(speed)||speed < -10||speed > 10)throw new Error('原工作者SSML入口无效或未覆盖');
  const escaped=voice.replace(/[&<>"']/gu,(char)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]));
  const rate=`${speed<0?'-':'+'}${Math.abs(speed*10).toFixed(2)}%`;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN"><voice name="${escaped}"><prosody rate="${rate}">`.length;
}

/** 原拆段连续且无字符删除时，以UTF-16长度累计各段源位置。 */
export function nativeWorkerSsmlSegmentOffsets(segments,voice,speed){
  if(!Array.isArray(segments)||!segments.length||segments.length>64||segments.some((segment)=>typeof segment!=='string'||!segment.length)||segments.reduce((sum,segment)=>sum+segment.length,0)>1024)throw new Error('原工作者段落无效或未覆盖');
  let position=nativeWorkerSsmlTextOffset(voice,speed);
  return segments.map((segment)=>{const offset=position;position+=segment.length;return offset;});
}
