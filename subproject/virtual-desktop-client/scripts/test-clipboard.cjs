'use strict';
// 宿主只用夹具内存剪贴板。浏览器默认使用可控替身，Linux 可另启没有桌面接口的独立 Chromium。
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {crc32}=require('node:zlib');
const {setTimeout:delay}=require('node:timers/promises');
const WebSocket=require('ws');
const puppeteer=require('puppeteer');
const {withFixture}=require('./test-files.cjs');
const max=8*1024*1024;
const tiny=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg==','base64');
function exact(size){
  // 自定义无害辅助区块放在 IEND 之前，长度和 CRC 完整，不能靠尾随垃圾触发上限。
  const block=Buffer.alloc(size-tiny.length);
  block.writeUInt32BE(block.length-12);block.write('vpAg',4,'ascii');
  block.writeUInt32BE(crc32(block.subarray(4,-4)),block.length-4);
  return Buffer.concat([tiny.subarray(0,-12),block,tiny.subarray(-12)]);
}
async function peer(host,token=host.management){
  const ws=new WebSocket('ws://127.0.0.1:'+host.port+'/session',{perMessageDeflate:false});
  const received=[];
  ws.on('error',()=>{});
  ws.on('message',(data,binary)=>received.push(binary?data:JSON.parse(data)));
  await once(ws,'open',{signal:AbortSignal.timeout(15000)});
  const send=(type,extra={})=>ws.send(JSON.stringify({type,...extra}));
  const image=png=>ws.send(Buffer.concat([Buffer.from([4]),png]));
  const wait=async type=>{
    for(let i=0;i<500;i++){
      const at=received.findIndex(item=>item.type===type);
      if(at!==-1)return received.splice(at,1)[0];
      if(ws.readyState!==WebSocket.OPEN)break;
      await delay(20);
    }
    throw new Error('未收到 '+type+'，已收 '+received.map(m=>m.type||'PNG').join(',').slice(0,170));
  };
  send('session.authenticate',{token,protocol:2});
  const caps=await wait('session.ready');
  return {ws,send,image,wait,received,caps};
}
async function pairs(host){
  const reader=await peer(host),writer=await peer(host),limited=await peer(host,host.ticket);
  try{
    assert(reader.caps.clipboardImage);
    limited.send('clipboard.get',{id:'denied'});
    assert((await limited.wait('operation.error')).error);
    writer.image(tiny);await writer.wait('clipboard.image.accepted');
    reader.send('clipboard.subscribe',{enabled:true});
    await reader.wait('clipboard.text');
    reader.received.length=0;
    // 订阅端主动拉取时另一端连续更新。每一份元数据后都必须紧跟对应图片，不能插入其他元数据。
    for(let i=0;i<12;i++){
      reader.send('clipboard.image.get',{id:'pull-'+i});
      writer.image(i%2?tiny:exact(8192));
    }
    for(let i=0;i<12;i++)await writer.wait('clipboard.image.accepted');
    reader.send('clipboard.get',{id:'barrier'});
    await reader.wait('clipboard.text');
    for(let i=0;i<180&&reader.received.filter(m=>Buffer.isBuffer(m)).length<24;i++)await delay(20);
    const seen=new Set();
    assert(reader.received.filter(m=>Buffer.isBuffer(m)).length>=24,'缺少主动或订阅图像');
    while(reader.received.length){
      const meta=reader.received.shift(),body=reader.received.shift();
      assert.equal(meta.type,'clipboard.image');assert(Buffer.isBuffer(body)&&body[0]===4);
      assert.equal(body.length,meta.size+1);
      assert(body.subarray(1).equals(meta.size===tiny.length?tiny:exact(8192)));
      if(meta.id)seen.add(meta.id);
    }
    assert.equal(seen.size,12);
    const large=exact(max);
    writer.image(large);await writer.wait('clipboard.image.accepted');
    assert.equal((await reader.wait('clipboard.image')).size,max);
    for(let i=0;i<500&&!reader.received.length;i++)await delay(20);
    const body=reader.received.shift();assert(body?.[0]===4&&body.subarray(1).equals(large));
    const invalid=Buffer.from(tiny);invalid.writeUInt32BE(8193,16);
    writer.image(invalid);assert((await writer.wait('operation.error')).error);
    const closed=once(writer.ws,'close',{signal:AbortSignal.timeout(15000)});
    writer.image(exact(max+1));await closed;
    assert(!writer.received.some(m=>m.type==='clipboard.image.accepted'));
    reader.send('clipboard.image.get',{id:'unchanged'});
    assert.equal((await reader.wait('clipboard.image')).size,max);
    console.log('隔离宿主拒绝越权，并发拉取和推送逐对一致，8 MiB 原样返回，超限与 8193 像素不覆盖旧图');
  }finally{for(const item of [reader,writer,limited])item.ws.terminate();}
}
async function browserCheck(first,second){
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
    args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
  const errors=[];
  const control=await peer(first),next=await peer(second);
  try{
    const page=await browser.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',err=>errors.push(err.name));
    await page.evaluateOnNewDocument(png=>{
      // 故意拆开询问权限和实际读取的完成时间，只统计包的类型，不保存口令和会话数据。
      const Base=window.WebSocket;
      const fake=window.clipTest={held:[],text:[],images:[],out:[],hold:false,fail:false};
      window.WebSocket=class extends Base{
        constructor(...args){
          super(...args);
          this.addEventListener('message',event=>{
            if(typeof event.data==='string'&&JSON.parse(event.data).data==='小窗内禁止复制')fake.arrived=true;
          });
        }
        send(body){
          if(typeof body==='string'){
            const kind=JSON.parse(body).type;if(kind.startsWith('clipboard.'))fake.out.push(kind);
          }else if(new Uint8Array(body)[0]===4)fake.out.push('PNG');
          super.send(body);
        }
      };
      const later=value=>fake.hold?new Promise(resolve=>fake.held.push(()=>resolve(value))):Promise.resolve(value);
      const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0));
      Object.defineProperty(navigator,'clipboard',{value:{
        writeText:async value=>{fake.text.push(value);},
        write:async items=>{fake.images.push((await items[0].getType('image/png')).size);},
        readText:()=>fake.fail?Promise.reject(new Error('denied')):later('之前的文本'),
        read:async()=>[{types:['image/png'],getType:async()=>({
          type:'image/png',size:bytes.length,arrayBuffer:()=>later(bytes.buffer)
        })}]
      }});
    },tiny.toString('base64'));
    await page.goto('http://127.0.0.1:'+first.port+'/');
    const click=id=>page.evaluate(id=>document.getElementById(id).click(),id);
    const status=(id,value)=>page.waitForFunction((id,value)=>document.getElementById(id).textContent.includes(value),{},id,value);
    const connect=async({port,management},credential=management)=>{
      await page.evaluate((port,token)=>{
        for(const [id,value] of Object.entries({address:'127.0.0.1',port,token})){
          const field=document.getElementById(id);field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
        }
        document.getElementById('connect').click();
      },port,credential);
      await status('connectionBadge','已连接');
    };
    const disconnect=async()=>{await click('disconnect');await status('connectionBadge','未连接');};
    const hold=async()=>{
      await page.evaluate(()=>{
        clipTest.hold=true;clipTest.out.length=0;
        window.dispatchEvent(new Event('focus'));
        document.getElementById('clipboardImagePush').click();
      });
      await page.waitForFunction(()=>clipTest.held.length===2);
    };
    const finish=async()=>{
      const sent=await page.evaluate(async()=>{
        clipTest.hold=false;clipTest.held.splice(0).forEach(resolve=>resolve());
        await new Promise(resolve=>setTimeout(resolve,160));
        return clipTest.out.filter(type=>['clipboard.set','PNG'].includes(type));
      });
      assert.deepEqual(sent,[]);
    };
    await connect(first);
    await page.waitForFunction(()=>clipTest.text.includes('初始剪贴板'));
    control.send('clipboard.set',{data:'中文远端📋'});await control.wait('clipboard.accepted');
    await page.waitForFunction(()=>clipTest.text.includes('中文远端📋'));
    control.send('clipboard.set',{data:'中文远端📋'});await control.wait('clipboard.accepted');
    control.image(tiny);await control.wait('clipboard.image.accepted');
    await page.waitForFunction(()=>clipTest.images.length===1);
    assert.equal(await page.evaluate(()=>clipTest.text.filter(t=>t==='中文远端📋').length),1);
    await page.evaluate(()=>{document.getElementById('textInput').value='中文上行📝';});
    await click('clipboardPush');await status('clipboardStatus','已写入宿主');
    control.send('clipboard.get',{id:'up'});assert.equal((await control.wait('clipboard.text')).data,'中文上行📝');
    await click('clipboardImagePush');await status('clipboardStatus','已同步到宿主');
    await hold();await click('clipboardSync');await finish();
    await click('clipboardImagePull');await page.waitForFunction(()=>clipTest.images.length===2);
    await click('clipboardPull');await page.waitForFunction(()=>clipTest.text.includes('中文上行📝'));
    await click('clipboardSync');
    await page.evaluate(()=>{clipTest.fail=true;window.dispatchEvent(new Event('focus'));});
    await status('clipboardStatus','读取权限');
    await page.evaluate(()=>{clipTest.fail=false;});
    // 独立测系统菜单切入小窗，随后才结束已发起的本地读取。正常订阅依旧开启，远端消息不得落入本地。
    await hold();
    await page.evaluate(()=>{
      const video=document.getElementById('video');
      Object.defineProperty(document,'pictureInPictureElement',{value:video,configurable:true});
      video.dispatchEvent(new Event('enterpictureinpicture'));
      for(const id of ['clipboardPush','clipboardImagePush','clipboardPull','clipboardImagePull'])document.getElementById(id).click();
    });
    control.send('clipboard.set',{data:'小窗内禁止复制'});await control.wait('clipboard.accepted');
    await page.waitForFunction(()=>clipTest.arrived);
    assert(await page.evaluate(()=>!clipTest.text.includes('小窗内禁止复制')&&clipTest.out.length===0&&clipTest.held.length===2));
    await page.evaluate(()=>{
      delete document.pictureInPictureElement;
      document.getElementById('video').dispatchEvent(new Event('leavepictureinpicture'));
    });
    await finish();
    control.send('clipboard.set',{data:'退出小窗后恢复'});await control.wait('clipboard.accepted');
    await page.waitForFunction(()=>clipTest.text.includes('退出小窗后恢复'));
    console.log('小窗收到文本不复制，禁止手工传递和异步迟到发送，退出后恢复同步通过');
    await hold();await disconnect();await connect(second);await finish();
    assert(!await page.evaluate(()=>document.getElementById('clipboardImagePreview').hasAttribute('src')||document.getElementById('textInput').value));
    next.send('clipboard.get',{id:'check'});assert.equal((await next.wait('clipboard.text')).data,'初始剪贴板');
    next.send('clipboard.image.get',{id:'check-img'});assert.equal((await next.wait('clipboard.image')).size||0,0);
    await disconnect();await connect(first,first.ticket);
    assert(await page.evaluate(()=>['clipboardPush','clipboardImagePush','clipboardPull','clipboardImagePull','clipboardSync']
      .every(id=>document.getElementById(id).disabled)));
    assert.deepEqual(errors,[]);
    console.log('浏览器双向文本和 PNG、去重、权限拒绝、关闭后手动拉取、关闭中与换端迟到零发送通过');
  }finally{control.ws.terminate();next.ws.terminate();await browser.close();}
}
async function run(){
  if(process.env.VD_PHONE_CLIPBOARD||process.argv[2]){
    // 显式指定已授权的真机，未提供完整选项时不得改跑网页并误报真机通过。
    assert.equal(process.argv[2],'192.168.1.6:5555');
    assert.equal(process.env.VD_PHONE_CLIPBOARD,process.argv[2]);
    assert.equal(process.env.VD_IDLE_PHONE,process.argv[2]);
    await withFixture(first=>withFixture(second=>require('./test-android-clipboard.cjs')({first,second,peer,max,exact})));
    return;
  }
  await withFixture(first=>withFixture(second=>browserCheck(first,second)));
  await withFixture(pairs);
  if(process.env.VD_BROWSER_PRIVATE_CLIP==='1'){
    await withFixture(host=>require('./test-browser-clipboard.cjs')({host,peer,max,exact,tiny}));
  }
}
run().catch(err=>{console.error(err);process.exitCode=1;});
