/* 通用 CSI 结构分区与结构保留分块省面：优先沿用原生面积+曲率边界，分区不足时以纯几何折痕/法向聚类补位，不依赖原高模密度。 */
function createContourCSIPartition(E){
  'use strict';
  const {sub,dot,unit,key,topology,frame,fingerprint,simplify,matchQuads,orient,audit}=E;

  /**
   * 在阻断边集合 barrierEdges 的约束下，对面邻接图执行连通分组。
   */
  function floodFillGroups(mesh,t,barrierEdges){
    const n=mesh.faces.length;
    const groups=new Int32Array(n).fill(-1);
    let count=0;
    for(let start=0;start<n;start++){
      if(groups[start]>=0)continue;
      const queue=[start];
      groups[start]=count;
      for(let q=0;q<queue.length;q++){
        const fi=queue[q],f=mesh.faces[fi];
        for(let j=0;j<f.length;j++){
          const ek=key(f[j],f[(j+1)%f.length]);
          if(barrierEdges.has(ek))continue;
          const e=t.edges.get(ek);
          if(!e)continue;
          for(const other of e.faces){
            if(groups[other]<0){
              groups[other]=count;
              queue.push(other);
            }
          }
        }
      }
      count++;
    }
    return {groups:Array.from(groups),groupCount:count};
  }

  /**
   * 按主方向框架的 6 个正交法向方向做几何区域划分（用于光滑无硬边的有机体/圆环/球体）。
   */
  function clusterByPrincipalNormals(mesh,t){
    const f=frame(mesh);
    const dirs=[
      f.axes[0],f.axes[0].map(v=>-v),
      f.axes[1],f.axes[1].map(v=>-v),
      f.axes[2],f.axes[2].map(v=>-v)
    ];
    let labels=mesh.faces.map((_,fi)=>{
      const n=t.data[fi].normal;
      let best=0,bestDot=-Infinity;
      for(let k=0;k<dirs.length;k++){
        const s=dot(n,dirs[k]);
        if(s>bestDot){bestDot=s;best=k;}
      }
      return best;
    });
    // 多数投票平滑边界，消除锯齿状交界边
    for(let pass=0;pass<3;pass++){
      const next=labels.slice();
      for(let fi=0;fi<mesh.faces.length;fi++){
        const adj=t.adj[fi];
        if(adj.length<2)continue;
        const votes=new Map();
        votes.set(labels[fi],t.data[fi].area*0.6);
        for(const nb of adj){
          votes.set(labels[nb],(votes.get(labels[nb])||0)+t.data[nb].area);
        }
        let best=labels[fi],bestW=-1;
        for(const [lbl,w] of votes){
          if(w>bestW){bestW=w;best=lbl;}
        }
        next[fi]=best;
      }
      labels=next;
    }
    return labels;
  }

  /**
   * 吸收面积过小的零散孤立分区（< 总面积 1.5%），避免产生无意义的碎块边界。
   */
  function absorbTinyRegions(mesh,t,rawGroups,minAreaRatio=0.015){
    let groups=rawGroups.slice();
    const totalArea=t.data.reduce((s,d)=>s+d.area,0)||1;
    for(let pass=0;pass<4;pass++){
      const barrier=new Set();
      for(const [ek,e] of t.edges){
        if(e.faces.length===2&&groups[e.faces[0]]!==groups[e.faces[1]])barrier.add(ek);
      }
      const comp=floodFillGroups(mesh,t,barrier);
      groups=comp.groups;
      if(comp.groupCount<=2)break;
      const compArea=new Float64Array(comp.groupCount);
      const compFaces=Array.from({length:comp.groupCount},()=>[]);
      for(let fi=0;fi<mesh.faces.length;fi++){
        compArea[groups[fi]]+=t.data[fi].area;
        compFaces[groups[fi]].push(fi);
      }
      let mergedAny=false;
      for(let g=0;g<comp.groupCount;g++){
        if(compArea[g]/totalArea>=minAreaRatio)continue;
        const borderLen=new Map();
        for(const fi of compFaces[g]){
          const f=mesh.faces[fi];
          for(let j=0;j<f.length;j++){
            const a=f[j],b=f[(j+1)%f.length],e=t.edges.get(key(a,b));
            if(!e||e.faces.length!==2)continue;
            const other=e.faces[0]===fi?e.faces[1]:e.faces[0];
            const og=groups[other];
            if(og===g)continue;
            borderLen.set(og,(borderLen.get(og)||0)+E.dist(mesh.vertices[a],mesh.vertices[b]));
          }
        }
        let target=-1,bestL=-1;
        for(const [og,l] of borderLen){
          if(l>bestL){bestL=l;target=og;}
        }
        if(target>=0){
          for(const fi of compFaces[g])groups[fi]=target;
          mergedAny=true;
        }
      }
      if(!mergedAny)break;
    }
    const finalBarrier=new Set();
    for(const [ek,e] of t.edges){
      if(e.faces.length===2&&groups[e.faces[0]]!==groups[e.faces[1]])finalBarrier.add(ek);
    }
    return floodFillGroups(mesh,t,finalBarrier);
  }

  /**
   * 双策略通用结构分区：优先沿用原版面积+曲率差；当分区不足时自动切换几何折痕/法向聚类分区。
   */
  function detectUniversalBoundary(shellMesh,options={},progress=()=>{}){
    let native=null;
    try{
      native=E.detect(shellMesh,options,progress);
    }catch{
      native=null;
    }
    const mid=native?.levels?.[2];
    if(mid&&mid.groupCount>=2&&mid.accepted.length>=6){
      return {
        boundary:native,
        mode:'native-area-curvature',
        groups:mid.groups,
        accepted:mid.accepted,
        groupCount:mid.groupCount
      };
    }

    progress('均匀高模几何结构分区（折痕与法向聚类）');
    const t=topology(shellMesh);
    const creaseAngle=options.creaseAngle??35;
    const creaseCos=Math.cos(creaseAngle*Math.PI/180);
    const creaseEdges=new Set();
    for(const [ek,e] of t.edges){
      if(e.faces.length===2&&dot(t.data[e.faces[0]].normal,t.data[e.faces[1]].normal)<creaseCos){
        creaseEdges.add(ek);
      }
    }

    let parted=floodFillGroups(shellMesh,t,creaseEdges);
    let mode='geometric-crease';
    if(parted.groupCount<2){
      const clustered=clusterByPrincipalNormals(shellMesh,t);
      parted=absorbTinyRegions(shellMesh,t,clustered,0.015);
      mode='geometric-normal-cluster';
    }else if(parted.groupCount>24){
      parted=absorbTinyRegions(shellMesh,t,parted.groups,0.01);
    }

    const accepted=[];
    for(const [ek,e] of t.edges){
      if(e.faces.length===2&&parted.groups[e.faces[0]]!==parted.groups[e.faces[1]]){
        accepted.push(ek);
      }
    }
    const emptyGroups=Array(shellMesh.faces.length).fill(0);
    const emptyLevel=div=>({division:div,accepted:[],unknown:[],metrics:{},groups:emptyGroups,groupCount:1});
    const levelObj={
      division:16,
      accepted,
      unknown:[],
      metrics:{},
      groups:parted.groups,
      groupCount:parted.groupCount
    };
    // csiLow 仅消费中档（scales[2]），其余三档置空避免 analyzeBoundaryGuides 重复四倍拟合曲线。
    const synthetic={
      levels:[emptyLevel(1),emptyLevel(4),levelObj,emptyLevel(64)],
      curvature:native?.curvature||shellMesh.faces.map(()=>0),
      sourceFingerprint:fingerprint(shellMesh),
      candidateCount:accepted.length,
      visits:0,
      geometricFallback:true,
      rule:`通用几何结构分区(${mode})；不依赖原高模面面积比`
    };
    return {
      boundary:synthetic,
      mode,
      groups:parted.groups,
      accepted,
      groupCount:parted.groupCount
    };
  }

  /**
   * 识别结构边界交汇角点（≥3 条边界边交汇或明显转折点）与开放边界角点，供分块 QEM 锁定。
   */
  function detectJunctionKeys(mesh,boundaryEdges,creaseAngle=35){
    const adj=new Map();
    for(const ek of boundaryEdges){
      const [a,b]=ek.split(':').map(Number);
      if(!adj.has(a))adj.set(a,[]);
      if(!adj.has(b))adj.set(b,[]);
      adj.get(a).push(b);
      adj.get(b).push(a);
    }
    const cosLimit=Math.cos(creaseAngle*Math.PI/180);
    const locked=[];
    for(const [v,nbrs] of adj){
      if(nbrs.length!==2){
        locked.push(key(v,v));
        continue;
      }
      const d1=unit(sub(mesh.vertices[nbrs[0]],mesh.vertices[v]));
      const d2=unit(sub(mesh.vertices[nbrs[1]],mesh.vertices[v]));
      if(dot(d1,d2)>-cosLimit)locked.push(key(v,v));
    }
    return locked;
  }

  /**
   * 结构保留的分块省面回退：保持分区边界与棱线，在各分区内部做大面省面 QEM，并仅在同分区内合并凸四边面。
   */
  function structuredPatchSimplify(shellMesh,groups,boundaryEdges,targetTris,options={}){
    const creaseAngle=options.creaseAngle??35;
    const lockedKeys=detectJunctionKeys(shellMesh,boundaryEdges,creaseAngle);
    const simplified=simplify(shellMesh,targetTris,lockedKeys,{
      faceGroups:groups,
      seamWeight:3.0,
      normalLimit:65,
      maxError:0.08
    });
    const outGroups=simplified.faceSources.map(srcIdx=>groups[srcIdx]??0);
    const canPair=(a,b)=>outGroups[a]===outGroups[b];
    const quadMixed=matchQuads(simplified,Math.min(45,creaseAngle+5),4.5,canPair);
    const finalGroups=(quadMixed.faceSources||[]).map(srcIdx=>groups[srcIdx]??0);
    const oriented=orient(quadMixed);
    oriented.csiPatchGroups=finalGroups.length===oriented.faces.length?finalGroups:undefined;
    oriented.method='通用CSI结构分区 · 大面省面与同区四边合并';
    return oriented;
  }

  return {detectUniversalBoundary,structuredPatchSimplify};
}
if(typeof module!=='undefined')module.exports=createContourCSIPartition;
