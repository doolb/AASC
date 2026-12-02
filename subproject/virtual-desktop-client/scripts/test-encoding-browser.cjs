const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),puppeteer=require('puppeteer');
// 实际浏览器使用已部署页面，通过界面保存和重开；媒体与权威配置均来自宿主。
(async()=>{
 const [browserURL,url,tokenFile,output,transport='webrtc']=process.argv.slice(2);
 const browser=await puppeteer.connect({browserURL}),page=await browser.newPage();const report={passed:false,transport,samples:[]};let previous;
 try{
  if(transport==='fmp4'){const media=await page.createCDPSession();await media.send('Media.enable');report.mediaMessages=[];media.on('Media.playerMessagesLogged',event=>{report.mediaMessages.push(...event.messages);if(report.mediaMessages.length>30)report.mediaMessages.splice(0,report.mediaMessages.length-30);});}
  await page.evaluateOnNewDocument(mode=>{
   // 通过真实界面选传输，不再伪装平台。
   const Socket=window.WebSocket;window.testSockets=[];window.testConfig=null;
   window.WebSocket=class extends Socket{constructor(...args){super(...args);window.testSockets.push(this);this.addEventListener('message',e=>{if(typeof e.data!=='string')return;const m=JSON.parse(e.data);if(m.type==='config.current'&&!m.scope)window.testConfig=JSON.parse(m.data);});}};
  },transport);
  await page.goto(url);await page.$eval('#token',(e,v)=>e.value=v,fs.readFileSync(tokenFile,'utf8').trim());await page.click('#connect');
  await page.waitForFunction(()=>!document.querySelector('#encodingFields').disabled,{timeout:15000});previous=await page.evaluate(()=>window.testConfig);await page.click('#toggleTools');await page.select('#videoTransport',transport);
  for(const preset of ['source','1080p','900p','720p','540p','360p','custom']){
   const before=await page.$eval('#video',v=>({width:v.videoWidth,height:v.videoHeight}));
   await page.select('#encodingSource','compute');await page.select('#encodingResolution',preset);
   if(preset==='custom')await page.evaluate(()=>{document.querySelector('#encodingWidth').value=1024;document.querySelector('#encodingHeight').value=768;});
   await page.click('#saveEncoding');await page.waitForFunction(()=>!document.querySelector('#encodingFields').disabled&&document.querySelector('#encodingNotice').textContent.includes('已保存'),{timeout:30000});
   if(before.width)assert.deepEqual(await page.$eval('#video',v=>({width:v.videoWidth,height:v.videoHeight})),before,'保存不应中断现有画面');
   await page.click('#restartEncoding');await page.waitForFunction(()=>!document.querySelector('#restartEncoding').disabled,{timeout:20000});let expected=report.samples[0];
   if(expected){const bounds={source:[expected.width,expected.height],'1080p':[1920,1080],'900p':[1600,900],'720p':[1280,720],'540p':[960,540],'360p':[640,360],custom:[1024,768]}[preset];if(preset!=='custom'&&expected.height>expected.width)bounds.reverse();const ratio=Math.min(1,bounds[0]/expected.width,bounds[1]/expected.height);expected={width:Math.floor(expected.width*ratio/2)*2,height:Math.floor(expected.height*ratio/2)*2};}
   await page.waitForFunction(e=>{const v=document.querySelector('#video');return v.readyState>=2&&v.getVideoPlaybackQuality().totalVideoFrames>0&&v.videoWidth>0&&v.currentTime>1&&(!e||(v.videoWidth===e.width&&v.videoHeight===e.height));},{timeout:45000},expected||null);
   const sample=await page.$eval('#video',v=>({width:v.videoWidth,height:v.videoHeight,time:v.currentTime,frames:v.getVideoPlaybackQuality().totalVideoFrames,dropped:v.getVideoPlaybackQuality().droppedVideoFrames}));assert.ok(sample.frames>0);report.samples.push({preset,...sample});
   // 可选持续播放验收：按媒体时间等待，停止出帧必须超时失败，不能只等待墙钟时间。
   const holdSeconds=Number(process.env.VD_HOLD_SECONDS||0);
   if(preset==='720p'&&holdSeconds>0){
    await page.waitForFunction(start=>document.querySelector('#video').currentTime>=start,{timeout:(holdSeconds+30)*1000},sample.time+holdSeconds);
    const end=await page.$eval('#video',v=>({time:v.currentTime,frames:v.getVideoPlaybackQuality().totalVideoFrames,dropped:v.getVideoPlaybackQuality().droppedVideoFrames}));
    assert.ok(end.frames>sample.frames);report.continuous={preset,seconds:end.time-sample.time,frames:end.frames-sample.frames,dropped:end.dropped-sample.dropped,presented:end.frames-sample.frames-(end.dropped-sample.dropped)};assert.ok(report.continuous.presented>=30,'持续播放必须实际呈现至少30帧');
   }
  }
  report.passed=true;
 }catch(error){report.error=error.stack;report.page=await page.evaluate(()=>({status:document.querySelector('#status')?.textContent,notice:document.querySelector('#encodingNotice')?.textContent})).catch(()=>null);process.exitCode=1;}
 finally{
  try{if(previous)await page.evaluate(async previous=>{
   const socket=window.testSockets.find(s=>s.readyState===1);if(!socket)throw new Error('restore connection unavailable');
   for(const value of [{scope:'video.source',mediaSource:previous.mediaSource},{scope:'video.resolution',encodingResolution:previous.encodingResolution,maxWidth:previous.maxWidth,maxHeight:previous.maxHeight},{scope:'browser.media',browserBandwidth:previous.browserBandwidth}])await new Promise((resolve,reject)=>{
    const id='restore-'+Math.random(),timer=setTimeout(()=>{socket.removeEventListener('message',receive);reject(new Error('restore timeout'));},10000);
    function receive(e){if(typeof e.data!=='string')return;const m=JSON.parse(e.data);if(m.id!==id)return;clearTimeout(timer);socket.removeEventListener('message',receive);m.error?reject(new Error(m.error)):resolve();}
    socket.addEventListener('message',receive);socket.send(JSON.stringify({type:'config.set',id,...value}));
   });
  },previous);report.restored=!!previous;}catch(error){report.restoreError=error.message;report.passed=false;process.exitCode=1;}
  await page.close();browser.disconnect();fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
