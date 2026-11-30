/* 单档专用：只修复工作几何，原件及逐角UV始终用于颜色采样。 */
function createContourLowSourceRepair(E){
  'use strict';
  function repair(input,{maxRemovedArea=.005}={}){
    const mesh={vertices:input.vertices.map(p=>p.slice()),faces:input.faces.map(f=>f.slice())};
    const report={removedFaces:0,removedArea:0,splitVertices:0},total=mesh.faces.reduce((s,f)=>s+E.faceData(mesh,f).area,0);
    const epsilon=E.bounds(mesh).diagonal**2*1e-14;
    mesh.faces=mesh.faces.filter(f=>{const area=E.faceData(mesh,f).area;if(area>epsilon)return true;report.removedFaces++;report.removedArea+=area;return false;});
    // 冲突只通过删除较小的邻面解除；累计损伤超过阈值即停止，不把严重坏网格伪装成修复成功。
    for(let round=0;round<8;round++){
      const t=E.topology(mesh),flips=new Int8Array(mesh.faces.length).fill(-1),drop=new Set();
      for(let start=0;start<mesh.faces.length;start++){
        if(flips[start]>=0)continue;const queue=[start];flips[start]=0;
        for(let q=0;q<queue.length;q++){
          const i=queue[q],f=mesh.faces[i];
          for(let j=0;j<f.length;j++){
            const a=f[j],b=f[(j+1)%f.length],edge=t.edges.get(E.key(a,b));if(edge.faces.length!==2)continue;
            const other=edge.faces[0]===i?edge.faces[1]:edge.faces[0],of=mesh.faces[other],k=of.indexOf(a),want=flips[i]^(of[(k+1)%of.length]===b?1:0);
            if(flips[other]<0){flips[other]=want;queue.push(other);continue;}
            if(flips[other]!==want)drop.add(t.data[i].area<t.data[other].area?i:other);
          }
        }
      }
      if(!drop.size){for(let i=0;i<mesh.faces.length;i++)if(flips[i])mesh.faces[i].reverse();break;}
      for(const i of drop)report.removedArea+=t.data[i].area;
      report.removedFaces+=drop.size;
      if(report.removedArea/total>maxRemovedArea)throw Error('工作副本修复超过允许的面积损伤，原件未改。');
      mesh.faces=mesh.faces.filter((_,i)=>!drop.has(i));
      if(round===7)throw Error('工作副本定向冲突未收敛。');
    }
    // 仅同一顶点上断开的面扇分离，不焊接距离接近的独立结构。
    const t=E.topology(mesh),originalFaces=mesh.faces.map(f=>f.slice()),count=mesh.vertices.length;
    for(let v=0;v<count;v++){
      const remaining=new Set(t.incident[v]);let component=0;
      while(remaining.size){
        const first=remaining.values().next().value,queue=[first];remaining.delete(first);
        for(let q=0;q<queue.length;q++){
          const f=originalFaces[queue[q]],at=f.indexOf(v);
          for(const w of [f[(at+1)%f.length],f[(at+f.length-1)%f.length]])for(const n of t.edges.get(E.key(v,w)).faces)if(remaining.delete(n))queue.push(n);
        }
        if(component++===0)continue;
        const id=mesh.vertices.length;mesh.vertices.push(mesh.vertices[v].slice());report.splitVertices++;
        for(const i of queue)mesh.faces[i][mesh.faces[i].indexOf(v)]=id;
      }
    }
    report.removedAreaRelative=report.removedArea/(total||1);
    const oriented=E.orient(mesh),health=E.audit(oriented);
    if(!health.valid)throw Error('工作副本修复未通过拓扑检查。');
    return {mesh:oriented,report};
  }
  return {repair};
}
if(typeof module!=='undefined')module.exports=createContourLowSourceRepair;
