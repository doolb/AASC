const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./gami-browser-fixture.cjs');
for(const mobile of [false,true])test('examples-browser: '+(mobile?'触屏':'鼠标')+'实时演算、播放暂停、跳步及隔离副本',{timeout:600000},async t=>{
  const f=await fixture(t,mobile?{width:390,height:844,isMobile:true,hasTouch:true}:{width:1100,height:820});if(!f)return;
  const {page,seed,original,errors}=f,tap=s=>mobile?page.tap(s):page.click(s);
  const all=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1')));
  await seed(original);await tap('#homeBtn');const before=await all(),dir=process.env.GAMI_ARTIFACT_DIR;
  async function screenshot(name){if(!dir)return;fs.mkdirSync(dir,{recursive:true});await page.screenshot({path:path.join(dir,(mobile?'touch-':'mouse-')+name+'.png')})}
  await tap('#examples');await screenshot('list');await tap('[data-example="crane"]');
  await page.waitForFunction(()=>document.getElementById('view').dataset.step==='0');
  assert.equal(await page.$$eval('canvas#view',e=>e.length),1);assert.equal(await page.$$eval('#examplesDialog canvas, dialog[open]',e=>e.length),0);assert.equal(await page.$$eval('#exampleJump option',e=>e.length),33);assert.equal(await page.$$eval('#exampleDetail img',e=>e.length),0);
  const renderer=await page.evaluate(()=>{const gl=document.getElementById('view').getContext('webgl2'),ext=gl.getExtension('WEBGL_debug_renderer_info');return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)});
  if(process.env.GAMI_REQUIRE_HARDWARE==='1')assert(!/swiftshader|llvmpipe|softpipe/i.test(renderer),'要求硬件渲染：'+renderer);
  if(dir)fs.writeFileSync(path.join(dir,(mobile?'touch':'mouse')+'-renderer.txt'),renderer+'\n');
  await tap('#examplePlay');await page.waitForFunction(()=>Number(document.getElementById('view').dataset.progress)>.13);
  await tap('#examplePlay');const paused=await page.$eval('#view',e=>e.dataset.progress);await screenshot('folding');
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,350)));assert.equal(await page.$eval('#view',e=>e.dataset.progress),paused);
  const frame=await page.$eval('#view',e=>({draws:Number(e.dataset.draws),progress:e.dataset.progress}));
  const rect=await page.$eval('#view',e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}});
  if(mobile){const client=await page.createCDPSession();await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:rect.x+rect.w*.5,y:rect.y+rect.h*.5}]});await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:rect.x+rect.w*.7,y:rect.y+rect.h*.55}]});await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await client.detach()}
  else{await page.mouse.move(rect.x+rect.w*.5,rect.y+rect.h*.5);await page.mouse.down();await page.mouse.move(rect.x+rect.w*.7,rect.y+rect.h*.55,{steps:5});await page.mouse.up()}
  assert.equal(await page.$eval('#view',e=>e.dataset.progress),frame.progress);assert(await page.$eval('#view',e=>Number(e.dataset.draws))>frame.draws);
  async function seek(value){await page.$eval('#exampleTimeline',(e,v)=>{e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))},value);const index=Math.min(32,Math.floor(value));await page.waitForFunction((i,p)=>{const d=document.getElementById('view').dataset;return Number(d.step)===i&&Math.abs(Number(d.progress)-p)<.002},{},index,value-index)}
  const metrics=[];
  for(const value of [8.5,14.5,20.5,26.25,26.5,27.5,28.5,29.5,31.5,33]){await seek(value);metrics.push(await page.$eval('#view',e=>({step:e.dataset.step,ms:Number(e.dataset.solveMs)})))}
  await page.select('#exampleJump','8');await page.waitForFunction(()=>document.getElementById('view').dataset.step==='8');await tap('#exampleNext');await page.waitForFunction(()=>document.getElementById('view').dataset.step==='9');await tap('#examplePrevious');await page.waitForFunction(()=>document.getElementById('view').dataset.step==='8');
  await seek(26.2);await page.select('#exampleSpeed','2');const animationStart=await page.$eval('#view',e=>({time:performance.now(),draws:Number(e.dataset.draws)}));await tap('#examplePlay');await page.waitForFunction(()=>Number(document.getElementById('view').dataset.progress)>.55);await tap('#examplePlay');
  const animation=await page.$eval('#view',(e,start)=>({frames:Number(e.dataset.draws)-start.draws,elapsedMs:performance.now()-start.time}),animationStart);assert(animation.frames>3,'反折包含连续中间帧');metrics.push({animation});await screenshot('reverse-moving');await seek(33);
  await screenshot('complete');assert.deepEqual(await all(),before,'浏览过程不能保存桌面');
  if(dir)fs.writeFileSync(path.join(dir,(mobile?'touch':'mouse')+'-timing.json'),JSON.stringify(metrics,null,2));
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').filter(r=>/example-crane-.*\.(png|json)/.test(r.name)).length),0,'不请求截图或成品模型');
  if(mobile){for(const size of [{width:320,height:700},{width:844,height:390},{width:390,height:844}]){await page.setViewport({...size,isMobile:true,hasTouch:true,deviceScaleFactor:Number(process.env.GAMI_TEST_SCALE||1)});assert(await page.$eval('#examplesDialog',e=>e.scrollWidth<=e.clientWidth+1));assert(await page.$eval('#examplePlay',e=>e.getBoundingClientRect().height>=44))}}
  else{
    await page.evaluate(()=>{window.exampleOriginalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='gami.desks.v1')throw new DOMException('full','QuotaExceededError');return window.exampleOriginalSetItem.call(this,k,v)}});
    await tap('#exampleOpen');await page.waitForFunction(()=>document.getElementById('exampleStatus').textContent.includes('空间不足'));assert.deepEqual(await all(),before);
    await page.evaluate(()=>{Storage.prototype.setItem=window.exampleOriginalSetItem;delete window.exampleOriginalSetItem});
  }
  await tap('#exampleOpen');await page.waitForFunction(()=>document.getElementById('examplesDialog').hidden);
  const imported=await all(),reference=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/gami-crane-reference.json')));
  assert.equal(imported.length,before.length+1);assert.deepEqual(imported.slice(1),before);assert.notEqual(imported[0].id,before[0].id);assert.deepEqual(imported[0].items[0].faces,reference.faces);assert(imported[0].items[0].standing);await screenshot('copy');
  await page.reload({waitUntil:'domcontentloaded'});await tap('#resume');assert.deepEqual((await all())[0].items[0].faces,reference.faces);
  await tap('#homeBtn');await tap('#examples');await tap('[data-example="crane"]');await page.waitForFunction(()=>document.getElementById('view').dataset.step==='0');
  await seek(8.5);await tap('#exampleOpen');await page.waitForFunction(()=>document.getElementById('examplesDialog').hidden);assert.equal((await all())[0].items[0].faces.length,8);assert(await page.$eval('[data-tool="fold"]',e=>e.classList.contains('on')));
  await tap('#homeBtn');await tap('#examples');await tap('[data-example="crane"]');await page.waitForFunction(()=>document.getElementById('view').dataset.step==='0');await tap('#examplePlay');await tap('#examplesClose');await page.waitForFunction(()=>document.activeElement.id==='examples');const stopped=await page.$eval('#view',e=>e.dataset.draws);await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,150)));assert.equal(await page.$eval('#view',e=>e.dataset.draws),stopped,'关闭后不继续绘制');
  assert.deepEqual(errors,[]);
});

test('examples-playback: 从白纸连续播放全部33步到原作成品',{timeout:600000},async t=>{
  const f=await fixture(t,{width:1100,height:820});if(!f)return;
  const {page,errors}=f;await page.bringToFront();await page.click('#examples');await page.click('[data-example="crane"]');await page.waitForFunction(()=>document.getElementById('view').dataset.step==='0');
  await page.evaluate(()=>{
    const canvas=document.getElementById('view'),samples={},start=performance.now();
    const observer=new MutationObserver(()=>{const i=Number(canvas.dataset.step),p=Number(canvas.dataset.progress);if(p>0&&p<1)samples[i]=(samples[i]||0)+1});
    observer.observe(canvas,{attributes:true,attributeFilter:['progress','data-progress']});
    window.finishExampleSampling=()=>{observer.disconnect();return {elapsedMs:performance.now()-start,samples,draws:Number(canvas.dataset.draws)}};
  });
  await page.select('#exampleSpeed','2');await page.click('#examplePlay');
  const deadline=Date.now()+300000;let complete=false,poll=0;
  while(Date.now()<deadline){
    const state=await page.$eval('#view',e=>({step:Number(e.dataset.step),progress:Number(e.dataset.progress),draws:Number(e.dataset.draws)}));
    if(state.step===32&&state.progress===1){complete=true;break}
    if(++poll%10===0)console.log('连续播放',state);
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  assert(complete,'连续播放必须在限定时间到达成品');
  const measurements=await page.evaluate(()=>{const result=window.finishExampleSampling();delete window.finishExampleSampling;return result});
  assert.equal(Object.keys(measurements.samples).length,33,'每一步都实际计算并显示中间状态');assert(Object.values(measurements.samples).every(n=>n>=3));
  assert.equal(await page.$eval('#examplePlay',e=>e.getAttribute('aria-pressed')),'false');
  const dir=process.env.GAMI_ARTIFACT_DIR;if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'continuous-playback.json'),JSON.stringify(measurements,null,2));await page.screenshot({path:path.join(dir,'continuous-complete.png')})}
  await page.click('#exampleOpen');await page.waitForFunction(()=>document.getElementById('examplesDialog').hidden);
  const result=await page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0]),ref=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/gami-crane-reference.json')));
  assert.deepEqual(result.faces,ref.faces);assert.deepEqual(result.creases,ref.creases);assert.deepEqual(errors,[]);
});


test('examples-cache: 已缓存旧画布接口时加载统一版本的通用场景',{timeout:120000},async t=>{
  const f=await fixture(t,{width:1100,height:820});if(!f)return;
  const {page,errors}=f;
  let legacyRequests=0;
  await page.setRequestInterception(true);
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname.endsWith('/example-player.mjs')&&!url.search){
      // 模拟浏览器缓存的旧播放器，其固定画布接口会重现空值 width 错误。
      legacyRequests++;
      request.respond({status:200,contentType:'text/javascript',body:"export function createExamplePlayer(){return document.getElementById('exampleCanvas').width}"});
      return;
    }
    request.continue();
  });
  await page.evaluate(()=>{window.cacheTestCanvas=document.getElementById('view')});
  await page.click('#examples');await page.click('[data-example="crane"]');
  await page.waitForFunction(()=>document.getElementById('view').dataset.step==='0');
  assert.equal(await page.$eval('#exampleStatus',e=>e.textContent),'');
  assert.equal(legacyRequests,0,'当前模块图绕过无版本旧播放器缓存');
  assert(await page.evaluate(()=>window.cacheTestCanvas===document.getElementById('view')));
  const shared=await page.evaluate(async()=>{
    const canvas=document.getElementById('view'),before=Number(canvas.dataset.draws);
    const scene=await import('./scene.mjs');scene.draw();
    return Number(canvas.dataset.draws)>before;
  });
  assert(shared,'动态导入的场景与播放器使用同一画布');
  await page.click('#examplePlay');
  await page.waitForFunction(()=>Number(document.getElementById('view').dataset.progress)>.1);
  await page.click('#examplePlay');await page.click('#exampleOpen');
  await page.waitForFunction(()=>!document.getElementById('studio').hidden);
  assert.equal(await page.$$eval('canvas#view',elements=>elements.length),1);
  assert.deepEqual(errors,[]);
});


test('examples-paper: 新建、添纸和示例使用100g/m²、20cm参考纸厚',{timeout:120000},async t=>{
  const f=await fixture(t,{width:1100,height:820});if(!f)return;
  const {page,errors}=f;
  await page.click('#new');
  assert.equal(await page.$eval('#newThickness',e=>e.value),'0.053');
  assert.equal(await page.$eval('#newThickness',e=>e.validity.valid),true);
  await page.click('#startDesk');
  let papers=await page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items);
  assert.equal(papers[0].thickness,.00106);
  await page.click('#add');await page.click('#startDesk');
  papers=await page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items);
  assert.equal(papers.length,2);assert(papers.every(item=>item.thickness===.00106));
  await page.click('#homeBtn');await page.click('#examples');await page.click('[data-example="crane"]');
  await page.waitForFunction(()=>document.getElementById('view').dataset.step==='0');
  await page.click('#exampleOpen');
  await page.waitForFunction(()=>!document.getElementById('studio').hidden);
  const item=await page.evaluate(()=>JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0]);
  assert.equal(item.thickness,.00106);
  await page.click('#settingsToggle');
  assert.equal(await page.$eval('#thicknessValue',e=>e.value),'0.053');
  assert.equal(await page.$eval('#thicknessValue',e=>e.validity.valid),true);
  assert.deepEqual(errors,[]);
});

test('examples-flip: 第16步侧视折痕留在层间空隙，内层线不越入相邻纸面',{timeout:180000},async t=>{
  const f=await fixture(t,{width:1100,height:820});if(!f)return;
  const {page,errors}=f;
  await page.evaluate(async()=>{
    const THREE=await import('./three.mjs'),original=THREE.Object3D.prototype.add;
    // 从正常场景入口观察实际绘制对象，避免测试只重复偏移公式。
    THREE.Object3D.prototype.add=function(...objects){
      for(const object of objects){
        if(object.isGroup&&object.userData.id==='example-paper')window.flipTestPaper=object;
      }
      return original.apply(this,objects);
    };
    window.restoreFlipTest=()=>{THREE.Object3D.prototype.add=original};
  });
  await page.click('#examples');await page.click('[data-example="crane"]');
  await page.waitForFunction(()=>document.getElementById('view').dataset.step==='0');
  for(const progress of [.6,.7,.8]){
    await page.$eval('#exampleTimeline',(element,value)=>{element.value=value;element.dispatchEvent(new Event('input',{bubbles:true}))},15+progress);
    await page.waitForFunction(p=>{const data=document.getElementById('view').dataset;return data.step==='15'&&Math.abs(Number(data.progress)-p)<.001},{},progress);
    const result=await page.evaluate(async()=>{
      const {PAPER_THICKNESS}=await import('./paper-topology.mjs'),group=window.flipTestPaper;
      const lines=group.children.filter(object=>object.isLineSegments),centers=group.userData.offsets.map(offset=>offset[2]);
      const distances=lines.flatMap(line=>{
        const position=line.geometry.getAttribute('position'),values=[];
        for(let i=0;i<position.count;i++)values.push(Math.min(...centers.map(center=>Math.abs(position.getY(i)-center))));
        return values;
      });
      return {thickness:PAPER_THICKNESS,minimum:Math.min(...distances),vertices:distances.length,angle:group.rotation.x};
    });
    const dir=process.env.GAMI_ARTIFACT_DIR;
    if(dir){fs.mkdirSync(dir,{recursive:true});await page.screenshot({path:path.join(dir,'flip-'+progress+'.png')})}
    assert(result.vertices>0,'实际绘制了折痕线');
    assert(Math.abs(result.angle-Math.PI*progress)<1e-9,'整纸按预期连续翻面');
    assert(result.minimum>=result.thickness*.5-1e-7,'折痕线进入相邻纸层，距中面='+result.minimum);
  }
  await page.evaluate(()=>{window.restoreFlipTest();delete window.restoreFlipTest;delete window.flipTestPaper});
  assert.deepEqual(errors,[]);
});
