const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {WebSocketServer}=require('ws');
const puppeteer=require('puppeteer');
const waitUntil=async predicate=>{const deadline=Date.now()+5000;while(!predicate()){if(Date.now()>deadline)throw new Error('等待宿主测试状态超时');await new Promise(resolve=>setTimeout(resolve,10));}};

// 浏览器实际检查布局和既有控制协议；测试服务不启动宿主媒体。
(async()=>{
 const html=await require('./build-web.cjs')();
 // 无需真实等待超时边界，单调时钟覆盖隐藏、继续和上轮取消。浏览器下的完整播放另由 test:media:route 验证。
 const factory=require('node:vm').runInNewContext(await fs.readFile(path.join(__dirname,'../web/modules/video-startup.js'),'utf8')+'\nvideoStartupClock');
 let now=0;const timer=factory(()=>now);
 timer.start();now=39999;assert.equal(timer.check(),'');now++;assert.match(timer.check(),/未收到视频数据/);assert.equal(timer.check(),'');
 timer.start();now+=1000;timer.data();now+=14999;timer.data();timer.hidden(true);now+=120000;
 assert.equal(timer.check(),'');timer.hidden(false);assert.equal(timer.check(),'');now++;assert.match(timer.check(),/未出画/);
 timer.start();timer.cancel();now+=90000;assert.equal(timer.check(),'');
 const server=http.createServer((_request,response)=>{response.setHeader('Content-Type','text/html; charset=utf-8');response.end(html);});
 const sockets=new WebSocketServer({server});const messages=[];const snapshotReplies=[];let hostClipboard='宿主初始文本';let clipSeq=1;let config={autoSleep:false,browserBandwidth:"low300",mediaSource:"auto",encodingResolution:"720p",maxWidth:0,maxHeight:0,absolutePointerMode:"mouse"};
 sockets.on('connection',socket=>socket.on('message',data=>{
  const message=JSON.parse(String(data));messages.push(message);const send=value=>socket.send(JSON.stringify(value));
  switch(message.type){
   case 'session.authenticate':hostClipboard='宿主初始文本';clipSeq=1;send({type:'session.ready',video:true,webrtc:true,audio:true,gamepad:true,power:true,telemetry:true,textInput:true,clipboard:true,clipboardImage:true});send({type:'config.current',data:JSON.stringify(config)});break;
   case 'config.set':
    for(const key of Object.keys(config))if(Object.hasOwn(message,key))config[key]=message[key];
    send({type:'config.current',id:'other-client',scope:message.scope,data:JSON.stringify(config)});
    send({type:'config.current',id:message.id,scope:message.scope,data:JSON.stringify(config)});break;
   case 'desktop.snapshot':socket.send(Buffer.from([3,1,2,3]));snapshotReplies.push(()=>send({type:'desktop.ready',id:message.id}));break;
   case 'telemetry.start':send({type:'telemetry.sample',data:JSON.stringify({cpuPercent:12.5,memoryUsedBytes:1024*1024,foregroundApp:'UI Test'})});break;
   case 'clipboard.get':send({type:'clipboard.text',id:message.id,data:hostClipboard,sequence:clipSeq});break;
   case 'clipboard.image.get':{
    const tinyPng=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cff01f00040101ff71eb47e50000000049454e44ae426082','hex');
    send({type:'clipboard.image',id:message.id,sequence:clipSeq,size:tinyPng.length});
    socket.send(Buffer.concat([Buffer.from([4]),tinyPng]));
    break;
   }
   case 'clipboard.set':hostClipboard=message.data||'';clipSeq++;send({type:'clipboard.accepted',id:message.id,sequence:clipSeq});break;
   case 'clipboard.subscribe':if(message.enabled!==false)send({type:'clipboard.text',id:message.id,data:hostClipboard,sequence:clipSeq});break;
  }
 }));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
 const output=path.join(__dirname,'../artifacts/ui-review');await fs.mkdir(output,{recursive:true});
 const profile=await fs.mkdtemp(path.join(output,'chromium-profile-'));
 const browser=await puppeteer.launch({headless:true,userDataDir:profile,executablePath:process.env.VD_TEST_CHROMIUM||undefined,args:['--no-sandbox','--no-proxy-server','--disable-gpu','--disable-dev-shm-usage']}).catch(error=>{sockets.close();server.close();throw error;});
 const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
 // 捕获构造参数，避免连接外部 ICE；真实 UDP 互通由独立网络测试覆盖。
 await page.evaluateOnNewDocument(()=>{
  window.testRtcConfigurations=[];
  window.RTCPeerConnection=class {
   constructor(value){window.testRtcConfigurations.push(value);this.localDescription=null;}
   addTransceiver(){} async createOffer(){return {type:'offer',sdp:'test'};} async setLocalDescription(value){this.localDescription=value;} close(){}
  };
 });
 try{
  for(const viewport of [{width:1440,height:900},{width:1024,height:768},{width:390,height:844},{width:844,height:390}]){
   config.autoSleep=false;await page.setViewport(viewport);await page.goto(`http://127.0.0.1:${port}/`);
   const dimensions=async()=>page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,height:document.documentElement.clientHeight,scrollHeight:document.documentElement.scrollHeight}));
   let size=await dimensions();assert.ok(size.scroll<=size.width+1,JSON.stringify({viewport,screen:'home',size}));
   await page.screenshot({path:path.join(output,`web-home-${viewport.width}.png`)});
   await page.evaluate(p=>{document.querySelector('#port').value=p;document.querySelector('#token').value='ui-test-secret';},port);
   await page.click('#connect');await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);
   assert.equal(await page.$eval('#homePanel',element=>element.hidden),true);
   assert.equal(await page.$eval('#token',element=>element.value),'');
   assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('ui-test-secret')),false);
   await page.click('#toggleTools');
   await page.waitForFunction(()=>!document.querySelector('#encodingFields').disabled);
   for(const preset of ['source','1080p','900p','720p','540p','360p','custom']){
    await page.select('#encodingSource','compute');await page.select('#encodingResolution',preset);
    if(preset==='custom')await page.evaluate(()=>{document.querySelector('#encodingWidth').value=1024;document.querySelector('#encodingHeight').value=768;});
    await page.click('#saveEncoding');await page.waitForFunction(()=>!document.querySelector('#encodingFields').disabled&&document.querySelector('#encodingNotice').textContent.includes('已保存'));
    assert.equal(config.encodingResolution,preset);assert.equal(config.mediaSource,'compute');
   }
   const saved=messages.filter(m=>m.type==='config.set').length;
   await page.evaluate(()=>{document.querySelector('#encodingWidth').value=1023;});await page.click('#saveEncoding');
   await page.waitForFunction(()=>document.querySelector('#encodingNotice').textContent.includes('偶数'));
   assert.equal(messages.filter(m=>m.type==='config.set').length,saved);
   await page.click('#snapshot');await page.waitForFunction(()=>!!document.querySelector('#snapshotImage').src);assert.equal(await page.$eval('#videoStart',element=>element.disabled),true);snapshotReplies.shift()();await page.waitForFunction(()=>!document.querySelector('#videoStart').disabled);await page.click('[data-tool="input"]');await page.click('#shortcutKeys button');
   await page.select('#absolutePointerMode','touch');
   await page.waitForFunction(()=>document.querySelector('#absolutePointerMode').value==='touch');
   assert.equal(config.absolutePointerMode,'touch');
   await page.select('#absolutePointerMode','mouse');
   await waitUntil(()=>config.absolutePointerMode==='mouse');
   assert.equal(config.absolutePointerMode,'mouse');
   const imeBefore=messages.length;
   await page.evaluate(()=>{const input=document.querySelector('#textInput');input.value='你好中文🎉';input.dispatchEvent(new CompositionEvent('compositionend',{data:'你好中文🎉',bubbles:true}));});
   await page.evaluate(()=>{const sink=document.querySelector('#imeSink');sink.value='画面中文上屏';sink.dispatchEvent(new CompositionEvent('compositionend',{data:'画面中文上屏',bubbles:true}));});
   await page.click('#sendText');
   const repeatBefore=messages.length;
   await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerdown',{pointerId:1,bubbles:true}));});
   await waitUntil(()=>messages.slice(repeatBefore).filter(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87).length>=2);
   await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerup',{pointerId:1,bubbles:true}));});
   await waitUntil(()=>messages.slice(repeatBefore).some(m=>m.type==='input.send'&&m.kind==='KeyUp'&&m.code===87));
   assert.ok(messages.slice(repeatBefore).filter(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87).length>=2,'快捷按键长按应触发多次 KeyDown');
   assert.ok(messages.slice(repeatBefore).some(m=>m.type==='input.send'&&m.kind==='KeyUp'&&m.code===87),'快捷按键松开应发送 KeyUp');
   // 同键双触点：先抬起一个 pointerId 不得发送 KeyUp 或中断连发，全部抬起后才发送 KeyUp。
   const multiBefore=messages.length;
   await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerdown',{pointerId:11,bubbles:true}));btn.dispatchEvent(new PointerEvent('pointerdown',{pointerId:12,bubbles:true}));btn.dispatchEvent(new PointerEvent('pointerup',{pointerId:11,bubbles:true}));});
   await waitUntil(()=>messages.slice(multiBefore).filter(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87).length>=2);
   assert.ok(!messages.slice(multiBefore).some(m=>m.type==='input.send'&&m.kind==='KeyUp'&&m.code===87),'同键双触点仅抬起一指不得发送 KeyUp');
   await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerup',{pointerId:12,bubbles:true}));});
   await waitUntil(()=>messages.slice(multiBefore).some(m=>m.type==='input.send'&&m.kind==='KeyUp'&&m.code===87));
   // 分别覆盖连发前、连发中失焦和切换工具，确保释放后旧定时器不能重发按下。
   for(const mode of ['blur','blur-repeating','picture','tool']){
    const start=messages.length;
    await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerdown',{pointerId:1,bubbles:true}));});
    await waitUntil(()=>messages.slice(start).some(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87));
    if(mode==='blur-repeating')await waitUntil(()=>messages.slice(start).filter(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87).length>=2);
    if(mode==='picture')await page.evaluate(()=>{
     const video=document.getElementById('video');
     Object.defineProperty(document,'pictureInPictureElement',{value:video,configurable:true});
     video.dispatchEvent(new Event('enterpictureinpicture'));
     const other=[...document.querySelectorAll('#shortcutKeys button')].find(b=>b.textContent==='W');
     other.dispatchEvent(new PointerEvent('pointerdown',{pointerId:2,bubbles:true}));
     other.dispatchEvent(new PointerEvent('pointerup',{pointerId:2,bubbles:true}));
    });
    else if(mode.startsWith('blur'))await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    else await page.click('[data-tool="gamepad"]');
    await waitUntil(()=>messages.slice(start).some(m=>m.type==='input.release'));
    await new Promise(resolve=>setTimeout(resolve,550));
    const released=messages.slice(start);const index=released.findIndex(m=>m.type==='input.release');
    assert.ok(!released.slice(index+1).some(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87),`${mode} 后快捷键不能再次按下`);
    await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerup',{pointerId:1,bubbles:true}));});
    if(mode==='picture'){
     // 退出画中画还会单独释放一次。等待宿主收到该消息，避免把它算作下轮切换工具的释放。
     const beforeLeave=messages.length;
     await page.evaluate(()=>{
      delete document.pictureInPictureElement;
      document.getElementById('video').dispatchEvent(new Event('leavepictureinpicture'));
     });
     await waitUntil(()=>messages.slice(beforeLeave).some(m=>m.type==='input.release'));
    }
    if(mode==='tool')await page.click('[data-tool="input"]');
   }
   await page.click('#clipboardPull');await page.waitForFunction(()=>document.querySelector('#clipboardPreview').value.includes('宿主初始文本'));
   assert.equal(await page.$eval('#clipboardSync',element=>element.checked),true);
   await page.click('#clipboardImagePull');await page.waitForFunction(()=>document.querySelector('#clipboardImagePreview').style.display==='block'&&!!document.querySelector('#clipboardImagePreview').src);
   assert.equal(await page.$eval('#clipboardImageCopyLocal',element=>element.disabled),false);
   await page.evaluate(()=>{const ev=new Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(ev,'clipboardData',{value:{getData:type=>type==='text'||type==='text/plain'?'网页粘贴自动推宿主':''}});document.dispatchEvent(ev);});
   await page.waitForFunction(()=>document.querySelector('#clipboardPreview').value.includes('网页粘贴自动推宿主'));
   await page.evaluate(()=>{document.querySelector('#clipboardPreview').value='客户端回推文本';});
   await page.click('#clipboardPush');await page.waitForFunction(()=>document.querySelector('#clipboardStatus').textContent.includes('已写入'));
   assert.ok(messages.slice(imeBefore).some(m=>m.type==='input.send'&&m.kind==='TextInput'&&m.data==='你好中文🎉'));
   await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',keyCode:229,isComposing:true,bubbles:true})));
   await page.click('[data-tool="gamepad"]');await page.click('#gamepad [data-button="4096"]');
   size=await dimensions();assert.ok(size.scroll<=size.width+1,JSON.stringify({viewport,screen:'workspace',size}));assert.ok(size.scrollHeight<=size.height+1,JSON.stringify({viewport,verticalOverflow:size}));
   await page.screenshot({path:path.join(output,`web-workspace-${viewport.width}.png`)});
   await page.click('[data-tool="device"]');await page.click('#telemetry');await page.waitForFunction(()=>document.querySelector('#metrics').textContent.includes('12.5'));
   await page.click('#autoSleep');await page.waitForFunction(()=>document.querySelector('#autoSleep').checked);
   await page.click('#closeTools');assert.equal(await page.$eval('#toggleTools',element=>element.getAttribute('aria-expanded')),'false');
   // 使用固定视频几何验证真实DOM指针事件；不把模拟画面计为媒体解码通过。
   await page.evaluate(()=>{const v=document.querySelector('#video');Object.defineProperty(v,'videoWidth',{configurable:true,value:1920});Object.defineProperty(v,'videoHeight',{configurable:true,value:1080});v.style.display='block';});
   const bounds=await page.$eval('#video',v=>{const b=v.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height};});
   const before=messages.length;await page.mouse.click(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await page.waitForFunction(()=>true);await new Promise(resolve=>setTimeout(resolve,70));
   const clickMessages=messages.slice(before).filter(m=>m.type==='input.send');assert.equal(clickMessages.find(m=>m.kind==='MouseDown').code,1);assert.ok(clickMessages.some(m=>m.kind==='MouseUp'));const move=clickMessages.find(m=>m.kind==='MouseMove');assert.ok(Math.abs(move.x-.5)<.01&&Math.abs(move.y-.5)<.01);
   const scale=Math.min(bounds.width/1920,bounds.height/1080);const blackX=(bounds.width-1920*scale)/2,blackY=(bounds.height-1080*scale)/2;
   if(blackX>2||blackY>2){const start=messages.length;await page.mouse.click(bounds.x+(blackX>2?1:bounds.width/2),bounds.y+(blackY>2?1:bounds.height/2));await new Promise(resolve=>setTimeout(resolve,50));assert.ok(!messages.slice(start).some(m=>m.kind==='MouseDown'));}
   await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await page.mouse.down();await page.mouse.move(bounds.x+bounds.width+10,bounds.y+bounds.height+10);await page.mouse.up();
   assert.equal(await page.$eval('.sidebar',e=>getComputedStyle(e).display),'none');
   await page.click('#toggleTools');
   const beforeDisconnect=messages.length;
   await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerdown',{pointerId:1,bubbles:true}));});
   await waitUntil(()=>messages.slice(beforeDisconnect).some(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87));
   await page.click('#disconnect');await page.waitForFunction(()=>!document.querySelector('#connect').disabled);
   await waitUntil(()=>messages.slice(beforeDisconnect).some(m=>m.type==='input.release'));
   await page.click('#sessionBack');await page.evaluate(()=>{document.querySelector('#token').value='ui-test-secret';});
   const beforeReconnect=messages.length;
   await page.click('#connect');await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);
   await new Promise(resolve=>setTimeout(resolve,550));
   assert.ok(!messages.slice(beforeReconnect).some(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87),'重连后旧快捷键不能再次按下');
   await page.click('#toggleTools');await page.click('#disconnect');await page.waitForFunction(()=>!document.querySelector('#connect').disabled);
  }
  assert.deepEqual(errors,[]);assert.ok(messages.some(message=>message.type==='input.send'&&message.kind==='KeyDown'));assert.ok(messages.some(message=>message.type==='input.send'&&message.kind==='KeyUp'));
  assert.ok(messages.some(message=>message.type==='input.send'&&message.kind==='TextInput'&&message.data==='你好中文🎉'));
  assert.ok(messages.some(message=>message.type==='input.send'&&message.kind==='TextInput'&&message.data==='画面中文上屏'));
  assert.ok(!messages.some(message=>message.type==='input.send'&&message.kind==='KeyDown'&&message.code===229));
  assert.ok(messages.some(message=>message.type==='clipboard.subscribe'&&message.enabled===true));
  assert.ok(messages.some(message=>message.type==='clipboard.get'));
  assert.ok(messages.some(message=>message.type==='clipboard.set'&&message.data==='网页粘贴自动推宿主'));
  assert.ok(messages.some(message=>message.type==='clipboard.set'&&message.data==='客户端回推文本'));
  assert.ok(messages.filter(message=>message.type==='input.release').length>=8);assert.ok(!messages.some(message=>message.type==='video.start'||message.type==='rtc.offer'));
  // 初始权威配置、广播和旧宿主重连分别产生新的会话，禁止旧连接地址残留。
  await page.click('#sessionBack');
  config.stunServer='stun:127.0.0.1:3478';
  await page.evaluate(()=>{document.querySelector('#token').value='ui-test-secret';});await page.click('#connect');
  await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled&&!document.querySelector('#encodingFields').disabled);
  await page.click('#toggleTools');await page.click('#videoStart');await page.waitForFunction(()=>window.testRtcConfigurations.length===1&&!document.querySelector('#videoStop').disabled);
  assert.deepEqual(await page.evaluate(()=>window.testRtcConfigurations[0].iceServers),[{urls:'stun:127.0.0.1:3478'}]);
  await page.click('#videoStop');config.stunServer='stun:127.0.0.1:3479';config.browserBandwidth='standard';
  for(const socket of sockets.clients){socket.send(JSON.stringify({type:'config.current',scope:'network.ice',data:JSON.stringify(config)}));socket.send(JSON.stringify({type:'config.current',scope:'browser.media',data:JSON.stringify(config)}));}
  await page.waitForFunction(()=>document.querySelector('#browserBandwidth').value==='standard');await page.click('#videoStart');await page.waitForFunction(()=>window.testRtcConfigurations.length===2&&!document.querySelector('#videoStop').disabled);
  assert.deepEqual(await page.evaluate(()=>window.testRtcConfigurations[1].iceServers),[{urls:'stun:127.0.0.1:3479'}]);
  await page.click('#disconnect');await page.waitForFunction(()=>!document.querySelector('#connect').disabled);await page.click('#sessionBack');delete config.stunServer;
  await page.evaluate(()=>{document.querySelector('#token').value='ui-test-secret';});await page.click('#connect');await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);
  await page.click('#toggleTools');await page.click('#videoStart');await page.waitForFunction(()=>window.testRtcConfigurations.length===3);
  assert.deepEqual(await page.evaluate(()=>window.testRtcConfigurations[2].iceServers),[]);
  const report={passed:true,viewports:4,checks:['device-home','workspace-tools','no-page-overflow','token-cleared-not-stored','control-only-auth','shortcuts-gamepad','ime-text-input','clipboard-sync','authoritative-config','seven-resolution-presets','custom-bounds-rejected','telemetry','input-release','browser-ice-config'],errors};
  await fs.writeFile(path.join(output,'browser-ui.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }finally{await browser.close();for(const socket of sockets.clients)socket.terminate();await new Promise(resolve=>sockets.close(resolve));await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
