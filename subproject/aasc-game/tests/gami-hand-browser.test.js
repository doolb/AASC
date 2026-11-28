const artifact=require('./gami-artifact.cjs');
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');

test('真实画布手工翻动/抹压、米字双底形收拢与恢复撤销', {timeout:900000},async t=>{
  if(!process.env.DISPLAY&&process.env.GAMI_HEADLESS!=='1'){t.skip('需要图形会话或 GAMI_HEADLESS=1');return}
  if(!fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/chromium')){t.skip('未安装 Chromium');return}
  const root=path.resolve(__dirname,'../web/gami'),errors=[],timings=[];
  const server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://localhost').pathname,file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
    if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return}
    fs.readFile(file,(error,data)=>{if(error){res.writeHead(404).end();return}res.writeHead(200,{'Content-Type':{'.html':'text/html','.mjs':'text/javascript','.css':'text/css'}[path.extname(file)]||'application/octet-stream'}).end(data)});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
  const browser=await require('puppeteer-core').launch({ignoreDefaultArgs:['--disable-dev-shm-usage'],executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/chromium',headless:process.env.GAMI_HEADLESS==='1'||!process.env.DISPLAY,timeout:120000,env:process.env,args:[...(process.env.GAMI_SOFTWARE==='1'?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]),'--no-sandbox','--no-first-run','--no-default-browser-check','--no-proxy-server','--disk-cache-size=1','--disable-gpu-shader-disk-cache']});
  t.after(()=>require('./gami-browser-cleanup.cjs')(browser));const page=await browser.newPage();await page.setViewport({deviceScaleFactor:Number(process.env.GAMI_TEST_SCALE||1),width:1100,height:820});
  page.setDefaultNavigationTimeout(120000);page.setDefaultTimeout(60000);
  page.on('pageerror',e=>{errors.push(e.message);console.error('页面错误:',e.message)});
  const {sheet}=await import('../web/gami/fold.mjs');
  const original={id:'paper',front:'#668f99',back:'#f5ead3',thickness:.008,seed:1,faces:sheet(),x:0,y:0,rot:0,placed:false,folded:false};
  await page.evaluateOnNewDocument(item=>{
    if(!localStorage.getItem('gami.desks.v1'))localStorage.setItem('gami.desks.v1',JSON.stringify([{version:1,id:'desk',name:'交互验证',items:[item],active:item.id}]));
  },original);
  await page.goto(`http://127.0.0.1:${server.address().port}/`,{waitUntil:'networkidle0'});
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0]);
  const seed=async extra=>{
    await page.evaluate(item=>localStorage.setItem('gami.desks.v1',JSON.stringify([{version:1,id:'desk',name:'交互验证',items:[item],active:item.id} ])),{...original,...extra});
    await page.reload({waitUntil:'networkidle0'});await page.click('#resume');
  };
  const screen=uv=>page.evaluate(async uv=>{const item=JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0];return (await import('./scene.mjs')).projectedMaterialPoint(item,uv)},uv);
  const event=async(type,p,id=1,pointerType='mouse')=>page.$eval('#view',(el,{type,p,id,pointerType})=>el.dispatchEvent(new PointerEvent(type,{clientX:p.x,clientY:p.y,pointerId:id,pointerType,bubbles:true})),{type,p,id,pointerType});
  // 实际鼠标先完成一次自由找折线，之后沿保存折轴回拉，不再改变该折轴。
  await page.click('#resume');const start=await screen([0,0]),end=await screen([1,1]);
  await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:10});await page.mouse.up();
  const aligned=await saved();assert.equal(aligned.heldFold.handVersion,2);assert.equal(aligned.heldFold.snapped,true);
  const orbit=angle=>page.evaluate(async({item,angle})=>{
    const {handPoint}=await import('./hand-fold.mjs'),scene=await import('./scene.mjs');
    return scene.projectPaperPosition(item,handPoint(item,item.heldFold,item.faces[0][0],angle));
  },{item:aligned,angle});
  const grab=await screen([0,0]),origin=await orbit(180),back=await orbit(110);
  await page.mouse.move(grab.x,grab.y);await page.mouse.down();
  await page.mouse.move(grab.x+back.x-origin.x,grab.y+back.y-origin.y,{steps:8});await page.mouse.up();
  const opened=await saved();assert.deepEqual(opened.heldFold.dest,aligned.heldFold.dest);assert.ok(Math.abs(opened.heldFold.angle-110)<2);
  await page.reload({waitUntil:'networkidle0'});await page.click('#resume');assert.deepEqual((await saved()).heldFold,opened.heldFold);
  await page.click('#cancelFold');assert.equal((await saved()).heldFold,undefined);

  // 沿折线的两次滑动分别存档，再完成压痕；中断不保留本次新增区间。
  await seed({heldFold:aligned.heldFold});await page.click('#pressFold');
  const line=await page.evaluate(async()=>{const item=JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0],{pressLine}=await import('./hand-fold.mjs'),scene=await import('./scene.mjs'),line=pressLine(item);return {a:scene.projectPaperPosition(item,line.a),b:scene.projectPaperPosition(item,line.b)}});
  const onLine=t=>({x:line.a.x+(line.b.x-line.a.x)*t,y:line.a.y+(line.b.y-line.a.y)*t});
  const stroke=async(a,b,cancel=false)=>{const p=onLine(a),q=onLine(b);await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(q.x,q.y,{steps:8});if(cancel)await event('pointercancel',q);await page.mouse.up()};
  await stroke(.01,.43);const partial=await saved();assert.ok(partial.heldFold.pressed.length);
  await stroke(.44,.8,true);assert.deepEqual((await saved()).heldFold,partial.heldFold);
  await stroke(.4,.99);assert.equal((await saved()).heldFold,undefined);assert.ok((await saved()).creases.length);
  await page.click('#undo');assert.deepEqual((await saved()).heldFold,partial.heldFold);

  console.log('手工翻动、刷新、分段抹压与中断通过');
  const prepare=async type=>{await seed({});await page.select('#foldType','base');await page.select('#baseType',type);await page.click('#prepareBase');assert.ok((await saved()).creases.length>=4)};
  const basePoint=(uv,type,amount)=>page.evaluate(async({uv,type,amount})=>{
    const item=JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0],{baseFaces}=await import('./base-fold.mjs'),{pointOnFace}=await import('./paper-topology.mjs'),scene=await import('./scene.mjs');
    const point=baseFaces(item,{type,amount}).map(face=>pointOnFace(face,uv)).find(Boolean);return scene.projectPaperPosition(item,point);
  },{uv,type,amount});
  const baseDrag=async(uv,type,from,to)=>{
    const grab=await screen(uv),a=await basePoint(uv,type,from);await page.mouse.move(grab.x,grab.y);await page.mouse.down();
    for(let n=1;n<=10;n++){const b=await basePoint(uv,type,from+(to-from)*n/10),time=Date.now();await page.mouse.move(grab.x+b.x-a.x,grab.y+b.y-a.y);timings.push(Date.now()-time)}
    await page.mouse.up();
  };
  for(const type of ['triangle','square']){
    console.log('开始底形:',type);await prepare(type);const uv=type==='triangle'?[0,.5]:[0,0];
    await baseDrag(uv,type,0,.65);const held=await saved();assert.ok(Math.abs(held.baseFold.amount-.65)<.015,type+' 收拢量');
    await page.screenshot({path:artifact(type+'-held.png')});
    await page.reload({waitUntil:'networkidle0'});await page.click('#resume');assert.deepEqual((await saved()).baseFold,held.baseFold);
    await baseDrag(uv,type,held.baseFold.amount,.25);assert.ok(Math.abs((await saved()).baseFold.amount-.25)<.015);
    await page.click('#undo');assert.deepEqual((await saved()).baseFold,held.baseFold);
    await baseDrag(uv,type,held.baseFold.amount,1);assert.ok((await saved()).baseFold.amount>.98);
    await page.click('#finishBase');const finished=await saved();assert.equal(finished.baseFold,undefined);assert.equal(finished.faces.length,8);
    assert.ok(finished.faces.flat().every(p=>p[2]===0));console.log('底形收拢、回拉、刷新、撤销与压实通过:',type);
    await page.screenshot({path:artifact(type+'-flat.png')});
  }
  assert.deepEqual(errors,[]);t.diagnostic(JSON.stringify({moves:timings.length,p95:timings.sort((a,b)=>a-b)[Math.floor(timings.length*.95)],max:Math.max(...timings)}));
});
