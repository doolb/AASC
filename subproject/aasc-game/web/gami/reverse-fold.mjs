import {pointOnFace,validPaperTopology} from './paper-topology.mjs';
import {axisDistance,joinedMaterial} from './crease-graph.mjs';

const EPS=1e-7;
const sub=(a,b)=>a.slice(0,3).map((v,i)=>v-b[i]);
const add=(a,b)=>a.map((v,i)=>v+b[i]);
const mul=(v,k)=>v.map(n=>n*k);
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const n=Math.hypot(...v);if(n<EPS)throw Error('反折轴退化，请换一个目标');return mul(v,1/n)};
const near=(a,b)=>Math.hypot(...sub(a,b))<1e-5;
const uvSide=(p,seam)=>(p[3]-seam[0][0])*(seam[1][1]-seam[0][1])-(p[4]-seam[0][1])*(seam[1][0]-seam[0][0]);
const sideOf=(face,seam)=>Math.sign(face.reduce((s,p)=>s+uvSide(p,seam),0));
const lerp=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const cache=new WeakMap();

// 所有中间面都通过刚性旋转得到；材料坐标随裁分插值，不能用点的位置插值假装反折。
function rotate(p,o,u,angle){
  const v=sub(p,o),c=Math.cos(angle),s=Math.sin(angle);
  return add(o,add(add(mul(v,c),mul(cross(u,v),s)),mul(u,dot(u,v)*(1-c))));
}
function clip(face,distance){
  const out=[];
  face.forEach((a,i)=>{
    const b=face[(i+1)%face.length],da=distance(a),db=distance(b);
    if(da>=-EPS)out.push(a);
    if(da*db<0&&Math.min(Math.abs(da),Math.abs(db))>EPS)out.push(lerp(a,b,da/(da-db)));
  });
  const area=out.reduce((s,a,i)=>{const b=out[(i+1)%out.length];return s+a[3]*b[4]-a[4]*b[3]},0);
  return Math.abs(area)>1e-12?out:[];
}
function basis(face){
  const o=face[0].slice(0,3),x=unit(sub(face[1],o));
  const next=face.slice(2).find(p=>Math.hypot(...cross(x,sub(p,o)))>EPS);
  if(!next)throw Error('反折面退化');
  const z=unit(cross(x,sub(next,o)));return {o,x,y:cross(z,x),z};
}
function mapping(closed,dynamic){
  const a=basis(closed),b=basis(dynamic);
  const vector=v=>add(add(mul(b.x,dot(v,a.x)),mul(b.y,dot(v,a.y))),mul(b.z,dot(v,a.z)));
  return {vector,point:p=>add(b.o,vector(sub(p,a.o)))};
}
function linePoints(face,seam){
  const points=[];
  face.forEach((a,i)=>{
    const b=face[(i+1)%face.length],da=uvSide(a,seam),db=uvSide(b,seam);
    if(Math.abs(da)<EPS)points.push(a);
    if(da*db<-EPS*EPS)points.push(lerp(a,b,da/(da-db)));
  });
  return points.filter((p,i)=>points.findIndex(q=>near(p,q))===i);
}
function initialModel(item,h){
  const selected=h.scope.map(i=>item.faces[i]);
  const tips=[...new Map(selected.flat().filter(p=>near(p,[...h.starts[0],0])).map(p=>[p.slice(3).join(','),p])).values()],seen=new Set();
  for(const tip of tips)for(const p of selected.flat()){
    if(Math.hypot(p[3]-tip[3],p[4]-tip[4])<EPS)continue;
    const seam=[tip.slice(3),p.slice(3)],delta=[p[3]-tip[3],p[4]-tip[4]],length=Math.hypot(...delta);
    const normal=[delta[1]/length,-delta[0]/length],sign=normal.find(v=>Math.abs(v)>EPS)>0?1:-1;
    const key=[...normal,dot(normal,tip.slice(3))].map(v=>Math.round(v*sign/EPS)).join(',');
    if(seen.has(key))continue;seen.add(key);
    const points=item.faces.flatMap(f=>linePoints(f,seam));
    if(points.length<2)continue;
    const end=points.find(q=>!near(q,tip));if(!end)continue;
    const axis=unit(sub(end,tip));
    if(points.some(q=>Math.hypot(...cross(sub(q,tip),axis))>1e-5))continue;
    const sides=item.faces.map(f=>sideOf(f,seam));
    if(!sides.includes(1)||!sides.includes(-1))continue;
    // 仅接受已存在的贯通折脊；不能在尚未分区的面内临时造铰链。
    if(item.faces.some(f=>f.some(q=>uvSide(q,seam)>EPS)&&f.some(q=>uvSide(q,seam)<-EPS)))continue;
    return {version:1,source:structuredClone(item.faces),seam,origin:tip.slice(0,3),axis,operations:[]};
  }
  throw Error('这里没有可打开的双层折脊，请选收窄后的细尖');
}
function operation(item,h,model){
  const distance=axisDistance(h.starts[0],h.dest),points=[];
  for(const i of h.scope){
    const line=linePoints(item.faces[i],model.seam);if(line.length<2)continue;
    const [a,b]=line,da=distance(a),db=distance(b);
    if(Math.abs(da)<EPS)points.push(a.slice(0,3));
    if(Math.abs(db)<EPS)points.push(b.slice(0,3));
    if(da*db<-EPS*EPS)points.push(lerp(a,b,da/(da-db)).slice(0,3));
  }
  const o=points[0];if(!o||points.some(p=>!near(p,o)))throw Error('目标折线需要只穿过这一细尖的折脊');
  const d=unit(sub([...h.starts[0],0],o));
  const n=unit(sub([...h.starts[0],0],[...h.dest,0])),u=[-n[1],n[0],0];
  if(Math.abs(dot(d,u))<.03||Math.abs(dot(d,u))>.995)throw Error('目标太直或太陡，请斜向折回细尖');
  return {starts:[h.starts[0].slice()],dest:h.dest.slice(),scope:h.scope.slice(),origin:o,direction:d};
}
// 同一材料两侧的折轴共同约束尖端。两个球面交点中选择反折分支，
// 而普通单轴翻折始终留在原分支。完全打开时两分支重合，可连续切换。
function applyOperation(pieces,op,seam,enabled,opening){
  if(op.scope.some(i=>i>=pieces.length))throw Error('反折纸层已失效');
  const selected=new Set(op.scope),dist=axisDistance(op.starts[0],op.dest);
  const n=unit(sub([...op.starts[0],0],[...op.dest,0])),u=[-n[1],n[0],0];
  const halves=new Map();
  pieces.forEach((piece,i)=>{
    if(!selected.has(i)||!piece.closed.some(p=>dist(p)>EPS))return;
    const side=sideOf(piece.closed,seam),map=mapping(piece.closed,piece.dynamic);
    const frame={o:map.point(op.origin),u:unit(map.vector(u)),d:unit(map.vector(op.direction))};
    const previous=halves.get(side);
    if(previous&&(!near(previous.o,frame.o)||!near(previous.u,frame.u)||!near(previous.d,frame.d)))throw Error('所选纸瓣跨越了不同折轴，请只选这一细尖');
    halves.set(side,frame);
  });
  if(!halves.has(1)||!halves.has(-1)||halves.has(0))throw Error('内反折需要同时带动折脊两侧纸层');
  const a=halves.get(1),b=halves.get(-1);
  if(!near(a.o,b.o)||!near(a.d,b.d))throw Error('反折两侧未连接到同一折脊');
  let target=a.d;
  if(enabled&&opening>EPS&&opening<Math.PI/2-EPS){
    const normal=unit(cross(a.u,b.u));target=sub(a.d,mul(normal,2*dot(a.d,normal)));
  }
  const rotations=new Map();
  for(const [side,f] of halves){
    let angle=0;
    if(enabled&&opening<EPS)angle=Math.PI;
    if(enabled&&opening>EPS&&opening<Math.PI/2-EPS)angle=Math.atan2(dot(f.u,cross(f.d,target)),dot(f.d,target)-dot(f.d,f.u)*dot(target,f.u));
    rotations.set(side,{...f,angle});
  }
  const fixed=[],moving=[];
  pieces.forEach((piece,i)=>{
    if(!selected.has(i)){fixed.push(piece);return}
    // closed 与 dynamic 在同一材料多边形上同步裁分，保证新边的两侧共享同一插值点。
    const paired=piece.closed.map((p,j)=>[...p,...piece.dynamic[j].slice(0,3)]);
    const split=poly=>({closed:poly.map(p=>p.slice(0,5)),dynamic:poly.map(p=>[...p.slice(5),...p.slice(3,5)])});
    const stay=clip(paired,p=>-dist(p)),move=clip(paired,dist);
    if(stay.length)fixed.push(split(stay));
    if(move.length){
      const part=split(move),r=rotations.get(sideOf(part.closed,seam));
      part.dynamic=part.dynamic.map(p=>[...rotate(p,r.o,r.u,r.angle),...p.slice(3)]);
      part.closed=part.closed.map(p=>[...rotate(p,op.origin,u,Math.PI).map(v=>Math.abs(v)<1e-12?0:v),...p.slice(3)]);
      moving.push(part);
    }
  });
  // 保持材料半边相邻；最终层次由合拢前的空间高度决定，不能把整个活动叠层压到最外侧。
  const result=[...fixed,...moving];
  if(op.order&&op.order.length!==result.length)throw Error('反折层序已失效');
  return op.order?op.order.map(i=>result[i]):result;
}
function replay(model,progress){
  const opening=Math.PI*Math.min(progress,1-progress),last=model.operations.length-1;
  let pieces=model.source.map(face=>({closed:face,dynamic:face.map(p=>[...rotate(p,model.origin,model.axis,opening*sideOf(face,model.seam)),...p.slice(3)])}));
  model.operations.forEach((op,i)=>{pieces=applyOperation(pieces,op,model.seam,i<last||progress>=.5,opening)});
  return pieces.map(p=>p.dynamic);
}
function sameShape(a,b){
  return a.length===b.length&&a.every((f,i)=>f.length===b[i].length&&f.every((p,j)=>p.every((v,k)=>Math.abs(v-b[i][j][k])<1e-6)));
}
function checked(model,progress){
  const faces=replay(model,progress);
  if(faces.length>128||!validPaperTopology({faces})||!joinedMaterial(faces))throw Error('反折超出材料连接或面片预算');
  // 同一材料面所有点对都必须等距；也约束未打开的旧折痕，不只检查边长。
  const originals=new Map();
  const original=p=>{const key=p.slice(3).join(',');if(!originals.has(key))originals.set(key,model.source.map(s=>pointOnFace(s,p.slice(3))).find(Boolean));return originals.get(key)};
  for(const f of faces)for(let i=0;i<f.length;i++)for(let j=i+1;j<f.length;j++){
    const a=original(f[i]),b=original(f[j]);
    if(!a||!b||Math.abs(Math.hypot(...sub(a,b))-Math.hypot(...sub(f[i],f[j])))>1e-5)throw Error('反折无法保持纸面长度');
  }
  return faces;
}
export function createReverseModel(item,h){
  if(!h.scope?.length||item.faces.flat().some(p=>Math.abs(p[2])>1e-5))throw Error('请先压平，再选细尖的纸层建立反折');
  const previous=item.reverseModel;
  const model=previous&&validReverseModel(previous)&&sameShape(checked(previous,1),item.faces)?structuredClone(previous):initialModel(item,h);
  if(model.operations.length>=8)throw Error('这张纸的连续反折次数已达上限');
  model.operations.push(operation(item,h,model));
  const beforeClose=replay(model,.999);
  model.operations.at(-1).order=beforeClose.map((face,i)=>({i,z:face.reduce((s,p)=>s+p[2],0)/face.length})).sort((a,b)=>a.z-b.z||a.i-b.i).map(v=>v.i);
  for(const progress of [0,.25,.5,.75,1])checked(model,progress);
  if(!sameMaterialShape(checked(model,0),item.faces))throw Error('反折源纸形不一致，请重新选层');
  return model;
}
function sameMaterialShape(a,b){
  const included=(from,to)=>from.flat().every(p=>{const q=to.map(f=>pointOnFace(f,p.slice(3))).find(Boolean);return q&&near(p,q)});
  return included(a,b)&&included(b,a);
}
export function reverseFaces(model,progress){
  if(!Number.isFinite(progress)||progress<0||progress>1)throw Error('反折进度无效');
  let values=cache.get(model);if(!values){values=new Map();cache.set(model,values)}
  if(!values.has(progress)){if(values.size>=8)values.clear();values.set(progress,checked(model,progress))}
  return values.get(progress);
}
export function validReverseModel(model){
  if(!model||model.version!==1||!Array.isArray(model.source)||model.source.length<2||model.source.length>128)return false;
  const point=(p,n)=>Array.isArray(p)&&p.length===n&&p.every(v=>Number.isFinite(v)&&Math.abs(v)<10000);
  if(!model.source.every(f=>Array.isArray(f)&&f.length>=3&&f.length<=128&&f.every(p=>point(p,5)))||!validPaperTopology({faces:model.source}))return false;
  if(!Array.isArray(model.seam)||model.seam.length!==2||!model.seam.every(p=>point(p,2))||!point(model.origin,3)||!point(model.axis,3)||Math.abs(Math.hypot(...model.axis)-1)>1e-6)return false;
  if(Math.hypot(model.seam[1][0]-model.seam[0][0],model.seam[1][1]-model.seam[0][1])<EPS)return false;
  if(model.source.flat().some(p=>Math.abs(p[2])>1e-5)||Math.abs(model.axis[2])>1e-5||Math.abs(model.origin[2])>1e-5)return false;
  if(model.source.some(f=>f.some(p=>uvSide(p,model.seam)>EPS)&&f.some(p=>uvSide(p,model.seam)<-EPS)))return false;
  const seamPoints=model.source.flatMap(f=>linePoints(f,model.seam));
  if(seamPoints.length<2||seamPoints.some(p=>Math.hypot(...cross(sub(p,model.origin),model.axis))>1e-5))return false;
  if(!Array.isArray(model.operations)||!model.operations.length||model.operations.length>8)return false;
  if(!model.operations.every(op=>op&&Array.isArray(op.starts)&&op.starts.length===1&&point(op.starts[0],2)&&point(op.dest,2)&&point(op.origin,3)&&point(op.direction,3)&&Math.abs(Math.hypot(...op.direction)-1)<1e-6&&Array.isArray(op.scope)&&op.scope.length>0&&op.scope.length<=128&&new Set(op.scope).size===op.scope.length&&op.scope.every(i=>Number.isInteger(i)&&i>=0&&i<128)))return false;
  if(model.operations.some(op=>op.order!==undefined&&(!Array.isArray(op.order)||op.order.length>128||new Set(op.order).size!==op.order.length||op.order.some(i=>!Number.isInteger(i)||i<0||i>=op.order.length))))return false;
  try{
    for(const op of model.operations){
      if(Math.abs(axisDistance(op.starts[0],op.dest)(op.origin))>1e-5||!near(unit(sub([...op.starts[0],0],op.origin)),op.direction))return false;
    }
    checked(model,0);checked(model,.25);checked(model,.75);checked(model,1);return true;
  }catch{return false}
}

export function reverseModelMatches(item){
  return !!item.reverseModel&&validReverseModel(item.reverseModel)&&sameShape(reverseFaces(item.reverseModel,1),item.faces);
}

export function reverseSourceMatches(item,h){
  if(!h.reverseModel||!validReverseModel(h.reverseModel))return false;
  const op=h.reverseModel.operations.at(-1);
  return JSON.stringify(op.starts)===JSON.stringify(h.starts)&&JSON.stringify(op.dest)===JSON.stringify(h.dest)&&JSON.stringify(op.scope)===JSON.stringify(h.scope)&&sameMaterialShape(reverseFaces(h.reverseModel,0),item.faces);
}
