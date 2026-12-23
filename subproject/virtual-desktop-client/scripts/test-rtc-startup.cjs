'use strict';
// 真实 Chromium 和回环 WebSocket。只在测试页延迟 createOffer 的返回，不改变任何生产超时或计时器。
// 协商数据仅在内存中暂留，用于生成无远端候选的合法应答，不输出 SDP、候选、令牌或设备信息。
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocketServer}=require('ws');
const {until}=require('./test-android-validation.cjs');

async function check(browser,url){
  const service=new WebSocketServer({host:'127.0.0.1',port:0,path:'/session'});
  await once(service,'listening');
  const page=await browser.newPage(),errors=[],offers=[],stops=[],requests=[],reservations=[];
  let peer;
  const reply=(type,fields={})=>peer.send(JSON.stringify({type,...fields}));
  service.on('connection',client=>{
    peer=client;
    client.on('message',body=>{
      const message=JSON.parse(String(body));
      requests.push(message.type);
      if(message.type==='session.authenticate')reply('session.ready',{webrtc:true,audio:true,mediaTurn:true,mediaTurnTcp:true});
      if(message.type==='rtc.turn')reservations.push(message.id);
      if(message.type==='rtc.offer')offers.push(message);
      if(message.type==='rtc.stop')stops.push(message.id);
    });
  });
  page.on('pageerror',e=>errors.push(e.name));
  const click=id=>page.$eval('#'+id,n=>n.click());
  const waitText=(label,timeout=6000)=>page.waitForFunction(label=>document.getElementById('status').textContent.includes(label),{timeout},label);
  const buttons=async active=>assert.deepEqual(await page.evaluate(()=>['videoStart','videoStop','disconnect'].map(id=>document.getElementById(id).disabled)),
    [active,!active,false],'准备、等待和失败时开始、停止、断开按钮须与连接阶段一致');
  const start=async()=>{
    await buttons(false);
    const before=performance.now();
    await click('videoStart');await buttons(true);return before;
  };
  const expired=async(label,since,ms)=>{
    await waitText(label,ms+8000);
    const elapsed=Math.round(performance.now()-since);
    assert(elapsed>=ms-150,'过早触发 '+label);
    await buttons(false);console.log('Chromium '+label+' '+elapsed+'ms');
  };
  const expectOffer=async n=>{
    await until(()=>offers.length===n,'没有预期次数的 offer');
    return offers[n-1];
  };
  const stopped=async n=>{
    await until(()=>stops.length===n,'本轮停止请求次数不对');
    assert.deepEqual(stops,offers.slice(0,n).map(m=>m.id));
  };
  try{
    await page.goto(url);
    await page.evaluate(port=>{
      const get=id=>document.getElementById(id);
      get('address').value='127.0.0.1';get('port').value=port;
      get('videoTransport').value='webrtc';get('connect').click();
      const original=RTCPeerConnection.prototype.createOffer;
      window.pendingOffer=[];
      RTCPeerConnection.prototype.createOffer=async function(...args){
        const result=await original.apply(this,args);
        if(window.holdLocal)await new Promise(resolve=>window.pendingOffer.push(resolve));
        return result;
      };
      window.holdLocal=true;
    },service.address().port);
    await page.waitForFunction(()=>!document.getElementById('videoStart').disabled);
    await page.$eval('#mediaRouteChoice',n=>{n.value='auto';});
    await start();await page.waitForFunction(()=>window.pendingOffer.length===1);
    await click('videoStop');await buttons(false);
    const preparing=await start();
    await page.waitForFunction(()=>window.pendingOffer.length===2);
    await expired('本地准备超时',preparing,10000);
    assert.equal(offers.length,0);assert.equal(stops.length,0);
    await page.evaluate(()=>{window.holdLocal=false;});
    await start();const cancelled=await expectOffer(1);
    await page.evaluate(()=>window.pendingOffer.splice(0).forEach(done=>done()));
    await delay(120);await buttons(true);assert.equal(offers.length,1);
    await click('videoStop');await stopped(1);
    // 旧的错误、视频状态和无效 SDP 都不能影响已经重新发出的 offer。
    await start();const malformed=await expectOffer(2);
    reply('rtc.error',{id:cancelled.id,error:'old'});
    reply('video.pending',{id:cancelled.id});
    reply('rtc.answer',{id:cancelled.id,data:'{}'});
    await delay(160);await buttons(true);await waitText('等待宿主视频协商应答');
    reply('rtc.answer',{id:malformed.id,data:'{}'});
    await waitText('协商应答无效');await stopped(2);await buttons(false);
    const silent=await start();await expectOffer(3);
    await expired('未收到宿主视频协商应答',silent,30000);await stopped(3);
    assert(!requests.includes('rtc.turn'),'未收到有效应答不得自动中转');
    // 不发送任何远端候选，检验有应答后独立的 ICE 截止时间。另一端不采集音视频。
    await page.$eval('#mediaRouteChoice',n=>{n.value='direct';});
    await start();const current=await expectOffer(4);
    const answer=await page.evaluate(async data=>{
      const other=new RTCPeerConnection({iceServers:[]});
      try{
        await other.setRemoteDescription(JSON.parse(data));
        return JSON.stringify(await other.createAnswer());
      }finally{other.close();}
    },current.data);
    const applied=performance.now();
    // 不能应用的提前候选不能阻止后续的候选提交和超时处理。
    reply('rtc.ice',{id:current.id,data:JSON.stringify({candidate:'invalid',sdpMid:'missing'})});
    reply('rtc.answer',{id:current.id,data:answer});
    await waitText('正在建立 ICE');
    await expired('ICE 或 DTLS 未能连通',applied,24500);await stopped(4);
    await start();await expectOffer(5);await click('videoStop');await stopped(5);
    await buttons(false);assert(!requests.includes('rtc.turn'));
    // 强制中转只在显式选择后申请。取消不应停止并不存在的媒体，晚到响应也不能切换新请求。
    await page.$eval('#mediaRouteChoice',n=>{n.value='udp';});
    await start();await until(()=>reservations.length===1,'没有首次中转请求');
    await click('videoStop');
    const reserving=await start();await until(()=>reservations.length===2,'没有新的中转请求');
    reply('operation.error',{id:reservations[0],error:'turn_frequent'});
    await expired('申请中转凭据超时',reserving,8000);
    await start();await until(()=>reservations.length===3,'中转授权未能重试');
    reply('operation.error',{id:reservations[2],error:'turn_denied'});
    await waitText('中转授权不可用');await buttons(false);
    assert.equal(offers.length,5);assert.equal(stops.length,5);assert.equal(new Set(reservations).size,3);
    console.log('手动中转等待超时、授权拒绝、取消与迟到回执隔离通过');
    await click('disconnect');
    assert.equal(requests.filter(type=>type==='session.authenticate').length,1);
    assert.equal(new Set(offers.map(m=>m.id)).size,5);
    assert(!requests.includes('video.stop')&&reservations.length===3);
    assert.deepEqual(errors,[]);
    console.log('本地取消、迟到结果、错误应答、信令与 ICE 超时独立、同认证连接重试通过');
  }finally{
    await page.close();
    for(const client of service.clients)client.terminate();
    await new Promise(resolve=>service.close(resolve));
  }
}
module.exports={check};
