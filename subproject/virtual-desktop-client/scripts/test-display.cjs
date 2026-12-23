'use strict';
// 独立插件和内存显示器。故意扣住首个上传块，以精确验证操作先后顺序，不依赖机器速度。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const puppeteer=require('puppeteer');
const {withFixture,launch}=require('./test-files.cjs');
const click=(page,id)=>page.$eval('#'+id,node=>node.click());
const note=async(page,word)=>{
  try{await page.waitForFunction(value=>document.getElementById('displayNote').textContent.includes(value),{polling:60},word);}
  catch(error){console.error('期待',word,'实得',await page.$eval('#displayNote',n=>n.textContent),await page.evaluate(()=>window.commands.slice(-6)));throw error;}
};
const list=page=>page.$eval('#displayOutputs',node=>node.textContent);
const choose=async(page,yes,action)=>{
  const dialog=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('未收到确认对话框')),8000);
    page.once('dialog',async d=>{
    clearTimeout(timeout);
    const text=d.message();
    if(yes)await d.accept();else await d.dismiss();
    resolve(text);
    });
  });
  const [text]=await Promise.all([dialog,action()]);
  return text;
};
async function test(host){
  const native=launch('dotnet',['run','--project','tests/PluginSessionSmoke/PluginSessionSmoke.csproj','-c','Release','--','--display-client'],
    path.join(__dirname,'..'),'VD_DISPLAY_NATIVE ');
  native.child.stdin.end(JSON.stringify({ticket:host.display,port:host.port})+'\n');
  assert.equal(await native.info,'OK');assert.equal(await native.finished,0);
  console.log('原生共享客户端连接回环插件，取消、建屏、竖屏和回收已通过');
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
    args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
  const errors=[];
  async function connect(token){
    const page=await browser.newPage();
    page.setDefaultTimeout(12000);
    // 两个页面同处一个浏览器，后台标签会暂停 requestAnimationFrame，需要用定时轮询读取 DOM。
    const wait=page.waitForFunction.bind(page);
    page.waitForFunction=(condition,opts={},...args)=>wait(condition,{polling:60,...opts},...args);
    page.on('pageerror',e=>errors.push(e.name)&&console.error(e.name,e.message.slice(0,90)));
    await page.evaluateOnNewDocument(()=>{
      window.commands=[];const Base=window.WebSocket;
      window.WebSocket=class extends Base{
        constructor(...args){super(...args);this.addEventListener('message',event=>{
          if(typeof event.data!=='string')return;
          const reply=JSON.parse(event.data);
          if(String(reply.id||'').startsWith('client-options-'))commands.push(reply.type+' '+(reply.error||'')+' '+(reply.data||'').slice(0,72));
        });}
        send(data){
          if(typeof data==='string'){
            const {type}=JSON.parse(data);
            if(type.startsWith('monitor.session.')||type.startsWith('file.'))commands.push(type);
            if(type==='file.write'&&window.hold){
              window.hold=false;window.continueBlock=()=>super.send(data);return;
            }
          }
          super.send(data);
        }
      };
    });
    await page.goto('http://127.0.0.1:'+host.port+'/');
    await page.evaluate((port,token)=>{
      for(const [id,value] of Object.entries({address:'127.0.0.1',port,token})){
        const field=document.getElementById(id);field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
      }
      document.getElementById('connect').click();
    },host.port,token);
    await page.waitForFunction(()=>document.getElementById('connectionBadge').textContent.includes('已连接'));
    await page.$eval('#displayTools',n=>n.open=true);
    return page;
  }
  try{
    const limited=await connect(host.ticket);
    assert(await limited.$eval('#displayTools',n=>n.hidden));
    await limited.close();
    const viewer=await connect(host.display),second=await connect(host.display);
    assert(!(await viewer.$eval('#displayTools',n=>n.hidden)));
    await click(viewer,'displayRefresh');await note(viewer,'可创建');
    assert.match(await list(viewer),/测试显示器/);
    await viewer.$eval('#displayWidth',n=>n.value='721');
    await click(viewer,'displayAdd');await note(viewer,'偶数');
    await viewer.$eval('#displayWidth',n=>n.value='1920');
    await choose(viewer,false,()=>click(viewer,'displayAdd'));
    assert.deepEqual(await viewer.evaluate(()=>window.commands.filter(c=>c.startsWith('monitor.session.')&&!c.includes(' '))),['monitor.session.status']);
    await viewer.evaluate(()=>{
      window.hold=true;
      const input=document.getElementById('fileSource'),dt=new DataTransfer();
      input.click=()=>{};document.getElementById('fileUpload').click();
      dt.items.add(new File([new Uint8Array(200000).fill(27)],'session-display.bin'));
      input.files=dt.files;input.dispatchEvent(new Event('change'));
    });
    await viewer.waitForFunction(()=>!!window.continueBlock);
    assert.match(await choose(viewer,false,()=>click(viewer,'displayAdd')),/暂停文件/);
    assert(!(await viewer.evaluate(()=>commands.includes('file.pause'))));
    await choose(viewer,true,()=>click(viewer,'displayAdd'));
    assert(!(await viewer.evaluate(()=>commands.includes('monitor.session.add'))));
    await viewer.evaluate(()=>continueBlock());
    await note(viewer,'已启用');assert.match(await list(viewer),/本次副屏 · 1920×1080/);
    const commands=await viewer.evaluate(()=>window.commands);
    assert(commands.indexOf('file.pause')>=0&&commands.indexOf('file.pause')<commands.indexOf('monitor.session.add'));
    await click(second,'displayRefresh');await note(second,'另一连接');
    for(const id of ['displayAdd','displayMode','displayEnd'])assert(await second.$eval('#'+id,n=>n.disabled));
    await click(viewer,'displaySwap');
    await choose(viewer,true,()=>click(viewer,'displayMode'));
    await viewer.waitForFunction(()=>document.getElementById('displayOutputs').textContent.includes('1080×1920'));
    const resume=()=>viewer.$eval('#fileHistory article button',n=>n.click());
    assert.match(await choose(viewer,false,resume),/回收临时副屏/);
    assert.match(await list(viewer),/本次副屏/);
    assert(!(await viewer.evaluate(()=>window.commands.includes('file.resume'))));
    await choose(viewer,true,resume);
    await viewer.waitForFunction(()=>document.querySelector('#fileHistory article')?.dataset.state==='已发送');
    const ended=await viewer.evaluate(()=>window.commands);
    assert(ended.includes('monitor.session.end')&&ended.indexOf('monitor.session.end')<ended.indexOf('file.resume'));
    assert(!(await fs.readdir(host.inbox)).includes('session-display.bin'));
    assert.deepEqual(await fs.readFile(path.join(host.displayInbox,'session-display.bin')),Buffer.alloc(200000,27));
    await choose(viewer,true,()=>click(viewer,'displayAdd'));await note(viewer,'已启用');
    await viewer.close();
    for(let count=0;count<20;count++){
      await click(second,'displayRefresh');
      await second.waitForFunction(()=>!document.getElementById('displayRefresh').disabled);
      if(await second.$eval('#displayAdd',n=>!n.disabled))break;
    }
    await note(second,'可创建');
    assert.doesNotMatch(await list(second),/原厂/);
    assert.deepEqual(errors,[]);
    console.log('回环插件与双页面通过，已验证授权、横竖屏、取消、文件双向让位、逐字节核对及断开回收');
  }finally{await browser.close();}
}
withFixture(test).catch(error=>{
  console.error(error.name,error.message.replace(/vda1\.[\w-]+/g,'[已隐藏]').slice(0,160));
  console.error(error.stack.split('\n').filter(line=>line.includes('test-display.cjs:')).slice(-3).join('\n'));
  process.exitCode=1;
});
