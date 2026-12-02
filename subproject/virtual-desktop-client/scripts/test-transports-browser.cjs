const fs=require('node:fs'),assert=require('node:assert/strict'),puppeteer=require('puppeteer');
// 在指定 Windows 浏览器上验证实际两条媒体链路、切换与重连；只保存统计，不录制视频。
(async()=>{
 const [browserURL,url,output]=process.argv.slice(2);
 const browser=await puppeteer.connect({browserURL}),page=await browser.newPage();const report={passed:false,samples:[]};
 try{
  await page.evaluateOnNewDocument(()=>{
   window.pacingPeers=[];window.pacingStats=[];window.pacingErrors=[];
   const Peer=window.RTCPeerConnection;window.RTCPeerConnection=class extends Peer{constructor(...args){super(...args);window.pacingPeers.push(this);}};
   const Socket=window.WebSocket;window.WebSocket=class extends Socket{constructor(...args){super(...args);this.addEventListener('message',e=>{if(typeof e.data!=='string')return;const m=JSON.parse(e.data);if(m.type==='video.stats')window.pacingStats.push(JSON.parse(m.data));if(m.type==='operation.error'||m.type==='rtc.error')window.pacingErrors.push(m);});}send(data){const m=JSON.parse(data);if(m.type==='video.start'||m.type==='rtc.offer')m.mediaSource='compute';super.send(JSON.stringify(m));}};
  });
  await page.goto(url);await page.$eval('#address',e=>e.value='127.0.0.1');await page.click('#connect');await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);await page.click('#toggleTools');
  for(const transport of ['fmp4','webrtc','fmp4']){
   await page.select('#videoTransport',transport);await page.click('#videoStart');
   await page.waitForFunction(()=>document.querySelector('#video').currentTime>.5&&document.querySelector('#video').videoWidth>0,{timeout:60000});
   const seconds=report.samples.length<2?120:5;
   const measured=await page.evaluate(seconds=>new Promise(resolve=>{
    const v=document.querySelector('#video'),gaps=[];let last=0,active=true;const start=v.currentTime,begin=performance.now();
    function frame(now){if(!active)return;if(last)gaps.push(now-last);last=now;v.requestVideoFrameCallback(frame);}v.requestVideoFrameCallback(frame);
    setTimeout(async()=>{active=false;gaps.sort((a,b)=>a-b);const peer=window.pacingPeers.at(-1);let rtc=null;if(peer?.connectionState==='connected')rtc=Array.from((await peer.getStats()).values()).filter(s=>s.type==='inbound-rtp').map(s=>({kind:s.kind,frames:s.framesDecoded,bytes:s.bytesReceived,decoder:s.decoderImplementation}));
     resolve({seconds:(performance.now()-begin)/1000,playbackSeconds:v.currentTime-start,width:v.videoWidth,height:v.videoHeight,frames:gaps.length,p95:gaps[Math.floor(gaps.length*.95)],max:gaps.at(-1),over100:gaps.filter(x=>x>100).length,over250:gaps.filter(x=>x>250).length,over500:gaps.filter(x=>x>500).length,actual:document.querySelector('#transportStatus').textContent,rtc,source:window.pacingStats.at(-1),errors:window.pacingErrors});
    },seconds*1000);
   }),seconds);
   assert.ok(measured.frames>seconds*8,JSON.stringify(measured));assert.equal(measured.errors.length,0);assert.ok(measured.actual.includes(transport==='webrtc'?'WebRTC':'fMP4'));if(transport==='webrtc')assert.ok(measured.rtc.some(s=>s.kind==='video'&&s.frames>0));
   report.samples.push({transport,...measured});await page.click('#videoStop');await new Promise(r=>setTimeout(r,1000));
  }
  await page.click('#disconnect');report.passed=true;
 }catch(error){report.error=error.stack;report.status=await page.$eval('#status',e=>e.textContent).catch(()=>null);process.exitCode=1;}
 finally{await page.close();browser.disconnect();fs.writeFileSync(output,JSON.stringify(report,null,2));}
})().catch(error=>{console.error(error);process.exitCode=1;});
