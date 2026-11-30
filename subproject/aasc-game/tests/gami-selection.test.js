const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(){
  const {sheet}=await import('../web/gami/fold.mjs'),{precreaseFold}=await import('../web/gami/held-fold.mjs');
  const item={faces:sheet(),thickness:.008};
  for(const [a,b] of [[[-1,0],[1,0]],[[0,-1],[0,1]],[[-1,-1],[1,1]],[[-1,1],[1,-1]]])precreaseFold(item,[a],b);
  return item;
}
test('点边混选展开完整材料边，固定端点交点去重且解锁不影响其他固定点',async()=>{
  const s=await import('../web/gami/material-selection.mjs'),item=await fixture();
  const selection=[{kind:'edge',a:[0,0],b:[0,1]},{kind:'vertex',uv:[0,0]},{kind:'vertex',uv:[1,1]}];
  assert.equal(s.selectionUVs(item.faces,selection).length,4);
  item.gripPins=s.changePins(item,item.faces,selection,true);assert.equal(item.gripPins.length,4);assert.ok(s.pinsMatch(item.faces,item.gripPins));
  assert.equal(s.changePins(item,item.faces,selection,true).length,4);
  const remaining=s.changePins(item,item.faces,[selection[0]],false);assert.deepEqual(remaining.map(p=>p.uv),[[1,1]]);
  const multiEdges=[{kind:'edge',a:[0,0],b:[0,1]},{kind:'edge',a:[0,0],b:[1,0]},{kind:'vertex',uv:[1,1]}];
  const many=s.changePins({...item,gripPins:[]},item.faces,multiEdges,true);assert.equal(many.length,6,'两条边和独立顶点共享角只固定一次');assert.ok(s.pinsMatch(item.faces,many));
  assert.ok(s.validPins(undefined));assert.equal(s.validPins([item.gripPins[0],item.gripPins[0]]),false);assert.equal(s.validPins([{uv:[0,0],position:[0,NaN,0]}]),false);
});
test('可选外边排除内部线，共线碎边合并，纸角优先且透视位置保持',async()=>{
  const s=await import('../web/gami/material-selection.mjs'),item=await fixture();
  assert.ok(s.outerEdge(item.faces,[0,0],[0,.5]));assert.equal(s.outerEdge(item.faces,[0,.5],[.5,.5]),false);
  const edge=(a,b)=>({a,b,points:[... [a,b].map(uv=>[...uv,0])],screens:[... [a,b].map(uv=>({x:uv[0]*100,y:uv[1]*100,depth:2}))]});
  const merged=s.mergeEdges([edge([0,0],[0,.5]),edge([0,.5],[0,1]),edge([0,.5],[0,0])]);assert.equal(merged.length,1);
  const e=merged[0],point={uv:[0,0],point:[0,0,0],screen:{x:0,y:0,visible:true}};
  assert.equal(s.pickSelection({points:[point],edges:[e]},{clientX:1,clientY:2,pointerType:'mouse'}).kind,'vertex');
  assert.equal(s.pickSelection({points:[point],edges:[e]},{clientX:1,clientY:50,pointerType:'mouse'}).kind,'edge');
  assert.equal(s.pickSelection({points:[point],edges:[e]},{clientX:30,clientY:50,pointerType:'mouse'}),null);
  const kink=edge([0,.5],[0,1]);kink.points[1][2]=.3;
  assert.equal(s.mergeEdges([edge([0,0],[0,.5]),kink]).length,2);
});
test('多个固定顶点在整边移动和不可达拉伸中零漂移，保存可重建',async()=>{
  const s=await import('../web/gami/material-selection.mjs'),g=await import('../web/gami/grip-paper.mjs'),item=await fixture();
  item.gripPins=s.changePins(item,item.faces,[{kind:'edge',a:[0,0],b:[0,1]}],true);
  const model=g.gripModel(item),uvs=[[1,0],[1,.5],[1,1]],grips=uvs.map(uv=>g.materialGrip(model,uv)),origins=grips.map(grip=>g.gripPoint(model,grip));let result;
  for(let i=1;i<=8;i++)result=g.moveGrips(model,grips,origins.map(p=>[p[0]-.008*i,p[1],p[2]+.025*i]));
  assert.ok(s.pinsMatch(result.faces,item.gripPins,1e-12),'所有固定材料点必须不漂移');assert.ok(result.error<=.012);
  assert.ok(result.faces.flat().some(p=>p[2]>.1),'整边目标能真实抬起纸面');
  const rebuilt=g.gripModel({...item,faces:result.faces,gripMetric:model.metric});assert.equal(rebuilt.fixed.size,3);
  const blocked=g.moveGrips(rebuilt,grips,origins.map(p=>[p[0]+10,p[1],p[2]]));assert.ok(s.pinsMatch(blocked.faces,item.gripPins,1e-12));assert.ok(blocked.error<=.012);
});
test('选中全部材料点统一移动保持相对形状，固定位置篡改被拒绝',async()=>{
  const g=await import('../web/gami/grip-paper.mjs'),item=await fixture(),m=g.gripModel(item),grips=m.vertices.map(v=>g.materialGrip(m,v.uv)),origins=grips.map(grip=>g.gripPoint(m,grip));
  const delta=[.1,-.05,.08],result=g.moveGrips(m,grips,origins.map(p=>p.map((v,k)=>v+delta[k])));
  assert.ok(result.gripError<.002);assert.ok(result.error<1e-5);
  assert.throws(()=>g.gripModel({...item,gripPins:[{uv:[0,0],position:[9,9,9]}]}),/不一致/);
});
