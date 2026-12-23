'use strict';
// 两个独立浏览器分别模拟宿主管理员和申请人。只访问临时插件的回环端口，不接触真实设备。
const assert=require('node:assert/strict');
const path=require('node:path');
const WebSocket=require('ws');
const {once}=require('node:events');
const puppeteer=require('puppeteer');
const {withFixture,launch}=require('./test-files.cjs');
async function check({port,assistance,management},extra){
  const errors=[],browsers=[];
  let decline=false;
  const create=async()=>{
    const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
      args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
    browsers.push(browser);
    const page=await browser.newPage();page.setDefaultTimeout(30000);
    page.on('dialog',async dialog=>{
      if(decline){decline=false;await dialog.dismiss();return;}
      await dialog.accept();
    });
    page.on('pageerror',e=>errors.push(e.name));
    if(process.env.VD_TRACE_UI){
      await page.evaluateOnNewDocument(()=>{
        const Base=window.WebSocket;
        window.WebSocket=class extends Base {
          constructor(...args){
            super(...args);
            this.addEventListener('message',event=>{
              if(typeof event.data!=='string')return;
              const m=JSON.parse(event.data);
              if(m.type==='session.error'||m.type==='session.ready'||m.type==='operation.error')console.log('状态回执',m.type,m.error||'');
            });
          }
        };
      });
      page.on('console',m=>{if(m.text().startsWith('状态回执'))console.log(m.text());});
    }
    await page.goto('http://127.0.0.1:'+port+'/');
    return page;
  };
  const connect=async(page,ticket)=>{
    await page.evaluate((port,ticket)=>{
      for(const [key,value] of Object.entries({address:'127.0.0.1',port,token:ticket})){
        const el=document.getElementById(key);el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));
      }
      document.getElementById('connect').click();
    },port,ticket);
  };
  const text=async(page,id,value)=>page.waitForFunction((id,value)=>document.getElementById(id).textContent.includes(value),{},id,value);
  const click=async(page,id)=>page.evaluate(id=>document.getElementById(id).click(),id);
  const action=async(page,id,match)=>{
    await text(page,id,match);
    await page.evaluate((id,match)=>[...document.getElementById(id).querySelectorAll('button')].find(b=>b.textContent===match).click(),id,match);
  };
  const empty=async(page,id)=>page.waitForFunction(id=>!document.getElementById(id).childElementCount,{},id);
  const tools=async page=>{
    await click(page,'toggleTools');await click(page,'tabDevice');
  };
  try{
    assert(typeof management==='string'&&typeof assistance==='string','回环夹具缺管理身份');
    const owner=await create(),guest=await create();
    if(process.env.VD_TRACE_UI)console.log('管理模块',await guest.evaluate(()=>!!document.getElementById('assistHost')),errors);
    await connect(guest,assistance);await text(guest,'status','未开启协助');
    console.log('关闭接待时拒绝协助');
    await connect(owner,management);await text(owner,'connectionBadge','已连接');await tools(owner);
    await owner.waitForFunction(()=>!document.getElementById('assistOpen').disabled);
    await click(owner,'assistOpen');await text(owner,'assistStatus','等待申请');
    if(extra){
      await extra({owner,guest,connect,click,text,action,empty,cancelOnce:()=>{decline=true;}});
      assert.deepEqual(errors,[]);return;
    }
    const apply=async()=>{
      await connect(guest,assistance);await text(guest,'status','等待宿主同意');
      assert(await guest.$eval('#fileList',n=>n.disabled));assert(await guest.$eval('#assistHost',n=>n.hidden));
      assert(await guest.$eval('#token',n=>!n.value));
      await text(owner,'assistPending','helper');
    };
    await apply();await click(guest,'cancelConnect');await empty(owner,'assistPending');
    await apply();await action(owner,'assistPending','拒绝');await text(guest,'status','拒绝');await empty(owner,'assistPending');
    console.log('取消、拒绝、批准前能力隔离通过');
    // 等待中的申请必须随接待者掉线失效。重载不允许接待自动打开，也不能给旧请求补批。
    await apply();await owner.reload();
    await text(guest,'status','未开启协助');
    const offline=async()=>assert(await guest.evaluate(()=>{
      const get=id=>document.getElementById(id);
      return get('connectionBadge').textContent==='未连接'&&!get('connect').disabled&&get('disconnect').disabled&&
        !get('token').value&&get('fileHome').hidden&&get('fileList').disabled&&get('videoStart').disabled&&get('sendText').disabled;
    }));
    await offline();
    await connect(owner,management);await text(owner,'connectionBadge','已连接');await tools(owner);
    await owner.waitForFunction(()=>!document.getElementById('assistOpen').disabled);
    await connect(guest,assistance);await text(guest,'status','未开启协助');await offline();
    await click(owner,'assistOpen');await text(owner,'assistStatus','等待申请');
    await empty(owner,'assistPending');
    console.log('接待者掉线时旧申请失效，重新登录仍需明确开启');
    // 保持接待页心跳，等待插件按正常 30 秒时限拒绝。前端 35 秒兜底的文案不同，不能混为宿主响应。
    const began=performance.now();
    await apply();
    assert(await owner.evaluate(()=>!document.hidden&&document.hasFocus()));
    await guest.waitForFunction(()=>document.getElementById('status').textContent.includes('宿主确认超时，请重新申请'),{timeout:38000});
    const elapsed=performance.now()-began;
    assert(elapsed>=29500,'协助申请被提前结束');
    await empty(owner,'assistPending');
    await offline();
    // 仅本次申请过期。接待状态由被控方决定，不允许静默关闭持续提示。
    await text(owner,'assistAlert','等待申请');
    assert(await owner.evaluate(()=>!document.hidden&&!document.getElementById('assistAlert').hidden&&
      !document.getElementById('assistPeers').childElementCount&&!document.getElementById('assistStop').hidden));
    console.log('申请到期，宿主与申请页清空，未授予操作，耗时 ms',Math.round(elapsed));
    await apply();await action(owner,'assistPending','同意本次');await text(guest,'connectionBadge','已连接');
    await text(owner,'assistAlert','正在共享给 helper');
    await text(guest,'controllerStatus','1 人');
    assert(await guest.$eval('#fileList',n=>!n.disabled));assert(await guest.$eval('#fileUpload',n=>n.disabled));
    assert(await guest.$eval('#fileHome',n=>!n.hidden),'只读文件委派也应显示设备页入口');
    await action(owner,'assistPeers','断开此连接');await empty(owner,'assistPeers');
    await guest.waitForFunction(()=>!document.getElementById('connect').disabled);
    console.log('批准、人数、持续提示、按人断开与权限范围通过');
    // 使用另一条真实连接占用插件输入。用户取消时旧连接仍能 ping，确认后才允许新会话就绪。
    const previous=new WebSocket('ws://127.0.0.1:'+port+'/session');
    await once(previous,'open',{signal:AbortSignal.timeout(10000)});
    previous.send(JSON.stringify({type:'session.authenticate',protocol:2,token:management}));
    await text(owner,'assistPeers','管理令牌');
    await apply();decline=true;await action(owner,'assistPending','确认接管');
    assert.equal(decline,false);
    assert(await guest.$eval('#fileList',n=>n.disabled));
    const pong=new Promise(resolve=>previous.on('message',value=>{
      const reply=JSON.parse(value);if(reply.type==='session.pong'&&reply.id==='held')resolve(true);
    }));
    previous.send(JSON.stringify({type:'session.ping',id:'held'}));
    const timer=AbortSignal.timeout(5000);
    assert(await Promise.race([pong,once(timer,'abort').then(()=>false)]));
    const closed=once(previous,'close',{signal:AbortSignal.timeout(12000)});
    await action(owner,'assistPending','确认接管');await closed;
    await text(guest,'connectionBadge','已连接');await text(owner,'assistPeers','helper');
    await text(guest,'controllerStatus','1 人');
    assert(!await owner.$eval('#assistPeers',n=>n.textContent.includes('管理令牌')));
    await click(owner,'assistAll');await empty(owner,'assistPeers');
    await guest.waitForFunction(()=>!document.getElementById('connect').disabled);
    console.log('取消接管保留原连接，确认后旧会话关闭、新协助权限生效与全部断开通过');
    const runner=launch('dotnet',['run','--project','tests/PluginSessionSmoke/PluginSessionSmoke.csproj','-c','Release','--','--assistance-client'],
      path.join(__dirname,'..'),'VD_ASSISTANCE_READY ');
    runner.child.stdin.end(JSON.stringify({port,ticket:assistance})+'\n');
    const connected=runner.info.catch(()=>null);
    await owner.waitForFunction(()=>document.getElementById('assistPending').childElementCount>0,{timeout:180000});
    await action(owner,'assistPending','同意本次');assert.equal(await connected,'1');await text(owner,'assistAlert','正在共享给 helper');
    const alternate=await browsers[0].newPage();await alternate.bringToFront();
    await owner.waitForFunction(()=>document.hidden);
    assert.equal(await runner.finished,0);await owner.bringToFront();
    await owner.waitForFunction(()=>document.getElementById('assistAlert').hidden);
    await connect(guest,assistance);await text(guest,'status','未开启协助');
    assert.deepEqual(errors,[]);
    console.log('原生申请与控制者人数、接待页切后台停止协助、重新申请拒绝通过');
  }finally{
    for(const browser of browsers)await browser.close();
  }
}
module.exports={check};
if(require.main===module)withFixture(check).catch(error=>{console.error(error.stack.replace(/vda1\.[\w-]+/g,'[已隐藏]'));process.exitCode=1;});
