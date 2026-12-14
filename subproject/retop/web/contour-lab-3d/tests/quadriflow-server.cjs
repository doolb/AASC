/* QuadriFlow C++ 本地 HTTP 重拓扑服务跨品类测试与旧版对比验证 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const E=require('../engine.js')();

const BASE_URL=process.env.RETOP_SERVER_URL||'http://127.0.0.1:8790';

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

function makeDirtyMesh(){
  const base=E.triangulate(E.cube());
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

async function runCase(name,mesh,targetQuads,maxP95=0.04){
  const resp=await fetch(`${BASE_URL}/api/remesh`,{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({mesh,targetQuads,preserveSharp:true,minCostFlow:true})
  });
  const data=await resp.json();
  assert.equal(resp.status,200,`${name}: HTTP ${resp.status} ${data.error||''}`);
  assert.equal(data.ok,true,`${name}: 返回失败`);
  assert.equal(data.audit.valid,true,`${name}: 拓扑审计未通过`);
  assert.equal(data.quadStats.nonQuads,0,`${name}: 应为 100% 全四边面`);
  assert.ok(data.error.p95Relative<=maxP95,`${name}: P95 误差过大 (${(data.error.p95Relative*100).toFixed(2)}%)`);
  console.log(`PASS [QuadriFlow · ${name}] quads=${data.quadStats.quads} (target=${targetQuads}), sing=${data.quadStats.singularities} (${(data.quadStats.singularities/data.audit.vertices*100).toFixed(1)}%), badAngle=${(data.badAngleRate*100).toFixed(1)}%, p95=${(data.error.p95Relative*100).toFixed(2)}%, max=${(data.error.maxRelative*100).toFixed(2)}%, ${data.elapsedMs}ms`);
  return data;
}

(async()=>{
  const health=await (await fetch(`${BASE_URL}/health`)).json();
  assert.equal(health.ok,true,'健康检查失败');
  assert.equal(health.binaryExists,true,'QuadriFlow 二进制不存在');
  console.log('PASS [/health]',health.binaryPath);

  await runCase('带孔圆环',E.torus(),240,0.03);
  await runCase('有机起伏球体',makeBumpySphere(24,16),240,0.03);
  await runCase('脏拓扑方盒',makeDirtyMesh(),120,0.03);

  const shoulderRaw=JSON.parse(fs.readFileSync(path.join(__dirname,'..','reference','shoulder.json'),'utf8'));
  const shoulder=shoulderRaw.mesh||shoulderRaw.source||shoulderRaw;
  await runCase('真实高模肩甲(shoulder.json)',shoulder,320,0.03);

  const slabRaw=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','gap-slab.json'),'utf8'));
  const slab=slabRaw.mesh||slabRaw.source||slabRaw;
  await runCase('真实样本(gap-slab.json)',slab,160,0.04);
})().catch(err=>{
  console.error(err);
  process.exit(1);
});
