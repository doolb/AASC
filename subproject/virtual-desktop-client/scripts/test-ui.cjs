const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {WebSocketServer}=require('ws');
const puppeteer=require('puppeteer');

// 浏览器实际检查布局和既有控制协议；测试服务不启动宿主媒体。
(async()=>{
 const html=await fs.readFile(path.join(__dirname,'../web/index.html'));
 const server=http.createServer((_request,response)=>{response.setHeader('Content-Type','text/html; charset=utf-8');response.end(html);});
 const sockets=new WebSocketServer({server});const messages=[];const snapshotReplies=[];let hostClipboard='宿主初始文本';let clipSeq=1;let config={autoSleep:false,browserBandwidth:"low300",mediaSource:"auto",encodingResolution:"720p",maxWidth:0,maxHeight:0,absolutePointerMode:"mouse"};
 sockets.on('connection',socket=>socket.on('message',data=>{
  const message=JSON.parse(String(data));messages.push(message);const send=value=>socket.send(JSON.stringify(value));
  switch(message.type){
   case 'session.authenticate':hostClipboard='宿主初始文本';clipSeq=1;send({type:'session.ready',video:true,webrtc:true,audio:true,gamepad:true,power:true,telemetry:true,textInput:true,clipboard:true});send({type:'config.current',data:JSON.stringify(config)});break;
   case 'config.set':
    for(const key of Object.keys(config))if(Object.hasOwn(message,key))config[key]=message[key];
    send({type:'config.current',id:'other-client',scope:message.scope,data:JSON.stringify(config)});
    send({type:'config.current',id:message.id,scope:message.scope,data:JSON.stringify(config)});break;
   case 'desktop.snapshot':socket.send(Buffer.from([3,1,2,3]));snapshotReplies.push(()=>send({type:'desktop.ready',id:message.id}));break;
   case 'telemetry.start':send({type:'telemetry.sample',data:JSON.stringify({cpuPercent:12.5,memoryUsedBytes:1024*1024,foregroundApp:'UI Test'})});break;
   case 'clipboard.get':send({type:'clipboard.text',id:message.id,data:hostClipboard,sequence:clipSeq});break;
   case 'clipboard.set':hostClipboard=message.data||'';clipSeq++;send({type:'clipboard.accepted',id:message.id,sequence:clipSeq});break;
   case 'clipboard.subscribe':if(message.enabled!==false)send({type:'clipboard.text',id:message.id,data:hostClipboard,sequence:clipSeq});break;
  }
 }));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
 const output=path.join(__dirname,'../artifacts/ui-review');await fs.mkdir(output,{recursive:true});
 const profile=await fs.mkdtemp(path.join(output,'chromium-profile-'));
 const browser=await puppeteer.launch({headless:true,userDataDir:profile,executablePath:process.env.VD_TEST_CHROMIUM||undefined,args:['--no-sandbox','--no-proxy-server','--disable-gpu','--disable-dev-shm-usage']}).catch(error=>{sockets.close();server.close();throw error;});
 const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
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
   assert.equal(config.absolutePointerMode,'mouse');
   const imeBefore=messages.length;
   await page.evaluate(()=>{const input=document.querySelector('#textInput');input.value='你好中文🎉';input.dispatchEvent(new CompositionEvent('compositionend',{data:'你好中文🎉',bubbles:true}));});
   await page.evaluate(()=>{const sink=document.querySelector('#imeSink');sink.value='画面中文上屏';sink.dispatchEvent(new CompositionEvent('compositionend',{data:'画面中文上屏',bubbles:true}));});
   await page.click('#sendText');
   const repeatBefore=messages.length;
   await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerdown',{pointerId:1,bubbles:true}));});
   await new Promise(resolve=>setTimeout(resolve,520));
   await page.evaluate(()=>{const btn=Array.from(document.querySelectorAll('#shortcutKeys button')).find(b=>b.textContent==='W');btn.dispatchEvent(new PointerEvent('pointerup',{pointerId:1,bubbles:true}));});
   assert.ok(messages.slice(repeatBefore).filter(m=>m.type==='input.send'&&m.kind==='KeyDown'&&m.code===87).length>=2,'快捷按键长按应触发多次 KeyDown');
   assert.ok(messages.slice(repeatBefore).some(m=>m.type==='input.send'&&m.kind==='KeyUp'&&m.code===87),'快捷按键松开应发送 KeyUp');
   await page.click('#clipboardPull');await page.waitForFunction(()=>document.querySelector('#clipboardPreview').value.includes('宿主初始文本'));
   assert.equal(await page.$eval('#clipboardSync',element=>element.checked),true);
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
  const report={passed:true,viewports:4,checks:['device-home','workspace-tools','no-page-overflow','token-cleared-not-stored','control-only-auth','shortcuts-gamepad','ime-text-input','clipboard-sync','authoritative-config','seven-resolution-presets','custom-bounds-rejected','telemetry','input-release'],errors};
  await fs.writeFile(path.join(output,'browser-ui.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }finally{await browser.close();for(const socket of sockets.clients)socket.terminate();await new Promise(resolve=>sockets.close(resolve));await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
