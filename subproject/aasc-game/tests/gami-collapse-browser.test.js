const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./gami-browser-fixture.cjs');
// 这是有预折痕种子的交互回归；定位操作目标只读取实际显示的圆环，不能记作白纸视觉验收。
for(const mobile of [false,true])test('collapse-browser: '+(mobile?'单指':'鼠标')+'目标拖动、回拉、接续和压实',{timeout:600000},async t=>{
  const f=await fixture(t,mobile?{width:390,height:844,isMobile:true,hasTouch:true}:{width:1100,height:820});if(!f)return;
  const {page,seed,saved,screen,errors}=f;await seed();
  const tap=async selector=>mobile?page.tap(selector):page.click(selector);
  const client=mobile?await page.createCDPSession():null;
  const move=async(point,kind)=>{
    if(mobile){await client.send('Input.dispatchTouchEvent',{type:kind,touchPoints:kind==='touchEnd'||kind==='touchCancel'?[]:[{x:point.x,y:point.y,id:1}]});return}
    if(kind==='touchStart'){await page.mouse.move(point.x,point.y);await page.mouse.down();return}
    if(kind==='touchMove'){await page.mouse.move(point.x,point.y);return}
    await page.mouse.up();
  };
  const circle=selector=>page.$eval(selector,e=>({x:Number(e.getAttribute('cx')),y:Number(e.getAttribute('cy'))}));
  const guide=async()=>({start:await circle('#collapseGrab'),target:await circle('#collapseTarget')});
  const interpolate=(a,b,t)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
  const drag=async(start,target,fraction=1)=>{await move(start,'touchStart');for(let i=1;i<=4;i++)await move(interpolate(start,target,fraction*i/4),'touchMove');await move(target,'touchEnd')};
  const dir=process.env.GAMI_ARTIFACT_DIR;
  try{
    await tap('#supportPaper');const center=await screen([.5,.5]);await move(center,'touchStart');await move(center,'touchEnd');
    await page.waitForSelector('#collapseGuide:not([hidden])');
    let g=await guide();await drag(g.start,g.target,.45);
    const partial=await saved();assert(partial.baseFold.amount>.35&&partial.baseFold.amount<.55);
    assert(await page.$eval('#finishBase',e=>e.disabled));assert.match(await page.$eval('#collapseStatus',e=>e.textContent),/还未到位/);
    // 同一次抓取向目标推进后回到起点，进度必须返回本次起手值。
    g=await guide();await move(g.start,'touchStart');await move(interpolate(g.start,g.target,.5),'touchMove');await move(g.start,'touchMove');await move(g.start,'touchEnd');
    assert(Math.abs((await saved()).baseFold.amount-partial.baseFold.amount)<.01);
    // 失焦只撤销本次未提交预览，不能丢失先前松手保存的进度。
    g=await guide();await move(g.start,'touchStart');await move(interpolate(g.start,g.target,.5),'touchMove');
    await page.evaluate(()=>dispatchEvent(new Event('blur')));await move(g.start,mobile?'touchCancel':'touchEnd');
    assert(Math.abs((await saved()).baseFold.amount-partial.baseFold.amount)<.01);
    assert(await page.$eval('#finishBase',e=>e.disabled));
    // 刷新后没有临时屏幕事务，但可见引导应能重建并完成。
    await page.reload({waitUntil:'domcontentloaded'});await tap('#resume');
    await page.waitForSelector('#collapseGuide:not([hidden])');g=await guide();await drag(g.start,g.target);
    assert((await saved()).baseFold.amount>.94);assert(!(await page.$eval('#finishBase',e=>e.disabled)));
    assert.match(await page.$eval('#collapseStatus',e=>e.textContent),/已到位/);
    await tap('#cancelFold');assert.equal((await saved()).baseFold,undefined);
    await tap('#undo');assert((await saved()).baseFold.amount>.94);
    await tap('#finishBase');assert.equal((await saved()).baseFold,undefined);assert((await saved()).faces.length>=8);
    assert.deepEqual(errors,[]);
  }finally{
    if(dir){fs.mkdirSync(dir,{recursive:true});await page.screenshot({path:path.join(dir,mobile?'collapse-touch.png':'collapse-mouse.png')});fs.writeFileSync(path.join(dir,mobile?'collapse-touch.json':'collapse-mouse.json'),JSON.stringify({paper:await saved(),errors,status:await page.$eval('#collapseStatus',e=>e.textContent)},null,2))}
  }
});

test('workflow-petal-screen: 目测左右边和顶角后应能掀开同一上层纸袋',{timeout:600000},async t=>{
  const f=await fixture(t,{width:1100,height:820});if(!f)return;
  const {page,seed,saved,creased,errors}=f;
  const {finishBase}=await import('../web/gami/base-fold.mjs');
  const item=structuredClone(creased);item.baseFold={version:1,type:'square',amount:1};finishBase(item);
  await seed(item);await page.click('#fitPaper');
  // 完整重放视觉复验中根据截图估计的像素，避免私有投影替我们选对材料层。
  const drag=async(x,y,toX,toY)=>{await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(toX,toY,{steps:4});await page.mouse.up()};
  for(const [x,y] of [[474,396],[620,400]]){
    await drag(x,y,548,365);assert((await saved()).heldFold);await page.click('#flatten');await page.click('#unfoldLast');
  }
  await drag(554,221,550,349);assert((await saved()).heldFold);await page.click('#flatten');
  await drag(545,460,553,120);
  const result=await saved(),dir=process.env.GAMI_ARTIFACT_DIR;
  if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'petal-screen.json'),JSON.stringify(result,null,2));await page.screenshot({path:path.join(dir,'petal-screen.png')})}
  assert(result.coupledFold?.angle>165,'目测抓上层左右边后应打开同一纸袋，不能因叠层边微小距离差折错材料层');
  assert.deepEqual(errors,[]);
});

test('workflow-petal-touch: 单指掀袋、回拉、松手接续和压实',{timeout:600000},async t=>{
  const f=await fixture(t,{width:390,height:844,isMobile:true,hasTouch:true});if(!f)return;
  const {page,seed,saved,screen,creased,errors}=f;
  const {finishBase}=await import('../web/gami/base-fold.mjs');
  const {pointOnFace}=await import('../web/gami/paper-topology.mjs');
  const {alignEdges}=await import('../web/gami/edge-alignment.mjs');
  const {foldScope,unfoldLast}=await import('../web/gami/fold-session.mjs');
  const {flattenHeldFold}=await import('../web/gami/held-fold.mjs');
  const item=structuredClone(creased);item.baseFold={version:1,type:'square',amount:1};finishBase(item);
  const h=Math.SQRT1_2*(2-Math.SQRT2),at=uv=>item.faces.map(face=>pointOnFace(face,uv)).find(Boolean);
  const press=(a,uv)=>{item.heldFold={...a,scope:foldScope(item,a.starts[0],a.dest,uv),angle:180,curl:0};flattenHeldFold(item)};
  for(const edge of [[.5,0],[1,.5]]){const tip=[1,0],uv=tip.map((v,i)=>(v+edge[i])/2),B=at(tip);press(alignEdges(B,at(edge),[0,h,0],B,at(uv)),uv);unfoldLast(item)}
  press({starts:[[0,0]],dest:[0,2*h]},[.5,.5]);await seed(item);
  const client=await page.createCDPSession();
  const touch=(type,p)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:p.x,y:p.y,id:1}]});
  const point=selector=>page.$eval(selector,e=>({x:Number(e.getAttribute('cx')),y:Number(e.getAttribute('cy'))}));
  const start=await screen([1,0]);await touch('touchStart',start);const goal=await point('#collapseTarget');
  const middle={x:(start.x+goal.x)/2,y:(start.y+goal.y)/2};await touch('touchMove',middle);await touch('touchMove',start);await touch('touchMove',middle);await touch('touchEnd');
  assert(Math.abs((await saved()).coupledFold.angle-90)<2);assert.match(await page.$eval('#collapseStatus',e=>e.textContent),/继续沿箭头/);
  const next=await point('#collapseGrab');
  assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.id,next),'view','抬起的纸角不能被状态说明或工具栏遮住');
  await touch('touchStart',next);const end=await point('#collapseTarget');
  assert(end.x>=0&&end.x<390&&end.y>=0&&end.y<844,'接续目标必须在手机画面内');
  await touch('touchMove',end);await touch('touchEnd');
  assert((await saved()).coupledFold.angle>165);assert(!(await page.$eval('#finishCoupled',e=>e.disabled)));
  await page.tap('#finishCoupled');assert.equal((await saved()).coupledFold,undefined);assert.deepEqual(errors,[]);
  const dir=process.env.GAMI_ARTIFACT_DIR;if(dir){fs.mkdirSync(dir,{recursive:true});await page.screenshot({path:path.join(dir,'petal-touch.png')})}
});
