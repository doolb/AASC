const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./gami-browser-fixture.cjs');
// 从空白浏览器进入，所有修改均由实际鼠标产生。只读存档及投影用于定位和断言。
test('workflow-browser: 首页连续两折、保痕展开、翻面与刷新', {timeout:600000},async t=>{
  const f=await fixture(t,{width:1100,height:820});if(!f)return;
  const {page,saved,screen,errors}=f;
  await page.click('#new');await page.click('#startDesk');
  const drag=async(a,b)=>{const p=await screen(a),q=await screen(b);assert(p&&q);await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(q.x,q.y,{steps:5});await page.mouse.up()};
  const dir=process.env.GAMI_ARTIFACT_DIR;if(dir)fs.mkdirSync(dir,{recursive:true});
  const record=async()=>{if(dir&&!page.isClosed()){fs.writeFileSync(path.join(dir,'workflow-state.json'),JSON.stringify({paper:await saved(),errors,ui:await page.$eval('#hint',e=>e.textContent)},null,2));await page.screenshot({path:path.join(dir,'workflow.png')})}};
  try{
  await drag([0,0],[1,1]);assert((await saved()).heldFold,'第一折应有预览');
  await page.click('#flatten');const first=await saved();assert.equal(first.creases.length,1);
  await drag([1,0],[0,1]);assert((await saved()).heldFold,'第二次拖角应继续产生新折线');
  await page.click('#flatten');const second=await saved();assert(second.creases.length>1);assert.notDeepEqual(second.faces,first.faces);
  await page.click('#unfoldLast');assert((await saved()).faces.length>=first.faces.length);assert.deepEqual((await saved()).creases,second.creases);
  await page.click('#unfoldLast');const open=await saved();assert(open.faces.flat().every(p=>Math.abs(p[2])<1e-8));
  await page.click('#flipPaper');assert((await saved()).flipped);assert.deepEqual((await saved()).faces,open.faces);
  await page.reload({waitUntil:'domcontentloaded'});await page.click('#resume');assert((await saved()).flipped);
  await drag([1,0],[0,1]);assert((await saved()).heldFold,'翻面后仍可直接拖折');
  await page.click('#cancelFold');assert.deepEqual((await saved()).faces,open.faces);
  assert.deepEqual(errors,[]);
  }finally{await record()}
});

test('workflow-crane: 精确定位鼠标输入的完整纸鹤回归',{timeout:1800000},async t=>{
  const f=await fixture(t,{width:1100,height:820});if(!f)return;
  const {page,saved,screen,errors}=f,dir=process.env.GAMI_ARTIFACT_DIR,steps=[];
  if(dir)fs.mkdirSync(dir,{recursive:true});
  const record=async name=>{
    const item=await saved(),ui=await page.evaluate(()=>({hint:document.getElementById('hint').textContent,message:document.getElementById('message').textContent}));steps.push({name,item,ui});console.log(name,{faces:item.faces.length,creases:item.creases?.length,held:item.heldFold?.angle,collapse:item.baseFold?.amount,petal:item.coupledFold?.angle,...ui});
    if(dir){
      fs.writeFileSync(path.join(dir,'crane-steps.json'),JSON.stringify({steps,errors},null,2));
      // 最终人工核图保留完整像素；仅改变绘制分辨率，不改CSS坐标、纸形或相机。
      if(name==='09-crane'){
        await page.setViewport({width:1100,height:820,deviceScaleFactor:1});
        await page.click('[data-tool="place"]');await page.click('#standPaper');
        await page.waitForFunction(()=>document.getElementById('view').width===1100);
      }
      await page.screenshot({path:path.join(dir,name+'.png')});
    }
  };
  const position=xy=>page.evaluate(async xy=>{const item=JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0];return (await import('./scene.mjs')).projectPaperPosition(item,[...xy,0])},xy);
  const drag=async(uv,target)=>{
    const p=await screen(uv);assert(p,'抓点必须来自当前纸形');await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(target.x,target.y,{steps:6});await page.mouse.up();
  };
  const fold=async(uv,target)=>{await drag(uv,target);assert((await saved()).heldFold,await page.$eval('#hint',e=>e.textContent));await page.click('#flatten');assert.equal((await saved()).heldFold,undefined,await page.$eval('#message',e=>e.textContent))};
  const choose=async uv=>{
    await page.click('#chooseLayer');const p=await screen(uv);await page.mouse.click(p.x,p.y);
    const index=await page.evaluate(async uv=>{const {pointOnFace}=await import('./paper-topology.mjs');const item=JSON.parse(localStorage.getItem('gami.desks.v1'))[0].items[0];return [...document.querySelectorAll('#layerChoices button')].map(b=>Number(b.dataset.face)).find(i=>pointOnFace(item.faces[i],uv))},uv);
    assert.notEqual(index,undefined,'层选择器应能选到指定材料角');await page.click('#layerChoices button[data-face="'+index+'"]');
  };
  const reverse=async(uv,target)=>{
    await drag(uv,target);assert((await saved()).heldFold);
    await page.click('#foldInside');assert((await saved()).heldFold.reverseModel,await page.$eval('#message',e=>e.textContent));
    const box=await page.$eval('#foldLift',e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}});
    await page.mouse.move(box.x+8,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2,box.y+box.height/2,{steps:3});await page.mouse.up();
    assert(Math.abs((await saved()).heldFold.angle)>80&&Math.abs((await saved()).heldFold.angle)<100,'必须经过纸层打开的中间状态');
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width-8,box.y+box.height/2,{steps:3});await page.mouse.up();
    assert.equal(Math.abs((await saved()).heldFold.angle),180);await page.click('#flatten');assert.equal((await saved()).heldFold,undefined);
  };
  await page.click('#new');await page.click('#startDesk');
  try{
    for(const [a,b] of [[[0,0],[1,1]],[[1,0],[0,1]],[[0,.5],[1,.5]],[[.5,0],[.5,1]]]){
      await fold(a,await screen(b));await page.click('#unfoldLast');
    }
    await record('01-four-creases');
    await page.click('#supportPaper');const support=await screen([.5,.5]);await page.mouse.click(support.x,support.y);
    await drag([1,0],support);assert((await saved()).baseFold?.amount>.94,'直接拖角应完成收拢');
    await page.click('#finishBase');await page.click('#releaseSupport');await page.click('#fitPaper');await record('02-square-base');
    const a=Math.SQRT1_2,h=a*(2-Math.SQRT2);
    const side=async uv=>{await fold(uv,await position([0,(Math.SQRT2+h)/2]));await page.click('#unfoldLast')};
    await side([.75,0]);await side([1,.25]);
    await fold([.5,.5],await position([0,2*h]));await record('03-front-prepared');
    await choose([1,0]);await drag([1,0],await position([0,2*h-Math.SQRT2]));assert((await saved()).coupledFold?.angle>165,'上层纸角应触发连续花瓣折');
    await page.click('#finishCoupled');await record('04-front-petal');
    await page.click('#flipPaper');await page.click('#fitPaper');
    await side([0,.75]);await side([.25,1]);
    await choose([0,1]);await drag([0,1],await position([0,2*h-Math.SQRT2]));assert((await saved()).coupledFold?.angle>165,'背面纸角也应能花瓣折');
    await page.click('#finishCoupled');await record('05-bird-base');
    await page.reload({waitUntil:'domcontentloaded'});await page.click('#resume');await page.click('#fitPaper');
    await page.click('#flipPaper');
    const narrowUVs=[[.25,.10355339059327379],[.8964466094067263,.75],[.10355339059327379,.25],[.75,.8964466094067263]];
    for(let i=0;i<narrowUVs.length;i++){
      if(i===2)await page.click('#flipPaper');
      await choose(narrowUVs[i]);await fold(narrowUVs[i],await position([0,Math.SQRT2-Math.sqrt(1+h*h)/2]));
    }
    await record('06-narrowed');
    for(const [tip,direction] of [[[0,0],-1],[[1,1],1]]){
      const other=tip[0]===0?[1,1]:[0,0],before=await saved(),{pointOnFace}=await import('../web/gami/paper-topology.mjs'),old=before.faces.map(f=>pointOnFace(f,other)).find(Boolean);
      await choose(tip);await reverse(tip,await position([direction*Math.SQRT1_2,h-Math.SQRT1_2]));
      const after=await saved(),kept=after.faces.map(f=>pointOnFace(f,other)).find(Boolean);assert(Math.hypot(...old.map((v,i)=>v-kept[i]))<1e-5,'抽出一个细尖时另一条必须保持原位');
    }
    await record('07-neck-tail');
    await choose([0,0]);await reverse([0,0],await position([-Math.SQRT1_2,h-Math.SQRT1_2+.31]));
    assert.equal((await saved()).reverseModel.operations.length,3);await record('08-head');
    for(const [tip,flipped] of [[[1,0],false],[[0,1],true]]){
      if((await saved()).flipped!==flipped)await page.click('#flipPaper');
      const {pointOnFace}=await import('../web/gami/paper-topology.mjs'),other=tip[0]===1?[0,1]:[1,0],before=(await saved()).faces.map(f=>pointOnFace(f,other)).find(Boolean);
      await choose(tip);await drag(tip,await position([0,Math.SQRT2]));assert((await saved()).heldFold,'每一翼应能单独掀起');
      const box=await page.$eval('#foldLift',e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}});
      await page.mouse.click(box.x+8+(box.width-16)*65/180,box.y+box.height/2);
      assert(Math.abs((await saved()).heldFold.angle)>55&&Math.abs((await saved()).heldFold.angle)<75);
      await page.click('#holdAngle');assert.equal((await saved()).heldFold,undefined,'保持角度应提交当前翼：'+await page.$eval('#message',e=>e.textContent));
      const kept=(await saved()).faces.map(f=>pointOnFace(f,other)).find(Boolean);assert(Math.hypot(...before.map((v,i)=>v-kept[i]))<1e-5,'展开一翼时另一翼必须保持原位');
    }
    await page.click('#fitPaper');
    await page.mouse.move(300,95);await page.mouse.down({button:'right'});await page.mouse.move(400,65,{steps:4});await page.mouse.up({button:'right'});
    await record('09-crane');
    const result=await saved(),{pointOnFace}=await import('../web/gami/paper-topology.mjs'),{joinedMaterial}=await import('../web/gami/crease-graph.mjs');
    const material=uv=>result.faces.map(f=>pointOnFace(f,uv)).find(Boolean);
    assert(material([0,0])[0]<-.55&&material([1,1])[0]>.55,'头与尾分别位于身体两侧');
    assert(material([1,0])[2]>.7&&material([0,1])[2]<-.7,'两翼分别展开');assert(joinedMaterial(result.faces));
    await page.reload({waitUntil:'domcontentloaded'});await page.click('#resume');assert.deepEqual((await saved()).faces,result.faces);assert.deepEqual(errors,[]);

  }catch(error){await record('failure');throw error}
});
