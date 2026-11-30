const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(){
  const {sheet}=await import('../web/gami/fold.mjs'),{precreaseFold}=await import('../web/gami/held-fold.mjs');
  const item={faces:sheet(),thickness:.008};
  for(const [a,b] of [[[-1,0],[1,0]],[[0,-1],[0,1]],[[-1,-1],[1,1]],[[-1,1],[1,-1]]])precreaseFold(item,[a],b);
  return item;
}
test('双手材料模型按折痕连接，独立不对称抓点收拢且保持边长',async()=>{
  const g=await import('../web/gami/grip-paper.mjs'),item=await fixture(),model=g.gripModel(item);
  const grips=[[0,.5],[1,.5]].map(uv=>g.materialGrip(model,uv));let result;
  for(let i=1;i<=10;i++)result=g.moveGrips(model,grips,[[-1+i*.035,i*.007,i*.012],[1-i*.035,0,i*.02]]);
  assert.equal(result.blocked,false);assert.ok(result.error<.012);assert.ok(result.gripError<.025);
  assert.ok(result.faces.flat().some(p=>Math.abs(p[2])>.1));assert.equal(result.faces.length,item.faces.length);
  const positions=new Map();for(const p of result.faces.flat()){const key=p.slice(3).join(',');if(positions.has(key))assert.deepEqual(p.slice(0,3),positions.get(key));positions.set(key,p.slice(0,3))}
  assert.ok(!('type' in model)&&!('amount' in model),'求解不依赖底形名称或进度');
});
test('鼠标扶纸点保持，回拉与重抓不累计材料尺寸误差',async()=>{
  const g=await import('../web/gami/grip-paper.mjs'),item=await fixture();let current=item;
  for(let turn=0;turn<6;turn++){
    const model=g.gripModel(current),grips=[[0,.5],[1,.5]].map(uv=>g.materialGrip(model,uv)),hold=g.gripPoint(model,grips[0]),hand=g.gripPoint(model,grips[1]);
    const target=hand.map((v,k)=>v+(k===0?(turn%2?.08:-.08):k===2?.03:0));
    const result=g.moveGrips(model,grips,[hold,target]);assert.ok(result.error<.012);
    assert.ok(Math.hypot(...g.gripPoint(model,grips[0]).map((v,k)=>v-hold[k]))<.025);
    current={...current,faces:result.faces,gripMetric:model.metric};
  }
  assert.deepEqual(current.gripMetric,[4,0,4]);assert.ok(g.materialError(g.gripModel(current))<.012);
});
test('双手拿起整纸保持材料与折形，支持平移和转动',async()=>{
  const g=await import('../web/gami/grip-paper.mjs'),item=await fixture(),before=JSON.stringify(item),faces=g.carryFaces(item.faces,[.4,-.2,.8],.37,[.2,.3,0]);
  assert.equal(JSON.stringify(item),before);assert.deepEqual(faces.flat().map(p=>p.slice(3)),item.faces.flat().map(p=>p.slice(3)));
  assert.ok(g.materialError(g.gripModel({...item,faces,gripMetric:[4,0,4]}))<1e-12);
  assert.ok(faces.flat().every(p=>Math.abs(p[2]-.8)<1e-12));
});
test('抓纸内部重心插值、非法输入与复杂度预算保护',async()=>{
  const g=await import('../web/gami/grip-paper.mjs'),item=await fixture(),m=g.gripModel(item),grip=g.materialGrip(m,[.23,.37]);
  const p=g.gripPoint(m,grip);assert.ok(Math.hypot(p[0]+.54,p[1]+.26,p[2])<1e-12);
  const before=JSON.stringify(m.positions);assert.throws(()=>g.moveGrips(m,[grip],[[NaN,0,0]]));assert.equal(JSON.stringify(m.positions),before);
  assert.throws(()=>g.gripModel({...item,faces:Array(129).fill(item.faces[0])}),/分区/);
  assert.equal(g.validGripMetric([1,2,1]),false);assert.equal(g.validGripMetric([4,0,4]),true);
});
