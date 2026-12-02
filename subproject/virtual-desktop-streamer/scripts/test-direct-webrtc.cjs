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
        constructor(...args){super(...args);window.testSockets.push(this);this.addEventListener('message',event=>{if(typeof event.data!=='string')return;const value=JSON.parse(event.data);if(value.type==='config.current')window.testConfig=JSON.parse(value.data);if(value.type==='video.stats')window.testStats.push(JSON.parse(value.data));if(value.type==='operation.error'||value.type==='rtc.error')window.testErrors.push(value);});}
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
    if(process.env.VD_DIRECT_SCALE_TEST==='1') {
      const previous=await page.evaluate(()=>window.testConfig);
      assert.ok(previous);
      async function configure(value) {
        return page.evaluate(value=>new Promise((resolve,reject)=>{
          const socket=window.testSockets.find(s=>s.readyState===1);value={type:'config.set',scope:'video.resolution',...value,id:'scale-'+Date.now()};
          const timer=setTimeout(()=>{socket.removeEventListener('message',receive);reject(new Error('scale config deadline'));},15000);
          function receive(event){if(typeof event.data!=='string')return;const v=JSON.parse(event.data);if(v.id!==value.id)return;clearTimeout(timer);socket.removeEventListener('message',receive);v.error?reject(new Error(v.error)):resolve(JSON.parse(v.data));}
          socket.addEventListener('message',receive);socket.send(JSON.stringify(value));
        }),value);
      }
      try {
        for(const name of ['source','1080p','900p','720p','540p','360p','custom']) {
          await configure({encodingResolution:name,maxWidth:name==='custom'?1024:0,maxHeight:name==='custom'?768:0});
          await start();await page.waitForFunction(name=>window.testStats.at(-1)?.encodingResolution===name,{timeout:15000},name);
          const value=await sample();const dimensions=await page.$eval('#video',v=>({width:v.videoWidth,height:v.videoHeight}));
          assert.ok(value.frames>0);assert.equal(value.source.width,dimensions.width);assert.equal(value.source.height,dimensions.height);
          if(report.samples.length) {
            const original=report.samples[0];let bounds={'1080p':[1920,1080],'900p':[1600,900],'720p':[1280,720],'540p':[960,540],'360p':[640,360],custom:[1024,768]}[name];
            if(name!=='custom' && original.height>original.width)bounds=bounds.slice().reverse();
            const ratio=Math.min(1,bounds[0]/original.width,bounds[1]/original.height);
            assert.equal(dimensions.width,Math.floor(original.width*ratio/2)*2);assert.equal(dimensions.height,Math.floor(original.height*ratio/2)*2);
          }
          report.samples.push({name,...dimensions,...value});
          await page.click('#videoStop');await new Promise(r=>setTimeout(r,600));
        }
      } finally {await configure({encodingResolution:previous.encodingResolution,maxWidth:previous.maxWidth,maxHeight:previous.maxHeight});report.restored=true;}
    } else if(process.env.VD_DIRECT_SMOKE==='1') {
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
          const config=await page.evaluate(()=>window.testConfig);
          let bounds={'source':[width,height],'1080p':[1920,1080],'900p':[1600,900],'720p':[1280,720],'540p':[960,540],'360p':[640,360],custom:[config.maxWidth,config.maxHeight]}[config.encodingResolution||'720p'];
          if(config.encodingResolution!=='custom' && config.encodingResolution!=='source' && height>width)bounds=bounds.slice().reverse();
          const ratio=Math.min(1,bounds[0]/width,bounds[1]/height),expectedWidth=Math.floor(width*ratio/2)*2,expectedHeight=Math.floor(height*ratio/2)*2;
          await page.waitForFunction((w,h)=>document.querySelector('#video').videoWidth===w&&document.querySelector('#video').videoHeight===h,{timeout:25000},expectedWidth,expectedHeight);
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
