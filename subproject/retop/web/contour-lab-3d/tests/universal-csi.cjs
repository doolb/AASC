/* 通用增强版 CSI 低模跨品类自测：覆盖肩甲原生CSI、均匀高密硬表面、圆环、有机曲面、开放薄壳、多壳体与脏拓扑。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const E=require('../engine.js')();

function makeDenseBox(n=6){
  // 均匀细分立方体：相邻面面积几乎相等（面积比≈1.0），专门验证几何折痕分区补位
  const vertices=[],faces=[];
  const map=new Map();
  const addV=(x,y,z)=>{
    const k=`${x.toFixed(6)}:${y.toFixed(6)}:${z.toFixed(6)}`;
    if(map.has(k))return map.get(k);
    const id=vertices.length;map.set(k,id);vertices.push([x,y,z]);return id;
  };
  const sides=[
    (u,v)=>[u,v,1],(u,v)=>[v,u,-1],
    (u,v)=>[1,u,v],(u,v)=>[-1,v,u],
    (u,v)=>[v,1,u],(u,v)=>[u,-1,v]
  ];
  for(const fn of sides){
    for(let i=0;i<n;i++){
      for(let j=0;j<n;j++){
        const u0=-1+2*i/n,u1=-1+2*(i+1)/n,v0=-1+2*j/n,v1=-1+2*(j+1)/n;
        const a=addV(...fn(u0,v0)),b=addV(...fn(u1,v0)),c=addV(...fn(u1,v1)),d=addV(...fn(u0,v1));
        faces.push([a,b,c],[a,c,d]);
      }
    }
  }
  return E.orient({vertices,faces});
}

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
  const base=makeDenseBox(4);
  const vertices=base.vertices.map(p=>p.slice());
  const faces=base.faces.map(f=>f.slice());
  faces[0]=faces[0].slice().reverse();
  faces.push(faces[1].slice());
  vertices.push(vertices[0].slice());
  faces.push([0,1,vertices.length-1]);
  vertices.push([0,0,2.2]);
  faces.push([0,1,vertices.length-1]);
  return {vertices,faces};
}

function makeMultiShell(){
  const a=makeDenseBox(4);
  const b=makeBumpySphere(16,12);
  const offset=a.vertices.length;
  const vertices=[...a.vertices,...b.vertices.map(p=>[p[0]+3.5,p[1],p[2]])];
  const faces=[...a.faces,...b.faces.map(f=>f.map(id=>id+offset))];
  return {vertices,faces};
}

function verifyCase(name,mesh,budget,maxP95=0.04,expectOpen=false,expectComponents=null){
  const before=E.fingerprint(mesh);
  const t0=Date.now();
  const out=E.processLow(mesh,budget);
  const ms=Date.now()-t0;
  const lvl=out.levels[0];
  assert.equal(E.fingerprint(mesh),before,`${name}: 原输入被修改`);
  assert.equal(out.processingModel,'universal-csi-low');
  assert.equal(lvl.audit.valid,true,`${name}: 拓扑审计失败`);
  assert.ok(lvl.audit.triangles<=budget,`${name}: 超预算 ${lvl.audit.triangles} > ${budget}`);
  if(expectOpen)assert.ok(lvl.audit.boundaryEdges>0,`${name}: 开放薄壳不应被封口`);
  if(expectComponents!==null)assert.ok(lvl.audit.components>=expectComponents,`${name}: 壳体数过少 (${lvl.audit.components} < ${expectComponents})`);
  assert.ok(lvl.error.p95Relative<=maxP95,`${name}: P95 误差过大 (${(lvl.error.p95Relative*100).toFixed(2)}%)`);
  const rep=lvl.mesh.universalCSIReport?.shells?.[0];
  console.log(`PASS [${name}] tris=${lvl.audit.triangles}/${budget}, quads=${lvl.audit.quads}/${lvl.audit.faces}, badAngle=${(lvl.badAngleRate*100).toFixed(1)}%, p95=${(lvl.error.p95Relative*100).toFixed(2)}%, max=${(lvl.error.maxRelative*100).toFixed(2)}%, mode=${rep?.partitionMode}/${rep?.path}, ${ms}ms`);
  return out;
}

// 1. 均匀高密硬表面方盒（432 三角 -> 几何折痕分区 + CSI 大面省面）
const boxOut=verifyCase('均匀高密硬表面方盒',makeDenseBox(6),120,0.01,false,1);
assert.equal(boxOut.levels[0].mesh.universalCSIReport.shells[0].partitionMode,'geometric-crease');

// 2. 带孔圆环 Torus
verifyCase('带孔圆环',E.torus(),320,0.04,false,1);

// 3. 有机起伏球体
verifyCase('有机起伏球体',makeBumpySphere(24,16),360,0.04,false,1);

// 4. 开放薄壳
verifyCase('开放薄壳',makeOpenSheet(14),160,0.04,true,1);

// 5. 多壳体组合
verifyCase('多壳体组合',makeMultiShell(),360,0.05,false,2);

// 6. 脏拓扑（非流形+重复面+退化面+局部翻转）
verifyCase('脏拓扑修复+通用CSI',makeDirtyMesh(),120,0.05,false,1);

// 7. 真实样本 gap-slab.json
const slabRaw=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','gap-slab.json'),'utf8'));
const slab=slabRaw.mesh||slabRaw.source||slabRaw;
verifyCase('真实样本(gap-slab.json)',slab,320,0.04);

// 8. 真实高模肩甲（必须保持原生 CSI 效果）
const shoulderRaw=JSON.parse(fs.readFileSync(path.join(__dirname,'..','reference','shoulder.json'),'utf8'));
const shoulder=shoulderRaw.mesh||shoulderRaw.source||shoulderRaw;
const sOut=verifyCase('真实高模肩甲(shoulder.json)',shoulder,640,0.02,false,1);
assert.equal(sOut.levels[0].mesh.universalCSIReport.shells[0].partitionMode,'native-area-curvature');
assert.equal(sOut.levels[0].mesh.universalCSIReport.shells[0].path,'csi-surface');
