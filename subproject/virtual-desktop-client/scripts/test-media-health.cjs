'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const text=fs.readFileSync(path.join(__dirname,'../web/modules/media-health.js'),'utf8');
const read=vm.runInNewContext(text+'\ncreateVideoHealth()');
let current={id:'video1',ssrc:11,timestamp:1000,packetsLost:1,packetsReceived:10,bytesReceived:900,
  framesDecoded:4,totalDecodeTime:.01,jitterBufferDelay:.2,jitterBufferEmittedCount:10,jitter:.015};
const route={id:'ice1',currentRoundTripTime:.04};
function sample(values={},pair=route){
  current={...current,timestamp:current.timestamp+2000,...values};
  const summary=read(current,pair).join(' ');
  assert(!/NaN|Infinity|undefined/.test(summary));
  return summary;
}
assert.match(sample(),/视频接收 未知.*区间丢包 未知/);
const bad=sample({packetsLost:4,packetsReceived:107,bytesReceived:250900,jitter:.06},{...route,currentRoundTripTime:.3});
assert.match(bad,/视频接收 1.00 Mbps.*区间丢包 3.0%（3\/100）/);
for(const hint of ['近期丢包偏高','抖动偏高','往返偏高','解码未前进'])assert(bad.includes(hint));
const ok=sample({packetsReceived:207,bytesReceived:350900,framesDecoded:24,totalDecodeTime:.09,
  jitter:.001,jitterBufferDelay:.3,jitterBufferEmittedCount:30});
assert.match(ok,/视频接收 0.40 Mbps.*区间丢包 0.0%.*缓冲 5.0 ms.*解码 4.0 ms.*RTT 40.0 ms/);
assert(!/偏高|未前进/.test(ok));
assert.match(sample({}),/区间丢包 未知/);
assert.match(sample({packetsLost:2,packetsReceived:310}),/区间丢包 未知/);
assert.match(sample({bytesReceived:0,packetsReceived:0}),/视频接收 未知.*区间丢包 未知/);
for(const change of [{ssrc:22},{id:'video2'},{timestamp:0},{timestamp:12000},{bytesReceived:undefined,packetsLost:-1}]){
  assert.match(sample(change),/视频接收 未知.*区间丢包 未知/);
}
assert.match(sample({bytesReceived:5000,packetsReceived:5,packetsLost:0},{id:'ice2'}),/视频接收 未知.*区间丢包 未知.*RTT 未知/);
assert.match(sample({bytesReceived:8000,packetsReceived:10}),/视频接收 未知.*区间丢包 未知/);
assert.equal(read(null)[0],'接收统计未知');
assert.match(sample({packetsReceived:14}),/视频接收 未知.*区间丢包 未知/);
console.log('目标与接收统计分离、空窗、丢包、解码、抖动、恢复、换路、流重置和缺失样本通过');
