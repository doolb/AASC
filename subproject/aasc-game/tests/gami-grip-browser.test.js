const test=require('node:test'),assert=require('node:assert/strict'),artifact=require('./gami-artifact.cjs');
test('鼠标自由拉动无需底形选项，扶纸、深度、整纸移动旋转和旧档接续', {timeout:600000},async t=>{
  const env=await require('./gami-browser-fixture.cjs')(t);if(!env)return;
  const {page,errors,seed,saved,screen,creased}=env;await seed();await page.select('#touchAction','free');
  assert.equal(await page.$eval('#precisionTools',e=>e.checked),false);
  assert.equal(await page.$('#foldType option[value=base]'),null);
  assert.equal(await page.$eval('#foldTools',e=>getComputedStyle(e).display),'none');
  const pin=await screen([0,.5]),grab=await screen([1,.5]);
  await page.mouse.click(pin.x,pin.y,{button:'right'});
  await page.mouse.move(grab.x,grab.y);await page.mouse.down();
  assert.equal(await page.$$eval('#paperHands .paperHand:not([hidden])',els=>els.length),2);
  await page.mouse.move(grab.x-28,grab.y-8,{steps:5});await page.mouse.wheel({deltaY:-60});
  await page.screenshot({path:artifact('mouse-hands-grab.png')});await page.mouse.up();
  const folded=await saved();assert.notDeepEqual(folded.faces,creased.faces);assert.deepEqual(folded.gripMetric,[4,0,4]);assert.equal(folded.baseFold,undefined);
  const {materialPoint,gripModel,materialError}=await import('../web/gami/grip-paper.mjs');
  const fixed=materialPoint(folded.faces,[0,.5]);assert.ok(Math.hypot(fixed[0]+1,fixed[1],fixed[2])<.035,'扶纸点应保持');assert.ok(materialError(gripModel(folded))<.012);
  await page.screenshot({path:artifact('mouse-hands-fold.png')});
  // 取消和失焦不将预览写入存档，迟到的松手也不能重新提交。
  for(const cancel of ['escape','blur']){
    const p=await screen([1,.5]);await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x-15,p.y-7,{steps:2});
    if(cancel==='escape')await page.keyboard.press('Escape');else await page.evaluate(()=>dispatchEvent(new Event('blur')));
    await page.mouse.up();assert.deepEqual(await saved(),folded,cancel+' 应回退');
  }
  const p=await screen([1,.5]);await page.keyboard.down('Shift');await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x+26,p.y-12,{steps:3});await page.mouse.wheel({deltaY:-80});await page.keyboard.press('e');await page.mouse.up();await page.keyboard.up('Shift');
  const carried=await saved();assert.deepEqual(carried.faces,folded.faces,'拿起整纸不改变材料或折形');assert.ok(carried.elevation>0);assert.notEqual(carried.rot,folded.rot);assert.ok(Math.hypot(carried.x-folded.x,carried.y-folded.y)>.02);
  await page.click('#undo');assert.deepEqual(await saved(),folded);await page.reload({waitUntil:'domcontentloaded'});await page.click('#resume');assert.deepEqual(await saved(),folded);
  // 已保存的旧底形可直接抓取，不需要恢复已移除的底形菜单。
  await seed({...creased,baseFold:{version:1,type:'triangle',amount:.35}});await page.select('#touchAction','free');
  const legacy=await screen([1,.5]);await page.mouse.move(legacy.x,legacy.y);await page.mouse.down();await page.mouse.move(legacy.x-15,legacy.y-6,{steps:3});await page.mouse.up();
  assert.equal((await saved()).baseFold,undefined);assert.ok((await saved()).gripMetric);
  await page.screenshot({path:artifact('mouse-hands-legacy.png')});assert.deepEqual(errors,[]);
});
