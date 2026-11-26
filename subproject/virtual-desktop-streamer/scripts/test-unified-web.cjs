const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const puppeteer=require('puppeteer');
// 在真实宿主上测试原码流与单帧截图；不向报告写入凭据或音视频内容。
(async()=>{
 const [url,tokenPath]=process.argv.slice(2);
 const token=(await fs.readFile(tokenPath,'utf8')).trim();
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,protocolTimeout:60000,args:['--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required']});
 const page=await browser.newPage();const errors=[];
 const cdp=await page.createCDPSession();await cdp.send('Network.enable');cdp.on('Network.webSocketFrameReceived',({response})=>{if(response.opcode!==1)return;try{const m=JSON.parse(response.payloadData);if(['video.pending','video.format','video.ready','desktop.pending','desktop.ready','operation.error'].includes(m.type))console.log('reply:',m.type,m.error||'');}catch{}});
 page.on('pageerror',error=>errors.push(error.message));
 try{
  console.log('stage: page');await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
  console.log('stage: auth');await page.evaluate(value=>{document.querySelector('#token').value=value},token);await page.evaluate(()=>document.querySelector('#connect').click());await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);
  console.log('stage: telemetry');await page.evaluate(()=>document.querySelector('#telemetry').click());await page.waitForFunction(()=>document.querySelector('#metrics').textContent.includes('CPU'),{timeout:15000});
  console.log('stage: snapshot');await page.evaluate(()=>document.querySelector('#snapshot').click());await page.waitForFunction(()=>document.querySelector('#snapshotImage').naturalWidth>100&&document.querySelector('#status').textContent==='已收到宿主截图',{timeout:40000});
  const snapshot=await page.evaluate(()=>{const image=document.querySelector('#snapshotImage');return {width:image.naturalWidth,height:image.naturalHeight}});
  console.log('stage: video');await page.evaluate(()=>document.querySelector('#videoStart').click());await page.waitForFunction(()=>document.querySelector('#video').videoWidth>100&&document.querySelector('#video').currentTime>.2,{timeout:40000});
  const video=await page.evaluate(()=>{const video=document.querySelector('#video');return {width:video.videoWidth,height:video.videoHeight,time:video.currentTime,frames:video.getVideoPlaybackQuality?.().totalVideoFrames}});
  const oldImage=await page.evaluate(()=>document.querySelector('#snapshotImage').src);
  await page.evaluate(()=>document.querySelector('#snapshot').click());await page.waitForFunction(old=>document.querySelector('#snapshotImage').src!==old&&document.querySelector('#snapshotImage').naturalWidth>100,{timeout:20000},oldImage);
  await page.evaluate(()=>document.querySelector('#videoStop').click());await page.evaluate(()=>document.querySelector('#disconnect').click());await page.waitForFunction(()=>!document.querySelector('#connect').disabled);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,snapshot,video,checks:['v2-auth','telemetry','host-snapshot','native-h264-mse','snapshot-during-native-video','release']}));
 }catch(error){console.error(JSON.stringify(await Promise.race([page.evaluate(()=>({status:document.querySelector('#status')?.textContent,metrics:document.querySelector('#metrics')?.textContent,videoError:document.querySelector('#video')?.error?.message,videoState:document.querySelector('#video')?.readyState})).catch(()=>({diagnostic:'page-unavailable'})),new Promise(resolve=>setTimeout(()=>resolve({diagnostic:'timeout'}),2000))])));throw error;}
 finally{let timer;await Promise.race([browser.close().catch(()=>{}),new Promise(resolve=>{timer=setTimeout(()=>{browser.disconnect();browser.process()?.kill('SIGKILL');resolve();},5000);})]);clearTimeout(timer);}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
