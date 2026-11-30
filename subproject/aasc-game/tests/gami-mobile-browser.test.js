const test=require('node:test'),assert=require('node:assert/strict'),artifact=require('./gami-artifact.cjs');
test('移动端触屏首页连续折叠、保痕展开与翻面接续', {timeout:600000},async t=>{
  const env=await require('./gami-browser-fixture.cjs')(t,{width:390,height:844,isMobile:true,hasTouch:true});if(!env)return;
  const {page,saved,screen,errors}=env,cdp=await page.createCDPSession();
  const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points});
  const drag=async(a,b)=>{const p=await screen(a),q=await screen(b);await touch('touchStart',[{x:p.x,y:p.y,id:1}]);for(let i=1;i<=6;i++)await touch('touchMove',[{x:p.x+(q.x-p.x)*i/6,y:p.y+(q.y-p.y)*i/6,id:1}]);await touch('touchEnd',[])};
  // 从空存储和可见首页开始，不注入预折痕或待压折形。
  await page.tap('#new');await page.tap('#startDesk');
  await drag([0,0],[1,1]);assert((await saved()).heldFold);await page.tap('#flatten');const first=await saved();
  await page.tap('#chooseLayer');const corner=await screen([1,0]);await page.touchscreen.tap(corner.x,corner.y);
  assert((await page.$$('#layerChoices button')).length>0);await page.tap('#layerChoices button');assert.equal(await page.$eval('#layerChoices',e=>e.hidden),true);
  await drag([1,0],[0,1]);assert((await saved()).heldFold);await page.tap('#flatten');assert((await saved()).creases.length>first.creases.length);
  await page.tap('#unfoldLast');await page.tap('#unfoldLast');const flat=await saved();assert(flat.faces.flat().every(p=>Math.abs(p[2])<1e-8));
  await page.tap('#flipPaper');assert((await saved()).flipped);assert.deepEqual((await saved()).faces,flat.faces);
  const before=await saved();await page.tap('#guideToggle');assert.equal(await page.$eval('#craneGuide',e=>e.hidden),false);await page.tap('#guideNext');await page.tap('#guideClose');assert.deepEqual(await saved(),before);
  await page.reload({waitUntil:'domcontentloaded'});await page.tap('#resume');assert.deepEqual(await saved(),before);
  await drag([1,0],[0,1]);assert((await saved()).heldFold);
  const slider=await page.$eval('#foldLift',e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}});
  await page.touchscreen.tap(slider.x+8+(slider.width-16)*65/180,slider.y+slider.height/2);
  assert(Math.abs((await saved()).heldFold.angle)>55&&Math.abs((await saved()).heldFold.angle)<75);
  await page.tap('#holdAngle');const raised=await saved();assert.equal(raised.heldFold,undefined);assert(raised.faces.flat().some(p=>Math.abs(p[2])>.1));
  await page.reload({waitUntil:'domcontentloaded'});await page.tap('#resume');assert.deepEqual(await saved(),raised);
  await page.screenshot({path:artifact('mobile-default-fold-workflow.png')});assert.deepEqual(errors,[]);
});

test('移动端触屏多选、抬放固定、整纸旋转、模式取消与横竖屏', {timeout:600000},async t=>{
  const env=await require('./gami-browser-fixture.cjs')(t,{width:390,height:844,isMobile:true,hasTouch:true});if(!env)return;
  const {page,errors,seed,saved,screen,creased}=env;await seed();
  const cdp=await page.createCDPSession(),touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(p=>({...p,radiusX:3,radiusY:3}))});
  const count=()=>page.$eval('#selectionCount',e=>Number(e.dataset.count));
  const choose=async uv=>{const p=await screen(uv);await page.touchscreen.tap(p.x,p.y)};
  const drag=async(uv,dx,dy,end='touchEnd')=>{const p=await screen(uv);await touch('touchStart',[{x:p.x,y:p.y,id:1}]);for(let i=1;i<=3;i++)await touch('touchMove',[{x:p.x+dx*i/3,y:p.y+dy*i/3,id:1}]);await touch(end,[])};
  const mode=value=>page.select('#touchAction',value);
  assert.equal(await page.$eval('#touchTools',e=>e.hidden),false);
  await page.tap('#multiSelect');await choose([0,.25]);await choose([1,0]);assert.equal(await count(),2);
  await drag([0,1],18,0);assert.equal(await count(),2,'滑动不是多选轻点');
  const a=await screen([0,1]),b=await screen([1,1]);await touch('touchStart',[{x:a.x,y:a.y,id:1}]);await touch('touchStart',[{x:a.x,y:a.y,id:1},{x:b.x,y:b.y,id:2}]);await touch('touchEnd',[]);assert.equal(await count(),2,'第二指加入取消本次轻点');
  await page.tap('#multiSelect');await page.tap('#pinSelection');assert.equal((await saved()).gripPins?.length,4,'触屏固定只执行一次，不误触相邻解除按钮');
  await page.tap('#clearSelection');await choose([1,0]);await page.tap('#unpinSelection');assert.equal((await saved()).gripPins.length,3);
  await page.tap('#clearSelection');await page.tap('#multiSelect');await choose([1,.25]);await choose([1,1]);await page.tap('#multiSelect');
  await mode('lift');await drag([1,.25],0,-25);
  const lifted=await saved(),{pinsMatch}=await import('../web/gami/material-selection.mjs');assert.notDeepEqual(lifted.faces,creased.faces);assert.ok(pinsMatch(lifted.faces,lifted.gripPins,1e-12));assert.ok(lifted.faces.flat().some(p=>p[3]===1&&p[2]>.03));
  await page.screenshot({path:artifact('mobile-fixed-lift.png')});
  await drag([1,.25],0,-20,'touchCancel');assert.deepEqual(await saved(),lifted);
  await mode('rotate');await drag([1,.25],24,0);assert.deepEqual(await saved(),lifted,'固定时禁止整纸旋转');
  await page.tap('#unpinAll');await page.waitForFunction(()=>!JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0].gripPins,{timeout:5000});assert.equal((await saved()).gripPins,undefined);await mode('move');await page.tap('#clearSelection');
  // 无键盘直接移动、抬高和旋转整纸，材料面仍逐点不变。
  const free=await saved();assert.equal(await page.$eval('#touchWhole',e=>e.getAttribute('aria-pressed')),'true');
  await drag([1,.25],32,-12);const moved=await saved();assert.deepEqual(moved.faces,free.faces);assert.ok(Math.hypot(moved.x-free.x,moved.y-free.y)>.01);
  await mode('lift');await drag([1,.25],0,-32);const carried=await saved();assert.ok(carried.elevation>moved.elevation);
  await mode('rotate');await drag([1,.25],32,0);const rotated=await saved();assert.notEqual(rotated.rot,carried.rot);assert.deepEqual(rotated.faces,free.faces);
  const p=await screen([1,.25]),blank={x:30,y:180,id:2};await touch('touchStart',[{x:p.x,y:p.y,id:1}]);await touch('touchStart',[{x:p.x,y:p.y,id:1},blank]);await touch('touchMove',[{x:p.x+25,y:p.y,id:1},blank]);await mode('move');await touch('touchEnd',[]);assert.deepEqual(await saved(),rotated,'切模式丢弃未提交预览');
  const restored=await screen([1,.25]);assert.ok(Math.hypot(restored.x-p.x,restored.y-p.y)<.01,'抓纸中第二指落空白不能另开相机手势');
  await page.tap('#undo');assert.deepEqual(await saved(),carried);await page.reload({waitUntil:'domcontentloaded'});await page.tap('#resume');assert.deepEqual(await saved(),carried);
  await mode('support');await choose([0,.5]);assert.equal(await page.$eval('#touchAction',e=>e.value),'move');assert.match(await page.$eval('#message',e=>e.textContent),/扶纸点/);
  // 空白起手双指缩放，结束交接不写入纸形，也不吞掉后续触控。
  const beforeZoom=await saved(),beforeScreen=await screen([0,0]);
  await touch('touchStart',[{x:140,y:180,id:1}]);await touch('touchStart',[{x:140,y:180,id:1},{x:250,y:180,id:2}]);await touch('touchMove',[{x:120,y:180,id:1},{x:270,y:180,id:2}]);await touch('touchEnd',[{x:120,y:180,id:1}]);await touch('touchEnd',[]);
  assert.deepEqual(await saved(),beforeZoom);const afterScreen=await screen([0,0]);assert.ok(Math.hypot(afterScreen.x-beforeScreen.x,afterScreen.y-beforeScreen.y)>1);
  for(const [width,height] of [[390,844],[844,390],[320,640]]){
    await page.setViewport({width,height,isMobile:true,hasTouch:true,deviceScaleFactor:.5});await page.screenshot({path:artifact('mobile-layout-'+width+'.png')});
    const layout=await page.$eval('#panel',e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,bottom:r.bottom,top:r.top,width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth}});
    assert.ok(layout.left>=0&&layout.right<=layout.width&&layout.top>=0&&layout.bottom<=layout.height&&!layout.overflow);
    const center=await screen([.5,.5]);assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.id,center),'view','纸面中心必须可直接触摸');
    for(const selector of ['#multiSelect','#touchAction','#touchWhole']){await page.$eval(selector,e=>e.scrollIntoView({block:'nearest'}));const size=await page.$eval(selector,e=>{const r=e.getBoundingClientRect();return {height:r.height,visible:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e}});assert.ok(size.height>=44&&size.visible,selector+'可触摸')}
  }
  assert.deepEqual(errors,[]);
});

test('移动端触屏沿轴抬放、沿线抹压和后台中断', {timeout:600000},async t=>{
  const env=await require('./gami-browser-fixture.cjs')(t,{width:390,height:844,isMobile:true,hasTouch:true});if(!env)return;
  const {page,errors,seed,saved,screen,original}=env,cdp=await page.createCDPSession();
  const touch=(type,p)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:p.map(v=>({...v,radiusX:3,radiusY:3}))});
  const heldFold={handVersion:2,foldSign:1,starts:[[-1,-1]],dest:[1,1],angle:165,curl:.08,kind:'corner',index:0,pick:[-1,-1],material:[0,0]};
  await seed({...original,heldFold});await page.select('#touchAction','lift');
  const p=await screen([0,0]);await touch('touchStart',[{x:p.x,y:p.y,id:1}]);await touch('touchMove',[{x:p.x,y:p.y-30,id:1}]);await touch('touchEnd',[]);
  const raised=await saved();assert.ok(Math.abs(raised.heldFold.angle-147)<2,'竖向抬放沿保存的折轴回翻');assert.deepEqual(raised.heldFold.dest,heldFold.dest);
  await seed({...original,heldFold});await page.select('#touchAction','press');
  const line=await page.evaluate(async()=>{const item=JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0],{pressLine}=await import('./hand-fold.mjs'),scene=await import('./scene.mjs'),line=pressLine(item);return {a:scene.projectPaperPosition(item,line.a),b:scene.projectPaperPosition(item,line.b)}});
  const at=t=>({x:line.a.x+(line.b.x-line.a.x)*t,y:line.a.y+(line.b.y-line.a.y)*t,id:1});
  const stroke=async(a,b,cancel=false)=>{await touch('touchStart',[at(a)]);for(let i=1;i<=5;i++)await touch('touchMove',[at(a+(b-a)*i/5)]);if(cancel)await page.evaluate(()=>dispatchEvent(new Event('blur')));await touch('touchEnd',[])};
  await stroke(.01,.45);const partial=await saved();assert.ok(partial.heldFold.pressed.length);
  await stroke(.44,.8,true);assert.deepEqual(await saved(),partial,'切后台/失焦回退本次压痕');
  await stroke(.4,.99);assert.equal((await saved()).heldFold,undefined);assert.ok((await saved()).creases.length);
  await page.tap('#undo');assert.deepEqual(await saved(),partial);
  await page.screenshot({path:artifact('mobile-press-undo.png')});assert.deepEqual(errors,[]);
});

test('移动端触屏固定限制后按钮仍可解除', {timeout:180000},async t=>{
  const env=await require('./gami-browser-fixture.cjs')(t,{width:390,height:844,isMobile:true,hasTouch:true});if(!env)return;
  const {page,seed,saved,screen,creased}=env,{changePins}=await import('../web/gami/material-selection.mjs');
  await seed({...creased,gripPins:changePins(creased,creased.faces,[{kind:'edge',a:[0,0],b:[0,1]}],true)});
  await page.select('#touchAction','rotate');const p=await screen([1,.25]),cdp=await page.createCDPSession();
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:p.x,y:p.y,id:1}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:p.x+32,y:p.y,id:1}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await page.tap('#unpinAll');assert.equal((await saved()).gripPins,undefined);
});
