#!/usr/bin/env node
/* 零外部依赖 QuadriFlow C++ 本地重拓扑 HTTP 服务：前置通用清洗与多壳体隔离，逐壳体调用 QuadriFlow，合并审计后返回四边网格。 */
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const execFileAsync=promisify(execFile);
const require=createRequire(import.meta.url);
const __dirname=path.dirname(fileURLToPath(import.meta.url));
const webRoot=path.resolve(__dirname,'..');

const E=require(path.join(webRoot,'engine.js'))();
const universalRepair=require(path.join(webRoot,'universal-repair.js'))(E);
const quadRemesh=require(path.join(webRoot,'quad-remesh.js'))(E);

const PORT=Number(process.env.RETOP_PORT||8790);
const HOST=process.env.RETOP_HOST||'0.0.0.0';
const QUADRIFLOW_BIN=process.env.QUADRIFLOW_BIN||'/home/as/tools/quadriflow/build/quadriflow';
const MAX_BODY_BYTES=256*1024*1024;
const TIMEOUT_MS=Number(process.env.QUADRIFLOW_TIMEOUT_MS||120000);

/**
 * 按较短对角线将四边/多边网格安全转换为三角副本，避免轻微非平面四边面触发严格耳切报错。
 */
function safeTriangulate(mesh){
  const faces=[];
  for(const f of mesh.faces){
    if(f.length===3)faces.push(f);
    else if(f.length===4){
      const d02=E.dist(mesh.vertices[f[0]],mesh.vertices[f[2]]);
      const d13=E.dist(mesh.vertices[f[1]],mesh.vertices[f[3]]);
      if(d02<=d13)faces.push([f[0],f[1],f[2]],[f[0],f[2],f[3]]);
      else faces.push([f[0],f[1],f[3]],[f[1],f[2],f[3]]);
    }else{
      for(let i=1;i<f.length-1;i++)faces.push([f[0],f[i],f[i+1]]);
    }
  }
  return {vertices:mesh.vertices,faces};
}

/**
 * 写入仅包含顶点与面索引的极简 OBJ，避免多余属性干扰 QuadriFlow 读取。
 */
function serializePlainOBJ(mesh){
  const lines=['# QuadriFlow input'];
  for(const p of mesh.vertices){
    lines.push(`v ${p[0]} ${p[1]} ${p[2]}`);
  }
  for(const f of mesh.faces){
    lines.push(`f ${f.map(id=>id+1).join(' ')}`);
  }
  return lines.join('\n')+'\n';
}

/**
 * 按表面积分配各壳体目标四边面预算。
 */
function allocateBudgets(shells,totalQuads){
  const totalArea=shells.reduce((s,sh)=>s+sh.area,0)||1;
  const minPerShell=shells.length>1?12:8;
  return shells.map(sh=>Math.max(minPerShell,Math.round((sh.area/totalArea)*totalQuads)));
}

/**
 * 对单个已清洗壳体执行 QuadriFlow 重拓扑；若失败或产出非法拓扑，单壳体降级回纯 JS 方向场。
 */
async function remeshShellWithQuadriFlow(shellMesh,targetQuads,options,tmpDir,index){
  const inPath=path.join(tmpDir,`in_${index}.obj`);
  const outPath=path.join(tmpDir,`out_${index}.obj`);
  await fs.writeFile(inPath,serializePlainOBJ(shellMesh),'utf8');

  const args=['-i',inPath,'-o',outPath,'-f',String(Math.max(8,Math.round(targetQuads)))];
  if(options.preserveSharp)args.push('-sharp');
  if(options.minCostFlow)args.push('-mcf');

  try{
    await execFileAsync(QUADRIFLOW_BIN,args,{timeout:TIMEOUT_MS,maxBuffer:16*1024*1024});
    const text=await fs.readFile(outPath,'utf8');
    const parsed=E.parseOBJ(text);
    let candidate=parsed;
    try{
      candidate=E.orient(parsed);
    }catch{
      // 若 QuadriFlow 在极少数开放/薄壳处出现翻转，保留局部容错清洗结果
      const fixed=universalRepair.repairAndSplit(parsed);
      candidate=universalRepair.mergeShells(fixed.shells.map(s=>s.mesh));
    }
    const health=E.audit(candidate);
    if(health.valid&&health.faces>=4){
      return {mesh:candidate,engine:'quadriflow'};
    }
  }catch(error){
    // 单壳体失败记录原因并降级到纯 JS 兜底，不中断整件模型
    const fallback=quadRemesh.remeshShell(shellMesh,targetQuads,{
      creaseAngle:options.creaseAngle??35,
      strictQuads:true
    });
    return {mesh:fallback,engine:'js-fallback',fallbackReason:error.message};
  }
  const fallback=quadRemesh.remeshShell(shellMesh,targetQuads,{
    creaseAngle:options.creaseAngle??35,
    strictQuads:true
  });
  return {mesh:fallback,engine:'js-fallback',fallbackReason:'quadriflow-invalid-audit'};
}

/**
 * 完整请求处理：清洗隔离 → 逐壳体 QuadriFlow → 合并 → 流形与保形误差审计。
 */
async function handleRemesh(payload){
  const {mesh:rawMesh,targetQuads=250,preserveSharp=true,minCostFlow=true,creaseAngle=35}=payload||{};
  const original=E.validate(rawMesh);
  const goal=Math.max(24,Math.min(32768,Math.round(Number(targetQuads)||250)));
  if(!fsSync.existsSync(QUADRIFLOW_BIN)){
    throw Error(`未找到 QuadriFlow 可执行文件：${QUADRIFLOW_BIN}`);
  }
  const t0=Date.now();
  const repaired=universalRepair.repairAndSplit(original);
  const budgets=allocateBudgets(repaired.shells,goal);
  const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'aasc-quadriflow-'));
  const outMeshes=[];
  let quadriflowShells=0,fallbackShells=0;
  const fallbackReasons=[];
  try{
    for(let i=0;i<repaired.shells.length;i++){
      const r=await remeshShellWithQuadriFlow(
        repaired.shells[i].mesh,
        budgets[i],
        {preserveSharp:preserveSharp!==false,minCostFlow:minCostFlow!==false,creaseAngle},
        tmpDir,
        i
      );
      outMeshes.push(r.mesh);
      if(r.engine==='quadriflow')quadriflowShells++;
      else{
        fallbackShells++;
        if(r.fallbackReason)fallbackReasons.push(r.fallbackReason);
      }
    }
  }finally{
    await fs.rm(tmpDir,{recursive:true,force:true});
  }

  const merged=universalRepair.mergeShells(outMeshes);
  const health=E.audit(merged);
  if(!health.valid)throw Error('QuadriFlow 合并结果未通过流形审计。');
  const cleanRef=universalRepair.mergeShells(repaired.shells.map(s=>s.mesh));
  const error=E.measure(cleanRef,safeTriangulate(merged));
  const qStats=quadRemesh.quadStats(merged);
  const elapsedMs=Date.now()-t0;

  // 计算内角畸变率（<45° 或 >135°），便于量化验收
  let badAngles=0,totalCorners=0;
  for(const f of merged.faces){
    for(let i=0;i<f.length;i++){
      const p=merged.vertices[f[i]];
      const a1=E.unit(E.sub(merged.vertices[f[(i+1)%f.length]],p));
      const a2=E.unit(E.sub(merged.vertices[f[(i+f.length-1)%f.length]],p));
      const ang=Math.acos(E.clamp(E.dot(a1,a2),-1,1))*180/Math.PI;
      totalCorners++;
      if(ang<45||ang>135)badAngles++;
    }
  }

  merged.method='QuadriFlow C++ 工业级全四边重拓扑';
  merged.quadRemeshReport={
    engine:'quadriflow',
    targetQuads:goal,
    preserveSharp:preserveSharp!==false,
    minCostFlow:minCostFlow!==false,
    shells:repaired.shells.length,
    quadriflowShells,
    fallbackShells,
    fallbackReasons,
    elapsedMs,
    badAngleRate:totalCorners?badAngles/totalCorners:0,
    surfaceError:error,
    quadStats:qStats,
    repair:repaired.report
  };
  return {
    ok:true,
    engine:'quadriflow',
    mesh:merged,
    audit:health,
    error,
    quadStats:qStats,
    badAngleRate:totalCorners?badAngles/totalCorners:0,
    repairReport:repaired.report,
    elapsedMs
  };
}

function sendJSON(res,status,obj){
  const body=JSON.stringify(obj);
  res.writeHead(status,{
    'Content-Type':'application/json; charset=utf-8',
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type',
    'Content-Length':Buffer.byteLength(body)
  });
  res.end(body);
}

function readJSONBody(req){
  return new Promise((resolve,reject)=>{
    const chunks=[];
    let total=0;
    req.on('data',chunk=>{
      total+=chunk.length;
      if(total>MAX_BODY_BYTES){
        reject(Error('请求体超过 256MB 限制。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end',()=>{
      try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
      catch{reject(Error('请求 JSON 解析失败。'));}
    });
    req.on('error',reject);
  });
}

const server=http.createServer(async(req,res)=>{
  if(req.method==='OPTIONS'){
    res.writeHead(204,{
      'Access-Control-Allow-Origin':'*',
      'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':'Content-Type'
    });
    res.end();
    return;
  }
  const urlPath=(req.url||'/').split('?')[0];
  if(req.method==='GET'&&urlPath==='/health'){
    sendJSON(res,200,{
      ok:true,
      engine:'quadriflow',
      binaryExists:fsSync.existsSync(QUADRIFLOW_BIN),
      binaryPath:QUADRIFLOW_BIN,
      port:PORT
    });
    return;
  }
  if(req.method==='POST'&&urlPath==='/api/remesh'){
    try{
      const body=await readJSONBody(req);
      const result=await handleRemesh(body);
      sendJSON(res,200,result);
    }catch(error){
      sendJSON(res,400,{ok:false,error:error.message||String(error)});
    }
    return;
  }
  sendJSON(res,404,{ok:false,error:'Not Found'});
});

server.listen(PORT,HOST,()=>{
  console.log(`[QuadriFlow Server] listening on http://${HOST}:${PORT} (bin=${QUADRIFLOW_BIN}, exists=${fsSync.existsSync(QUADRIFLOW_BIN)})`);
});
