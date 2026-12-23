'use strict';
// 独立回环宿主及浏览器，用管道交换一次性测试材料。不得将口令、邀请或画面写入日志。
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHmac,randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const path=require('node:path');
const puppeteer=require('puppeteer');
const WebSocket=require('ws');
const {withFixture,launch}=require('./test-files.cjs');
const project='tests/PluginSessionSmoke/PluginSessionSmoke.csproj';
const built=process.env.VD_MOBILE_BUILT==='1';
async function check({port,ticket,management}){
  await require('./test-phone-sharing.cjs').checkGuard();
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
    args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.name));page.setDefaultTimeout(18000);
  await page.evaluateOnNewDocument(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{},readText:async()=>''}});
    const Parent=window.WebSocket;
    window.WebSocket=class extends Parent{
      constructor(...args){
        super(...args);window.control=this;
        this.addEventListener('message',e=>{
          if(typeof e.data==='string'){
            const m=JSON.parse(e.data);if(m.type==='operation.error')window.lastError=m.error;
            return;
          }
          const b=new Uint8Array(e.data);
          if(b[0]===5&&b[17]===1&&window.damage){b[b.length-1]^=1;window.damage=false;}
        });
      }
    };
  });
  const click=id=>page.evaluate(id=>document.getElementById(id).click(),id);
  const wait=(id,value)=>page.waitForFunction((id,value)=>document.getElementById(id).textContent.includes(value),{},id,value);
  const connect=async token=>{
    await page.evaluate(({port,token})=>{
      for(const [id,value] of Object.entries({address:'127.0.0.1',port,token})){
        const field=document.getElementById(id);field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
      }
      document.getElementById('connect').click();
    },{port,token});
    await wait('connectionBadge','已连接');
  };
  const create=async()=>{
    await click('mobileInvite');
    await page.waitForFunction(()=>document.getElementById('mobileToken').value.length===48);
    return page.$eval('#mobileToken',n=>n.value);
  };
  const denied=async invite=>{
    const ws=new WebSocket('ws://127.0.0.1:'+port+'/session');
    try{
      await once(ws,'open',{signal:AbortSignal.timeout(4000)});
      const reply=once(ws,'message',{signal:AbortSignal.timeout(4500)});
      const target=createHmac('sha256',Buffer.from(invite.slice(5),'base64url')).update('vd-mobile/1/join//').digest('hex');
      ws.send(JSON.stringify({type:'mobile.join',protocol:2,target,data:randomBytes(16).toString('hex')}));
      assert.equal(JSON.parse((await reply)[0]).type,'mobile.end');
    }finally{ws.terminate();}
  };
  const accept=async code=>{
    await page.waitForFunction(()=>!document.getElementById('mobileConfirm').hidden);
    assert.equal((await page.$eval('#mobileCode',n=>n.textContent))===code,true,'核对码不匹配');
    assert(await page.$eval('#mobileToken',n=>!n.value));
    await click('mobileAccept');
  };
  try{
    await page.goto('http://127.0.0.1:'+port+'/');
    await connect(ticket);
    assert(await page.$eval('#mobileViewer',n=>n.hidden));
    await page.evaluate(()=>window.control.send(JSON.stringify({type:'mobile.invite',id:'a'.repeat(32),data:'1'.repeat(64)})));
    await page.waitForFunction(()=>window.lastError==='access_denied');
    await click('disconnect');await wait('connectionBadge','未连接');
    await connect(management);await click('toggleTools');await click('tabDevice');
    if(process.env.VD_MOBILE_PHONE){
      await require('./test-phone-sharing.cjs')({page,port,create,accept,click,wait});
      return;
    }
    if(process.env.VD_MOBILE_EMULATOR==='1'){
      await require('./test-android-mobile.cjs')({page,port,create,accept,click,wait});
      return;
    }
    const jpeg=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=red:s=160x90:d=0.1',
      '-frames:v','1','-threads','1','-c:v','mjpeg','-f','image2pipe','-']).toString('base64');
    const start=async(refuse=false)=>{
      const invite=await create();
      const runner=launch('dotnet',['run','--no-build','--project',project,'-c','Release','--','--mobile-publisher'],
        path.join(__dirname,'..'),'VD_MOBILE_WAIT ');
      runner.child.stdin.end(JSON.stringify({port,invite,jpeg,refuse})+'\n');
      const code=await runner.info;
      await page.waitForFunction(()=>!document.getElementById('mobileConfirm').hidden);
      return {invite,code,finished:runner.finished};
    };
    const old=await create();await click('mobileEnd');await denied(old);
    const refusal=await start(true);await denied(refusal.invite);await click('mobileEnd');
    assert.equal(await refusal.finished,0);
    console.log('非管理身份拒绝、取消邀请、重复加入及核对前拒绝通过');
    const tamper=await start();await page.evaluate(()=>window.damage=true);await accept(tamper.code);
    await wait('mobileState','未通过共享数据验证');assert.equal(await tamper.finished,0);
    assert(await page.$eval('#mobileScene',n=>n.hidden));
    console.log('画面密文篡改立即清屏并停止发送通过');
    const stream=await start();await accept(stream.code);await click('mobileMute');
    await wait('mobileState','160 × 90');
    await page.waitForFunction(()=>document.getElementById('mobileCounters').textContent.includes('麦克风 1.'));
    const color=await page.$eval('#mobilePicture',n=>Array.from(n.getContext('2d').getImageData(10,10,1,1).data));
    assert(color[0]>245&&color[1]<8&&color[2]<8);
    await delay(7800);
    assert((await page.$eval('#mobileState',n=>n.textContent)).includes('正在接收'));
    console.log('真实插件与共享 .NET 端到端加密核对、像素校验、麦克风合成 PCM 及多轮续约通过');
    const other=await browser.newPage();await other.bringToFront();
    await page.waitForFunction(()=>document.hidden);assert.equal(await stream.finished,0);
    await page.bringToFront();await wait('mobileState','离开前台');await denied(stream.invite);
    assert(await page.evaluate(()=>!Object.values(localStorage).join('').includes('vdm1.')));
    assert.deepEqual(errors,[]);
    console.log('浏览器离开前台、手机通道回收、旧邀请作废及无持久化通过');
  }finally{await browser.close();}
}
if(!built)execFileSync('dotnet',['build',project,'-c','Release'],{stdio:'inherit',cwd:path.join(__dirname,'..')});
withFixture(check).catch(e=>{console.error(e.stack.replace(/(?:vda1|vdm1)\.[\w-]+/g,'[隐藏]'));process.exitCode=1;});
