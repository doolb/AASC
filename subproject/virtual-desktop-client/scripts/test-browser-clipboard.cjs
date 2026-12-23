'use strict';

// 只允许 Linux 的 headless Ozone。浏览器没有用户桌面、显示或会话总线，配置目录和授权均在本次进程内。
// 禁止去掉独立后端条件后在真实桌面重试，不能用用户已有剪贴板作测试输入。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const puppeteer=require('puppeteer');
const {setTimeout:delay}=require('node:timers/promises');

async function privateBrowser(root){
  const env={
    PATH:process.env.PATH,HOME:root,TMPDIR:root,XDG_RUNTIME_DIR:root,LANG:'C.UTF-8',
    DBUS_SESSION_BUS_ADDRESS:'unix:path='+path.join(root,'no-bus'),DBUS_SYSTEM_BUS_ADDRESS:'unix:path='+path.join(root,'no-system')
  };
  return puppeteer.launch({headless:true,env,userDataDir:path.join(root,'profile'),
    executablePath:process.env.VD_TEST_CHROMIUM||undefined,
    args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server','--disable-background-networking','--ozone-platform=headless']});
}
async function run(page,host,control,max,exact,tiny){
  const origin='http://127.0.0.1:'+host.port;
  // Puppeteer 的 clipboard-read 和 clipboard-write 指向同一种协议权限，标准文本/图片写入还要单列。
  const permissions=allow=>page.browserContext().overridePermissions(origin,allow?['clipboard-read','clipboard-sanitized-write']:[]);
  const note=part=>page.waitForFunction(part=>document.getElementById('clipboardStatus').textContent.includes(part),{},part);
  const focus=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const matches=expected=>page.evaluate(async expected=>(await navigator.clipboard.readText())===expected,expected);
  const write=value=>page.evaluate(value=>navigator.clipboard.writeText(value),value);
  const errors=[];page.on('pageerror',err=>errors.push(err.name));
  await permissions(true);await page.goto(origin+'/');await page.bringToFront();
  await write('仅本轮使用');assert(await matches('仅本轮使用'));
  // 只统计出站事件种类，保留真实 Clipboard API 与原有 WebSocket 实现。
  await page.evaluate((port,token)=>{
    const send=WebSocket.prototype.send;
    window.clipCounts={text:0,image:0};
    WebSocket.prototype.send=function(body){
      if(typeof body==='string'){
        if(JSON.parse(body).type==='clipboard.set')clipCounts.text++;
      }else if(new Uint8Array(body)[0]===4)clipCounts.image++;
      return send.call(this,body);
    };
    for(const [name,value] of Object.entries({address:'127.0.0.1',port,token})){
      const field=document.getElementById(name);field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
    }
  },host.port,host.management);
  await page.click('#connect');await note('已复制宿主文本');
  assert(await matches('初始剪贴板'));
  await page.click('#toggleTools');await page.click('#tabInput');
  const value='独立浏览器上行中文📋';
  await write(value);await focus();await note('已写入宿主');
  control.send('clipboard.get',{id:'read'});assert((await control.wait('clipboard.text')).data===value);
  await focus();await delay(100);
  await write('vdm1.'+'Z'.repeat(43));await focus();await delay(200);
  assert.equal(await page.evaluate(()=>clipCounts.text),1);
  await permissions(false);await focus();await note('无剪贴板读取权限');
  await permissions(true);
  control.send('clipboard.set',{data:'独立宿主下行'});await control.wait('clipboard.accepted');
  await note('已复制宿主文本');assert(await matches('独立宿主下行'));
  console.log('无桌面 Chromium 中文双向、去重、邀请隔离、拒绝读取和重新授权通过');

  control.image(exact(max));await control.wait('clipboard.image.accepted');await note('图片已复制到本机');
  await page.waitForFunction(()=>document.getElementById('clipboardImagePreview').naturalWidth===1);
  await page.click('#clipboardSync');
  await page.click('#clipboardImagePush');await note('图片已同步到宿主');
  control.send('clipboard.image.get',{id:'read-png'});
  const meta=await control.wait('clipboard.image');
  for(let i=0;i<200&&!control.received.some(Buffer.isBuffer);i++)await delay(20);
  const result=control.received.find(Buffer.isBuffer);
  assert(result&&result[0]===4&&result.length===meta.size+1&&meta.size>32&&meta.size<=max);
  // 浏览器可能移除辅助元数据或重编码，逐像素比较，而非要求压缩字节不变。
  assert(await page.evaluate(async(first,second)=>{
    async function rgba(data){
      const raw=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
      const bitmap=await createImageBitmap(new Blob([raw],{type:'image/png'}));
      try{
        if(bitmap.width!==1||bitmap.height!==1)return '';
        const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
        const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);
        return ctx.getImageData(0,0,1,1).data.join(',');
      }finally{bitmap.close();}
    }
    const firstColor=await rgba(first);return !!firstColor&&firstColor===await rgba(second);
  },tiny.toString('base64'),result.subarray(1).toString('base64')));
  await page.evaluate(limit=>{
    const input=new DataTransfer();
    input.items.add(new File([new Uint8Array(limit+1)],'too-big.png',{type:'image/png'}));
    document.body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:input,bubbles:true,cancelable:true}));
  },max);
  await note('超过 8 MiB');
  assert.deepEqual(await page.evaluate(()=>clipCounts),{text:1,image:1});
  await page.click('#disconnect');
  await page.waitForFunction(()=>document.getElementById('connectionBadge').textContent==='未连接');
  assert(await page.evaluate(()=>!document.getElementById('clipboardImagePreview').hasAttribute('src')&&
    !document.getElementById('clipboardPreview').value&&document.getElementById('clipboardPull').disabled));
  assert.deepEqual(errors,[]);
  console.log('浏览器 8 MiB 解码、复制读回、手动上行逐像素、超限一字节不发包和断开清理通过');
}
module.exports=async({host,peer,max,exact,tiny})=>{
  assert(process.platform==='linux'&&process.env.VD_BROWSER_PRIVATE_CLIP==='1');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'vd-private-clipboard-'));
  let browser,control;
  try{
    browser=await privateBrowser(root);
    assert(browser.process().spawnargs.includes('--ozone-platform=headless'));
    control=await peer(host);
    const context=await browser.createBrowserContext();
    const page=await context.newPage();page.setDefaultTimeout(15000);
    await run(page,host,control,max,exact,tiny);
  }finally{
    control?.ws.terminate();
    if(browser)await browser.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:2});
  }
};
