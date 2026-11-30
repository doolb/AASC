import {pointOnFace,faceNormal,layerDisplacements,paperThickness} from './paper-topology.mjs';
import {faceCollision} from './paper-contact.mjs';
import {validPins,pinsMatch,uvKey} from './material-selection.mjs';

const sub=(a,b)=>a.map((v,k)=>v-b[k]);
const dot=(a,b)=>a.reduce((s,v,k)=>s+v*b[k],0);
const key=uv=>uv.map(v=>Math.round(v*1e8)).join(',');
const distance=(a,b)=>Math.hypot(...sub(a,b));

// 每个材料面保持边长和面内对角线；折痕两侧焊接同一材料点，没有底形类型或进度参数。
export function gripModel(item){
  if(item.faces.length>128)throw Error('这张纸的分区较多，请使用精确工具调整');
  const vertices=[],known=new Map(),polygons=[],links=new Map(),metric=item.gripMetric||materialMetric(item.faces);
  for(const face of item.faces){
    const ids=face.map(p=>{
      const id=key(p.slice(3));
      if(known.has(id)){
        const index=known.get(id);
        if(distance(vertices[index].p,p.slice(0,3))>1e-5)throw Error('相连纸面的位置不一致，无法直接抓取');
        return index;
      }
      const index=vertices.length;known.set(id,index);vertices.push({p:p.slice(0,3),uv:p.slice(3)});return index;
    });
    polygons.push(ids);
    for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++){
      const a=ids[i],b=ids[j],id=[a,b].sort((x,y)=>x-y).join(',');
      const [u,v]=sub(vertices[a].uv,vertices[b].uv);
      if(!links.has(id))links.set(id,{a,b,length:Math.sqrt(metric[0]*u*u+2*metric[1]*u*v+metric[2]*v*v)});
    }
  }
  if(vertices.length>160||links.size>800)throw Error('纸面细分超出直接抓取预算，请使用精确工具');
  const pins=item.gripPins||[];
  if(!validPins(pins)||!pinsMatch(item.faces,pins))throw Error('固定点与当前纸形不一致，请先解除固定');
  const fixed=new Set(pins.map(pin=>vertices.findIndex(v=>uvKey(v.uv)===uvKey(pin.uv))));
  if(fixed.has(-1))throw Error('固定点不在当前材料顶点上，请先解除固定');
  const origin=vertices.map(v=>v.p.slice()),normal=faceNormal(item.faces[0]);
  return {vertices,polygons,links:[...links.values()],origin,positions:origin.map(p=>p.slice()),normal,metric,fixed,thickness:paperThickness(item),lastError:0};
}
export const validGripMetric=value=>value===undefined||(Array.isArray(value)&&value.length===3&&value.every(n=>Number.isFinite(n)&&Math.abs(n)<1e8)&&value[0]>1e-12&&value[2]>1e-12&&value[0]*value[2]-value[1]*value[1]>1e-12);
function materialMetric(faces){
  for(const f of faces)for(let i=1;i<f.length-1;i++){
    const a=f[0],b=f[i],c=f[i+1],u=sub(b.slice(3),a.slice(3)),v=sub(c.slice(3),a.slice(3)),den=u[0]*v[1]-u[1]*v[0];
    if(Math.abs(den)<1e-10)continue;
    const x=sub(b.slice(0,3),a.slice(0,3)),y=sub(c.slice(0,3),a.slice(0,3)),du=x.map((n,k)=>(n*v[1]-y[k]*u[1])/den),dv=y.map((n,k)=>(n*u[0]-x[k]*v[0])/den);
    const metric=[dot(du,du),dot(du,dv),dot(dv,dv)];if(validGripMetric(metric))return metric;
  }
  throw Error('无法识别纸张的材料尺寸');
}

export function gripFaces(model,positions=model.positions){
  return model.polygons.map(ids=>ids.map(i=>[...positions[i],...model.vertices[i].uv]));
}

// 抓纸面内部时采用材料重心坐标，避免强行吸附到最近顶点造成跳变。
export function materialGrip(model,uv){
  for(const ids of model.polygons)for(let i=1;i<ids.length-1;i++){
    const tri=[ids[0],ids[i],ids[i+1]],a=model.vertices[tri[0]].uv,b=model.vertices[tri[1]].uv,c=model.vertices[tri[2]].uv;
    const ab=sub(b,a),ac=sub(c,a),ap=sub(uv,a),den=ab[0]*ac[1]-ab[1]*ac[0];
    if(Math.abs(den)<1e-12)continue;
    const u=(ap[0]*ac[1]-ap[1]*ac[0])/den,v=(ab[0]*ap[1]-ab[1]*ap[0])/den;
    if(u>=-1e-7&&v>=-1e-7&&u+v<=1+1e-7)return {uv:uv.slice(),ids:tri,weights:[1-u-v,u,v]};
  }
  throw Error('无法抓取这个纸面位置');
}
export function gripPoint(model,grip,positions=model.positions){
  return [0,1,2].map(k=>grip.ids.reduce((sum,id,i)=>sum+positions[id][k]*grip.weights[i],0));
}
export function supportPoint(faces,uv){
  const points=faces.flat().filter((p,i,all)=>all.findIndex(q=>key(q.slice(3))===key(p.slice(3)))===i);
  return points.sort((a,b)=>distance(b.slice(3),uv)-distance(a.slice(3),uv))[0].slice(3);
}
export function materialPoint(faces,uv){return faces.map(f=>pointOnFace(f,uv)).find(Boolean)}

function projectLengths(model,positions,reverse=false){
  const links=reverse?[...model.links].reverse():model.links;
  for(const {a,b,length} of links){
    const d=sub(positions[b],positions[a]),n=Math.hypot(...d);if(n<1e-10)continue;
    const wa=model.fixed.has(a)?0:1,wb=model.fixed.has(b)?0:1;if(!wa&&!wb)continue;
    const factor=(n-length)/n/(wa+wb);
    for(let k=0;k<3;k++){positions[a][k]+=d[k]*factor*wa;positions[b][k]-=d[k]*factor*wb}
  }
}
function projectGrip(model,positions,grip,target){
  const current=[0,1,2].map(k=>grip.ids.reduce((sum,id,i)=>sum+positions[id][k]*grip.weights[i],0)),den=grip.weights.reduce((sum,w,i)=>sum+(model.fixed.has(grip.ids[i])?0:w*w),0);
  if(den<1e-12)return;
  grip.ids.forEach((id,i)=>{if(!model.fixed.has(id))for(let k=0;k<3;k++)positions[id][k]+=(target[k]-current[k])*grip.weights[i]/den*.75});
}
export function materialError(model,positions=model.positions){
  return Math.max(...model.links.map(({a,b,length})=>Math.abs(distance(positions[a],positions[b])-length)/Math.max(length,1e-6)));
}
function collisions(model,positions){
  const faces=gripFaces(model,positions),layers=layerDisplacements(faces,model.thickness),pairs=new Set();
  for(let a=0;a<faces.length;a++)for(let b=a+1;b<faces.length;b++){
    let first=faces[a],second=faces[b];
    const shared=first.filter(p=>second.some(q=>key(p.slice(3))===key(q.slice(3))));
    // 多折痕交点需要给纸厚留弯曲空间；仅裁去交点附近，远离交点的穿层仍检查。
    if(shared.length===1){first=trimCorner(first,shared[0],model.thickness*3);second=trimCorner(second,shared[0],model.thickness*3)}
    if(faceCollision(first,layers[a],second,layers[b],model.thickness))pairs.add(a+':'+b);
  }
  return pairs;
}
function trimCorner(face,corner,radius){
  const center=face.reduce((v,p)=>v.map((n,k)=>n+p[k]/face.length),[0,0,0]),axis=sub(center,corner.slice(0,3)),length=Math.hypot(...axis);
  const value=p=>dot(sub(p.slice(0,3),corner.slice(0,3)),axis)/length-radius,out=[];
  for(let i=0;i<face.length;i++){
    const p=face[i],q=face[(i+1)%face.length],a=value(p),b=value(q);
    if(a>=0)out.push(p);
    if(a*b<0){const t=a/(a-b);out.push(p.map((v,k)=>v+(q[k]-v)*t))}
  }
  return out;
}

// 小步更新，抓点与长度约束交替投影；最终再收紧材料长度。超预算/新穿透保持上个合法结果。
export function moveGrips(model,grips,targets){
  if(!grips.length||grips.length!==targets.length||targets.some(p=>p.length!==3||p.some(v=>!Number.isFinite(v))))throw Error('无效的双手位置');
  const start=grips.map(g=>gripPoint(model,g)),travel=Math.max(...targets.map((p,i)=>distance(p,start[i]))),steps=Math.max(1,Math.min(16,Math.ceil(travel/.06))),fraction=Math.min(1,.96/Math.max(travel,1e-8));
  const allowed=collisions(model,model.positions);let blocked=false,reason='';
  for(let step=1;step<=steps;step++){
    const goals=targets.map((p,i)=>p.map((v,k)=>start[i][k]+(v-start[i][k])*step/steps*fraction)),positions=model.positions.map(p=>p.slice());
    // 平纸受相向挤压时微量拱起，解除数值上的镜像对称；只依赖抓点，不识别折法模板。
    const anchors=[...model.fixed].map(id=>positions[id]),before=[...start,...anchors],after=[...goals,...anchors];let pair=null;
    for(let i=0;i<before.length&&!pair;i++)for(let j=i+1;j<before.length;j++)if(distance(after[i],after[j])<distance(before[i],before[j])-.001){pair=[before[i],before[j]];break}
    if(pair){
      const axis=sub(pair[1],pair[0]),den=dot(axis,axis);
      positions.forEach((p,id)=>{if(model.fixed.has(id))return;const t=Math.max(0,Math.min(1,dot(sub(p,pair[0]),axis)/Math.max(den,1e-8)));for(let k=0;k<3;k++)p[k]+=model.normal[k]*Math.sin(t*Math.PI)*.004});
    }
    for(let iteration=0;iteration<100;iteration++){
      grips.forEach((g,i)=>projectGrip(model,positions,g,goals[i]));
      projectLengths(model,positions,iteration%2===1);
    }
    for(let i=0;i<60;i++)projectLengths(model,positions,i%2===1);
    const error=materialError(model,positions);
    if(error>.012||positions.some(p=>p.some(v=>!Number.isFinite(v)))){blocked=true;reason='length';break}
    if([...collisions(model,positions)].some(pair=>!allowed.has(pair))){blocked=true;reason='contact';break}
    model.positions=positions;model.lastError=error;
  }
  return {faces:gripFaces(model),blocked,reason,error:model.lastError,gripError:Math.max(...grips.map((g,i)=>distance(gripPoint(model,g),targets[i])))};
}

// 双手一起拿纸是刚性平移/转动，不经过形变求解，因此不会累积材料伸缩。
export function carryFaces(faces,delta,angle=0,center=[0,0,0]){
  const c=Math.cos(angle),s=Math.sin(angle);
  return faces.map(face=>face.map(p=>{
    const x=p[0]-center[0],y=p[1]-center[1];
    return [center[0]+x*c-y*s+delta[0],center[1]+x*s+y*c+delta[1],p[2]+delta[2],p[3],p[4]];
  }));
}
