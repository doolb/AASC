const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');

test('触屏按钮慢处理去重及后续独立输入', {timeout:180000},async t=>{
  if(!process.env.DISPLAY&&process.env.GAMI_HEADLESS!=='1'){t.skip('需要图形会话或 GAMI_HEADLESS=1');return}
  // 用最小页面加载真实控制器，隔离WebGL性能；同步慢处理模拟公网已捕获的2174ms固定操作。
  const html=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>button{width:130px;height:48px}#studio{position:fixed;bottom:20px;right:10px}#actions{margin-top:60px} [hidden]{display:none}</style>
    <div id="studio"><div id="touchTools"><select id="touchAction"><option value="move">移动</option></select><button id="touchWhole">整纸</button></div></div>
    <div id="actions"><button id="pin">固定</button><button id="unpin" hidden>解除</button></div><button id="normal">普通按钮</button>
    <script type="module">
      import {createTouchControls} from './touch-controls.mjs';
      createTouchControls({enabled:()=>true,onChange:()=>{},onStatus:()=>{}});
      const pin=document.getElementById('pin'),unpin=document.getElementById('unpin');
      window.result={pin:0,unpin:0,normal:0,blocked:0,compatible:0};
      document.addEventListener('click',e=>{if(e.isTrusted&&e.detail>0)window.result.compatible++},true);
      pin.onclick=()=>{window.result.pin++;const start=performance.now();while(performance.now()-start<2100){}window.result.blocked=performance.now()-start;pin.hidden=true;unpin.hidden=false};
      unpin.onclick=()=>{window.result.unpin++;unpin.hidden=true;pin.hidden=false};
      document.getElementById('normal').onclick=()=>window.result.normal++;
      window.ready=true;
    </script>`;
  const source=fs.readFileSync(path.resolve(__dirname,'../web/gami/touch-controls.mjs'));
  const server=http.createServer((req,res)=>{
    const module=req.url==='/touch-controls.mjs';
    res.writeHead(200,{'Content-Type':module?'text/javascript':'text/html'}).end(module?source:html);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
  const browser=await require('puppeteer-core').launch({ignoreDefaultArgs:['--disable-dev-shm-usage'],executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/chromium',headless:process.env.GAMI_HEADLESS==='1',timeout:120000,args:['--no-sandbox','--no-proxy-server']});
  t.after(()=>require('./gami-browser-cleanup.cjs')(browser));
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.goto('http://127.0.0.1:'+server.address().port,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.ready);
  await page.tap('#pin');
  const fixed=await page.evaluate(()=>window.result);
  assert.ok(fixed.blocked>=2100,'确实经历超过旧800ms窗口的同步处理');
  assert.equal(fixed.pin,1);assert.equal(fixed.unpin,0,'兼容点击不得改投解除按钮');
  await page.tap('#unpin');assert.equal(await page.evaluate(()=>window.result.unpin),1,'下一次触屏解除仍执行');
  await page.tap('#normal');assert.equal(await page.evaluate(()=>window.result.normal),1);
  await page.click('#normal');assert.equal(await page.evaluate(()=>window.result.normal),2,'鼠标不受触屏标记影响');
  await page.focus('#normal');await page.keyboard.press('Enter');await page.keyboard.press('Space');
  assert.equal(await page.evaluate(()=>window.result.normal),4,'键盘两种激活各执行一次');
  await page.$eval('#normal',e=>e.click());assert.equal(await page.evaluate(()=>window.result.normal),5,'程序激活保持');
  const cdp=await page.createCDPSession(),point=await page.$eval('#normal',e=>{const r=e.getBoundingClientRect();return {x:r.x+20,y:r.y+20,id:1}});
  const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points});
  await touch('touchStart',[point]);await touch('touchMove',[{...point,x:point.x+25}]);await touch('touchEnd',[]);
  await touch('touchStart',[point]);await touch('touchCancel',[]);
  assert.equal(await page.evaluate(()=>window.result.normal),5,'滑动和取消均不激活');
  await page.tap('#normal');assert.equal(await page.evaluate(()=>window.result.normal),6,'取消后的下一次轻点仍可用');
  assert.deepEqual(errors,[]);
});
