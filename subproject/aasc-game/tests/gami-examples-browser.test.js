const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./gami-browser-fixture.cjs');
for(const mobile of [false,true])test('examples-browser: '+(mobile?'触屏':'鼠标')+'真实步骤、隔离副本、失败重试与刷新',{timeout:600000},async t=>{
  const f=await fixture(t,mobile?{width:390,height:844,isMobile:true,hasTouch:true}:{width:1100,height:820});if(!f)return;
  const {page,seed,original,errors}=f,tap=s=>mobile?page.tap(s):page.click(s);
  const all=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1')));
  await seed(original);await tap('#homeBtn');const before=await all();
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').filter(r=>/example-crane-/.test(r.name)).length),0,'首页不预载示例图片和成品');
  await tap('#examples');await page.waitForFunction(()=>document.querySelector('.exampleCard img')?.naturalWidth>0);
  const dir=process.env.GAMI_ARTIFACT_DIR;
  if(process.env.GAMI_REQUIRE_HARDWARE==='1'){
    const renderer=await page.evaluate(()=>{const gl=document.getElementById('view').getContext('webgl2'),ext=gl.getExtension('WEBGL_debug_renderer_info');return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)});
    assert(!/swiftshader|llvmpipe|softpipe/i.test(renderer),'必须使用硬件WebGL：'+renderer);
    assert(/Intel|AMD|NVIDIA|Radeon|Mesa/i.test(renderer),'核对硬件renderer：'+renderer);
    if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,(mobile?'touch':'mouse')+'-renderer.txt'),renderer+'\n')}
  }
  async function screenshot(name){if(!dir)return;fs.mkdirSync(dir,{recursive:true});await page.screenshot({path:path.join(dir,(mobile?'touch-':'mouse-')+name+'.png')})}
  await screenshot('examples-list');await tap('[data-example="crane"]');
  const {examples}=await import('../web/gami/examples-data.mjs');const steps=examples[0].steps;
  assert.equal(await page.$$eval('#exampleJump option',n=>n.length),steps.length);
  assert(await page.$eval('#examplePrevious',e=>e.disabled));
  // 每个目录项实际请求原图，检查说明同步、资源可解码，而非仅数按钮。
  for(let i=0;i<steps.length;i++){
    await page.select('#exampleJump',String(i));
    await page.waitForFunction(url=>{const img=document.getElementById('exampleImage');return img.complete&&img.naturalWidth===1100&&img.src.endsWith(url.slice(2))}, {},steps[i].image);
    assert.equal(await page.$eval('#exampleStepText',e=>e.textContent),steps[i].body);
  }
  assert(await page.$eval('#exampleNext',e=>e.disabled));await tap('#examplePrevious');assert.equal(await page.$eval('#exampleJump',e=>e.value),'31');await tap('#exampleNext');
  await page.select('#exampleJump','11');await screenshot('examples-step');await tap('#exampleImageButton');
  assert(await page.$eval('#exampleImageDialog',e=>e.open));assert(await page.$eval('.exampleFullScroll',e=>e.scrollWidth>=1100));
  if(mobile)await tap('#exampleFullClose');else await page.keyboard.press('Escape');
  assert.equal(await page.$eval('#exampleJump',e=>e.value),'11');assert.deepEqual(await all(),before,'浏览步骤不能写存档');
  if(mobile){
    for(const size of [{width:320,height:700},{width:844,height:390},{width:390,height:844}]){
      await page.setViewport({...size,isMobile:true,hasTouch:true,deviceScaleFactor:Number(process.env.GAMI_TEST_SCALE||1)});
      assert(await page.$eval('#examplesDialog',e=>e.scrollWidth<=e.clientWidth+1),'弹窗不横向溢出');
      assert(await page.$eval('#exampleNext',e=>e.getBoundingClientRect().height>=44));
    }
  }else{
    // 模拟成功HTTP但损坏的成品，必须保留原桌面并允许再次打开。
    await page.setRequestInterception(true);let mode='bad',pending;
    const intercept=req=>{if(!req.url().endsWith('example-crane-desk.json')){req.continue();return}if(mode==='bad'){req.respond({status:200,contentType:'application/json',body:'{}'});return}if(mode==='delay'){pending=req;return}req.continue()};
    page.on('request',intercept);await tap('#exampleOpen');await page.waitForFunction(()=>document.getElementById('exampleStatus').textContent.includes('无效'));
    assert.deepEqual(await all(),before);
    mode='delay';await tap('#exampleOpen');await page.waitForFunction(()=>document.getElementById('exampleOpen').disabled);
    await tap('#exampleBack');await tap('#examplesClose');
    while(!pending)await new Promise(resolve=>setTimeout(resolve,20));
    await pending.respond({status:200,contentType:'application/json',body:fs.readFileSync(path.resolve(__dirname,'../web/gami/example-crane-desk.json'),'utf8')});
    await page.waitForNetworkIdle();assert.deepEqual(await all(),before,'关闭后迟到响应不得创建副本');
    mode='normal';page.off('request',intercept);await page.setRequestInterception(false);
    await tap('#examples');await tap('[data-example="crane"]');
    await page.evaluate(()=>{window.exampleOriginalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='gami.desks.v1')throw new DOMException('full','QuotaExceededError');return window.exampleOriginalSetItem.call(this,k,v)}});
    await tap('#exampleOpen');await page.waitForFunction(()=>document.getElementById('exampleStatus').textContent.includes('空间不足'));assert.deepEqual(await all(),before);
    await page.evaluate(()=>{Storage.prototype.setItem=window.exampleOriginalSetItem;delete window.exampleOriginalSetItem});
  }
  await tap('#exampleOpen');await page.waitForFunction(()=>!document.getElementById('examplesDialog').open);
  const imported=await all(),expected=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../web/gami/example-crane-desk.json')));
  assert.equal(imported.length,before.length+1);assert.deepEqual(imported.slice(1),before);assert.notEqual(imported[0].id,expected.id);assert.notEqual(imported[0].id,before[0].id);
  assert.deepEqual(imported[0].items[0].faces,expected.items[0].faces);assert.equal(imported[0].items[0].standing,true);
  assert.equal(await page.$eval('[data-tool="place"]',e=>e.classList.contains('on')),true);await screenshot('example-opened');
  await page.reload({waitUntil:'domcontentloaded'});await tap('#resume');assert.deepEqual((await all())[0].items[0].faces,expected.items[0].faces);
  await tap('#homeBtn');await tap('#examples');await tap('#examplesClose');await page.waitForFunction(()=>document.activeElement.id==='examples');
  assert.deepEqual(errors,[]);
});
