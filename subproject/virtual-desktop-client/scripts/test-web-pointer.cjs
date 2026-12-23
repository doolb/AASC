'use strict';
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');

// 复用浏览器与回环消息记录器。触摸用标准事件，锁定用用户点击和浏览器原生 Pointer Lock。
module.exports=async({page,act,flush,events,actions,open})=>{
  const mode=name=>page.select('#pointerStyle',name);
  const locked=()=>page.evaluate(()=>document.pointerLockElement===document.querySelector('#video'));
  const checkbox=async(id,value)=>page.$eval('#'+id,(e,value)=>{
    if(e.checked!==value)e.click();
  },value);
  const speed=value=>page.$eval('#pointerSpeed',(e,value)=>{
    e.value=String(value);
    e.dispatchEvent(new Event('input'));e.dispatchEvent(new Event('change'));
  },value);
  await speed(200);await open();
  assert.equal(await page.$eval('#pointerRate',e=>e.textContent),'200%');
  await mode('relative');await flush();
  await act([['down',11],['move',11,.58,.56],['up',11,.58,.56]]);
  assert.deepEqual(actions().map(a=>a[0]),['MouseRelative']);
  const size=await page.$eval('#video',e=>e.getBoundingClientRect().width);
  assert(Math.abs(events[0].x-.16*size)<2,'两倍速度与位移不符');
  await flush();await act([['down',12],['up',12]]);await delay(90);
  assert.deepEqual(actions(),[['MouseDown',1],['MouseUp',1]]);
  await flush();await act([['down',13]]);await delay(380);
  await act([['move',13,.6,.5],['down',14,.4,.5],['move',13,.6,.62],['move',14,.4,.62],
    ['up',14],['move',13,.7,.6],['up',13]]);
  assert.deepEqual(actions().slice(0,3),[['MouseDown',1],['MouseRelative',undefined],['MouseUp',1]]);
  assert(actions().length>3&&actions().slice(3).every(a=>a[0]==='Scroll'),'双指滚动不能恢复之前的拖动');
  await flush();
  await act([['down',16,.35,.5],['down',17,.65,.5],['move',17,.85,.5],['up',17],['up',16]]);
  assert.deepEqual(actions(),[]);assert.match(await page.$eval('#video',e=>e.style.transform),/^scale\(1\./);
  await mode('virtual');await flush();await act([['down',18],['move',18,.53,.57],['up',18]]);
  const virtual=events.find(e=>e.kind==='MouseMove');
  assert(virtual?.x>.54&&virtual?.y>.54&&virtual.x<=1&&virtual.y<=1);
  assert.equal(await page.$eval('#virtualCursor',e=>e.hidden),false);
  await flush();await act([['down',19]]);await checkbox('viewOnly',true);await delay(415);
  await act([['move',19,.57,.6],['up',19]]);
  assert.deepEqual(actions(),[]);assert.equal(await page.$eval('#virtualCursor',e=>e.hidden),true);
  await checkbox('viewOnly',false);await speed(100);await mode('direct');await flush();
  await act([['down',20],['cancel',20]]);
  assert.deepEqual(actions().filter(a=>a[1]),[['MouseDown',1],['MouseUp',1]]);
  await checkbox('mappingHideUnlocked',true);await checkbox('mappingEnabled',true);
  await page.click('#pointerLock');await delay(200);
  assert(await locked(),await page.$eval('#pointerHint',e=>e.textContent));
  assert.equal(await page.$eval('#mappingLayer',e=>e.hidden),false);
  await flush();
  await page.mouse.move(614,333);await page.mouse.down();await page.mouse.move(622,338);await delay(80);
  await page.evaluate(()=>document.exitPointerLock());await delay(100);await page.mouse.up();
  assert(!await locked());
  assert(events.some(e=>e.type==='input.release'),'系统收回时必须整体释放');
  assert.equal(await page.$eval('#mappingLayer',e=>e.hidden),true);
  await checkbox('mappingEnabled',false);await checkbox('mappingHideUnlocked',false);
  await page.click('#pointerLock');await delay(200);assert(await locked());
  await flush();
  await page.mouse.down();await page.mouse.move(639,346);await delay(75);
  assert(events.some(e=>e.kind==='MouseRelative'),'沉浸时必须使用相对移动');
  assert(events.some(e=>e.kind==='MouseDown'),'沉浸时按下未送达');
  await page.keyboard.press('Escape');await delay(125);await page.mouse.up();
  assert(!await locked());assert(events.some(e=>e.type==='input.release'));
  assert.equal(await page.$eval('#workspacePanel',e=>e.hidden),false);
  // 拒绝请求只在这一页模拟，下一轮重新导航确保没有复用替身。
  await page.$eval('#video',e=>{e.requestPointerLock=async()=>{throw new Error('模拟浏览器拒绝');};});
  await page.click('#pointerLock');await delay(120);assert(!await locked());
  assert.match(await page.$eval('#pointerHint',e=>e.textContent),/未获得/);
  await open();
  console.log('触控板、双指互斥、仿真鼠标、速度持久化、真实 Pointer Lock、解锁隐藏与拒绝退出通过');
};
