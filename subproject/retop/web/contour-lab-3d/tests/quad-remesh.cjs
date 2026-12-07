/* 跨品类通用纯 JS 方向场全四边重拓扑自测：覆盖硬表面、带孔高亏格、有机曲面、开放薄壳、多壳体、脏拓扑及真实样本。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const E=require('../engine.js')();

function makeBumpySphere(uSteps=24,vSteps=16){
  const vertices=[],faces=[];
  for(let v=0;v<=vSteps;v++){
    const phi=Math.PI*v/vSteps;
    for(let u=0;u<uSteps;u++){
      const theta=2*Math.PI*u/uSteps;
      const r=1+0.12*Math.sin(3*theta)*Math.sin(2*phi);
      vertices.push([r*Math.sin(phi)*Math.cos(theta),r*Math.cos(phi),r*Math.sin(phi)*Math.sin(theta)]);
    }
  }
  const idx=(v,u)=>v*uSteps+(u%uSteps);
  for(let v=0;v<vSteps;v++){
    for(let u=0;u<uSteps;u++){
      const a=idx(v,u),b=idx(v,u+1),c=idx(v+1,u+1),d=idx(v+1,u);
      if(v>0)faces.push([a,c,b]);
      if(v<vSteps-1)faces.push([a,d,c]);
    }
  }
  return {vertices,faces};
}

function makeOpenSheet(n=14){
  const vertices=[],faces=[];
  for(let y=0;y<=n;y++){
    for(let x=0;x<=n;x++){
      const u=x/n*2-1,v=y/n*2-1;
      vertices.push([u,v,0.25*Math.sin(u*Math.PI)*Math.cos(v*Math.PI*0.5)]);
    }
  }
  const idx=(x,y)=>y*(n+1)+x;
  for(let y=0;y<n;y++){
    for(let x=0;x<n;x++){
      faces.push([idx(x,y),idx(x+1,y),idx(x+1,y+1)],[idx(x,y),idx(x+1,y+1),idx(x,y+1)]);
    }
  }
  return {vertices,faces};
}

function makeDirtyMesh(){
  const base=E.triangulate(E.cube());
  const vertices=base.vertices.map(p=>p.slice());
  const faces=base.faces.map(f=>f.slice());
  // 1. 注入局部翻转面
  faces[0]=faces[0].slice().reverse();
  // 2. 注入重复面
  faces.push(faces[1].slice());
  // 3. 注入零面积退化面
  vertices.push(vertices[0].slice());
  faces.push([0,1,vertices.length-1]);
  // 4. 注入非流形第 3 翼面（挂在边 0-1 上）
  vertices.push([0,0,2.2]);
  faces.push([0,1,vertices.length-1]);
  return {vertices,faces};
}

function makeMultiShell(){
  const a=E.triangulate(E.cube());
  const b=makeBumpySphere(16,12);
  const offset=a.vertices.length;
  const vertices=[...a.vertices,...b.vertices.map(p=>[p[0]+3.5,p[1],p[2]])];
  const faces=[...a.faces,...b.faces.map(f=>f.map(id=>id+offset))];
  return {vertices,faces};
}

function verifyCase(name,mesh,targetQuads,maxP95=0.05,expectOpen=false,expectComponents=null){
  const before=E.fingerprint(mesh);
  const t0=Date.now();
  const res=E.universalQuadRemesh(mesh,{targetQuads,creaseAngle:35,strictQuads:true});
  const ms=Date.now()-t0;
  assert.equal(E.fingerprint(mesh),before,`${name}: 原输入被修改`);
  assert.equal(res.audit.valid,true,`${name}: 拓扑审计失败`);
  assert.equal(res.quadStats.nonQuads,0,`${name}: 严格全四边模式不应残留非四边面`);
  assert.ok(res.quadStats.quads>=4,`${name}: 四边面数过少`);
  if(expectOpen)assert.ok(res.audit.boundaryEdges>0,`${name}: 开放薄壳不应被错误封口`);
  if(expectComponents!==null)assert.equal(res.audit.components,expectComponents,`${name}: 壳体数不符`);
  assert.ok(res.error.p95Relative<=maxP95,`${name}: P95 表面误差过大 (${(res.error.p95Relative*100).toFixed(2)}% > ${(maxP95*100).toFixed(2)}%)`);
  console.log(`PASS [${name}] quads=${res.quadStats.quads} (target=${targetQuads}), quadRatio=100%, singularities=${res.quadStats.singularities}, p95=${(res.error.p95Relative*100).toFixed(2)}%, ${ms}ms`);
  return res;
}

// 1. 硬表面方盒
verifyCase('硬表面方盒',E.cube(),96,0.03,false,1);

// 2. 带孔圆环 Torus
verifyCase('带孔圆环',E.torus(),160,0.04,false,1);

// 3. 有机起伏球体
verifyCase('有机起伏球体',makeBumpySphere(24,16),180,0.04,false,1);

// 4. 开放薄壳
verifyCase('开放薄壳',makeOpenSheet(14),80,0.04,true,1);

// 5. 多壳体组合
verifyCase('多壳体组合',makeMultiShell(),180,0.05,false,2);

// 6. 含非流形/重复面/退化面/翻面的脏网格
const dirtyRes=verifyCase('脏拓扑修复+全四边',makeDirtyMesh(),96,0.05,false,1);
assert.ok(dirtyRes.repairReport.removedDuplicateFaces>=1,'应记录去重面');
assert.ok(dirtyRes.repairReport.removedDegenerateFaces>=1,'应记录去退化面');
assert.ok(dirtyRes.repairReport.droppedNonManifoldFaces>=1,'应记录剥离非流形面');

// 7. 仓库真实样本 shoulder.json 与 gap-slab.json
const shoulderPath=path.join(__dirname,'..','reference','shoulder.json');
if(fs.existsSync(shoulderPath)){
  const raw=JSON.parse(fs.readFileSync(shoulderPath,'utf8'));
  const shoulder=raw.mesh||raw.source||raw;
  verifyCase('真实高模肩甲(shoulder.json)',shoulder,320,0.05,false,1);
}
const slabPath=path.join(__dirname,'fixtures','gap-slab.json');
if(fs.existsSync(slabPath)){
  const raw=JSON.parse(fs.readFileSync(slabPath,'utf8'));
  const slab=raw.mesh||raw.source||raw;
  verifyCase('真实样本(gap-slab.json)',slab,120,0.05);
}

// 8. 验证 processLow 浮动模式与严格预算模式
const floatOut=E.processLow(E.torus(),320,()=>{},{targetQuads:160,strictQuads:true,allowBudgetFloat:true});
assert.equal(floatOut.processingModel,'universal-quad-remesh');
assert.equal(floatOut.levels[0].audit.valid,true);
assert.equal(floatOut.levels[0].quadStats.nonQuads,0);
console.log(`PASS [processLow 浮动全四边] quads=${floatOut.levels[0].audit.quads}, tris=${floatOut.levels[0].audit.triangles}`);
