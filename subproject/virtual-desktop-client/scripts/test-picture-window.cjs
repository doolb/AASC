'use strict';
const assert=require('node:assert/strict');

// 在已有的 Chromium 和隔离 WebRTC 会话上测试。拒绝只改本轮页面实例，随后使用真正的浏览器小窗。
module.exports=async function testPictureWindow(page){
  const report=await page.evaluate(async()=>{
    const video=document.getElementById('video'),toggle=document.getElementById('pictureMode');
    const status=()=>document.getElementById('status').textContent;
    const ctx=window.testRoute;
    ctx.beforeSmall={peer:ctx.peers.at(-1),stream:video.srcObject,frames:ctx.displayed};
    const enabled=document.pictureInPictureEnabled;
    Object.defineProperty(document,'pictureInPictureEnabled',{value:false,configurable:true});
    await toggle.onclick();
    const unavailable=status();
    Object.defineProperty(document,'pictureInPictureEnabled',{value:true,configurable:true});
    video.requestPictureInPicture=async()=>{throw new DOMException('拒绝','NotAllowedError');};
    await toggle.onclick();
    const denied=status();
    delete document.pictureInPictureEnabled;
    delete video.requestPictureInPicture;
    return {enabled,unavailable,denied,pressed:toggle.getAttribute('aria-pressed'),disabled:toggle.disabled};
  });
  assert.match(report.unavailable,/未提供/);assert.match(report.denied,/未允许/);
  assert.equal(report.pressed,'false');assert(!report.disabled);
  assert(report.enabled,'Chromium 未开放画中画，需要支持系统小窗的浏览器');
  const click=()=>page.$eval('#pictureMode',button=>button.onclick());
  await click();
  assert(await page.evaluate(()=>document.pictureInPictureElement===document.getElementById('video')&&
    document.getElementById('pictureMode').getAttribute('aria-pressed')==='true'), '未实际进入画中画');
  const frames=await page.evaluate(()=>window.testRoute.displayed);
  await page.waitForFunction(n=>window.testRoute.displayed>=n+12,{timeout:8000},frames);
  await click();
  await page.waitForFunction(()=>!document.pictureInPictureElement&&document.getElementById('pictureMode').getAttribute('aria-pressed')==='false');
  await page.waitForFunction(n=>window.testRoute.displayed>=n+24,{timeout:8000},frames);
  const result=await page.evaluate(()=>{
    const ctx=window.testRoute,video=document.getElementById('video'),before=ctx.beforeSmall;
    delete ctx.beforeSmall;
    return {same:ctx.peers.at(-1)===before.peer&&before.peer.connectionState==='connected'&&video.srcObject===before.stream,
      playing:!video.paused&&!video.ended,frames:ctx.displayed-before.frames};
  });
  assert(result.same&&result.playing);
  console.log('Chromium 画中画不支持、拒绝、系统进入、持续帧与同连接还原通过',result.frames);
};
