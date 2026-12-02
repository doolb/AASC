const fs=require('node:fs');
const assert=require('node:assert/strict');
const puppeteer=require('puppeteer');

async function main() {
  const [browserURL,url,tokenPath,reportPath]=process.argv.slice(2);
  const report={passed:false,mediaFiles:0,samples:[],restarts:[]};let browser,page;
  try {
    browser=await puppeteer.connect({browserURL});page=await browser.newPage();
    await page.evaluateOnNewDocument(()=>{
      const Peer=window.RTCPeerConnection;window.testPeers=[];
      window.RTCPeerConnection=class extends Peer{constructor(...args){super(...args);window.testPeers.push(this);}};
      const Socket=window.WebSocket;window.testSockets=[];window.testStats=[];window.testErrors=[];
      window.WebSocket=class extends Socket{
        constructor(...args){super(...args);window.testSockets.push(this);this.addEventListener('message',event=>{if(typeof event.data!=='string')return;const value=JSON.parse(event.data);if(value.type==='video.stats')window.testStats.push(JSON.parse(value.data));if(value.type==='operation.error'||value.type==='rtc.error')window.testErrors.push(value);});}
        send(data){if(typeof data==='string'){const v=JSON.parse(data);if(v.type==='rtc.offer'){v.mediaSource='compute';data=JSON.stringify(v);}}return super.send(data);}
      };
    });
    await page.goto(url);await page.$eval('#token',(element,value)=>{element.value=value;},fs.readFileSync(tokenPath,'utf8'));await page.click('#connect');
    await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled,{timeout:15000});
    await page.click('#toggleTools');
    async function start() {
      await page.click('#videoStart');
      await page.waitForFunction(()=>document.querySelector('#video').videoWidth>0&&document.querySelector('#video').currentTime>0.5,{timeout:40000});
    }
    async function sample(){return page.evaluate(async()=>{
      const pc=window.testPeers.at(-1);const stats=Array.from((await pc.getStats()).values());const video=stats.find(s=>s.type==='inbound-rtp'&&s.kind==='video');const audio=stats.find(s=>s.type==='inbound-rtp'&&s.kind==='audio');
      return {at:Date.now(),time:document.querySelector('#video').currentTime,frames:video?.framesDecoded,bytes:video?.bytesReceived,lost:video?.packetsLost,decoder:video?.decoderImplementation,powerEfficient:video?.powerEfficientDecoder,audioBytes:audio?.bytesReceived,audioEnergy:audio?.totalAudioEnergy,source:window.testStats.at(-1),errors:window.testErrors};
    });}
    if(process.env.VD_DIRECT_SMOKE==='1') {
      await start();const value=await sample();report.connection={source:value.source?.source,width:value.source?.width,height:value.source?.height,decoded:value.frames};assert.ok(value.frames>0);assert.equal(value.source?.source,'compute');
    } else if(process.env.VD_DIRECT_MODE_TEST==='1') {
      await start();
      async function command(value) {return page.evaluate(value=>new Promise((resolve,reject)=>{
        const socket=window.testSockets.find(s=>s.readyState===1);value.id='mode-'+Date.now();
        const timer=setTimeout(()=>{socket.removeEventListener('message',receive);reject(new Error('monitor deadline'));},15000);
        function receive(event){if(typeof event.data!=='string')return;const v=JSON.parse(event.data);if(v.id!==value.id)return;clearTimeout(timer);socket.removeEventListener('message',receive);if(v.error)reject(new Error(v.error));else resolve(JSON.parse(v.data));}
        socket.addEventListener('message',receive);socket.send(JSON.stringify(value));
      }),value);}
      const state=await command({type:'monitor.status'});const monitor=state.outputs.find(o=>o.valid&&o.vendorMonitor);
      assert.ok(monitor,'test requires a virtual monitor');
      try {
        for(const [width,height] of [[1280,720],[monitor.width,monitor.height]]) {
          await command({type:'monitor.mode',target:monitor.target,width,height});
          await page.waitForFunction((w,h)=>document.querySelector('#video').videoWidth===w&&document.querySelector('#video').videoHeight===h,{timeout:25000},width,height);
          await new Promise(r=>setTimeout(r,3000));report.samples.push(await sample());
        }
        assert.ok(report.samples[1].source.generation>report.samples[0].source.generation);
      } finally {await command({type:'monitor.mode',target:monitor.target,width:monitor.width,height:monitor.height});}
    } else {
    await start();await page.click('#audio');report.samples.push(await sample());
    for(let i=0;i<12;i++){await new Promise(r=>setTimeout(r,5000));report.samples.push(await sample());}
    const first=report.samples[0],last=report.samples.at(-1);report.seconds=(last.at-first.at)/1000;report.frames=last.frames-first.frames;report.playbackSeconds=last.time-first.time;
    assert.ok(report.seconds>=60&&report.frames>300);assert.equal(last.source.source,'compute');
    assert.ok(Math.abs(report.playbackSeconds-report.seconds)<3,'playback clock drift');assert.equal(last.errors.length,0);
    for(let i=0;i<10;i++) {
      await page.click('#videoStop');await new Promise(r=>setTimeout(r,600));await start();report.restarts.push(await sample());
    }
    }
    await page.click('#videoStop');await page.click('#disconnect');report.passed=true;
  }catch(error){report.error=error.stack;if(page)report.page=await page.evaluate(()=>({status:document.querySelector('#status')?.textContent,errors:window.testErrors})).catch(()=>null);process.exitCode=1;}
  finally{if(page)await page.close();browser?.disconnect();fs.writeFileSync(reportPath,JSON.stringify(report,null,2));}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
