'use strict';
// 在本机回环 WS 记录实际发出的消息。仅固定媒体几何，不把本脚本作为音视频播放证据。
const http=require('node:http');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {execFile}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocketServer}=require('ws');
const puppeteer=require('puppeteer');
const compose=require('./build-web.cjs');

async function exchange(scheme) {
  return new Promise((resolve,reject)=>{
    const proc=execFile('dotnet',['tests/KeyMappingSmoke/bin/Release/net10.0/KeyMappingSmoke.dll','--exchange'],
      {timeout:15000,maxBuffer:512*1024},(error,stdout)=>{
        if(error){reject(error);return;}
        try{resolve(JSON.parse(stdout));}catch(parseError){reject(parseError);}
      });
    proc.stdin.end(JSON.stringify(scheme));
  });
}
async function test() {
  const html=await compose(),events=[],errors=[];
  assert(!html.includes('/* @inline'));
  const server=http.createServer((_,res)=>{res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});res.end(html);});
  const ws=new WebSocketServer({server});
  ws.on('connection',socket=>socket.on('message',data=>{
    const message=JSON.parse(String(data));
    if(message.type==='session.authenticate')socket.send(JSON.stringify({type:'session.ready',input:true,video:true,gamepad:true}));
    if(message.type==='input.send'||message.type==='input.release')events.push(message);
  }));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  let browser;
  try {
    browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
      args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
    const page=await browser.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    page.on('dialog',async dialog=>dialog.accept());
    await page.setViewport({width:1280,height:800});
    const click=name=>page.click('#mapping'+name);
    const select=(name,value)=>page.select('#mapping'+name,value);
    const fill=(name,value)=>page.evaluate((name,value)=>{
      const el=document.getElementById('mapping'+name);el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));
    },name,value);
    const library=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('vd.mapping.library')));
    const open=async()=>{
      await page.goto('http://127.0.0.1:'+port);
      await page.evaluate(port=>{document.querySelector('#port').value=port;document.querySelector('#token').value='mock';},port);
      await page.click('#connect');await page.waitForFunction(()=>!document.querySelector('#disconnect').disabled);
      await page.evaluate(()=>{
        const video=document.querySelector('#video');video.style.display='block';
        Object.defineProperties(video,{videoHeight:{value:720},videoWidth:{value:1280}});
        video.dispatchEvent(new Event('resize'));
      });
      await page.click('#toggleTools');await page.click('[data-tool="input"]');
      await page.click('#mappingPanel summary');
    };
    const actions=()=>events.filter(e=>e.type==='input.send').map(e=>[e.kind,e.code]);
    const flush=async()=>{await delay(95);events.length=0;};
    const act=async sequence=>{
      await page.evaluate(sequence=>{
        const picture=document.querySelector('#picture'),video=document.querySelector('#video'),b=picture.getBoundingClientRect();
        for(const [kind,id,x=.5,y=.5] of sequence){
          video.dispatchEvent(new PointerEvent('pointer'+kind,{pointerId:id,pointerType:'touch',bubbles:true,cancelable:true,
            clientX:b.left+b.width*x,clientY:b.top+b.height*y}));
        }
      },sequence);
      await delay(85);
    };
    const upload=async (name,value)=>{
      await page.evaluate((name,value)=>{
        const el=document.querySelector('#mappingFile'),data=new DataTransfer();
        data.items.add(new File([JSON.stringify(value)],name,{type:'application/json'}));
        el.files=data.files;el.dispatchEvent(new Event('change',{bubbles:true}));
      },name,value);
      await delay(125);
    };
    await open();
    await require('./test-web-pointer.cjs')({page,act,flush,events,actions,open});
    // 从浮动入口拖到左侧，验证吸边、取消点击、引导与隐藏恢复，真实视频元素不得收到鼠标。
    await flush();
    const handle=()=>page.evaluate(()=>{
      const button=document.querySelector('#sessionHandle'),rect=button.getBoundingClientRect();
      const area=document.querySelector('#picture').getBoundingClientRect();
      return {left:rect.x-area.x,top:rect.y-area.y,x:rect.x+rect.width/2,y:rect.y+rect.height/2,
        right:area.right-rect.right,bottom:area.bottom-rect.bottom,visible:!!button.offsetWidth};
    });
    const origin=await handle();
    assert(origin.visible&&origin.right<1,'初始浮动入口应在右侧');
    await page.mouse.move(origin.x,origin.y);await page.mouse.down();
    await page.mouse.move(origin.x-origin.left,origin.y+60,{steps:5});await page.mouse.up();await delay(100);
    assert((await handle()).left<1);
    assert.equal(await page.$eval('#sessionGuide',e=>e.open),false);
    assert.deepEqual(actions(),[]);
    await page.click('#sessionHandle');await page.waitForSelector('#sessionGuide[open]');
    const guideText=await page.$eval('#sessionGuide',el=>el.innerText);
    for(const item of ['拖动','双指','右键','映射'])assert(guideText.includes(item),item);
    await page.click('#guideSkip');await delay(70);
    await page.click('#sessionHandle');await delay(80);
    assert(!await page.$eval('#sessionGuide',e=>e.open),'跳过引导不能重复拦截');
    assert.deepEqual(actions(),[]);
    await page.click('[data-tool="media"]');await page.select('#handleMode','2');
    assert(!(await handle()).visible);
    await page.select('#handleMode','1');await page.click('[data-tool="input"]');
    await page.click('#mappingEnabled');await delay(100);
    assert(!(await handle()).visible);
    await page.click('#mappingEnabled');await delay(100);
    assert((await handle()).visible);
    await page.click('[data-tool="media"]');await page.select('#handleMode','0');await page.click('[data-tool="input"]');
    console.log('浮钮拖动吸边、引导跳过、隐藏策略与恢复通过');
    await fill('Name','组合与鼠标');await click('New');await click('Edit');
    await fill('Keys','CTRL+A+LMB');await click('Update');
    await page.waitForSelector('#mappingLayer span');
    await flush();
    await act([['down',1],['move',1,.25,.25],['up',1,.25,.25]]);
    assert.deepEqual(actions(),[],'编辑拖动不能发到宿主');
    await click('Add');await select('Kind','macro');await fill('Steps','X1@250/75;B@50/0');await click('Update');
    await click('Save');
    const stored=await library();
    assert.equal(stored.Entries.length,2);
    const data=stored.Entries[1].Scheme;
    assert(Math.abs(data.Controls[0].X-.25)<.01);
    assert.equal(data.Controls[1].Steps[1].Keys[0].VirtualKey,66);
    await click('Edit');await click('Clear');await click('Cancel');
    assert.deepEqual(await library(),stored,'取消编辑必须还原');
    const exported=await require('./test-web-library.cjs').download(page,click);
    assert.deepEqual(exported,data);
    const round=await exchange(exported);
    assert.deepEqual(round.Controls.map(c=>c.Keys),data.Controls.map(c=>c.Keys));
    assert.deepEqual(round.Controls.map(c=>c.Steps),data.Controls.map(c=>c.Steps));
    const invalid=structuredClone(round);invalid.Controls[0].Keys[0].VirtualKey=999;
    await upload('bad.json',invalid);assert.deepEqual(await library(),stored);
    await upload('future.json',{...round,Version:50});assert.deepEqual(await library(),stored);
    await upload('round.json',round);
    const imported=await library();
    assert.equal(imported.Entries.length,3);assert.equal(imported.Entries[2].Imported,true);
    assert.equal(imported.Selected,stored.Selected,'导入后不能自动应用');
    await select('Filter','imported');await fill('Query','未找到');
    assert.equal(await page.$eval('#mappingApply',el=>el.disabled),true);
    await fill('Query','round');await click('Apply');
    assert.equal((await library()).Selected,imported.Entries[2].Id);
    await open();
    assert.equal(await page.$eval('#mappingCurrent',el=>el.textContent),'round');
    assert.equal(await page.$eval('#mappingEnabled',el=>el.checked),false);
    await click('Enabled');
    console.log('已验证多方案、UI 保存、取消、导出、.NET 互操作、搜索、非法导入与重开');
    await flush();
    await act([['down',2,.25,.25],['down',3,.25,.25],['up',2,.25,.25]]);
    assert.deepEqual(actions(),[['KeyDown',17],['KeyDown',65],['MouseDown',1]]);
    await act([['up',3,.25,.25]]);
    assert.deepEqual(actions().slice(3),[['MouseUp',1],['KeyUp',65],['KeyUp',17]]);
    await flush();
    await act([['down',4,.25,.25]]);
    await page.evaluate(()=>{
      const key=[...document.querySelectorAll('#shortcutKeys button')].find(e=>e.textContent==='A');
      key.dispatchEvent(new PointerEvent('pointerdown',{pointerId:5,bubbles:true}));
    });
    await act([['up',4,.25,.25]]);
    assert(!actions().some(([kind,code])=>kind==='KeyUp'&&code===65),'来源交叠提前松开 A');
    await page.evaluate(()=>{
      const key=[...document.querySelectorAll('#shortcutKeys button')].find(e=>e.textContent==='A');
      key.dispatchEvent(new PointerEvent('pointerup',{pointerId:5,bubbles:true}));
    });
    await delay(100);
    assert.deepEqual(actions().at(-1),['KeyUp',65]);
    await flush();await act([['down',7],['up',7]]);
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));await delay(530);
    assert.deepEqual(actions(),[['MouseDown',4],['MouseUp',4]],'失焦应停止宏并抬起侧键');
    assert(!(await handle()).visible,'失焦时浮钮应隐藏');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    assert((await handle()).visible,'恢复焦点后应重新显示浮钮');
    await flush();await act([['down',8],['up',8]]);await delay(540);
    assert.deepEqual(actions(),[['MouseDown',4],['MouseUp',4],['KeyDown',66],['KeyUp',66]]);
    await flush();await act([['down',9,.25,.25]]);await click('Enabled');await delay(120);
    assert.equal(events.at(-1).type,'input.release');
    assert.deepEqual(actions().slice(-3),[['MouseUp',1],['KeyUp',65],['KeyUp',17]]);
    await click('Enabled');await flush();
    await page.click('[data-tool="media"]');
    await page.click('#viewOnly');
    await flush();await act([['down',22,.25,.25],['up',22,.25,.25]]);
    await page.evaluate(()=>{
      const shortcut=document.querySelector('#shortcutKeys button');
      for(const action of ['pointerdown','pointerup'])shortcut.dispatchEvent(new PointerEvent(action,{pointerId:33,bubbles:true}));
      document.querySelector('#left').click();
    });
    await delay(130);assert.deepEqual(actions(),[],'仅观看不能转发鼠标、快捷键和映射');
    await page.click('#viewOnly');
    await page.click('[data-tool="input"]');
    await flush();
    for(const [width,height] of [[390,844],[844,390],[1024,768]]){
      await page.setViewport({width,height});await delay(120);
      const box=await handle();
      assert(box.visible&&box.left<1&&box.bottom>=-1&&box.top>=-1,JSON.stringify(box));
      const size=await page.evaluate(()=>{const drawer=document.querySelector('#toolDrawer');return [drawer.clientWidth,drawer.scrollWidth];});
      assert.ok(size[1]<=size[0]+1,JSON.stringify({width,size}));
      await act([['down',10,.25,.25],['cancel',10,.25,.25]]);
      assert.deepEqual(actions().slice(-3),[['MouseUp',1],['KeyUp',65],['KeyUp',17]]);
    }
    await page.setViewport({width:1280,height:800});
    await open();await fill('Name','摇杆与抢占');await click('New');await click('Edit');
    await select('Kind','freeStick');await click('Wasd');await click('Update');await click('Save');
    // 图标的默认位置正好跨过中线。右侧必须留给视频指针，不能启动自由摇杆。
    await flush();await act([['down',42,.51,.5]]);
    assert.equal(await page.$('.stickThumb'),null,'右半屏图标意外启动自由摇杆');
    await act([['cancel',42,.51,.5]]);
    await flush();await act([['down',40,.12,.62],['down',41,.23,.67],['move',41,.05,.05],['up',41]]);
    assert.deepEqual(actions(),[],'第二指不应移动摇杆或点击背景');
    const center=await page.$eval('.stickThumb',e=>e.parentElement.offsetLeft/e.parentElement.parentElement.clientWidth);
    assert(Math.abs(center-.12)<.01,'自由摇杆中心没有跟随第一指');
    await act([['move',40,.71,.16],['cancel',40]]);
    assert.deepEqual(actions(),[['KeyDown',87],['KeyDown',68],['KeyUp',68],['KeyUp',87]]);
    assert.equal(await page.$('.stickThumb'),null);
    await click('Enabled');console.log('自由摇杆临时中心、第二指竞争、跨区方向与取消通过');
    await page.click('#pcKeyboard summary');
    await page.click('#pcCombo');await flush();
    await page.click('[data-pc="CTRL"]');await page.click('[data-pc="A"]');
    assert.deepEqual(actions(),[],'组合选择阶段不得发送输入');
    await page.click('#pcSend');await delay(160);
    assert.deepEqual(actions(),[['KeyDown',17],['KeyDown',65],['KeyUp',65],['KeyUp',17]]);
    const save=async text=>{
      await page.evaluate(text=>{document.querySelector('#pcEdit').value=text;},text);
      await page.click('#pcSave');
    };
    await save('特殊键=WIN+D');await save('错误键=A+A');
    assert.equal(await page.evaluate(()=>localStorage.getItem('vd.shortcuts')),'特殊键=WIN+D');
    await flush();await page.click('#pcShortcuts button');await delay(160);
    assert.deepEqual(actions(),[['KeyDown',91],['KeyDown',68],['KeyUp',68],['KeyUp',91]]);
    await page.click('[data-tool="gamepad"]');await flush();
    await page.evaluate(()=>{
      const mock=(index,key)=>({index,id:'mock'+index,connected:true,axes:[0,0,0,0],
        buttons:Array.from({length:16},(_,i)=>({pressed:i===key,value:0}))});
      window.pads=[mock(0,0),mock(1,2)];
      Object.defineProperty(navigator,'getGamepads',{value:()=>window.pads});
    });
    const state=()=>events.filter(e=>e.kind==='Gamepad').map(e=>e.buttons);
    await page.waitForFunction(()=>document.querySelector('#padSource').value==='0');
    await delay(120);assert.deepEqual(state(),[4096]);
    await page.click('#gamepad [data-button="8192"]');await delay(105);
    assert.deepEqual(state(),[4096,12288,4096]);
    await page.evaluate(()=>{window.pads[0]=null;});await delay(160);
    assert.deepEqual(state(),[4096,12288,4096,0],'移除后允许归零，禁止其他实体手柄接管');
    assert.equal(await page.$eval('#padSource',e=>e.value),'none');
    await page.click('#padDesktop');await flush();
    await page.select('#padSource','1');await delay(150);
    await page.evaluate(()=>{window.pads[1].axes=[1,0,0,-1];});await delay(350);
    await page.evaluate(()=>{window.pads=[];});await delay(150);
    assert.deepEqual(actions().filter(a=>a[0].startsWith('Key')),[['KeyDown',13],['KeyUp',13]]);
    assert(events.some(e=>e.kind==='MouseRelative'&&e.x>0)&&events.some(e=>e.kind==='Scroll'&&e.y===15));
    assert.deepEqual(state(),[],'桌面模式不得重复发送游戏手柄数据');
    console.log('电脑组合键、保留有效快捷键、双实体和虚拟手柄、断开与桌面键鼠通过');
    await require('./test-web-library.cjs').verify({page,open,click,fill,select,library,act,actions,flush,key:data.Controls[0].Keys[1]});
    await flush();
    // 每次都由固定按钮重进工具栏，完全隐藏时也必须能自行改回显示。
    for(const mode of ['2','1','0']){
      await page.click('[data-tool="media"]');await page.select('#handleMode',mode);
      await open();await delay(80);
      assert.equal(await page.$eval('#handleMode',el=>el.value),mode);
      const box=await handle();
      assert.equal(box.visible,mode!=='2');
      if(box.visible)assert(box.left<1&&box.top>=0&&box.bottom>=-1,'应恢复到拖动保存的左边界');
      await click('Enabled');await delay(75);
      assert.equal((await handle()).visible,mode==='0');
      await click('Enabled');await delay(75);
      assert.equal((await handle()).visible,mode!=='2');
    }
    const openByHandle=async()=>{
      await page.click('#toggleTools');
      assert(await page.$eval('#toolDrawer',el=>el.hidden));
      await page.click('#sessionHandle');await delay(70);
      assert(!await page.$eval('#sessionGuide',el=>el.open));
      assert(!await page.$eval('#toolDrawer',el=>el.hidden));
    };
    await openByHandle();
    await page.click('[data-tool="media"]');await page.click('#guideShow');
    await page.waitForSelector('#sessionGuide[open]');await page.click('#guideDone');
    assert(!await page.$eval('#sessionGuide',el=>el.open));
    assert(!await page.$eval('#toolDrawer',el=>el.hidden));
    // 抛错仅限本页的会话偏好，重载时浏览器自然恢复标准存储实现。
    await page.evaluate(()=>{
      const write=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(key==='vd.sessionTools')throw new DOMException('模拟空间不足','QuotaExceededError');
        return write.call(this,key,value);
      };
    });
    await page.select('#handleMode','2');
    assert(!(await handle()).visible);
    assert.match(await page.$eval('#handleHint',el=>el.innerText),/本次会话有效.*未能保存/);
    await open();
    assert.equal(await page.$eval('#handleMode',el=>el.value),'0');
    assert((await handle()).visible);
    await openByHandle();
    // 在独立站点清除本次引导偏好，再检查首次点“完成”这一条路。
    await page.evaluate(()=>localStorage.removeItem('vd.sessionTools'));
    await open();await page.click('#toggleTools');await page.click('#sessionHandle');
    await page.waitForSelector('#sessionGuide[open]');await page.click('#guideDone');
    assert(!await page.$eval('#toolDrawer',el=>el.hidden));
    await open();await openByHandle();await delay(100);
    assert.deepEqual(actions(),[],'显隐切换、引导、失败重试不得穿透成远端输入');
    console.log('三种浮钮偏好重开、固定入口恢复、写入异常、首次完成和跳过后重开通过');
    assert.deepEqual(errors,[]);
    console.log('四视口多指、交叠来源、取消、失焦、关闭、宏计时及侧键通过');
  } finally {
    if(browser)await browser.close();
    for(const client of ws.clients)client.terminate();
    await new Promise(resolve=>ws.close(resolve));
    await new Promise(resolve=>server.close(resolve));
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
