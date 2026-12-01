const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./gami-browser-fixture.cjs');
// 局部种子只用于反折事务验收；从白纸开始的完整输入路线另由 workflow-crane 验证。
for(const mobile of [false,true])test('reverse-browser: '+(mobile?'触屏':'鼠标')+'打开、回拖、刷新、合拢与取消',{timeout:600000},async t=>{
  const f=await fixture(t,mobile?{width:390,height:844,isMobile:true,hasTouch:true}:{width:1100,height:820});if(!f)return;
  const {page,seed,saved,original,errors}=f,{fold}=await import('../web/gami/fold.mjs'),{foldScope}=await import('../web/gami/fold-session.mjs');
  const item={...original,faces:fold(original.faces,[[-1,0]],[1,0],180)};
  item.heldFold={starts:[[0,1]],dest:[.8,.2],scope:foldScope(item,[0,1],[.8,.2],[.5,1]),angle:180,handVersion:2,foldSign:1,kind:'corner',index:0,curl:0};
  await seed(item);const tap=selector=>mobile?page.tap(selector):page.click(selector),client=mobile?await page.createCDPSession():null;
  const slide=async fraction=>{
    const r=await page.$eval('#foldLift',e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,value:Number(e.value)}});
    const a={x:r.x+8+(r.width-16)*r.value/180,y:r.y+r.height/2},b={x:r.x+8+(r.width-16)*fraction,y:a.y};
    if(mobile){await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...a,id:1}]});await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...b,id:1}]});await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})}
    else{await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:3});await page.mouse.up()}
  };
  await tap('#foldInside');assert((await saved()).heldFold.reverseModel);assert.equal((await saved()).heldFold.angle,0);assert(await page.$eval('#flatten',e=>e.disabled));
  await slide(.25);assert(Math.abs((await saved()).heldFold.angle-45)<5);
  const dir=process.env.GAMI_ARTIFACT_DIR;if(dir){fs.mkdirSync(dir,{recursive:true});await page.screenshot({path:path.join(dir,mobile?'reverse-touch-open.png':'reverse-mouse-open.png')})}
  await slide(.1);assert(Math.abs((await saved()).heldFold.angle-18)<5,'回拖实际进度 '+(await saved()).heldFold.angle+'；滑块 '+await page.$eval('#foldLift',e=>e.value));
  await slide(.65);const partial=await saved();assert(partial.heldFold.angle>100&&partial.heldFold.angle<130);
  await page.reload({waitUntil:'domcontentloaded'});await tap('#resume');assert.equal((await saved()).heldFold.angle,partial.heldFold.angle);
  await tap('#cancelFold');assert.equal((await saved()).heldFold,undefined);assert.equal(JSON.stringify((await saved()).faces),JSON.stringify(item.faces));
  await tap('#undo');assert((await saved()).heldFold.reverseModel);
  await slide(1);assert.equal((await saved()).heldFold.angle,180);assert(!(await page.$eval('#flatten',e=>e.disabled)));
  await tap('#flatten');assert.equal((await saved()).heldFold,undefined);assert((await saved()).reverseModel);
  const completed=await saved();await page.reload({waitUntil:'domcontentloaded'});await tap('#resume');assert.deepEqual((await saved()).faces,completed.faces);
  await tap('[data-tool="place"]');await tap('#standPaper');assert.equal((await saved()).standing,true);assert.deepEqual((await saved()).faces,completed.faces,'竖起只改变展示姿态');
  assert.equal(await page.$eval('#standPaper',e=>e.getAttribute('aria-pressed')),'true');
  await tap('#undo');assert(!(await saved()).standing);await tap('#standPaper');await tap('#place');
  await page.reload({waitUntil:'domcontentloaded'});await tap('#resume');assert.equal((await saved()).standing,true);assert((await saved()).placed);assert.deepEqual((await saved()).faces,completed.faces);assert.deepEqual(errors,[]);
});
