'use strict';
// 两个回环服务，一个保留延迟认证，一个提供已授权会话。不访问已保存的真实用户设备。
const http=require('node:http');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocketServer,WebSocket}=require('ws');
const puppeteer=require('puppeteer');
const compose=require('./build-web.cjs');

async function test(){
  const html=await compose(),trace=[],errors=[],services=[];
  // 仅第二个本机端点可在测试期间拒绝握手，模拟设备插件暂时不可用。
  let available=false,stallPort=false,stallAuth=false;
  const handshakes=new Set();
  const serve=async slow=>{
    const server=http.createServer((req,res)=>{
      res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});res.end(html);
    });
    const ws=new WebSocketServer({server,verifyClient:(info,accept)=>{
      if(slow&&stallPort){
        // 只停住指定回环端点的 HTTP 升级，不改网页计时。退出时主动回收尚未完成升级的套接字。
        const waiting=info.req.socket;handshakes.add(waiting);
        waiting.once('close',()=>handshakes.delete(waiting));return;
      }
      accept(!slow||available);
    }});
    ws.on('connection',socket=>{
      socket.on('error',()=>{});
      socket.on('message',data=>{
        const message=JSON.parse(String(data));
        trace.push([slow,message.type]);
        if(message.type==='session.authenticate'){
          if(slow){
            if(stallAuth)return;
            socket.send(Buffer.from([3,1,2,3]));
            setTimeout(()=>{
              if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'session.ready',input:true}));
            },850);
          }else if(message.token==='expired')socket.send(JSON.stringify({type:'session.error',error:'unauthorized'}));
          else {
            socket.send(JSON.stringify({type:'session.ready',access:['media'],input:true,video:true}));
            socket.send(Buffer.from([3,3,4,5]));
          }
        }
      });
    });
    services.push({ws,server});server.listen(0,'127.0.0.1');await once(server,'listening');
    return server.address().port;
  };
  let browser;
  try{
    const port=await serve(false),other=await serve(true);
    browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
      args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
    const page=await browser.newPage();page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
    await page.setViewport({width:1240,height:930});
    const open=async()=>{
      await page.goto('http://127.0.0.1:'+port);
      await page.click('#deviceLibrary summary');
    };
    const field=(id,value)=>page.evaluate((id,value)=>{
      const node=document.getElementById(id);node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}));
    },id,value);
    const library=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('vd.devices')).items);
    const wait=async(id,part)=>page.waitForFunction((id,part)=>document.getElementById(id).textContent.includes(part),{},id,part);
    const action=(title,label)=>page.evaluate((title,label)=>{
      const card=[...document.querySelectorAll('#deviceRows article')].find(n=>n.textContent.includes(title));
      const button=[...card.querySelectorAll('button')].find(n=>n.textContent===label);
      if(!button)throw new Error('缺少设备操作 '+label);button.click();
    },title,label);
    await open();
    await field('port',port);await field('deviceName','目标');await page.click('#devicePartner');
    await page.click('#deviceSave');
    await field('deviceName','电脑甲');await page.click('#deviceSave');
    assert.equal((await library()).length,1);await action('电脑甲','收藏');
    await field('port',other);await field('deviceName','电脑乙');await page.click('#deviceSave');
    await page.click('#deviceFavorites');assert.equal(await page.$$eval('#deviceRows article',nodes=>nodes.length),1);
    await page.click('#deviceFavorites');
    await action('电脑甲','刷新');await wait('deviceNotice','待认证');
    const groups=()=>page.$$eval('#deviceRows h3',nodes=>nodes.map(n=>n.textContent));
    const cards=()=>page.$$eval('#deviceRows article',nodes=>nodes.map(n=>n.querySelector('strong').textContent));
    for(let i=0;i<2;i++){
      await action('电脑乙','刷新');await wait('deviceNotice','离线或不可达');
      assert.deepEqual(await groups(),['插件可达 · 待认证','离线或不可达']);
      const rows=await cards();assert.equal(rows.length,2);
      assert(rows[0].includes('电脑甲')&&rows[1].includes('电脑乙'));
    }
    available=true;
    await action('电脑乙','刷新');await wait('deviceNotice','电脑乙 · 插件可达');
    assert.deepEqual(await groups(),['插件可达 · 待认证']);
    assert.equal((await cards()).length,2);
    assert.deepEqual(trace,[],'可达性检查不得发送凭证或业务数据');
    await field('token','local-test-secret');await field('account','test-account');await action('电脑乙','选择');
    assert.equal(await page.$eval('#token',n=>n.value),'');assert.equal(await page.$eval('#account',n=>n.value),'');
    assert.equal(await page.$eval('#port',n=>Number(n.value)),other);
    // 首轮端口未就绪，第二轮只完成握手。界面应区分两步，超时后保持所选卡片和重试入口。
    for(const [stage,limit,progress,result] of [
      ['port',10000,'正在建立插件连接','连接插件端口超时'],
      ['auth',8000,'正在等待认证','等待插件认证结果超时']
    ]){
      stallPort=stage==='port';stallAuth=stage==='auth';
      await field('token','local-test-secret');const begin=performance.now();
      await page.click('#connect');await wait('status',progress);
      assert(await page.$eval('#cancelConnect',n=>!n.hidden&&!n.disabled));
      await wait('status',result);const elapsed=Math.round(performance.now()-begin);
      assert(elapsed>=limit-100);
      assert(await page.evaluate(port=>{
        const get=id=>document.getElementById(id);
        return Number(get('port').value)===port&&!get('port').disabled&&!get('connect').disabled&&
          get('cancelConnect').hidden&&!get('token').value&&get('videoStart').disabled&&get('connectionBadge').textContent==='未连接';
      },other));
      assert.equal(trace.filter(([,type])=>type==='session.authenticate').length,stallPort?0:1);
      console.log('Chromium 卡片 '+result+' '+elapsed+'ms');
    }
    stallPort=stallAuth=false;
    await field('token','local-test-secret');await page.click('#connect');await wait('status','等待认证');
    await delay(60);assert.equal(await page.$eval('#snapshotImage',n=>n.hasAttribute('src')),false);
    assert(await page.$eval('#port',n=>n.disabled));
    await page.click('#cancelConnect');await wait('status','取消连接');
    await action('电脑甲','选择');await field('token','expired');await page.click('#connect');await wait('status','认证未通过');
    await field('token','local-test-secret');await page.click('#connect');await wait('connectionBadge','已连接');
    await delay(980);
    assert.equal(await page.$eval('#port',n=>Number(n.value)),port);
    assert(await page.$eval('#viewOnly',n=>n.checked&&n.disabled),'媒体授权不得转为控制权限');
    assert(await page.$eval('#quickHome',n=>n.hidden),'旧插件缺少快捷能力时必须隐藏入口');
    assert(await page.$eval('#fileHome',n=>n.hidden),'旧插件未授权文件时必须隐藏设备页入口');
    assert(!trace.some(([,type])=>type.startsWith('shortcut.')));
    assert(await page.$eval('#snapshotImage',n=>n.hasAttribute('src')));
    assert(!(await page.evaluate(()=>JSON.stringify(localStorage).includes('local-test-secret'))));
    await page.click('#toggleTools');await page.click('#disconnect');
    await page.waitForFunction(()=>!document.getElementById('connect').disabled);
    assert(!await page.$eval('#snapshotImage',n=>n.hasAttribute('src')));
    await open();
    const saved=await library();
    assert.equal(saved.length,2);assert(saved.some(d=>d.favorite&&d.partner&&d.last>0&&d.name==='电脑甲'));
    await action('电脑乙','移除');await wait('deviceNotice','已移除');assert.equal((await library()).length,1);
    await page.evaluate(()=>localStorage.setItem('vd.devices','broken'));await open();
    await field('port',port);await page.click('#deviceSave');
    assert.equal(await page.evaluate(()=>localStorage.getItem('vd.devices')),'broken');
    assert.deepEqual(errors,[]);
    console.log('双目标、离线分组、恢复去重、旧插件、伙伴、收藏、取消和重试、只读认证、隔离截图、移除与损坏保护通过');
  }finally{
    if(browser)await browser.close();
    for(const waiting of handshakes)waiting.destroy();
    for(const {server,ws} of services){
      for(const client of ws.clients)client.terminate();
      await new Promise(resolve=>ws.close(resolve));await new Promise(resolve=>server.close(resolve));
    }
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
