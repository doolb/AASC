// 每个 Peer 单独持有上次采样。宿主目标码率和收到的 RTP 视频载荷具有不同含义，不能相互替代。
function createVideoHealth(){
  let previous;
  const counter=value=>Number.isSafeInteger(value)&&value>=0;
  const duration=value=>Number.isFinite(value)&&value>=0;
  const format=(value,unit,digits=1)=>Number.isFinite(value)?value.toFixed(digits)+' '+unit:'未知';
  function read(sample,pair){
    const before=previous;
    if(!sample){
      previous=undefined;
      return ['接收统计未知'];
    }
    const {id,ssrc,timestamp,bytesReceived,packetsLost,packetsReceived,framesDecoded,totalDecodeTime,
      jitterBufferDelay,jitterBufferEmittedCount,framesPerSecond,jitter}=sample;
    const route=pair?.id;
    const elapsed=timestamp-before?.timestamp;
    const comparable=!!before&&!!id&&id===before.id&&ssrc===before.ssrc&&!!route&&route===before.route&&
      Number.isFinite(elapsed)&&elapsed>=250&&elapsed<=8000;
    const delta=(name,valid=counter)=>{
      const curr=sample[name],old=before?.[name];
      return comparable&&valid(curr)&&valid(old)&&curr>=old?curr-old:null;
    };
    const bytes=delta('bytesReceived'),lost=delta('packetsLost'),received=delta('packetsReceived');
    const decoded=delta('framesDecoded'),decodedTime=delta('totalDecodeTime',duration);
    const buffered=delta('jitterBufferEmittedCount'),bufferTime=delta('jitterBufferDelay',duration);
    // 迟到包可能使累计丢包数回落，当前区间跳过，下一轮从修正后的基线起算。
    const total=lost!==null&&received!==null?lost+received:0;
    const fraction=total>0?lost/total:null;
    const rate=bytes===null?null:bytes*8/elapsed/1000;
    const rtt=pair?.currentRoundTripTime;
    const parts=['视频接收 '+format(rate,'Mbps',2),
      '区间丢包 '+(fraction===null?'未知':(fraction*100).toFixed(1)+'%（'+lost+'/'+total+'）')];
    if(duration(framesPerSecond))parts.push('解码 '+framesPerSecond+' fps');
    if(counter(packetsLost))parts.push('累计丢包 '+packetsLost);
    if(buffered>0&&bufferTime!==null)parts.push('缓冲 '+format(bufferTime/buffered*1000,'ms'));
    if(decoded>0&&decodedTime!==null)parts.push('解码 '+format(decodedTime/decoded*1000,'ms'));
    parts.push('RTT '+format(duration(rtt)?rtt*1000:null,'ms'));
    const warnings=[];
    if(fraction>.02)warnings.push('近期丢包偏高');
    if(duration(jitter)&&jitter>.05)warnings.push('抖动偏高');
    if(duration(rtt)&&rtt>.25)warnings.push('往返偏高');
    if(warnings.length)parts.push(warnings.join('、')+'，可降低画质或切换路径');
    if(bytes>10000&&decoded===0)parts.push('有视频数据但解码未前进，请检查解码或重启视频');
    previous={id,ssrc,timestamp,route,bytesReceived,packetsLost,packetsReceived,framesDecoded,
      totalDecodeTime,jitterBufferDelay,jitterBufferEmittedCount};
    return parts;
  }
  return read;
}
