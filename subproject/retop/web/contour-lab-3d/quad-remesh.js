/* 纯 JS 零依赖通用方向场全四边重拓扑引擎：4-RoSy 方向场 + 4-PoSy 位置场 + 方向场感知四边提取 + BVH 回投贴面。 */
function createContourQuadRemesh(E){
  'use strict';
  const {add,sub,mul,dot,cross,len,unit,dist,clamp,key,bounds,faceData,topology,audit,orient,fastQEM,matchQuads}=E;

  /**
   * 构建原壳体三角面 BVH，支持快速最近点及相容法向投影查询。
   */
  function buildSurfaceBVH(mesh){
    const tri=mesh.faces.every(f=>f.length===3)?mesh:E.triangulate(mesh);
    const items=tri.faces.map(f=>{
      const a=tri.vertices[f[0]],b=tri.vertices[f[1]],c=tri.vertices[f[2]];
      const n=unit(cross(sub(b,a),sub(c,a)));
      return {
        a,b,c,n,
        lo:[Math.min(a[0],b[0],c[0]),Math.min(a[1],b[1],c[1]),Math.min(a[2],b[2],c[2])],
        hi:[Math.max(a[0],b[0],c[0]),Math.max(a[1],b[1],c[1]),Math.max(a[2],b[2],c[2])]
      };
    });
    function buildNode(list){
      const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
      for(const t of list){
        for(let k=0;k<3;k++){
          if(t.lo[k]<lo[k])lo[k]=t.lo[k];
          if(t.hi[k]>hi[k])hi[k]=t.hi[k];
        }
      }
      if(list.length<=8)return {lo,hi,items:list};
      const axis=(hi[0]-lo[0]>=hi[1]-lo[1]&&hi[0]-lo[0]>=hi[2]-lo[2])?0:((hi[1]-lo[1]>=hi[2]-lo[2])?1:2);
      list.sort((u,v)=>(u.lo[axis]+u.hi[axis])-(v.lo[axis]+v.hi[axis]));
      const mid=list.length>>1;
      return {lo,hi,left:buildNode(list.slice(0,mid)),right:buildNode(list.slice(mid))};
    }
    const root=buildNode(items);
    const boxDistSq=(p,node)=>{
      let d=0;
      for(let k=0;k<3;k++){
        const v=p[k]<node.lo[k]?node.lo[k]-p[k]:(p[k]>node.hi[k]?p[k]-node.hi[k]:0);
        d+=v*v;
      }
      return d;
    };
    function closestPointOnTri(p,t){
      const {a,b,c}=t;
      const ab=sub(b,a),ac=sub(c,a),ap=sub(p,a);
      const d1=dot(ab,ap),d2=dot(ac,ap);
      if(d1<=0&&d2<=0)return a;
      const bp=sub(p,b),d3=dot(ab,bp),d4=dot(ac,bp);
      if(d3>=0&&d4<=d3)return b;
      const vc=d1*d4-d3*d2;
      if(vc<=0&&d1>=0&&d3<=0){
        const v=d1/(d1-d3);
        return add(a,mul(ab,v));
      }
      const cp=sub(p,c),d5=dot(ab,cp),d6=dot(ac,cp);
      if(d6>=0&&d5<=d6)return c;
      const vb=d5*d2-d1*d6;
      if(vb<=0&&d2>=0&&d6<=0){
        const w=d2/(d2-d6);
        return add(a,mul(ac,w));
      }
      const va=d3*d6-d5*d4;
      if(va<=0&&(d4-d3)>=0&&(d5-d6)>=0){
        const w=(d4-d3)/((d4-d3)+(d5-d6));
        return add(b,mul(sub(c,b),w));
      }
      const denom=1/(va+vb+vc);
      const v=vb*denom,w=vc*denom;
      return add(a,add(mul(ab,v),mul(ac,w)));
    }
    function project(p,refNormal=null){
      let bestDistSq=Infinity,bestPoint=p,bestNormal=refNormal;
      const stack=[{node:root,d:boxDistSq(p,root)}];
      while(stack.length){
        const {node,d}=stack.pop();
        if(d>bestDistSq)continue;
        if(node.items){
          for(const item of node.items){
            const q=closestPointOnTri(p,item);
            const dx=p[0]-q[0],dy=p[1]-q[1],dz=p[2]-q[2];
            let dSq=dx*dx+dy*dy+dz*dz;
            // 若提供参考法线，对背向三角面施加轻度惩罚，避免薄壳穿到背面
            if(refNormal&&dot(refNormal,item.n)<-0.2)dSq*=4.0;
            if(dSq<bestDistSq){
              bestDistSq=dSq;
              bestPoint=q;
              bestNormal=item.n;
            }
          }
        }else{
          const dl=boxDistSq(p,node.left),dr=boxDistSq(p,node.right);
          if(dl<dr){
            if(dr<=bestDistSq)stack.push({node:node.right,d:dr});
            if(dl<=bestDistSq)stack.push({node:node.left,d:dl});
          }else{
            if(dl<=bestDistSq)stack.push({node:node.left,d:dl});
            if(dr<=bestDistSq)stack.push({node:node.right,d:dr});
          }
        }
      }
      return {point:bestPoint.slice(),normal:bestNormal,distance:Math.sqrt(bestDistSq)};
    }
    return {project};
  }

  /**
   * 均匀细化过长边，保证进入场求解前工作网格的采样密度足以支撑目标步长。
   */
  function refineLongEdges(mesh,maxEdgeLen,maxFaces){
    let vertices=mesh.vertices.map(p=>p.slice());
    let faces=mesh.faces.map(f=>f.slice());
    for(let pass=0;pass<6;pass++){
      if(faces.length>=maxFaces)break;
      const edgeMid=new Map();
      let splitCount=0;
      const maxSq=maxEdgeLen*maxEdgeLen;
      for(const f of faces){
        for(let j=0;j<3;j++){
          const a=f[j],b=f[(j+1)%3];
          const pa=vertices[a],pb=vertices[b];
          const dSq=(pa[0]-pb[0])**2+(pa[1]-pb[1])**2+(pa[2]-pb[2])**2;
          if(dSq>maxSq){
            const ek=key(a,b);
            if(!edgeMid.has(ek)){
              edgeMid.set(ek,vertices.length);
              vertices.push([(pa[0]+pb[0])*0.5,(pa[1]+pb[1])*0.5,(pa[2]+pb[2])*0.5]);
              splitCount++;
            }
          }
        }
      }
      if(!splitCount)break;
      const nextFaces=[];
      for(const f of faces){
        const [v0,v1,v2]=f;
        const m01=edgeMid.get(key(v0,v1));
        const m12=edgeMid.get(key(v1,v2));
        const m20=edgeMid.get(key(v2,v0));
        const bits=(m01!==undefined?1:0)|(m12!==undefined?2:0)|(m20!==undefined?4:0);
        if(bits===0){
          nextFaces.push(f);
        }else if(bits===7){
          nextFaces.push([v0,m01,m20],[v1,m12,m01],[v2,m20,m12],[m01,m12,m20]);
        }else if(bits===1){
          nextFaces.push([v0,m01,v2],[m01,v1,v2]);
        }else if(bits===2){
          nextFaces.push([v0,v1,m12],[v0,m12,v2]);
        }else if(bits===4){
          nextFaces.push([v0,v1,m20],[m20,v1,v2]);
        }else if(bits===3){
          nextFaces.push([v1,m12,m01],[v0,m01,m12],[v0,m12,v2]);
        }else if(bits===6){
          nextFaces.push([v2,m20,m12],[v0,v1,m12],[v0,m12,m20]);
        }else{
          nextFaces.push([v0,m01,m20],[m01,v1,v2],[m01,v2,m20]);
        }
      }
      faces=nextFaces;
    }
    return {vertices,faces};
  }

  /**
   * 计算顶点面积加权法线、邻接表、硬边与开放边界特征。
   */
  function analyzeWorkingMesh(mesh,creaseAngleDeg){
    const V=mesh.vertices.length;
    const t=topology(mesh);
    const vNormals=Array.from({length:V},()=>[0,0,0]);
    const neighbors=Array.from({length:V},()=>new Set());
    for(let fi=0;fi<mesh.faces.length;fi++){
      const f=mesh.faces[fi],d=t.data[fi];
      for(let j=0;j<f.length;j++){
        const a=f[j],b=f[(j+1)%f.length];
        vNormals[a][0]+=d.normal[0]*d.area;
        vNormals[a][1]+=d.normal[1]*d.area;
        vNormals[a][2]+=d.normal[2]*d.area;
        neighbors[a].add(b);
        neighbors[b].add(a);
      }
    }
    for(let i=0;i<V;i++){
      vNormals[i]=len(vNormals[i])>1e-12?unit(vNormals[i]):[0,0,1];
    }

    const creaseCos=Math.cos(creaseAngleDeg*Math.PI/180);
    const featureEdges=new Set();
    const boundaryVerts=new Uint8Array(V);
    const creaseVerts=new Uint8Array(V);
    const featureAdj=Array.from({length:V},()=>[]);

    for(const [ek,e] of t.edges){
      let isFeature=false;
      if(e.faces.length===1){
        isFeature=true;
        boundaryVerts[e.a]=1;
        boundaryVerts[e.b]=1;
      }else if(e.faces.length===2){
        const c=dot(t.data[e.faces[0]].normal,t.data[e.faces[1]].normal);
        if(c<creaseCos){
          isFeature=true;
          creaseVerts[e.a]=1;
          creaseVerts[e.b]=1;
        }
      }
      if(isFeature){
        featureEdges.add(ek);
        featureAdj[e.a].push(e.b);
        featureAdj[e.b].push(e.a);
      }
    }

    const isCorner=new Uint8Array(V);
    const lockedDir=new Uint8Array(V);
    const featureDir=Array.from({length:V},()=>null);

    for(let i=0;i<V;i++){
      const adj=featureAdj[i];
      if(!adj.length)continue;
      if(adj.length!==2){
        isCorner[i]=1;
        const d=sub(mesh.vertices[adj[0]],mesh.vertices[i]);
        const proj=sub(d,mul(vNormals[i],dot(d,vNormals[i])));
        if(len(proj)>1e-12){
          featureDir[i]=unit(proj);
          lockedDir[i]=1;
        }
        continue;
      }
      const d1=unit(sub(mesh.vertices[adj[0]],mesh.vertices[i]));
      const d2=unit(sub(mesh.vertices[adj[1]],mesh.vertices[i]));
      // 两条特征边折角较大时标记为结构角点
      if(dot(d1,d2)>-creaseCos){
        isCorner[i]=1;
      }
      const tan=sub(d2,d1);
      const proj=sub(tan,mul(vNormals[i],dot(tan,vNormals[i])));
      if(len(proj)>1e-12){
        featureDir[i]=unit(proj);
        lockedDir[i]=1;
      }
    }

    return {
      topology:t,
      vNormals,
      neighbors:neighbors.map(s=>[...s]),
      featureEdges,
      boundaryVerts,
      creaseVerts,
      isCorner,
      lockedDir,
      featureDir
    };
  }

  /**
   * 给定法线，构造一个稳定的切平面单位向量。
   */
  function anyTangent(n){
    const axis=Math.abs(n[0])<0.85?[1,0,0]:[0,1,0];
    return unit(cross(n,axis));
  }

  /**
   * 4-RoSy 对称匹配：将邻接方向 oU 投影到目标法线 nV 的切平面，并选出 4 重旋转中与 oV 最接近的方向。
   */
  function matchRoSy4(oU,nU,oV,nV){
    const tU=cross(nU,oU);
    const candidates=[oU,tU,mul(oU,-1),mul(tU,-1)];
    let best=oV,bestDot=-Infinity;
    for(const c of candidates){
      const proj=sub(c,mul(nV,dot(c,nV)));
      const l=len(proj);
      if(l<1e-12)continue;
      const u=mul(proj,1/l);
      const s=dot(u,oV);
      if(s>bestDot){
        bestDot=s;
        best=u;
      }
    }
    return best;
  }

  /**
   * 求解外在 4-RoSy 方向场：特征边与边界锁定切向，内部顶点经 Gauss-Seidel 平滑对齐。
   */
  function solveOrientationField(mesh,info,iterations=16){
    const V=mesh.vertices.length;
    const {vNormals,neighbors,lockedDir,featureDir}=info;
    const orientField=Array.from({length:V},(_,i)=>{
      if(lockedDir[i]&&featureDir[i])return featureDir[i].slice();
      return anyTangent(vNormals[i]);
    });

    for(let iter=0;iter<iterations;iter++){
      for(let i=0;i<V;i++){
        if(lockedDir[i])continue;
        const ni=vNormals[i],oi=orientField[i];
        let sx=0,sy=0,sz=0;
        const nbrs=neighbors[i];
        for(let k=0;k<nbrs.length;k++){
          const j=nbrs[k];
          const matched=matchRoSy4(orientField[j],vNormals[j],oi,ni);
          const w=lockedDir[j]?4.0:1.0;
          sx+=matched[0]*w;
          sy+=matched[1]*w;
          sz+=matched[2]*w;
        }
        const sum=[sx,sy,sz];
        const proj=sub(sum,mul(ni,dot(sum,ni)));
        if(len(proj)>1e-12)orientField[i]=unit(proj);
      }
    }
    return orientField;
  }

  /**
   * 4-PoSy 位置场对齐：在局部 4-RoSy 正交格架中计算邻接格点最接近当前格点的整数偏移位置。
   */
  function matchPoSy4(pU,oU,nU,pV,scale){
    const tU=cross(nU,oU);
    const diff=sub(pV,pU);
    const ku=Math.round(dot(diff,oU)/scale);
    const kv=Math.round(dot(diff,tU)/scale);
    return add(pU,add(mul(oU,ku*scale),mul(tU,kv*scale)));
  }

  /**
   * 求解外在 4-PoSy 位置场，使相邻顶点对齐到步长为 scale 的规则四边格点。
   */
  function solvePositionField(mesh,info,orientField,scale,iterations=16){
    const V=mesh.vertices.length;
    const {vNormals,neighbors,isCorner,lockedDir,featureDir}=info;
    const pos=mesh.vertices.map(p=>p.slice());
    const maxOffset=scale*0.75;

    for(let iter=0;iter<iterations;iter++){
      for(let i=0;i<V;i++){
        if(isCorner[i])continue;
        const vi=mesh.vertices[i],ni=vNormals[i],pi=pos[i];
        const nbrs=neighbors[i];
        let sx=0,sy=0,sz=0,wSum=0;
        for(let k=0;k<nbrs.length;k++){
          const j=nbrs[k];
          const aligned=matchPoSy4(pos[j],orientField[j],vNormals[j],pi,scale);
          const w=isCorner[j]?4.0:(lockedDir[j]?2.0:1.0);
          sx+=aligned[0]*w;
          sy+=aligned[1]*w;
          sz+=aligned[2]*w;
          wSum+=w;
        }
        if(wSum<=0)continue;
        let next=[sx/wSum,sy/wSum,sz/wSum];
        // 投影回当前顶点切平面
        const delta=sub(next,vi);
        next=sub(next,mul(ni,dot(delta,ni)));
        // 若在硬边或开放边界上，沿特征线切向约束
        if(lockedDir[i]&&featureDir[i]){
          const fd=featureDir[i];
          next=add(vi,mul(fd,dot(sub(next,vi),fd)));
        }
        // 限制最大漂移不超过 0.75 步长
        const off=sub(next,vi);
        const offLen=len(off);
        if(offLen>maxOffset){
          next=add(vi,mul(off,maxOffset/offLen));
        }
        pos[i]=next;
      }
    }
    return pos;
  }

  /**
   * 方向场感知的网格坍缩：沿 4-PoSy 同格点且拓扑安全的边坍缩，保留流形并产出方向场对齐的粗三角网。
   */
  function collapseToFieldGrid(mesh,info,orientField,posField,scale,targetTris){
    const V=mesh.vertices.length;
    const {vNormals,isCorner,boundaryVerts,creaseVerts}=info;
    const diag=bounds(mesh).diagonal;
    // 在 4-PoSy 对齐后的网格上，基于位置场一致性对边打分并引导 QEM 坍缩
    // 先把同一格点邻域内距离极近的边优先合并，同时用流形与法线翻转守卫确保 100% 合法拓扑
    const F=mesh.faces.length;
    const px=new Float64Array(V),py=new Float64Array(V),pz=new Float64Array(V);
    for(let i=0;i<V;i++){
      px[i]=mesh.vertices[i][0];
      py[i]=mesh.vertices[i][1];
      pz[i]=mesh.vertices[i][2];
    }
    const f0=new Int32Array(F),f1=new Int32Array(F),f2=new Int32Array(F);
    const fDead=new Uint8Array(F),vDead=new Uint8Array(V),vVer=new Int32Array(V);
    const vFaces=Array.from({length:V},()=>[]);
    for(let fi=0;fi<F;fi++){
      const [a,b,c]=mesh.faces[fi];
      f0[fi]=a;f1[fi]=b;f2[fi]=c;
      vFaces[a].push(fi);vFaces[b].push(fi);vFaces[c].push(fi);
    }

    // 计算边在 4-PoSy 意义下的合并代价：同一格点代价极低，跨格点按偏离 4-RoSy 轴向与长度惩罚
    const edgeCost=(a,b)=>{
      const gDiff=Math.hypot(px[b]-px[a],py[b]-py[a],pz[b]-pz[a])/scale;
      // 主要结构角点保持锁定，但允许极近的细碎高模折角（< 0.45 步长）以高代价归并，防止细节角点卡死预算
      if(isCorner[a]&&isCorner[b]&&gDiff>=0.45)return Infinity;
      const sameFeature=(boundaryVerts[a]===boundaryVerts[b])&&(creaseVerts[a]===creaseVerts[b]);
      const pDiff=dist(posField[a],posField[b])/scale;
      let cost=pDiff*pDiff*0.65+gDiff*gDiff*0.35;
      if(isCorner[a]&&isCorner[b])cost+=0.85;
      if(!sameFeature)cost+=0.25;
      if(gDiff>0.95)cost+=(gDiff-0.95)*2.5;
      return cost;
    };

    // 小顶堆
    const heap=[];
    const push=item=>{
      heap.push(item);
      let i=heap.length-1;
      while(i>0){
        const p=(i-1)>>1;
        if(heap[p].cost<=heap[i].cost)break;
        const tmp=heap[p];heap[p]=heap[i];heap[i]=tmp;
        i=p;
      }
    };
    const pop=()=>{
      if(!heap.length)return null;
      const top=heap[0],last=heap.pop();
      if(heap.length){
        heap[0]=last;
        let i=0;
        while(i*2+1<heap.length){
          let j=i*2+1;
          if(j+1<heap.length&&heap[j+1].cost<heap[j].cost)j++;
          if(heap[i].cost<=heap[j].cost)break;
          const tmp=heap[i];heap[i]=heap[j];heap[j]=tmp;
          i=j;
        }
      }
      return top;
    };

    const addEdge=(a,b)=>{
      if(a>b){const t=a;a=b;b=t;}
      if(vDead[a]||vDead[b])return;
      const cost=edgeCost(a,b);
      if(!Number.isFinite(cost))return;
      // 目标位置优先贴合角点/特征点，否则取位置场对齐中点
      let tx,ty,tz;
      if(isCorner[a]||(boundaryVerts[a]&&!boundaryVerts[b])||(creaseVerts[a]&&!creaseVerts[b])){
        tx=px[a];ty=py[a];tz=pz[a];
      }else if(isCorner[b]||(boundaryVerts[b]&&!boundaryVerts[a])||(creaseVerts[b]&&!creaseVerts[a])){
        tx=px[b];ty=py[b];tz=pz[b];
      }else{
        tx=(px[a]+px[b])*0.5;ty=(py[a]+py[b])*0.5;tz=(pz[a]+pz[b])*0.5;
      }
      push({a,b,av:vVer[a],bv:vVer[b],tx,ty,tz,cost});
    };

    const seenEdges=new Set();
    for(let fi=0;fi<F;fi++){
      const vs=[f0[fi],f1[fi],f2[fi]];
      for(let j=0;j<3;j++){
        const ek=key(vs[j],vs[(j+1)%3]);
        if(seenEdges.has(ek))continue;
        seenEdges.add(ek);
        addEdge(vs[j],vs[(j+1)%3]);
      }
    }

    let liveTris=F;
    const epsArea2=(diag*diag*1e-14)**2;
    const maxMove=scale*1.6;
    const nbrA=new Set(),nbrB=new Set(),futureKeys=new Set();

    while(liveTris>targetTris&&heap.length){
      const item=pop();
      const {a,b,av,bv,tx,ty,tz}=item;
      if(vDead[a]||vDead[b]||vVer[a]!==av||vVer[b]!==bv)continue;
      if(Math.hypot(tx-px[a],ty-py[a],tz-pz[a])>maxMove||Math.hypot(tx-px[b],ty-py[b],tz-pz[b])>maxMove)continue;

      const fa=vFaces[a],fb=vFaces[b];
      nbrA.clear();nbrB.clear();
      let pairCount=0;
      for(let i=0;i<fa.length;i++){
        const fi=fa[i];if(fDead[fi])continue;
        const x=f0[fi],y=f1[fi],z=f2[fi];
        if(x===b||y===b||z===b)pairCount++;
        if(x!==a)nbrA.add(x);if(y!==a)nbrA.add(y);if(z!==a)nbrA.add(z);
      }
      for(let i=0;i<fb.length;i++){
        const fi=fb[i];if(fDead[fi])continue;
        const x=f0[fi],y=f1[fi],z=f2[fi];
        if(x!==b)nbrB.add(x);if(y!==b)nbrB.add(y);if(z!==b)nbrB.add(z);
      }
      let shared=0;
      for(const v of nbrA)if(nbrB.has(v))shared++;
      // 内部边要求 link condition: pairCount===2 && shared===2；边界边要求 pairCount===1 && shared===1
      const isInteriorEdge=(pairCount===2&&shared===2);
      const isBoundaryEdge=(pairCount===1&&shared===1&&boundaryVerts[a]&&boundaryVerts[b]);
      if(!isInteriorEdge&&!isBoundaryEdge)continue;
      // 阻止两条不同边界跨内部合并成 pinch
      if(isInteriorEdge&&boundaryVerts[a]&&boundaryVerts[b])continue;

      let ok=true;
      futureKeys.clear();
      for(const list of [fa,fb]){
        for(let i=0;i<list.length;i++){
          const fi=list[i];if(fDead[fi])continue;
          const x=f0[fi],y=f1[fi],z=f2[fi];
          if((x===a||y===a||z===a)&&(x===b||y===b||z===b))continue;
          const rx=x===b?a:x,ry=y===b?a:y,rz=z===b?a:z;
          const m0=Math.min(rx,ry,rz),m2=Math.max(rx,ry,rz),m1=rx+ry+rz-m0-m2;
          const fk=`${m0}:${m1}:${m2}`;
          if(futureKeys.has(fk)){ok=false;break;}
          futureKeys.add(fk);
          const Ax=x===a||x===b?tx:px[x],Ay=x===a||x===b?ty:py[x],Az=x===a||x===b?tz:pz[x];
          const Bx=y===a||y===b?tx:px[y],By=y===a||y===b?ty:py[y],Bz=y===a||y===b?tz:pz[y];
          const Cx=z===a||z===b?tx:px[z],Cy=z===a||z===b?ty:py[z],Cz=z===a||z===b?tz:pz[z];
          const ux=Bx-Ax,uy=By-Ay,uz=Bz-Az,vx=Cx-Ax,vy=Cy-Ay,vz=Cz-Az;
          const cnx=uy*vz-uz*vy,cny=uz*vx-ux*vz,cnz=ux*vy-uy*vx,cl=Math.hypot(cnx,cny,cnz);
          if(cl*cl<epsArea2){ok=false;break;}
          const ox1=px[y]-px[x],oy1=py[y]-py[x],oz1=pz[y]-pz[x];
          const ox2=px[z]-px[x],oy2=py[z]-py[x],oz2=pz[z]-pz[x];
          const onx=oy1*oz2-oz1*oy2,ony=oz1*ox2-ox1*oz2,onz=ox1*oy2-oy1*ox2,ol=Math.hypot(onx,ony,onz);
          if((cnx*onx+cny*ony+cnz*onz)/(cl*(ol||1))<0.15){ok=false;break;}
        }
        if(!ok)break;
      }
      if(!ok)continue;

      px[a]=tx;py[a]=ty;pz[a]=tz;
      // 合并顶点属性：保留更强的特征约束
      if(isCorner[b])isCorner[a]=1;
      if(boundaryVerts[b])boundaryVerts[a]=1;
      if(creaseVerts[b])creaseVerts[a]=1;
      orientField[a]=unit(add(orientField[a],matchRoSy4(orientField[b],vNormals[b],orientField[a],vNormals[a])));
      posField[a]=[
        (posField[a][0]+posField[b][0])*0.5,
        (posField[a][1]+posField[b][1])*0.5,
        (posField[a][2]+posField[b][2])*0.5
      ];
      vDead[b]=1;
      const nextFa=[];
      for(let i=0;i<fa.length;i++){
        const fi=fa[i];if(fDead[fi])continue;
        if(f0[fi]===b||f1[fi]===b||f2[fi]===b){fDead[fi]=1;liveTris--;}
        else nextFa.push(fi);
      }
      for(let i=0;i<fb.length;i++){
        const fi=fb[i];if(fDead[fi])continue;
        if(f0[fi]===a||f1[fi]===a||f2[fi]===a){fDead[fi]=1;liveTris--;}
        else{
          if(f0[fi]===b)f0[fi]=a;
          if(f1[fi]===b)f1[fi]=a;
          if(f2[fi]===b)f2[fi]=a;
          nextFa.push(fi);
        }
      }
      vFaces[a]=nextFa;vFaces[b]=[];vVer[a]++;
      for(const v of nbrA)if(!vDead[v])addEdge(a,v);
      for(const v of nbrB)if(!vDead[v]&&!nbrA.has(v))addEdge(a,v);
    }

    const remap=new Int32Array(V).fill(-1);
    const outV=[],outF=[],outOrient=[],outNormal=[],outCorner=[],outBoundary=[],outCrease=[];
    for(let fi=0;fi<F;fi++){
      if(fDead[fi])continue;
      outF.push([f0[fi],f1[fi],f2[fi]].map(v=>{
        if(remap[v]<0){
          remap[v]=outV.length;
          outV.push([px[v],py[v],pz[v]]);
          outOrient.push(orientField[v]);
          outNormal.push(vNormals[v]);
          outCorner.push(isCorner[v]);
          outBoundary.push(boundaryVerts[v]);
          outCrease.push(creaseVerts[v]);
        }
        return remap[v];
      }));
    }
    return {
      mesh:{vertices:outV,faces:outF},
      orientField:outOrient,
      vNormals:outNormal,
      isCorner:outCorner,
      boundaryVerts:outBoundary,
      creaseVerts:outCrease
    };
  }

  /**
   * 方向场感知的四边配对：优先沿 4-RoSy 45° 对角线合并共面/缓曲三角对，避免跨越硬边。
   */
  function fieldAlignedQuadPair(collapsed,creaseAngleDeg){
    const {mesh,orientField,vNormals}=collapsed;
    const t=topology(mesh);
    const n=mesh.faces.length;
    const creaseCos=Math.cos(creaseAngleDeg*Math.PI/180);
    const candidates=[];

    for(const e of t.edges.values()){
      if(e.faces.length!==2)continue;
      const [a,b]=e.faces;
      const cosN=dot(t.data[a].normal,t.data[b].normal);
      if(cosN<creaseCos)continue;

      const edges=[];
      for(const fi of [a,b]){
        const f=mesh.faces[fi];
        for(let j=0;j<3;j++){
          if(key(f[j],f[(j+1)%3])!==key(e.a,e.b))edges.push([f[j],f[(j+1)%3]]);
        }
      }
      const loop=[edges[0][0]];
      while(loop.length<4){
        const next=edges.find(p=>p[0]===loop.at(-1));
        if(!next)break;
        loop.push(next[1]);
      }
      if(loop.length!==4||new Set(loop).size!==4)continue;
      const ps=loop.map(i=>mesh.vertices[i]);
      const avgN=unit(add(t.data[a].normal,t.data[b].normal));
      // 保证凸四边形且无折角翻面
      let convex=true;
      for(let i=0;i<4;i++){
        const u=sub(ps[(i+1)%4],ps[i]),v=sub(ps[(i+2)%4],ps[(i+1)%4]);
        if(dot(cross(u,v),avgN)<=1e-12){convex=false;break;}
      }
      if(!convex)continue;
      const lens=ps.map((p,i)=>dist(p,ps[(i+1)%4]));
      const aspect=Math.max(...lens)/(Math.min(...lens)||1e-12);
      if(aspect>4.5)continue;

      // 评估共享边是否接近 4-RoSy 45° 对角线，以及外圈四边是否对齐 0°/90° 方向场
      const dir=unit(sub(mesh.vertices[e.b],mesh.vertices[e.a]));
      const oa=orientField[e.a]||anyTangent(avgN);
      const ta=cross(vNormals[e.a]||avgN,oa);
      const diagAlignment=Math.abs(Math.abs(dot(dir,oa))-Math.abs(dot(dir,ta))); // 越接近 0 越像 45° 对角线

      let rightAngleErr=0;
      for(let i=0;i<4;i++){
        const u=unit(sub(ps[(i+1)%4],ps[i])),v=unit(sub(ps[(i+3)%4],ps[i]));
        rightAngleErr+=Math.abs(dot(u,v));
      }
      const cost=(1-cosN)*1.2+diagAlignment*0.6+rightAngleErr*0.35+(aspect-1)*0.08;
      candidates.push({a,b,loop,cost});
    }

    // 先用 Blossom 最大匹配尽量配成最多四边面，优先低代价边
    const graph=Array.from({length:n},()=>[]);
    const loops=new Map();
    for(const c of candidates){
      loops.set(key(c.a,c.b),c.loop);
      graph[c.a].push({v:c.b,cost:c.cost});
      graph[c.b].push({v:c.a,cost:c.cost});
    }
    graph.forEach(adj=>adj.sort((x,y)=>x.cost-y.cost));

    const match=Array(n).fill(-1),parent=Array(n),base=Array(n),used=Array(n),blossom=Array(n);
    const lca=(u,v)=>{
      const path=new Set();
      while(true){u=base[u];path.add(u);if(match[u]===-1)break;u=parent[match[u]];}
      while(true){v=base[v];if(path.has(v))return v;v=parent[match[v]];}
    };
    const mark=(v,b,child)=>{
      while(base[v]!==b){
        blossom[base[v]]=blossom[base[match[v]]]=true;
        parent[v]=child;child=match[v];v=parent[match[v]];
      }
    };
    const augment=root=>{
      used.fill(false);parent.fill(-1);
      for(let i=0;i<n;i++)base[i]=i;
      const queue=[root];used[root]=true;
      for(let q=0;q<queue.length;q++){
        const v=queue[q];
        for(const item of graph[v]){
          const u=item.v;
          if(base[v]===base[u]||match[v]===u)continue;
          if(u===root||(match[u]!==-1&&parent[match[u]]!==-1)){
            const b=lca(v,u);
            blossom.fill(false);mark(v,b,u);mark(u,b,v);
            for(let i=0;i<n;i++)if(blossom[base[i]]){base[i]=b;if(!used[i]){used[i]=true;queue.push(i);}}
          }else if(parent[u]===-1){
            parent[u]=v;
            if(match[u]===-1){
              let cur=u;
              while(cur!==-1){
                const p=parent[cur],nx=p===-1?-1:match[p];
                if(p!==-1){match[cur]=p;match[p]=cur;}
                cur=nx;
              }
              return true;
            }
            const nx=match[u];used[nx]=true;queue.push(nx);
          }
        }
      }
      return false;
    };
    for(let i=0;i<n;i++)if(match[i]===-1)augment(i);

    const faces=[];
    for(let i=0;i<n;i++){
      if(match[i]>i)faces.push(loops.get(key(i,match[i])));
      else if(match[i]===-1)faces.push(mesh.faces[i].slice());
    }
    return {vertices:mesh.vertices.map(p=>p.slice()),faces};
  }

  /**
   * 严格全四边一致细分（Catmull-Clark 拓扑一步）：消除全部残余非四边面，保证零 T 接头与 100% 四边面。
   */
  function enforceAllQuadsSubdivide(mesh){
    if(mesh.faces.every(f=>f.length===4))return mesh;
    const vertices=mesh.vertices.map(p=>p.slice());
    const midpoints=new Map();
    const outFaces=[];
    for(const f of mesh.faces){
      const centerId=vertices.length;
      vertices.push(faceData(mesh,f).center);
      const mids=f.map((v,j)=>{
        const w=f[(j+1)%f.length],ek=key(v,w);
        if(!midpoints.has(ek)){
          midpoints.set(ek,vertices.length);
          vertices.push(mul(add(mesh.vertices[v],mesh.vertices[w]),0.5));
        }
        return midpoints.get(ek);
      });
      for(let j=0;j<f.length;j++){
        outFaces.push([f[j],mids[j],centerId,mids[(j+f.length-1)%f.length]]);
      }
    }
    return {vertices,faces:outFaces};
  }

  /**
   * 切向拉普拉斯公平化 + BVH 原表面回投：优化四边面内角与边长均匀度，同时紧贴原高模与硬边。
   */
  function fairAndProjectToSource(mesh,sourceBVH,creaseAngleDeg,iterations=4){
    const vertices=mesh.vertices.map(p=>p.slice());
    const faces=mesh.faces.map(f=>f.slice());
    const t=topology({vertices,faces});
    const V=vertices.length;
    const creaseCos=Math.cos(creaseAngleDeg*Math.PI/180);
    const locked=new Uint8Array(V);
    const featureAdj=Array.from({length:V},()=>[]);
    const nbrs=Array.from({length:V},()=>new Set());

    for(const e of t.edges.values()){
      nbrs[e.a].add(e.b);nbrs[e.b].add(e.a);
      const isFeat=e.faces.length===1||(e.faces.length===2&&dot(t.data[e.faces[0]].normal,t.data[e.faces[1]].normal)<creaseCos);
      if(isFeat){
        featureAdj[e.a].push(e.b);
        featureAdj[e.b].push(e.a);
      }
    }
    for(let i=0;i<V;i++){
      if(featureAdj[i].length>=3||featureAdj[i].length===1)locked[i]=1;
      else if(featureAdj[i].length===2){
        const d1=unit(sub(vertices[featureAdj[i][0]],vertices[i]));
        const d2=unit(sub(vertices[featureAdj[i][1]],vertices[i]));
        if(dot(d1,d2)>-creaseCos)locked[i]=1;
      }
    }

    const nbrLists=nbrs.map(s=>[...s]);
    for(let iter=0;iter<iterations;iter++){
      const curT=topology({vertices,faces});
      const vNorm=Array.from({length:V},()=>[0,0,0]);
      for(let fi=0;fi<faces.length;fi++){
        const d=curT.data[fi];
        for(const v of faces[fi]){
          vNorm[v][0]+=d.normal[0]*d.area;
          vNorm[v][1]+=d.normal[1]*d.area;
          vNorm[v][2]+=d.normal[2]*d.area;
        }
      }
      for(let i=0;i<V;i++)vNorm[i]=len(vNorm[i])>1e-12?unit(vNorm[i]):[0,0,1];

      const next=vertices.map(p=>p.slice());
      for(let i=0;i<V;i++){
        if(locked[i])continue;
        if(featureAdj[i].length===2){
          // 特征边/边界顶点仅沿切线方向做轻微平滑，保护轮廓不收缩
          const a=vertices[featureAdj[i][0]],b=vertices[featureAdj[i][1]];
          const mid=mul(add(a,b),0.5);
          const tan=unit(sub(b,a));
          const delta=sub(mid,vertices[i]);
          const cand=add(vertices[i],mul(tan,dot(delta,tan)*0.35));
          next[i]=sourceBVH.project(cand,vNorm[i]).point;
          continue;
        }
        const adj=nbrLists[i];
        if(!adj.length)continue;
        let sx=0,sy=0,sz=0;
        for(const j of adj){sx+=vertices[j][0];sy+=vertices[j][1];sz+=vertices[j][2];}
        const avg=[sx/adj.length,sy/adj.length,sz/adj.length];
        const delta=sub(avg,vertices[i]);
        // 只保留切向分量，避免法向收缩
        const tang=sub(delta,mul(vNorm[i],dot(delta,vNorm[i])));
        const cand=add(vertices[i],mul(tang,0.45));
        next[i]=sourceBVH.project(cand,vNorm[i]).point;
      }
      // 逐点提交时防翻面检查：若移动后导致任意邻面退化或法向反转，则保持原位
      for(let i=0;i<V;i++){
        if(locked[i])continue;
        const oldP=vertices[i];
        vertices[i]=next[i];
        let valid=true;
        for(const fi of curT.incident[i]){
          const dNew=faceData({vertices},faces[fi]);
          if(dNew.area<=1e-16||dot(dNew.normal,curT.data[fi].normal)<0.2){
            valid=false;break;
          }
        }
        if(!valid)vertices[i]=oldP;
      }
    }
    return {vertices,faces};
  }

  /**
   * 统计四边网格拓扑质量：四边比例、内部奇点数（非 4 价顶点数）。
   */
  function quadStats(mesh){
    const t=topology(mesh);
    const quads=mesh.faces.filter(f=>f.length===4).length;
    const triangles=mesh.faces.reduce((s,f)=>s+f.length-2,0);
    let singularities=0;
    for(let v=0;v<mesh.vertices.length;v++){
      const inc=t.incident[v];
      if(!inc.length)continue;
      const isBoundary=inc.some(fi=>{
        const f=mesh.faces[fi],idx=f.indexOf(v);
        return t.edges.get(key(v,f[(idx+1)%f.length])).faces.length===1||t.edges.get(key(v,f[(idx+f.length-1)%f.length])).faces.length===1;
      });
      if(!isBoundary&&inc.length!==4)singularities++;
    }
    return {
      faces:mesh.faces.length,
      quads,
      nonQuads:mesh.faces.length-quads,
      quadRatio:mesh.faces.length?quads/mesh.faces.length:0,
      triangles,
      singularities
    };
  }

  /**
   * 对单个已清洗壳体执行纯 JS 方向场全四边重拓扑。
   */
  function remeshShell(shellMesh,targetQuads,options={},progress=()=>{}){
    const creaseAngle=options.creaseAngle??35;
    const strictQuads=options.strictQuads!==false;
    const maxWorkingFaces=options.maxWorkingFaces??16000;
    const orientIterations=options.orientIterations??14;
    const positionIterations=options.positionIterations??14;
    const fairIterations=options.fairIterations??4;

    const diag=bounds(shellMesh).diagonal;
    const sourceAudit=audit(shellMesh);
    const totalArea=sourceAudit.area;
    const sourceBVH=buildSurfaceBVH(shellMesh);
    const goalQuads=Math.max(4,Math.round(targetQuads));

    // 若严格全四边模式可能需要兜底 1 级四边化（每面拆 3~4 个四边面），先在粗提取阶段做配额预估
    const runSinglePass=(desiredQuads,allowSubdivide)=>{
      const scale=Math.sqrt(totalArea/Math.max(4,desiredQuads));
      let work=shellMesh;
      if(work.faces.length>maxWorkingFaces){
        work=orient(fastQEM(work,maxWorkingFaces,diag,{cosLimit:0.05,maxError:0.2}));
      }
      // 仅当工作网格明显比目标网格稀疏时细化长边，保证场求解有充足采样
      work=refineLongEdges(work,scale*0.9,maxWorkingFaces);
      const info=analyzeWorkingMesh(work,creaseAngle);
      const orientField=solveOrientationField(work,info,orientIterations);
      const posField=solvePositionField(work,info,orientField,scale,positionIterations);
      const collapsed=collapseToFieldGrid(work,info,orientField,posField,scale,desiredQuads*2);
      let candidate=fieldAlignedQuadPair(collapsed,creaseAngle);
      if(allowSubdivide&&strictQuads&&candidate.faces.some(f=>f.length!==4)){
        candidate=enforceAllQuadsSubdivide(candidate);
      }
      candidate=fairAndProjectToSource(candidate,sourceBVH,creaseAngle,fairIterations);
      candidate=orient(candidate);
      return candidate;
    };

    // 尝试 1：直接按目标四边数提取（若非全四边且需要严格全四边，先评估是否按 1/3.2 步长预留）
    let best=null;
    try{
      progress('方向场与位置场全四边重拓扑');
      const direct=runSinglePass(goalQuads,false);
      const directHealth=audit(direct);
      const directAllQuad=direct.faces.every(f=>f.length===4);
      if(directHealth.valid&&(directAllQuad||!strictQuads)){
        best=direct;
      }else if(strictQuads){
        // 预留局部一致四边化倍率，使严格全四边后的面数贴近目标
        const preQuads=Math.max(4,Math.round(goalQuads/3.2));
        const refined=runSinglePass(preQuads,true);
        const refinedHealth=audit(refined);
        if(refinedHealth.valid)best=refined;
        else if(directHealth.valid)best=orient(enforceAllQuadsSubdivide(direct));
      }
    }catch{
      best=null;
    }

    // 通用无硬编码兜底：QEM + Blossom + 一致四边化 + BVH 回投
    if(!best||!audit(best).valid){
      const baseTris=strictQuads?Math.max(8,Math.round((goalQuads*2)/3.2)):Math.max(8,goalQuads*2);
      let fallback=shellMesh.faces.length>baseTris
        ?orient(fastQEM(shellMesh,baseTris,diag,{cosLimit:0.05,maxError:0.15,areaPower:0.5,positionRegularization:0.1}))
        :shellMesh;
      fallback=matchQuads(fallback,creaseAngle,4.5);
      if(strictQuads&&fallback.faces.some(f=>f.length!==4)){
        fallback=enforceAllQuadsSubdivide(fallback);
      }
      best=orient(fairAndProjectToSource(fallback,sourceBVH,creaseAngle,2));
    }

    return best;
  }

  /**
   * 按壳体表面积分配目标四边面预算，保证每个有效小壳体至少获得最小可编辑配额。
   */
  function allocateBudgets(shells,totalQuads){
    const totalArea=shells.reduce((s,sh)=>s+sh.area,0)||1;
    const minPerShell=shells.length>1?6:4;
    const raw=shells.map(sh=>Math.max(minPerShell,Math.round((sh.area/totalArea)*totalQuads)));
    return raw;
  }

  /**
   * 通用全四边重拓扑总入口：清洗与隔离壳体 → 独立方向场重拓扑 → 合并 → 审计。
   */
  function remesh(rawMesh,options={},progress=()=>{}){
    const repairAPI=(typeof createContourUniversalRepair==='function'?createContourUniversalRepair:require('./universal-repair.js'))(E);
    progress('通用网格清洗与多壳体隔离');
    const repaired=repairAPI.repairAndSplit(rawMesh,options);
    const targetQuads=Math.max(4,Math.round(options.targetQuads??Math.floor((options.lowTriangleBudget??500)/2)));
    const budgets=allocateBudgets(repaired.shells,targetQuads);
    const results=[];
    for(let i=0;i<repaired.shells.length;i++){
      progress(`方向场全四边重拓扑 · 壳体 ${i+1}/${repaired.shells.length}`);
      results.push(remeshShell(repaired.shells[i].mesh,budgets[i],options,progress));
    }
    const merged=repairAPI.mergeShells(results);
    const health=audit(merged);
    if(!health.valid)throw Error('方向场全四边重拓扑结果未通过流形审计。');
    const qStats=quadStats(merged);
    merged.method='纯JS方向场(4-RoSy/4-PoSy)全四边重拓扑';
    merged.quadRemeshReport={
      targetQuads,
      creaseAngle:options.creaseAngle??35,
      strictQuads:options.strictQuads!==false,
      shells:repaired.shells.length,
      repair:repaired.report,
      quadStats:qStats
    };
    return {mesh:merged,repairReport:repaired.report,quadStats:qStats,audit:health};
  }

  return {remesh,remeshShell,buildSurfaceBVH,quadStats,enforceAllQuadsSubdivide};
}
if(typeof module!=='undefined')module.exports=createContourQuadRemesh;
