import {keepFoldSource} from './fold-session.mjs';
import {bounds} from './fold.mjs';
import {foldCreases,pointOnFace} from './paper-topology.mjs';

export const BASE_TYPES=['triangle','square'];
const EPS=1e-7;
const clamp=v=>Math.max(0,Math.min(1,v));

// 仅接受完整展开方纸。材料映射必须一致，避免把重叠的折后面误认为新方纸。
export function baseLayout(item){
  const [x,y,X,Y]=bounds(item.faces),size=X-x;
  if(size<EPS||Math.abs(size-(Y-y))>EPS||item.faces.flat().some(p=>Math.abs(p[2])>EPS))throw Error('请先把完整方纸展开到平面');
  const area=item.faces.reduce((sum,f)=>sum+Math.abs(f.reduce((a,p,i)=>{const q=f[(i+1)%f.length];return a+p[0]*q[1]-p[1]*q[0]},0))/2,0);
  if(Math.abs(area-size*size)>EPS)throw Error('请先展开纸层，再收拢米字折痕');
  const material=p=>{
    for(const face of item.faces){
      const q=pointOnFace(face.map(v=>[v[3],v[4],0,v[0],v[1]]),p);
      if(q)return q.slice(0,2);
    }
    throw Error('方纸边界不完整，无法收拢');
  };
  const origin=material([x,y]),u=material([X,y]),v=material([x,Y]);
  if(item.faces.flat().some(p=>{
    const uv=origin.map((a,k)=>a+(u[k]-a)*(p[0]-x)/size+(v[k]-a)*(p[1]-y)/size);
    return Math.hypot(uv[0]-p[3],uv[1]-p[4])>EPS;
  }))throw Error('请先沿已有折痕完全展开方纸');
  return {x:(x+X)/2,y:(y+Y)/2,half:size/2,material};
}

export function miAxes(item){
  const {x,y,half:r}=baseLayout(item);
  return [[[x-r,y],[x+r,y]],[[x,y-r],[x,y+r]],[[x-r,y-r],[x+r,y+r]],[[x-r,y+r],[x+r,y-r]]];
}

// 折痕可能被交点分成多段，检查共线区间并集，而不是要求存档含一条完整长线。
export function hasMiCreases(item){
  try{
    return miAxes(item).every(([start,dest])=>foldCreases(item.faces,[start],dest).every(([a,b])=>{
      const d=b.map((v,k)=>v-a[k]),length=Math.hypot(...d),den=length*length;
      const ranges=(item.creases||[]).filter(s=>s.every(p=>Math.abs(d[0]*(p[1]-a[1])-d[1]*(p[0]-a[0]))<EPS*length)).map(s=>s.map(p=>((p[0]-a[0])*d[0]+(p[1]-a[1])*d[1])/den).sort((l,r)=>l-r)).sort((l,r)=>l[0]-r[0]);
      let end=0;for(const [lo,hi] of ranges){if(lo>end+EPS)break;end=Math.max(end,hi)}return end>=1-EPS;
    }));
  }catch{return false}
}

// 八片三角形的解析闭合解：每片边长不随收拢量改变，公共边使用同一顶点。
// 双正方把辐射点错位并交换径向尺度；相邻点积仍为一，因而同样保持纸面刚性。
export function baseVertices(type,amount){
  if(!BASE_TYPES.includes(type)||!Number.isFinite(amount)||amount<0||amount>1)throw Error('无效的收拢参数');
  const angle=amount*Math.PI/2,s=Math.sin(angle),c=amount===1?0:Math.cos(angle),r=c*c/(1+s*s),z=2*s/(1+s*s);
  const ring=[[1,c,s],[0,c,s],[-1,c,s],[-r,0,z],[-1,-c,s],[0,-c,s],[1,-c,s],[r,0,z]];
  const points=type==='triangle'?ring:ring.map((_,i)=>{
    const [x,y,z]=ring[(i+7)%8],scale=i%2?1/Math.SQRT2:Math.SQRT2;
    return [(x-y)/Math.SQRT2*scale,(x+y)/Math.SQRT2*scale,z*scale];
  });
  // 提起的纸张随操作回转，完成底形时精确回到平面，供下一次折叠使用。
  const turn=type==='square'?amount*Math.PI/4:0,ct=Math.cos(turn),st=Math.sin(turn);
  return [[0,0,0],...points.map(([x,y,z])=>{
    const height=-y*s+z*c;
    return [x*ct-height*st,y*c+z*s,x*st+height*ct];
  })];
}

export function baseFaces(item,state=item.baseFold){
  const layout=baseLayout(item),points=baseVertices(state.type,state.amount),original=baseVertices(state.type,0);
  const vertices=points.map((p,i)=>[layout.x+p[0]*layout.half,layout.y+p[1]*layout.half,p[2]*layout.half,...layout.material([layout.x+original[i][0]*layout.half,layout.y+original[i][1]*layout.half])]);
  if(state.support){
    const before=item.faces.map(f=>pointOnFace(f,state.support)).find(Boolean);
    const index=vertices.findIndex(p=>Math.hypot(p[3]-state.support[0],p[4]-state.support[1])<EPS);
    if(index<0||!before)throw Error('请扶住方纸的角、边中点或中心');
    const delta=before.map((v,k)=>v-vertices[index][k]);
    for(const p of vertices)for(let k=0;k<3;k++)p[k]+=delta[k];
  }
  const order=Array.from({length:8},(_,i)=>i);
  // 用收拢终点前的真实高度确定接触层序，避免浮点零残差把内部纸瓣盖到表面。
  const near=baseVertices(state.type,.999);order.sort((a,b)=>(near[a+1][2]+near[(a+1)%8+1][2])-(near[b+1][2]+near[(b+1)%8+1][2]));
  return order.map(i=>[vertices[0].slice(),vertices[i+1].slice(),vertices[(i+1)%8+1].slice()]);
}

export function baseHandles(item,type){
  const {x,y,half:r,material}=baseLayout(item);
  return (type==='triangle'?[[x-r,y],[x+r,y]]:[[x-r,y-r],[x+r,y+r]]).map(material);
}

export function validBaseFold(item){
  const h=item.baseFold;if(h===undefined)return true;
  if(!h||item.heldFold||item.placed||h.version!==1||!BASE_TYPES.includes(h.type)||!Number.isFinite(h.amount)||h.amount<0||h.amount>1)return false;
  if(h.support!==undefined&&(!Array.isArray(h.support)||h.support.length!==2||!h.support.every(Number.isFinite)))return false;
  try{return hasMiCreases(item)&&baseFaces(item).every(f=>f.every(p=>p.every(Number.isFinite)))}catch{return false}
}

// 求解只评估少量控制点，不构建 WebGL 几何；双指共享同一自由度，不能把纸拉伸。
export function solveBaseAmount(project,targets,previous){
  const cost=t=>{
    const points=project(t);
    return points.reduce((sum,p,i)=>sum+(p.x-targets[i].x)**2+(p.y-targets[i].y)**2,0)+.001*(t-previous)**2;
  };
  let best=clamp(previous),score=cost(best);
  for(let i=0;i<=48;i++){const t=i/48,value=cost(t);if(value<score){best=t;score=value}}
  let lo=Math.max(0,best-1/48),hi=Math.min(1,best+1/48);
  for(let i=0;i<14;i++){const a=lo+(hi-lo)/3,b=hi-(hi-lo)/3;if(cost(a)<cost(b))hi=b;else lo=a}
  const result=(lo+hi)/2;
  return [0,1].find(t=>cost(t)<=cost(result))??result;
}

export function finishBase(item){
  if(!item.baseFold||item.baseFold.amount<.94)throw Error('请先把两侧向内收拢到位');
  const faces=baseFaces(item,{...item.baseFold,amount:1});keepFoldSource(item);item.faces=faces;item.folded=true;
  delete item.baseFold;delete item.layers;delete item.layerSpacingVersion;
  // 公共平面的数值残差在这里归零，后续精确折法无需特殊兼容。
  item.faces=item.faces.map(face=>face.map(([x,y,z,u,v])=>[x,y,0,u,v]));
}
