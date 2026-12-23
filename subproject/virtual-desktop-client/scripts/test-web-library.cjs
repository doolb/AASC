'use strict';

// 使用本轮 Chromium 的临时用户数据和私有下载目录，真实选择、下载和读回均不触及用户文件夹。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');

async function temporaryFiles(page,run){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'vd-web-library-'));
  const client=await page.createCDPSession();
  try{
    await client.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:root});
    await run(root);
  }finally{
    await client.send('Browser.setDownloadBehavior',{behavior:'default'});
    await client.detach();
    // 只清理本次下载和参数固定的测试文件，拒绝删除其他内容。
    for(const file of ['vd-mapping.json','vd-mapping.json.crdownload','v1.json','bad.json']){
      await fs.rm(path.join(root,file),{force:true});
    }
    await fs.rmdir(root);
  }
}

async function download(page,click){
  let result;
  await temporaryFiles(page,async root=>{
    await click('Export');
    const file=path.join(root,'vd-mapping.json');
    for(let i=0;i<100;i++){
      try{result=JSON.parse(await fs.readFile(file,'utf8'));return;}
      catch(error){if(error.code!=='ENOENT')throw error;}
      await delay(100);
    }
    throw new Error('未取得本轮下载文件');
  });
  return result;
}

// 写入故障只在临时页面内模拟，仅限映射库，其他浏览器存储操作保持原样。
async function denied(page,operation){
  const session=await page.evaluateHandle(()=>{
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key==='vd.mapping.library')throw new DOMException('测试容量不足','QuotaExceededError');
      return original.call(this,key,value);
    };
    return ()=>{Storage.prototype.setItem=original;};
  });
  try{
    await operation();
    assert.match(await page.$eval('#mappingNotice',el=>el.textContent),/存储不足/);
  }finally{
    await session.evaluate(restore=>restore());
    await session.dispose();
  }
}

async function verify({page,open,click,fill,select,library,act,actions,flush,key}){
  await open();await flush();
  const baseline=await library();
  const old={Version:1,Controls:[{Id:'old',Kind:'button',X:.25,Y:.5,Radius:.08,Keys:[key]}]};
  await temporaryFiles(page,async root=>{
    const choose=async(name,data)=>{
      const file=path.join(root,name);
      await fs.writeFile(file,data,{flag:'wx'});
      const [dialog]=await Promise.all([page.waitForFileChooser(),click('Import')]);
      await dialog.accept([file]);
    };
    await choose('bad.json','{');
    await page.waitForFunction(()=>document.querySelector('#mappingNotice').textContent.includes('有效的 JSON'));
    assert.deepEqual(await library(),baseline);
    await choose('v1.json',JSON.stringify(old));
    await page.waitForFunction(()=>document.querySelector('#mappingPreview').textContent.includes('v1'));
  });
  const imported=await library(),source=imported.Entries.at(-1);
  assert(source.Imported&&source.Scheme.Version===2&&source.Scheme.Controls[0].Keys[0].Label==='A');
  assert.equal(imported.Selected,baseline.Selected);
  await select('Filter','local');await fill('Query','v1');
  assert.equal(await page.$eval('#mappingEntries',el=>el.options.length),0);
  assert.equal(await page.$eval('#mappingPreview',el=>el.textContent),'没有匹配的方案');
  await select('Filter','imported');
  assert.match(await page.$eval('#mappingPreview',el=>el.textContent),/外部.*1 个控件[\s\S]*A/);
  await click('Copy');await fill('Name','本地练习');await click('Rename');
  const copy=await library();
  assert(!copy.Entries.at(-1).Imported&&copy.Entries.at(-1).Name==='本地练习');
  assert.equal(copy.Selected,copy.Entries.at(-1).Id);
  await click('Edit');await fill('Radius','.12');await fill('GlobalScale','1.25');await click('Update');
  await act([['down',71,.25,.5],['move',71,.72,.4],['up',71,.72,.4]]);
  await denied(page,()=>click('Save'));
  assert.deepEqual(await library(),copy);
  assert.equal(await page.$eval('#mappingEditor',el=>el.hidden),false);
  await click('Save');
  const saved=await library(),current=saved.Entries.at(-1).Scheme;
  assert.equal(current.Scale,1.25);assert.equal(current.Controls[0].Radius,.12);
  assert(Math.abs(current.Controls[0].X-.72)<.005);
  assert.deepEqual(saved.Entries.at(-2),source);
  await click('Edit');await click('Clear');await click('Cancel');
  assert.deepEqual(await library(),saved);
  assert.deepEqual(actions(),[],'编辑或失败恢复过程中不应发送键鼠事件');

  await open();await click('Enabled');
  for(const [width,height] of [[480,915],[1280,800]]){
    await page.setViewport({width,height});
    await page.waitForFunction(()=>{
      const node=document.querySelector('#mappingLayer span[data-control="old"]');
      if(!node)return false;
      const area=document.querySelector('#picture').getBoundingClientRect();
      return Math.abs(parseFloat(node.style.left)/area.width-.72)<.005&&
        Math.abs(parseFloat(node.style.top)/area.height-.4)<.005&&
        Math.abs(parseFloat(node.style.width)/Math.min(area.width,area.height)-.3)<.005;
    });
  }
  assert.deepEqual(await download(page,click),current);
  await denied(page,()=>click('Delete'));
  assert.deepEqual(await library(),saved);
  assert(await page.$eval('#mappingEnabled',el=>el.checked),'删除失败不能提前关闭当前方案');
  await flush();await act([['down',72,.72,.4],['up',72,.72,.4]]);
  assert.deepEqual(actions(),[['KeyDown',65],['KeyUp',65]]);
  await flush();await click('Edit');await click('Clear');await click('Save');
  const cleared=await library();
  assert.equal(cleared.Entries.at(-1).Scheme.Controls.length,0);
  assert.deepEqual(cleared.Entries.at(-2),source);
  await open();assert.deepEqual(await library(),cleared);
  assert.deepEqual(actions(),[],'清空保存后不应有误发事件');
  await click('Enabled');await click('Delete');
  const deleted=await library();
  assert.equal(deleted.Selected,saved.Entries[0].Id);
  assert.deepEqual(deleted.Entries,imported.Entries);
  assert(!await page.$eval('#mappingEnabled',el=>el.checked));
  await open();assert.deepEqual(await library(),deleted);
  assert.equal(await page.$eval('#mappingCurrent',el=>el.textContent),deleted.Entries[0].Name);
  console.log('Web 旧单方案导入、真实下载、筛选、复制改名、跨视口、存储失败、删除重开通过');
}

module.exports={download,verify};
