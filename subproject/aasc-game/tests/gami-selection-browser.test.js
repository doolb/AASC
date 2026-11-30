const test=require('node:test'),assert=require('node:assert/strict'),artifact=require('./gami-artifact.cjs');
test('浏览器点边混选固定、整组移动、解除固定、撤销与刷新', {timeout:600000},async t=>{
  const env=await require('./gami-browser-fixture.cjs')(t);if(!env)return;
  const {page,errors,seed,saved,screen,creased}=env;await seed();
  const count=()=>page.$eval('#selectionCount',e=>Number(e.dataset.count));
  const choose=async(uv,add=false)=>{const p=await screen(uv);if(add)await page.keyboard.down('Control');await page.mouse.click(p.x,p.y);if(add)await page.keyboard.up('Control')};
  const original=await saved();
  await choose([0,.25]);assert.equal(await count(),1);assert.deepEqual(await saved(),original,'单击选边不写入纸形');
  await choose([1,0],true);assert.equal(await count(),2);
  // 中等宽度展开多选工具后，纸张四角仍应暴露在画布上。
  for(const uv of [[0,0],[1,0],[1,1],[0,1]]){const p=await screen(uv);assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.id,p),'view','工具栏不能挡住纸角')}

  await page.click('#pinSelection');let item=await saved();assert.equal(item.gripPins.length,4,'整边三个材料点与另一顶点一起固定');
  const markers=await page.$eval('#paperSelection',e=>({hidden:e.hasAttribute('hidden'),width:e.getBoundingClientRect().width,pins:[...e.querySelectorAll('.pinned')].map(p=>({width:p.getBoundingClientRect().width,stroke:getComputedStyle(p).stroke}))}));
  assert.equal(markers.hidden,false);assert.ok(markers.width>0);assert.equal(markers.pins.length,4);assert.ok(markers.pins.every(p=>p.width>0&&p.stroke==='rgb(168, 73, 44)'),'固定标记必须实际可见');
  await page.click('#clearSelection');assert.equal(await count(),0);assert.equal((await saved()).gripPins.length,4,'清除选择不解除固定');
  await choose([1,0]);await page.keyboard.down('Shift');await page.keyboard.press('f');await page.keyboard.up('Shift');item=await saved();assert.equal(item.gripPins.length,3);
  await page.click('#clearSelection');await choose([1,.25],true);await choose([1,1],true);assert.equal(await count(),2);
  const p=await screen([1,.25]);await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x-10,p.y-7,{steps:3});await page.mouse.wheel({deltaY:-55});
  await page.screenshot({path:artifact('selection-fixed-group.png')});await page.mouse.up();
  const moved=await saved();assert.notDeepEqual(moved.faces,creased.faces);
  const {pinsMatch,selectionUVs}=await import('../web/gami/material-selection.mjs');
  assert.ok(pinsMatch(moved.faces,moved.gripPins,1e-12));assert.equal(selectionUVs(moved.faces,[{kind:'edge',a:[1,0],b:[1,1]}]).length,3);
  assert.ok(moved.faces.flat().some(p=>p[3]===1&&p[2]>.02));
  // 取消整组预览不能改变任何已保存材料位置或固定点。
  const q=await screen([1,.25]);await page.mouse.move(q.x,q.y);await page.mouse.down();await page.mouse.move(q.x-7,q.y-3);await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await saved(),moved);
  await page.keyboard.down('Shift');await page.mouse.move(q.x,q.y);await page.mouse.down();await page.mouse.move(q.x+15,q.y);await page.mouse.up();await page.keyboard.up('Shift');assert.deepEqual(await saved(),moved,'固定时不能整纸移动');
  await page.click('#settingsToggle');await page.click('#precisionTools');assert.equal(await page.$eval('#precisionTools',e=>e.checked),false);await page.click('#settingsClose');
  await page.reload({waitUntil:'domcontentloaded'});await page.click('#resume');assert.deepEqual(await saved(),moved);assert.equal(await page.$$eval('#paperSelection .pinned',els=>els.length),3);
  await page.click('#unpinAll');assert.equal((await saved()).gripPins,undefined);await page.click('#undo');assert.deepEqual(await saved(),moved);
  // 无键盘的多选按钮在窄屏中同样能选择边与顶点，所有操作都可点到。
  await seed();await page.setViewport({width:390,height:844,deviceScaleFactor:.5});await page.screenshot({path:artifact('selection-mobile-idle.png')});
  await page.click('#multiSelect');await choose([0,0]);await choose([1,0]);assert.equal(await count(),2);await choose([0,0]);assert.equal(await count(),1);
  await page.click('#pinSelection');assert.equal((await saved()).gripPins.length,1);
  const visible=await page.$$eval('#selectionTools button:not([hidden])',els=>els.every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&r.height>=44}));assert.ok(visible);
  await page.screenshot({path:artifact('selection-mobile-fixed.png')});assert.deepEqual(errors,[]);
});
