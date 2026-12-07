/* 通用网格工作副本清洗与多壳体隔离：支持焊接、去退化、非流形拆分与容错定向，原输入只读。 */
function createContourUniversalRepair(E){
  'use strict';
  const {add,sub,cross,dot,len,key,bounds,faceData,topology,audit}=E;

  /**
   * 压缩并重排顶点索引，移除未被引用的孤立顶点。
   */
  function compactMesh(vertices,faces){
    const remap=new Int32Array(vertices.length).fill(-1);
    const outV=[],outF=[];
    for(const f of faces){
      const next=[];
      for(const id of f){
        if(remap[id]<0){
          remap[id]=outV.length;
          outV.push(vertices[id].slice());
        }
        next.push(remap[id]);
      }
      outF.push(next);
    }
    return {vertices:outV,faces:outF};
  }

  /**
   * 计算三角面两倍面积平方，用于快速退化面判定与排序。
   */
  function doubleAreaSq(vertices,f){
    const a=vertices[f[0]],b=vertices[f[1]],c=vertices[f[2]];
    const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2];
    const vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    const nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
    return nx*nx+ny*ny+nz*nz;
  }

  /**
   * 将任意多边形网格安全转换为三角网格工作副本。
   */
  function toTriangleCopy(rawMesh){
    try{
      const tri=E.triangulate(rawMesh);
      return {vertices:tri.vertices.map(p=>p.slice()),faces:tri.faces.map(f=>f.slice())};
    }catch{
      const vertices=rawMesh.vertices.map(p=>p.slice());
      const faces=[];
      for(const f of rawMesh.faces){
        if(f.length===3)faces.push(f.slice());
        else if(f.length>3){
          for(let i=1;i<f.length-1;i++)faces.push([f[0],f[i],f[i+1]]);
        }
      }
      return {vertices,faces};
    }
  }

  /**
   * 按包围盒极小容差焊接空间重合顶点，并剔除退化面与重复三角面。
   */
  function weldAndDeduplicate(vertices,faces,weldEps,areaEpsSq,report){
    const map=new Map();
    const remap=new Int32Array(vertices.length);
    const weldedV=[];
    const inv=weldEps>0?1/weldEps:0;
    for(let i=0;i<vertices.length;i++){
      const p=vertices[i];
      if(!p||p.length!==3||!p.every(Number.isFinite)){
        remap[i]=-1;
        report.droppedInvalidVertices++;
        continue;
      }
      const cellKey=inv>0
        ?`${Math.round(p[0]*inv)}:${Math.round(p[1]*inv)}:${Math.round(p[2]*inv)}`
        :`${p[0]}:${p[1]}:${p[2]}`;
      if(map.has(cellKey)){
        remap[i]=map.get(cellKey);
        report.weldedVertices++;
      }else{
        const id=weldedV.length;
        map.set(cellKey,id);
        remap[i]=id;
        weldedV.push(p.slice());
      }
    }
    const seen=new Set();
    const outF=[];
    for(const f of faces){
      const a=remap[f[0]],b=remap[f[1]],c=remap[f[2]];
      if(a<0||b<0||c<0||a===b||b===c||c===a){
        report.removedDegenerateFaces++;
        continue;
      }
      const tri=[a,b,c];
      if(doubleAreaSq(weldedV,tri)<=areaEpsSq){
        report.removedDegenerateFaces++;
        continue;
      }
      const m0=Math.min(a,b,c),m2=Math.max(a,b,c),m1=a+b+c-m0-m2;
      const sig=`${m0}:${m1}:${m2}`;
      if(seen.has(sig)){
        report.removedDuplicateFaces++;
        continue;
      }
      seen.add(sig);
      outF.push(tri);
    }
    return compactMesh(weldedV,outF);
  }

  /**
   * 剥离非流形边多余面：当一条无向边被超过 2 个面共享时，按面积降序保留前 2 个面。
   */
  function pruneNonManifoldEdges(mesh,report){
    const edgeFaces=new Map();
    const areas=mesh.faces.map(f=>doubleAreaSq(mesh.vertices,f));
    for(let fi=0;fi<mesh.faces.length;fi++){
      const f=mesh.faces[fi];
      for(let j=0;j<3;j++){
        const k=key(f[j],f[(j+1)%3]);
        let list=edgeFaces.get(k);
        if(!list){list=[];edgeFaces.set(k,list);}
        list.push(fi);
      }
    }
    const drop=new Uint8Array(mesh.faces.length);
    for(const list of edgeFaces.values()){
      if(list.length<=2)continue;
      const sorted=list.slice().sort((i,j)=>areas[j]-areas[i]);
      for(let k=2;k<sorted.length;k++){
        if(!drop[sorted[k]]){
          drop[sorted[k]]=1;
          report.droppedNonManifoldFaces++;
        }
      }
    }
    if(report.droppedNonManifoldFaces===0)return mesh;
    return compactMesh(mesh.vertices,mesh.faces.filter((_,i)=>!drop[i]));
  }

  /**
   * 拆分非流形顶点扇：若同一顶点的邻接面不连通或存在超过 2 条边界边，按面扇复制为独立顶点。
   */
  function splitNonManifoldVertices(mesh,report){
    const vertices=mesh.vertices.map(p=>p.slice());
    const faces=mesh.faces.map(f=>f.slice());
    const t=topology({vertices,faces});
    const origCount=vertices.length;
    for(let v=0;v<origCount;v++){
      const inc=t.incident[v];
      if(!inc.length)continue;
      const remaining=new Set(inc);
      let fanIndex=0;
      while(remaining.size){
        const root=remaining.values().next().value;
        const queue=[root];
        remaining.delete(root);
        for(let q=0;q<queue.length;q++){
          const fi=queue[q];
          const f=mesh.faces[fi];
          const idx=f.indexOf(v);
          const nbrs=[f[(idx+1)%f.length],f[(idx+f.length-1)%f.length]];
          for(const w of nbrs){
            const e=t.edges.get(key(v,w));
            if(!e||e.faces.length>2)continue;
            for(const next of e.faces){
              if(remaining.delete(next))queue.push(next);
            }
          }
        }
        if(fanIndex++===0)continue;
        const nextId=vertices.length;
        vertices.push(vertices[v].slice());
        report.splitNonManifoldVertices++;
        for(const fi of queue){
          const pos=faces[fi].indexOf(v);
          if(pos>=0)faces[fi][pos]=nextId;
        }
      }
    }
    return compactMesh(vertices,faces);
  }

  /**
   * 沿定向冲突边拆开拓扑缝隙，避免不可定向局部导致整个模型处理中断。
   */
  function splitConflictSeams(mesh,conflictEdgeKeys,report){
    const vertices=mesh.vertices.map(p=>p.slice());
    const faces=mesh.faces.map(f=>f.slice());
    const t=topology({vertices,faces});
    const conflictVerts=new Set();
    for(const ek of conflictEdgeKeys){
      const e=t.edges.get(ek);
      if(!e)continue;
      conflictVerts.add(e.a);
      conflictVerts.add(e.b);
    }
    // 仅在冲突边阻断邻接后按连通面扇拆分相关顶点
    for(const v of conflictVerts){
      const inc=t.incident[v];
      if(inc.length<=1)continue;
      const remaining=new Set(inc);
      let fan=0;
      while(remaining.size){
        const root=remaining.values().next().value;
        const queue=[root];
        remaining.delete(root);
        for(let q=0;q<queue.length;q++){
          const fi=queue[q];
          const f=mesh.faces[fi];
          const idx=f.indexOf(v);
          const nbrs=[f[(idx+1)%f.length],f[(idx+f.length-1)%f.length]];
          for(const w of nbrs){
            const ek=key(v,w);
            if(conflictEdgeKeys.has(ek))continue;
            const e=t.edges.get(ek);
            if(!e||e.faces.length!==2)continue;
            for(const next of e.faces){
              if(remaining.delete(next))queue.push(next);
            }
          }
        }
        if(fan++===0)continue;
        const nextId=vertices.length;
        vertices.push(vertices[v].slice());
        report.splitSeamVertices++;
        for(const fi of queue){
          const pos=faces[fi].indexOf(v);
          if(pos>=0)faces[fi][pos]=nextId;
        }
      }
    }
    return compactMesh(vertices,faces);
  }

  /**
   * 对单个连通壳体执行容错定向：若遇不可定向环，切开冲突边后重新定向；闭合壳体统一法线朝外。
   */
  function orientShell(shellMesh,report){
    let current=shellMesh;
    let cutCount=0;
    for(let attempt=0;attempt<4;attempt++){
      const t=topology(current);
      const flips=new Int8Array(current.faces.length).fill(-1);
      const conflicts=new Set();
      for(let start=0;start<current.faces.length;start++){
        if(flips[start]>=0)continue;
        const queue=[start];
        flips[start]=0;
        for(let q=0;q<queue.length;q++){
          const fi=queue[q];
          const f=current.faces[fi];
          for(let j=0;j<f.length;j++){
            const a=f[j],b=f[(j+1)%f.length];
            const ek=key(a,b);
            const e=t.edges.get(ek);
            if(!e||e.faces.length!==2)continue;
            const other=e.faces[0]===fi?e.faces[1]:e.faces[0];
            const of=current.faces[other];
            const k=of.indexOf(a);
            const sameDir=of[(k+1)%of.length]===b;
            const want=flips[fi]^(sameDir?1:0);
            if(flips[other]<0){
              flips[other]=want;
              queue.push(other);
            }else if(flips[other]!==want){
              conflicts.add(ek);
            }
          }
        }
      }
      if(!conflicts.size){
        const orientedFaces=current.faces.map((f,i)=>flips[i]?f.slice().reverse():f.slice());
        const oriented={vertices:current.vertices.map(p=>p.slice()),faces:orientedFaces};
        const h=audit(oriented);
        if(h.boundaryEdges===0&&h.volume<0){
          oriented.faces=oriented.faces.map(f=>f.slice().reverse());
        }
        return {mesh:oriented,cutEdges:cutCount};
      }
      cutCount+=conflicts.size;
      report.cutOrientationConflictEdges+=conflicts.size;
      current=splitConflictSeams(current,conflicts,report);
      current=splitNonManifoldVertices(current,report);
    }
    // 兜底：若极端自缠绕仍未完全收敛，移除冲突较多的极少数面后定向
    const fallback=E.orient(current);
    return {mesh:fallback,cutEdges:cutCount};
  }

  /**
   * 按共享边邻接拆分连通壳体，并在每个壳体内部完成容错定向与审计。
   */
  function repairAndSplit(rawMesh,options={}){
    const report={
      inputVertices:rawMesh.vertices.length,
      inputFaces:rawMesh.faces.length,
      droppedInvalidVertices:0,
      weldedVertices:0,
      removedDegenerateFaces:0,
      removedDuplicateFaces:0,
      droppedNonManifoldFaces:0,
      splitNonManifoldVertices:0,
      cutOrientationConflictEdges:0,
      splitSeamVertices:0,
      shellCount:0
    };
    const tri=toTriangleCopy(rawMesh);
    const diag=bounds(tri).diagonal;
    if(!(diag>1e-12))throw Error('输入网格包围盒尺寸为零，无法清洗。');
    const weldEps=diag*(options.weldTolerance??1e-6);
    const areaEpsSq=(diag*diag*1e-14)**2;

    let mesh=weldAndDeduplicate(tri.vertices,tri.faces,weldEps,areaEpsSq,report);
    mesh=pruneNonManifoldEdges(mesh,report);
    mesh=splitNonManifoldVertices(mesh,report);

    const t=topology(mesh);
    const visited=new Uint8Array(mesh.faces.length);
    const shells=[];
    for(let start=0;start<mesh.faces.length;start++){
      if(visited[start])continue;
      const queue=[start];
      visited[start]=1;
      for(let q=0;q<queue.length;q++){
        const fi=queue[q];
        for(const next of t.adj[fi]){
          if(!visited[next]){
            visited[next]=1;
            queue.push(next);
          }
        }
      }
      const subFaces=queue.map(fi=>mesh.faces[fi]);
      const sub=compactMesh(mesh.vertices,subFaces);
      if(sub.faces.length<1)continue;
      const oriented=orientShell(sub,report);
      const h=audit(oriented.mesh);
      if(!h.valid||h.faces===0)continue;
      shells.push({
        mesh:oriented.mesh,
        area:h.area,
        audit:h,
        cutEdges:oriented.cutEdges
      });
    }
    if(!shells.length)throw Error('通用清洗后未保留有效流形壳体，请检查输入网格。');
    shells.sort((a,b)=>b.area-a.area);
    report.shellCount=shells.length;
    return {shells,report};
  }

  /**
   * 合并多个独立重拓扑后的壳体网格，不跨壳焊接顶点。
   */
  function mergeShells(shellMeshes){
    const vertices=[];
    const faces=[];
    for(const m of shellMeshes){
      const offset=vertices.length;
      for(const p of m.vertices)vertices.push(p.slice());
      for(const f of m.faces)faces.push(f.map(id=>id+offset));
    }
    return {vertices,faces};
  }

  return {repairAndSplit,mergeShells,compactMesh};
}
if(typeof module!=='undefined')module.exports=createContourUniversalRepair;
