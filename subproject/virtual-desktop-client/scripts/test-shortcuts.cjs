'use strict';
// 从两页使用同一临时委派，验证服务器权威顺序和编辑冲突。测试宿主只记录选中 id，不创建进程或发送广播。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const puppeteer=require('puppeteer');
const {withFixture}=require('./test-files.cjs');
async function check({port,quick,actions,management,fixtureVersion}){
  assert.equal(fixtureVersion,3);
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.VD_TEST_CHROMIUM||undefined,
    args:['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server']});
  const errors=[];let accept=true;
  const open=async(ticket=quick)=>{
    const page=await browser.newPage();page.setDefaultTimeout(20000);
    page.on('dialog',async dialog=>{if(accept)await dialog.accept();else await dialog.dismiss();});
    page.on('pageerror',e=>errors.push(e.name));
    await page.goto('http://127.0.0.1:'+port+'/');
    await page.evaluate((port,ticket)=>{
      for(const [key,value] of Object.entries({address:'127.0.0.1',port,token:ticket})){
        const el=document.getElementById(key);el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));
      }
      document.getElementById('connect').click();
    },port,ticket);
    await page.waitForFunction(()=>document.getElementById('connectionBadge').textContent.includes('已连接'));
    if(ticket===quick){
      await page.click('#toggleTools');await page.click('#sessionBack');await page.click('#quickHome');
      await page.waitForSelector('#quickPanel[open]',{visible:true});
    }
    return page;
  };
  const note=(page,part)=>page.waitForFunction(part=>document.getElementById('quickNote').textContent.includes(part),{polling:100},part);
  const click=(page,label,container='quickPanel')=>page.evaluate((label,container)=>{
    const target=[...document.getElementById(container).querySelectorAll('button')].find(b=>b.textContent.startsWith(label));
    if(!target||target.disabled)throw new Error('不可用的操作 '+label);
    target.click();
  },label,container);
  const titles=page=>page.$$eval('#quickSelected article',rows=>rows.map(n=>n.firstElementChild.textContent.split(' · ')[0]));
  const search=(page,query)=>page.$eval('#quickSearch',(input,query)=>{
    input.value=query;input.dispatchEvent(new Event('input'));
  },query);
  try{
    const first=await open(),second=await open();
    await note(first,'选择已保存');await note(second,'选择已保存');
    await click(first,'编辑快捷列表');await click(second,'编辑快捷列表');
    await click(second,'添加 画板');await search(first,'电脑');
    assert.equal(await first.$$eval('#quickResults button',nodes=>nodes.length),1);
    await click(first,'添加 测试电脑');await search(first,'');
    assert(!/Mock|其他设备|\.exe|02:00/.test(await first.$eval('#quickPanel',n=>n.textContent)));
    await click(first,'添加 示例');await click(first,'下移');await click(first,'添加 画板');
    assert.deepEqual(await titles(first),['示例应用','测试电脑','画板']);
    await click(first,'移除');await click(first,'添加 示例');
    await click(first,'保存顺序');await note(first,'已保存');await note(second,'目录已更新');
    assert.deepEqual(await titles(second),['画板']);
    accept=false;await click(second,'放弃编辑');assert.deepEqual(await titles(second),['画板']);
    accept=true;await click(second,'放弃编辑');await note(second,'选择已保存');
    assert.deepEqual(await titles(second),['测试电脑','画板','示例应用']);
    console.log('真实插件双页搜索、编辑、排序、移除、权威广播、冲突与放弃确认通过');
    accept=false;await click(second,'画板','quickSelected');assert.equal(await fs.stat(actions).catch(()=>null),null);
    accept=true;await click(second,'画板','quickSelected');await note(second,'接受启动');
    await click(second,'测试电脑','quickSelected');await note(second,'已发出唤醒包');
    await click(second,'测试电脑','quickSelected');await note(second,'间隔');
    assert.deepEqual((await fs.readFile(actions,'utf8')).trim().split('\n'),['test','desktop']);
    const owner=await open(management);
    await click(first,'刷新快捷目标');await note(first,'占用');
    assert(await first.$eval('#quickCommands button',b=>b.disabled));
    await owner.close();
    await first.evaluate(()=>document.getElementById('disconnect').click());
    await first.waitForFunction(()=>document.getElementById('quickHome').hidden);
    assert.deepEqual(await titles(first),[]);
    assert.deepEqual(errors,[]);
    console.log('授权目标、拒绝无副作用、模拟启动及发包、限频、占用与设备隔离通过');
  }finally{await browser.close();}
}
withFixture(check).catch(error=>{console.error(error.stack.replace(/vda1\.[\w-]+/g,'[已隐藏]'));process.exitCode=1;});
