const test=require('node:test'),assert=require('node:assert/strict'),artifact=require('./gami-artifact.cjs');
test('直接双手触控交接、单指继续与中断回退', {timeout:300000},async t=>{
  const env=await require('./gami-browser-fixture.cjs')(t,{width:390,height:844,isMobile:true,hasTouch:true});if(!env)return;
  const {page,errors,seed,saved,screen,creased}=env;await seed();await page.select('#touchAction','free');
  const a=await screen([0,.5]),b=await screen([1,.5]),cdp=await page.createCDPSession();
  const points=[{x:a.x,y:a.y,id:1},{x:b.x,y:b.y,id:2}];
  const touch=(type,p)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:p.map(v=>({...v,radiusX:3,radiusY:3}))});
  await touch('touchStart',[points[0]]);await touch('touchStart',points);
  for(let i=1;i<=5;i++){points[0].x=a.x+i*2;points[1].x=b.x-i*3;points[1].y=b.y-i;await touch('touchMove',points)}
  assert.equal(await page.$$eval('#paperHands .paperHand:not([hidden])',els=>els.length),2);
  // CDP touchEnd 的非空列表指定结束的触点，随后保留另一根手指继续移动。
  await touch('touchEnd',[points[0]]);points[1].x-=9;await touch('touchMove',[points[1]]);await touch('touchEnd',[]);
  const done=await saved();assert.notDeepEqual(done.faces,creased.faces);assert.equal(done.baseFold,undefined);
  const p=await screen([1,.5]);await touch('touchStart',[{x:p.x,y:p.y,id:2}]);await touch('touchMove',[{x:p.x-10,y:p.y-5,id:2}]);await touch('touchCancel',[]);
  assert.deepEqual(await saved(),done);await page.screenshot({path:artifact('hands-touch-mobile.png')});assert.deepEqual(errors,[]);
});
