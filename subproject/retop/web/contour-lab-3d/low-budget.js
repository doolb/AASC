/* 低预算专用：允许归并微小细节，旧五档的严格拓扑策略不受影响。 */
function createContourLowBudget(E){
  'use strict';
  const {dist,sub,dot,len,key}=E;
  function compact(mesh){
    const map=new Map(),vertices=[],faces=mesh.faces.map(face=>face.map(id=>{if(!map.has(id)){map.set(id,vertices.length);vertices.push(mesh.vertices[id].slice());}return map.get(id);}));
    return {vertices,faces};
  }
  function extent(mesh,ids){
    const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
    for(const id of ids)for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],mesh.vertices[id][k]);hi[k]=Math.max(hi[k],mesh.vertices[id][k]);}
    return dist(lo,hi);
  }
  function loops(mesh,t=E.topology(mesh)){
    const next=new Map();
    for(const edge of t.edges.values())if(edge.faces.length===1){const face=mesh.faces[edge.faces[0]],index=face.findIndex((v,i)=>key(v,face[(i+1)%face.length])===key(edge.a,edge.b));next.set(face[index],face[(index+1)%face.length]);}
    const seen=new Set(),out=[];
    for(const start of next.keys()){
      if(seen.has(start))continue;
      const ring=[];let current=start;
      while(next.has(current)&&!seen.has(current)){seen.add(current);ring.push(current);current=next.get(current);}
      if(current===start&&ring.length>=3)out.push(ring);
    }
    return out;
  }
  function sameTopology(a,b){return b.valid&&a.components===b.components&&a.boundaryLoops===b.boundaryLoops&&String(a.euler)===String(b.euler);}
  function closesOneHole(before,after){
    const total=values=>values.reduce((sum,value)=>sum+value,0);
    return after.valid&&after.components===before.components&&after.boundaryLoops===before.boundaryLoops-1&&total(after.euler)===total(before.euler)+1;
  }
  function removeFragments(mesh,scale,report){
    const t=E.topology(mesh),seen=new Set(),components=[];
    for(let start=0;start<mesh.faces.length;start++){
      if(seen.has(start))continue;
      const faces=[start];seen.add(start);
      for(let i=0;i<faces.length;i++)for(const next of t.adj[faces[i]])if(!seen.has(next)){seen.add(next);faces.push(next);}
      const ids=new Set(faces.flatMap(i=>mesh.faces[i])),area=faces.reduce((sum,i)=>sum+t.data[i].area,0);
      components.push({faces,area,extent:extent(mesh,ids)});
    }
    const total=components.reduce((sum,c)=>sum+c.area,0),largest=Math.max(...components.map(c=>c.area)),drop=new Set();
    for(const component of components)if(component.area<largest&&component.area<total*.0005&&component.extent<scale*.012){component.faces.forEach(i=>drop.add(i));report.removedComponents++;report.removedArea+=component.area;}
    return compact({vertices:mesh.vertices,faces:mesh.faces.filter((_,i)=>!drop.has(i))});
  }
  // 合并时删除退化面和重合面；是否接受由全局流形、朝向及局部翻面检查决定。
  function mergeVertices(mesh,ids,point,scale){
    const group=new Set(ids),target=ids[0],vertices=mesh.vertices.slice();vertices[target]=point;
    const faces=[],seen=new Set();
    for(const face of mesh.faces){
      const changed=face.map(id=>group.has(id)?target:id);
      if(new Set(changed).size<3)continue;
      const signature=changed.slice().sort((a,b)=>a-b).join(':');if(seen.has(signature))continue;
      if(face.some(id=>group.has(id))){
        const a=E.faceData(mesh,face),b=E.faceData({vertices},changed);
        if(b.area<=scale*scale*1e-14||dot(a.normal,b.normal)<.05)return null;
      }
      seen.add(signature);faces.push(changed);
    }
    return {vertices,faces};
  }
  function closeSmallLoops(mesh,scale,report){
    // 在小范围内先尝试收缩孔环，避免用长扇形三角面跨越折叠裂口。
    for(const ring of loops(mesh)){
      if(extent(mesh,ring)>scale*.012)continue;
      const before=E.audit(mesh),center=ring.reduce((p,id)=>p.map((v,k)=>v+mesh.vertices[id][k]/ring.length),[0,0,0]);
      const candidate=mergeVertices(mesh,ring,center,scale);
      if(candidate){const after=E.audit(candidate);if(closesOneHole(before,after)){mesh=candidate;report.closedLoops++;continue;}}
      // 收缩失败时尝试保持原坐标的补片；凹面无法可靠三角化则保留原开口。
      try{
        const cap=E.triangulate({vertices:mesh.vertices,faces:[ring.slice().reverse()]}),area=cap.faces.reduce((sum,f)=>sum+E.faceData(cap,f).area,0);
        if(area>scale*scale*.00015)continue;
        const capped={vertices:mesh.vertices,faces:[...mesh.faces,...cap.faces]},after=E.audit(capped);
        if(closesOneHole(before,after)){mesh=capped;report.closedLoops++;}
      }catch(error){report.rejectedCaps++;}
    }
    return compact(mesh);
  }
  function segmentDistance(p,a,b){const d=sub(b,a),u=Math.max(0,Math.min(1,dot(sub(p,a),d)/(dot(d,d)||1)));return dist(p,a.map((v,k)=>v+u*d[k]));}
  function simplifyBoundaries(mesh,target,scale,report){
    const expected=E.audit(mesh),samples=new Map(),tolerance=scale*.003;
    for(const edge of E.topology(mesh).edges.values())if(edge.faces.length===1)samples.set(key(edge.a,edge.b),[mesh.vertices[edge.a],mesh.vertices[edge.b]]);
    const desired=Math.max(12,Math.floor(target*.4));
    for(let iteration=0;iteration<expected.boundaryEdges;iteration++){
      const t=E.topology(mesh),rings=loops(mesh,t),count=rings.reduce((sum,r)=>sum+r.length,0);if(count<=desired)break;
      const candidates=[];
      for(const ring of rings){
        if(ring.length<=3)continue;
        for(let i=0;i<ring.length;i++){
          const a=ring[i],previous=ring[(i+ring.length-1)%ring.length],b=ring[(i+1)%ring.length],p=mesh.vertices[previous],q=mesh.vertices[a],r=mesh.vertices[b];
          // 转角超过约45度时保持结构角点；累计原边界到新线段的误差不能超限。
          const incoming=sub(q,p),outgoing=sub(r,q);if(dot(incoming,outgoing)/(len(incoming)*len(outgoing)||1)<.707)continue;
          const trace=[...(samples.get(key(previous,a))||[p,q]),...(samples.get(key(a,b))||[q,r])];
          const error=Math.max(...trace.map(point=>segmentDistance(point,p,r)));if(error>tolerance)continue;
          candidates.push({a,b,previous,trace,error});
        }
      }
      candidates.sort((a,b)=>a.error-b.error);let accepted=false;
      for(const item of candidates){
        // b为保留点，坐标不移动；只合并同一边界环相邻点。
        const candidate=mergeVertices(mesh,[item.b,item.a],mesh.vertices[item.b],scale);if(!candidate)continue;
        const after=E.audit(candidate);if(!sameTopology(expected,after))continue;
        samples.delete(key(item.previous,item.a));samples.delete(key(item.a,item.b));samples.set(key(item.previous,item.b),item.trace);
        mesh=candidate;report.boundaryCollapses++;report.maximumBoundaryError=Math.max(report.maximumBoundaryError,item.error/scale);accepted=true;break;
      }
      if(!accepted)break;
    }
    return compact(mesh);
  }
  function generate(source,initial,target,progress=()=>{},{profile=null}={}){
    const signature=E.fingerprint(source),scale=E.bounds(source).diagonal,report={target,removedComponents:0,removedArea:0,closedLoops:0,rejectedCaps:0,boundaryCollapses:0,maximumBoundaryError:0};
    let mesh=E.triangulate(initial);if(!E.audit(mesh).valid)throw Error('低预算输入拓扑无效。');
    // 先保守压缩内部三角，仍锁定全部边界；避免在每个小孔上反复审计数万面。
    if(mesh.faces.length>Math.max(target*8,6000)){
      progress('低预算 · 保守压缩内部面');
      mesh=E.fastQEM(mesh,Math.max(target*8,6000),scale,{cosLimit:.1,maxError:.02,areaPower:.5,positionRegularization:.15});
      if(!E.audit(mesh).valid)throw Error('内部压缩未通过拓扑检查。');
    }
    progress('低预算 · 归并微小碎片和开口');mesh=removeFragments(mesh,scale,report);mesh=closeSmallLoops(mesh,scale,report);
    // 开口归并后先压缩内部面，边界仍锁定；降低后续逐点审计的规模。
    if(mesh.faces.length>Math.max(target*4,2000))mesh=E.fastQEM(mesh,Math.max(target*4,2000),scale,{cosLimit:.1,maxError:.03,areaPower:.5,positionRegularization:.15});
    progress('低预算 · 保形简化边界');mesh=simplifyBoundaries(mesh,target,scale,report);
    if(profile){
      progress('参考图约束 · 保留分区边界并整理四边面');
      const G=(typeof createContourGuidedLow==='function'?createContourGuidedLow:require('./guided-low.js'))(E);
      mesh=G.reduce(mesh,target,profile,E.bounds(source));
    }else{
    progress('低预算 · 按目标面数减面');mesh=E.fastQEM(mesh,target,scale,{cosLimit:.05,maxError:.06,areaPower:.5,positionRegularization:.1});
    if(mesh.faces.length>target)mesh=E.fastQEM(mesh,target,scale,{cosLimit:-.1,maxError:.12});
    mesh=E.orient(mesh);
    // 近共面的凸三角对合成真实四边面；不移动顶点，三角预算不变，也不跨越明显折角。
    const paired=E.pairQuads(mesh,1),pairedHealth=E.audit(paired);
    if(pairedHealth.valid&&pairedHealth.triangles===mesh.faces.length)mesh=paired;
    }
    const health=E.audit(mesh);
    if(!health.valid||health.triangles>target)throw Error(`细节归并后仍需要 ${health.triangles} 个三角面，目标为 ${target}；未输出超预算模型。`);
    if(E.fingerprint(source)!==signature)throw Error('低预算处理意外修改了源件。');
    report.audit=health;report.error=E.measure(source,mesh);
    if(report.error.p95Relative>.04||report.error.maxRelative>.08){const error=Error('低预算候选的形体偏差过大，未输出。');error.report=report;throw error;}
    mesh.lowBudgetReport=report;mesh.method='预算驱动细节归并与边界保形减面';return mesh;
  }
  return {generate};
}
if(typeof module!=='undefined')module.exports=createContourLowBudget;
