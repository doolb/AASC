const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const json=value=>JSON.parse(JSON.stringify(value));
test('examples-engine: 白纸完整演算、材料连接、倒放与随机跳步',{timeout:120000},async()=>{
  const {createReplay}=await import('../web/gami/example-replay.mjs'),{craneRecipe}=await import('../web/gami/example-crane-recipe.mjs');
  const {joinedMaterial}=await import('../web/gami/crease-graph.mjs'),{pointOnFace}=await import('../web/gami/paper-topology.mjs');
  const engine=createReplay(craneRecipe),recipeBefore=JSON.stringify(craneRecipe),endpoints=[];
  const materialArea=faces=>faces.reduce((sum,f)=>sum+Math.abs(f.reduce((s,p,i)=>{const q=f[(i+1)%f.length];return s+p[3]*q[4]-p[4]*q[3]},0))/2,0);
  function sameMaterial(a,b){for(const f of a)for(const p of f){const q=b.map(face=>pointOnFace(face,p.slice(3))).find(Boolean);assert(q,'材料点存在');assert(Math.hypot(...p.slice(0,3).map((v,i)=>v-q[i]))<1e-6,'步骤边界连续')}}
  for(let i=0;i<craneRecipe.actions.length;i++){
    const source=engine.copyEndpoint(i);sameMaterial(source.faces,engine.sample(i,0).item.faces);
    for(const p of [.01,.25,.5,.75,.99]){const frame=engine.sample(i,p);assert(joinedMaterial(frame.item.faces),'共享材料连接');assert(Math.abs(materialArea(frame.item.faces)-1)<1e-7,'材料面积守恒');for(const face of frame.item.faces)for(let k=0;k<face.length;k++){const a=face[k],b=face[(k+1)%face.length],spatial=Math.hypot(...a.slice(0,3).map((v,j)=>v-b[j])),material=2*Math.hypot(a[3]-b[3],a[4]-b[4]);assert(Math.abs(spatial-material)<1e-7,'面内边长不拉伸')}}
    const end=engine.sample(i,1).item;endpoints.push(json(end));assert.deepEqual(json(engine.copyEndpoint(i)),json(source),'中间计算不改源状态');assert(engine.cacheSize<=6);
  }
  const reference=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/gami-crane-reference.json')));
  assert.deepEqual(json(endpoints.at(-1).faces),reference.faces);assert.deepEqual(json(endpoints.at(-1).creases),reference.creases);assert(endpoints.at(-1).standing);
  for(const i of [27,3,31,8,26,14,32,0])assert.deepEqual(json(engine.copyEndpoint(i+1)),endpoints[i],'随机回跳与顺序计算相同');
  assert.equal(JSON.stringify(craneRecipe),recipeBefore);assert(!/"faces"|"source"|"reverseModel"/.test(recipeBefore),'配方不得储存模型');
  const copy=engine.copyEndpoint(33);copy.faces[0][0][0]=99;assert.notEqual(engine.copyEndpoint(33).faces[0][0][0],99);
  assert.throws(()=>engine.sample(99,.5));assert.throws(()=>engine.sample(0,NaN));
});
