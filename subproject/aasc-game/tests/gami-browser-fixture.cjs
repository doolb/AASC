const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
module.exports=async(t,viewport={width:820,height:640})=>{
  if(!process.env.DISPLAY&&process.env.GAMI_HEADLESS!=='1'){t.skip('需要图形会话或 GAMI_HEADLESS=1');return null}
  const root=path.resolve(__dirname,'../web/gami');
  const server=http.createServer((req,res)=>{
    // 浏览器隐式请求站点图标；测试服务明确返回空图标，不把它误计为游戏资源缺失。
    if(req.url==='/favicon.ico'){res.writeHead(204).end();return}
    const file=path.resolve(root,'.'+(new URL(req.url,'http://local').pathname==='/'?'/index.html':new URL(req.url,'http://local').pathname));
    if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return}
    fs.readFile(file,(error,data)=>{if(error){res.writeHead(404).end();return}res.writeHead(200,{'Content-Type':{'.html':'text/html','.mjs':'text/javascript','.css':'text/css'}[path.extname(file)]||'application/octet-stream'}).end(data)});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
  const browser=await require('puppeteer-core').launch({ignoreDefaultArgs:['--disable-dev-shm-usage'],executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/chromium',headless:process.env.GAMI_HEADLESS==='1',timeout:120000,args:['--no-sandbox','--no-proxy-server',...(process.env.GAMI_SOFTWARE==='1'?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[])]});
  t.after(()=>require('./gami-browser-cleanup.cjs')(browser));
  const target=process.env.GAMI_TEST_URL||'http://127.0.0.1:'+server.address().port;
  const assetRoot=new URL('./',target);
  const gameResource=value=>{const url=new URL(value);return url.pathname!=='/favicon.ico'&&url.origin===assetRoot.origin&&url.pathname.startsWith(assetRoot.pathname)};
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('requestfailed',r=>{if(gameResource(r.url()))errors.push(r.url()+': '+r.failure()?.errorText)});
  page.on('response',r=>{if(r.status()>=400&&gameResource(r.url()))errors.push(r.status()+' '+r.url())});
  page.setDefaultTimeout(60000);page.setDefaultNavigationTimeout(120000);
  await page.setViewport({deviceScaleFactor:Number(process.env.GAMI_TEST_SCALE||1),...viewport});await page.goto(target,{waitUntil:'domcontentloaded'});
  const {sheet}=await import('../web/gami/fold.mjs'),{precreaseFold}=await import('../web/gami/held-fold.mjs');
  const original={id:'paper',front:'#668f99',back:'#f5ead3',thickness:.008,seed:1,faces:sheet(),x:0,y:0,rot:0,placed:false,folded:false};
  const creased=structuredClone(original);for(const [a,b] of [[[-1,0],[1,0]],[[0,-1],[0,1]],[[-1,-1],[1,1]],[[-1,1],[1,-1]]])precreaseFold(creased,[a],b);
  const seed=async(item=creased)=>{
    await page.evaluate(item=>{sessionStorage.removeItem('gami.precision');localStorage.setItem('gami.desks.v1',JSON.stringify([{version:1,id:'desk',name:'双手鼠标验证',items:[item],active:item.id}]))},item);
    await page.reload({waitUntil:'domcontentloaded'});if(viewport.hasTouch)await page.tap('#resume');else await page.click('#resume');
  };
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0]);
  const screen=uv=>page.evaluate(async uv=>{const item=JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0];return (await import('./scene.mjs')).projectedMaterialPoint(item,uv)},uv);
  return {page,errors,seed,saved,screen,original,creased};
};
