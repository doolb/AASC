const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const artifact=require('./gami-artifact.cjs');
test('米字底形双指交接、单指继续与中断回退',{timeout:240000},async t=>{
  if(!process.env.DISPLAY&&process.env.GAMI_HEADLESS!=='1'){t.skip('需要图形会话或 GAMI_HEADLESS=1');return}
  const root=path.resolve(__dirname,'../web/gami'),server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://localhost').pathname,file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
    if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return}
    fs.readFile(file,(error,data)=>{if(error){res.writeHead(404).end();return}res.writeHead(200,{'Content-Type':{'.html':'text/html','.mjs':'text/javascript','.css':'text/css'}[path.extname(file)]||'application/octet-stream'}).end(data)});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
  const browser=await require('puppeteer-core').launch({ignoreDefaultArgs:['--disable-dev-shm-usage'],executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/chromium',headless:process.env.GAMI_HEADLESS==='1',timeout:120000,args:[...(process.env.GAMI_SOFTWARE==='1'?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]),'--no-sandbox','--no-proxy-server']});
  t.after(()=>require('./gami-browser-cleanup.cjs')(browser));
  const page=await browser.newPage(),errors=[];page.setDefaultNavigationTimeout(120000);page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({deviceScaleFactor:Number(process.env.GAMI_TEST_SCALE||1),width:390,height:844,isMobile:true,hasTouch:true});
  const {sheet}=await import('../web/gami/fold.mjs'),{miAxes}=await import('../web/gami/base-fold.mjs'),{precreaseFold}=await import('../web/gami/held-fold.mjs');
  const item={id:'paper',front:'#668f99',back:'#f5ead3',thickness:.008,seed:1,faces:sheet(),x:0,y:0,rot:0,placed:false,folded:false};
  for(const [start,dest] of miAxes(item))precreaseFold(item,[start],dest);
  await page.evaluateOnNewDocument(item=>localStorage.setItem('gami.desks.v1',JSON.stringify([{version:1,id:'desk',name:'双指',items:[item],active:item.id}])),item);
  await page.goto(`http://127.0.0.1:${server.address().port}/`,{waitUntil:'networkidle0'});await page.click('#resume');await page.select('#foldType','base');
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0]);
  const point=async(uv,amount)=>page.evaluate(async({uv,amount,item})=>{
    const scene=await import('./scene.mjs'),{baseFaces}=await import('./base-fold.mjs'),{pointOnFace}=await import('./paper-topology.mjs');
    if(amount===null)return scene.projectedMaterialPoint(item,uv);
    return scene.projectPaperPosition(item,baseFaces(item,{type:'triangle',amount}).map(face=>pointOnFace(face,uv)).find(Boolean));
  },{uv,amount,item});
  // 保存实际事件轨迹，失败时能区分浏览器触点顺序与几何求解误差。
  await page.evaluate(()=>{window.touchTrace=[];const view=document.querySelector('#view');for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])view.addEventListener(type,e=>window.touchTrace.push({type,id:e.pointerId,x:e.clientX,y:e.clientY,hint:document.querySelector('#hint').textContent}))});
  const cdp=await page.createCDPSession(),uvs=[[0,.5],[1,.5]],starts=await Promise.all(uvs.map(uv=>point(uv,null))),raw=await Promise.all(uvs.map(uv=>point(uv,0)));
  for(const p of starts)assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.id,p),'view','双指抓取点不能被工具栏遮挡');
  const touches=async amount=>Promise.all(uvs.map(async(uv,i)=>{const p=await point(uv,amount);return {id:i+1,x:starts[i].x+p.x-raw[i].x,y:starts[i].y+p.y-raw[i].y,radiusX:5,radiusY:5,force:.5}}));
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:await touches(0)});
  for(const amount of [.15,.3,.45])await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:await touches(amount)});
  // CDP 的 touchEnd 传入本次要结束的触点；传剩余触点会反而松开另一只手。
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:(await touches(.45)).slice(0,1)});
  for(const amount of [.55,.65])await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:(await touches(amount)).slice(1)});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  const result=await saved(),trace=await page.evaluate(()=>window.touchTrace);
  fs.writeFileSync(artifact('touch-trace.json'),JSON.stringify({result:result.baseFold,starts,trace},null,2));await page.screenshot({path:artifact('mobile.png')});
  assert.ok(Math.abs((result.baseFold?.amount||0)-.65)<.025,'双指交接应保持 .65，实际 '+JSON.stringify(result.baseFold));
  const start=await point([1,.5],null),before=result.baseFold.amount,origin=await point([1,.5],before),target=await point([1,.5],.35);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:9,x:start.x,y:start.y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:9,x:start.x+target.x-origin.x,y:start.y+target.y-origin.y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  assert.deepEqual((await saved()).baseFold,result.baseFold);assert.deepEqual(errors,[]);
  const now=await point([1,.5],null),flat=await point([1,.5],0);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:10,x:now.x,y:now.y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:10,x:now.x+flat.x-origin.x,y:now.y+flat.y-origin.y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.equal((await saved()).baseFold,undefined,'完全展开后应退出待压实状态');
});
