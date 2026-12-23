'use strict';

// 仅本机回环。测试授权在父子进程的匿名管道中传递，测试输出只写统计与检查结果。
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {createInterface}=require('node:readline');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomBytes}=require('node:crypto');
const vm=require('node:vm');
const {setTimeout:delay}=require('node:timers/promises');
const puppeteer=require('puppeteer');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

function launch(command,args,cwd,marker){
  const child=spawn(command,args,{cwd,env:{...process.env,DOTNET_ROLL_FORWARD:'Major'},stdio:['pipe','pipe','pipe']});
  const lines=createInterface({input:child.stdout});
  const finished=new Promise(resolve=>child.once('close',resolve));
  const info=new Promise((resolve,reject)=>{
    child.once('error',reject);
    lines.on('line',line=>{
      if(line.startsWith(marker))resolve(line.slice(marker.length));
      else if(line.includes('error CS'))console.error(line.slice(0,300));
    });
    child.stderr.on('data',buf=>{
      const error=String(buf);
      if(/Exception|error CS|error MSB/.test(error))console.error(error.replace(/vda1\.[\w-]+/g,'[已隐藏]').slice(0,600));
    });
    finished.then(code=>reject(new Error('自测进程未返回结果，退出码 '+code)));
  });
  return {child,info,finished};
}
async function native(fixture,hash){
  const runner=launch('dotnet',['run','--project','tests/PluginSessionSmoke/PluginSessionSmoke.csproj','-c','Release','--','--file-client'],
    path.join(__dirname,'..'),'VD_NATIVE_FILES ');
  runner.child.stdin.end(JSON.stringify({ticket:fixture.ticket,port:fixture.port,hash})+'\n');
  const digest=await runner.info;assert.equal(await runner.finished,0);
  assert.equal(sha(await fs.readFile(path.join(fixture.inbox,'native.bin'))),digest);
  assert.equal((await fs.stat(path.join(fixture.inbox,'zero.bin'))).size,0);
  assert.deepEqual(await fs.readdir(fixture.staging),[]);
  console.log('原生共享客户端双向 SHA-256、暂停让位、空文件、重名、拒绝保存和取消通过');
}
async function web(fixture,hash){
  const {inbox,outbox,staging,port,ticket}=fixture;
  const local=path.join(path.dirname(outbox),'local');
  await fs.mkdir(local);
  const source=path.join(local,'网页二进制.bin'),bytes=randomBytes(2097153);
  await fs.writeFile(source,bytes);
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
    args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
  const errors=[];
  try{
    const page=await browser.newPage();page.setDefaultTimeout(35000);
    page.on('pageerror',e=>errors.push(e.name));
    page.on('dialog',async dialog=>{await dialog.accept();});
    const devtools=await page.createCDPSession();
    await devtools.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:local});
    await page.goto('http://127.0.0.1:'+port+'/');
    assert(await page.$eval('#fileUpload',e=>e.disabled));
    assert(await page.$eval('#fileHome',e=>e.hidden));
    await page.evaluate((port,ticket)=>{
      for(const [key,value] of Object.entries({address:'127.0.0.1',port,token:ticket})){
        const el=document.getElementById(key);el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));
      }
    },port,ticket);
    await page.click('#connect');
    await page.waitForFunction(()=>!document.getElementById('fileUpload').disabled);
    await page.click('#toggleTools');await page.click('#sessionBack');
    await page.waitForSelector('#fileHome',{visible:true});await page.click('#fileHome');
    await page.waitForSelector('#fileTools[open] #fileUpload',{visible:true});
    assert(!await page.$('#fileOutbox button'),'点击入口不得自行下载列表');
    const wait=async state=>page.waitForFunction(state=>document.querySelector('#fileHistory article')?.dataset.state===state,{},state);
    const action=async label=>page.evaluate(label=>{
      const button=[...document.querySelectorAll('#fileHistory article:first-child button')].find(n=>n.textContent===label);
      if(!button||button.disabled||button.hidden)throw new Error('操作不可用 '+label);
      button.click();
    },label);
    const upload=async()=>{
      const [chooser]=await Promise.all([page.waitForFileChooser(),page.click('#fileUpload')]);
      await chooser.accept([source]);
    };
    await upload();await action('暂停');await wait('已暂停');
    assert(!(await fs.readdir(inbox)).includes(path.basename(source)));
    await action('继续');await wait('已发送');
    assert.equal(sha(await fs.readFile(path.join(inbox,path.basename(source)))),sha(bytes));
    await upload();await wait('失败');
    assert((await page.$eval('#fileHistory article p',el=>el.textContent)).includes('同名'));
    await page.click('#fileList');await page.waitForSelector('#fileOutbox button');
    await page.click('#fileOutbox button');await action('暂停');await wait('已暂停');
    await action('取消此项');await wait('已取消');
    await page.click('#fileOutbox button');await wait('已接收，待保存');
    await action('另存到本机');
    const saved=path.join(local,'sample.bin');
    for(let i=0;i<100;i++){
      if((await fs.stat(saved).catch(()=>null))?.size>0)break;
      await delay(100);
    }
    assert.equal(sha(await fs.readFile(saved)),hash);
    await page.click('#fileClear');await page.waitForFunction(()=>!document.querySelector('#fileHistory article'));
    assert.equal(sha(await fs.readFile(source)),sha(bytes));
    assert.equal(sha(await fs.readFile(saved)),hash);
    assert.deepEqual(await fs.readdir(staging),[]);
    await require('./test-web-file-queue.cjs')({page,fixture,local,sha});
    for(const width of [390,768,1280]){
      await page.setViewport({width,height:820});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    assert(!(await page.evaluate(value=>JSON.stringify(localStorage).includes(value),ticket)));
    await page.evaluate(()=>document.getElementById('disconnect').click());
    await page.waitForFunction(()=>document.getElementById('fileUpload').disabled&&!document.querySelector('#fileOutbox button'));
    assert(await page.$eval('#fileHome',e=>e.hidden));
    assert.deepEqual(await page.$eval('#fileFilter',e=>[e.disabled,e.value]),[true,'all']);
    assert(!await page.$('#fileHistory article'));
    assert.deepEqual(errors,[]);
    console.log('真实插件与 Chromium 上传、下载落盘、摘要、重名、暂停、取消、清记录、三视口和断开隔离通过');
  }finally{await browser.close();}
}
async function run(){
  const Digest=vm.runInNewContext(await fs.readFile(path.join(__dirname,'../web/modules/file-digest.js'),'utf8')+'\nFileDigest');
  for(const length of [0,1,55,56,63,64,65,1023,65535,65536,65537,131073]){
    const bytes=randomBytes(length),digest=new Digest();
    for(let i=0;i<length;i+=317)digest.add(bytes.subarray(i,i+317));
    assert.equal(digest.finish(),sha(bytes));
  }
  console.log('SHA-256 分块和填充十二组边界通过');
  await withFixture(async fixture=>{
    const bytes=randomBytes(1048577),hash=sha(bytes);
    console.log('一次性插件已监听回环');
    await fs.writeFile(path.join(fixture.outbox,'sample.bin'),bytes,{flag:'wx'});
    if(process.env.VD_FILES_EMULATOR==='1')await require('./test-android-files.cjs')(fixture,hash);
    else{await native(fixture,hash);await web(fixture,hash);}
  });
}
async function withFixture(test){
  const server=launch('dotnet',['run',...(process.env.VD_FILE_FIXTURE_BUILT==='1'?['--no-build']:[]),'--project','tests/HostTests/HostTests.csproj','-c','Release','--','--file-fixture'],
    path.join(__dirname,'../../virtual-desktop-streamer'),'VD_FILE_FIXTURE ');
  try{
    await test(JSON.parse(await server.info));
  }finally{
    if(!server.child.stdin.destroyed)server.child.stdin.end('\n');
    assert.equal(await server.finished,0);
  }
}
module.exports={withFixture,launch};
if(require.main===module)run().catch(error=>{console.error(error.stack.replace(/vda1\.[\w-]+/g,'[已隐藏]'));process.exitCode=1;});
