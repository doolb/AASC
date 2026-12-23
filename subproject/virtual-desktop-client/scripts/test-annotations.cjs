'use strict';
// 页面使用各自的合成视频流。只有授权和批注由真实插件转发，不访问任何用户桌面。
const assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const path=require('node:path');
const {withFixture,launch}=require('./test-files.cjs');
const click=(page,id)=>page.$eval('#'+id,node=>node.click());
const note=(page,word)=>page.waitForFunction(value=>document.getElementById('inkNote').textContent.includes(value),{},word);
const pixels=(page,x,y,on)=>page.waitForFunction(({x,y,on})=>{
  const c=document.getElementById('inkLayer'),r=c.getBoundingClientRect();
  const w=Math.min(r.width,r.height*16/9),h=w*9/16;
  const left=Math.round(c.width*(.5+(x-.5)*w/r.width)),top=Math.round(c.height*(.5+(y-.5)*h/r.height));
  return (c.getContext('2d').getImageData(left-2,top-2,5,5).data.some((v,i)=>i%4===3&&v>0))===on;
},{timeout:9000},{x,y,on});
async function test(host,phone=null){
  const browsers=[],errors=[];
  const open=async(width,height,token)=>{
    const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
      args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server','--autoplay-policy=no-user-gesture-required']});
    browsers.push(browser);
    const page=await browser.newPage();page.setDefaultTimeout(18000);page.on('pageerror',e=>errors.push(e.name));
    await page.setViewport({width,height});
    await page.evaluateOnNewDocument(()=>{
      const Base=window.WebSocket;
      window.sent=[];
      window.WebSocket=class extends Base{
        send(data){
          if(typeof data==='string'){
            const {type}=JSON.parse(data);
            if(type.startsWith('input.')||type.startsWith('annotation.'))sent.push(type);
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
    return page;
  };
  async function pattern(page){
    await page.evaluate(async()=>{
      const frame=document.createElement('canvas');frame.width=640;frame.height=360;
      const ctx=frame.getContext('2d'),video=document.getElementById('video');
      video.style.display='block';video.muted=true;
      document.getElementById('videoPlaceholder').hidden=true;
      video.srcObject=frame.captureStream(24);
      ctx.fillStyle='#17253b';ctx.fillRect(0,0,640,360);
      await video.play();
      document.getElementById('inkTools').open=true;
    });
  }
  const enter=async(page,value)=>{
    await page.$eval('#inkCode',(field,code)=>{field.value=code;},value);
    await click(page,'inkJoin');
  };
  const pos=page=>page.$eval('#inkLayer',element=>{
    const b=element.getBoundingClientRect(),w=Math.min(b.width,b.height*16/9),h=w*9/16;
    return {x:b.x+b.width/2,y:b.y+b.height/2,w,h,left:b.left,top:b.top,width:b.width,height:b.height};
  });
  try{
    if(phone){
      const page=await open(1080,710,host.ink);
      await pattern(page);
      await click(page,'inkOpen');await note(page,'已加入');
      const code=await page.$eval('#inkRoom',e=>e.textContent);
      assert(/^[A-F0-9]{12}$/.test(code));
      await click(page,'inkDraw');await note(page,'正在批注');
      await page.evaluate(()=>{sent.length=0;});
      await phone(code,async()=>{
        await pixels(page,.375,.25,true);console.log('浏览器已收到手机划线');
        const p=await pos(page);
        await page.mouse.click(p.x+p.w*.25,p.y+p.h*.25);
        await pixels(page,.75,.75,true);console.log('浏览器已收到对端回显');
        await pixels(page,.375,.25,false);
        await pixels(page,.75,.75,true);
        await pixels(page,.75,.75,false);
        assert(await page.evaluate(()=>sent.includes('annotation.stroke')&&!sent.includes('input.send')));
      });
      await click(page,'inkLeave');await click(page,'disconnect');
      await page.waitForFunction(()=>document.getElementById('inkTools').hidden);
      assert.deepEqual(errors,[]);
      console.log('浏览器收到手机笔迹，回画、清除、自动过期、输入隔离及断开通过');
      return;
    }
    const limited=await open(800,600,host.ticket);
    assert(await limited.$eval('#inkTools',e=>e.hidden));
    await limited.close();
    const a=await open(1140,745,host.ink),b=await open(410,794,host.ink);
    assert(!await a.$eval('#inkTools',e=>e.hidden));
    await pattern(a);await pattern(b);
    await click(a,'inkOpen');await note(a,'已加入');
    const code=await a.$eval('#inkRoom',e=>e.textContent);
    assert(/^[A-F0-9]{12}$/.test(code));
    await enter(b,'000000000000'===code?'FFFFFFFFFFFF':'000000000000');await note(b,'无效');
    await enter(b,code.toLowerCase());await note(b,'已加入');
    const native=launch('dotnet',['run','--project','tests/PluginSessionSmoke/PluginSessionSmoke.csproj','-c','Release','--','--annotation-client'],
      path.join(__dirname,'..'),'VD_INK_READY ');
    native.child.stdin.end(JSON.stringify({port:host.port,ticket:host.ink,room:code})+'\n');
    assert.equal(await native.info,'1');await pixels(a,.25,.25,true);await pixels(b,.25,.25,true);
    await click(a,'inkDraw');await note(a,'正在批注');
    const start=await pos(a);
    await a.evaluate(()=>{sent.length=0;});
    const bar=start.width-start.w>5?[start.left+2,start.y]:[start.x,start.top+2];
    if(start.width-start.w>5||start.height-start.h>5)await a.mouse.click(...bar);
    assert.equal(await a.evaluate(()=>sent.includes('annotation.stroke')),false);
    await a.mouse.move(start.x-start.w*.25,start.y);await a.mouse.down();
    await a.mouse.move(start.x+start.w*.25,start.y,{steps:9});await a.mouse.up();
    await pixels(a,.5,.5,true);await pixels(b,.5,.5,true);
    assert.equal(await native.finished,0);
    console.log('原生共享端与两个浏览器经插件双向同步、原生退组通过');
    assert(await a.evaluate(()=>sent.includes('annotation.stroke')&&!sent.includes('input.send')));
    await b.setViewport({width:760,height:500});await pixels(b,.5,.5,true);
    await click(b,'inkDraw');await note(b,'正在批注');
    const point=await pos(b);await b.mouse.click(point.x,point.y-point.h*.25);
    await pixels(a,.5,.25,true);
    await click(a,'inkClear');await pixels(b,.5,.5,false);await pixels(b,.5,.25,true);
    await pixels(b,.5,.25,false);
    await click(a,'inkExit');
    assert(await a.$eval('#inkDraw',e=>e.getAttribute('aria-pressed')==='false'));
    await click(b,'inkLeave');await click(a,'inkLeave');
    await enter(b,code);await note(b,'无效');
    for(const page of [a,b]){
      await click(page,'disconnect');
      await page.waitForFunction(()=>document.getElementById('inkTools').hidden);
      assert(await page.evaluate(value=>!JSON.stringify(localStorage).includes(value)&&!JSON.stringify(sessionStorage).includes(value)&&
        !document.getElementById('inkRoom').textContent&&!document.getElementById('inkCode').value,code));
    }
    assert.deepEqual(errors,[]);
    console.log('真实插件双浏览器批注、错码、画幅与黑边、缩放、互传像素、仅清自己、五秒过期、退出和输入隔离通过');
  }finally{for(const browser of browsers)await browser.close();}
}
module.exports={test};
if(require.main===module)withFixture(test).catch(error=>{
  console.error(error.name,error.message.replace(/vda1\.[A-Za-z0-9_-]+|\b[A-F0-9]{12}\b/g,'[已隐藏]').slice(0,190));
  console.error(error.stack.split('\n').filter(line=>line.includes('test-annotations.cjs:')).slice(-3).join('\n'));
  process.exitCode=1;
});
