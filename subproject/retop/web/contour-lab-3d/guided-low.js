/* 参考分区约束：配置由审查图修正，算法不硬编码模型名称或坐标。 */
function createContourGuidedLow(E){
  'use strict';
  function inside(p,polygon){
    let hit=false;
    for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
      const a=polygon[i],b=polygon[j];
      if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])hit=!hit;
    }
    return hit;
  }
  function labels(mesh,profile,bounds){
    return mesh.faces.map(f=>{
      const {center,normal}=E.faceData(mesh,f);
      if(Math.abs(normal[2])<.5)return 0;
      const xy=[0,1].map(k=>(center[k]-bounds.lo[k])/(bounds.hi[k]-bounds.lo[k]||1));
      let group=1;profile.regions.forEach((region,i)=>{if(inside(xy,region.polygon))group=i+2;});
      return group+(normal[2]<0?profile.regions.length+2:0);
    });
  }
  function reduce(input,target,profile,bounds=E.bounds(input)){
    if(!profile?.regions?.length)throw Error('缺少参考分区约束。');
    const mesh=E.triangulate(input),groups=labels(mesh,profile,bounds);
    // 共边上的点允许沿同一分区边界收缩，分区交汇点由成员关系自然锁住。
    const reduced=E.simplify(mesh,target,[],{faceGroups:groups,seamWeight:.25,maxError:.12,normalLimit:85});
    if(E.audit(reduced).triangles>target)throw Error('参考约束需要更多面数：当前至少 '+E.audit(reduced).triangles+' 三角面，目标 '+target+'。');
    const reducedGroups=reduced.faceSources.map(i=>groups[i]);
    const paired=E.matchQuads(reduced,30,4,(a,b)=>reducedGroups[a]===reducedGroups[b]);
    const finalGroups=paired.faceSources.map(i=>groups[i]),health=E.audit(paired);
    if(!health.valid)throw Error('参考约束候选拓扑检查失败。');
    const constraints=[];
    for(const edge of E.topology(paired).edges.values())if(edge.faces.length===2&&finalGroups[edge.faces[0]]!==finalGroups[edge.faces[1]])constraints.push(E.key(edge.a,edge.b));
    paired.guidedLowReport={profile:profile.id,regions:new Set(finalGroups).size,constraintEdges:constraints.length,quads:health.quads,triangles:health.triangles};
    paired.csiBoundaryKeys=constraints;paired.csiPatchGroups=finalGroups;
    paired.method='参考分区约束减面与分区内四边匹配';return paired;
  }
  return {labels,reduce};
}
if(typeof module!=='undefined')module.exports=createContourGuidedLow;
