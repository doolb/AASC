'use strict';
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');

// 只在临时命名空间里的 Chromium 测试标签派发触点，不能操作真实桌面。
module.exports=async function tablet(page){
  assert.equal(process.pid,1);
  await page.waitForFunction(()=>!document.getElementById('tabletTouch').hidden,{timeout:8000});
  const rect=await page.evaluate(()=>{
    const video=document.getElementById('video'),button=document.getElementById('tabletTouch');
    if(document.getElementById('toolDrawer').hidden)document.getElementById('toggleTools').click();
    button.click();
    if(!document.getElementById('toolDrawer').hidden)throw new Error('开启平板后未收起工具');
    video.scrollIntoView({block:'center',behavior:'instant'});
    const b=video.getBoundingClientRect(),scale=Math.min(b.width/video.videoWidth,b.height/video.videoHeight);
    const w=video.videoWidth*scale,h=video.videoHeight*scale;
    const capture=WebSocket.prototype.send;
    window.tabletLog={events:[],accepted:0,mouse:0,errors:0};
    let bound=false;
    WebSocket.prototype.send=function(data){
      if(typeof data==='string'){
        const cmd=JSON.parse(data),log=window.tabletLog;
        if(cmd.type==='input.send')log.mouse++;
        if(cmd.type==='input.touch'){
          log.events.push([cmd.kind,cmd.contacts.length/3]);
          if(!bound){
            bound=true;
            this.addEventListener('message',event=>{
              if(typeof event.data!=='string')return;
              const reply=JSON.parse(event.data);
              if(!reply.id?.startsWith('tablet-'))return;
              if(reply.type==='input.accepted')log.accepted++;
              if(reply.type==='operation.error')log.errors++;
            });
          }
        }
      }
      return capture.call(this,data);
    };
    return {x:b.left+b.width/2,y:b.top+b.height/2,w,h,active:button.getAttribute('aria-pressed'),
      visible:document.elementFromPoint(b.left+b.width/2,b.top+b.height/2)===video};
  });
  assert.equal(rect.active,'true');assert(rect.visible&&rect.w>80&&rect.h>40);
  const dev=await page.createCDPSession();
  const touch=async(type,...xs)=>dev.send('Input.dispatchTouchEvent',{type,touchPoints:xs.map((x,i)=>({
    x:Math.round(rect.x+x*rect.w),y:Math.round(rect.y),id:i+5,radiusX:3,radiusY:3
  }))});
  try{
    await touch('touchStart',-.12,.12);
    await touch('touchMove',-.23,.23);
    await delay(620);
    await touch('touchEnd');
    await touch('touchStart',0);
    await touch('touchCancel');
    await page.waitForFunction(()=>window.tabletLog.accepted>=4||window.tabletLog.errors,{timeout:6500});
    const log=await page.evaluate(()=>window.tabletLog);
    assert.equal(log.mouse,0);assert.equal(log.errors,0);assert.equal(log.accepted,4);
    assert(log.events.filter(([phase,n])=>phase==='frame'&&n===2).length>=3);
    assert.deepEqual(log.events.filter(([phase])=>phase!=='frame'),[['start',1],['end',0],['start',1],['cancel',0]]);
    await page.evaluate(()=>document.getElementById('viewOnly').click());
    assert.equal(await page.$eval('#tabletTouch',b=>b.getAttribute('aria-pressed')),'false');
    console.log('浏览器双指缩放与心跳通过，宿主确认 '+log.accepted+' 次，无重复鼠标事件');
  }finally{await dev.detach();}
};
