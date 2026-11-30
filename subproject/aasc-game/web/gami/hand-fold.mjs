import {foldCreases,pointOnFace} from './paper-topology.mjs';

const clamp=v=>Math.max(0,Math.min(1,v));
export const isContinuous=h=>h?.handVersion===2;

// 重抓只调整角度，保持折轴；弯曲宽度在平放端连续消失，原先保持的宽度不跳变。
export function handCurl(held,degrees){
  const a=Math.abs(degrees)*Math.PI/180,b=Math.abs(held.angle)*Math.PI/180;
  if(Math.sin(b)>.01)return Math.min(.14,held.curl*Math.sin(a)/Math.sin(b));
  return Math.max(0,Math.min(.14,held.curl*Math.abs(degrees)/Math.max(1,Math.abs(held.angle))+.1*Math.sin(a)));
}

export function movingPoint(held,p){
  const a=held.starts[0],b=held.dest;
  return (p[0]-(a[0]+b[0])/2)*(a[0]-b[0])+(p[1]-(a[1]+b[1])/2)*(a[1]-b[1])>1e-7;
}

// 连续翻动求解器只计算抓点，弯曲带内使用与网格相同的分段插值。
export function handPoint(item,held,point,degrees){
  const a=held.starts[0],b=held.dest,dx=a[0]-b[0],dy=a[1]-b[1],length=Math.hypot(dx,dy),nx=dx/length,ny=dy/length;
  const distance=p=>(p[0]-(a[0]+b[0])/2)*nx+(p[1]-(a[1]+b[1])/2)*ny,d=distance(point);
  if(d<=0)return point.slice(0,3);
  const angle=Math.abs(degrees)*Math.PI/180,width=Math.min(handCurl(held,degrees),Math.max(...item.faces.flat().map(distance)));
  const sample=s=>{
    if(width<1e-6||angle<1e-8)return [s*Math.cos(angle),s*Math.sin(angle)];
    const r=width/angle,t=Math.min(angle,s/r),tail=Math.max(0,s-width);
    return [r*Math.sin(t)+tail*Math.cos(angle),r*(1-Math.cos(t))+tail*Math.sin(angle)];
  };
  let [horizontal,height]=sample(d);
  if(width>1e-6&&d<width){const index=Math.floor(d/width*8),from=width*index/8,to=width*(index+1)/8,t=(d-from)/(to-from),lo=sample(from),hi=sample(to);horizontal=lo[0]+(hi[0]-lo[0])*t;height=lo[1]+(hi[1]-lo[1])*t}
  return [point[0]+(horizontal-d)*nx,point[1]+(horizontal-d)*ny,Math.sign(degrees)*height];
}

// 折轴上的空间区间用于抹压与显示；相同层的重叠段合并，避免要求重复压同一位置。
export function pressLine(item,held=item.heldFold){
  const active=held.scope?item.faces.filter((_,i)=>held.scope.includes(i)):item.faces;
  const segments=foldCreases(active,held.starts,held.dest).flatMap(([a,b])=>{
    for(const face of active){const p=pointOnFace(face,a),q=pointOnFace(face,b);if(p&&q)return [[p,q]]}return [];
  });
  if(!segments.length)throw Error('没有可压实的折线');
  const start=held.starts[0],dest=held.dest,dx=dest[0]-start[0],dy=dest[1]-start[1],length=Math.hypot(dx,dy),axis=[-dy/length,dx/length];
  const value=p=>p[0]*axis[0]+p[1]*axis[1],all=segments.flat().sort((a,b)=>value(a)-value(b));
  const a=all[0],b=all.at(-1),size=value(b)-value(a);
  return {a,b,ranges:mergeRanges(segments.map(s=>s.map(p=>(value(p)-value(a))/size).sort((l,r)=>l-r)))};
}
export function mergeRanges(ranges){
  const result=[];
  for(const [a,b] of ranges.map(([a,b])=>[clamp(a),clamp(b)]).sort((a,b)=>a[0]-b[0])){
    if(b-a<1e-7)continue;
    const last=result.at(-1);if(last&&a<=last[1]+1e-7)last[1]=Math.max(last[1],b);else result.push([a,b]);
  }
  return result;
}
export function pressCoverage(held,line){
  const covered=(held.pressed||[]).reduce((sum,[a,b])=>sum+line.ranges.reduce((s,[lo,hi])=>s+Math.max(0,Math.min(hi,b)-Math.max(lo,a)),0),0);
  return clamp(covered/line.ranges.reduce((sum,[a,b])=>sum+b-a,0));
}
export function pressSample(point,a,b,radius){
  const dx=b.x-a.x,dy=b.y-a.y,den=dx*dx+dy*dy;if(den<16)return null;
  const t=clamp(((point.x-a.x)*dx+(point.y-a.y)*dy)/den);
  return Math.hypot(point.x-a.x-dx*t,point.y-a.y-dy*t)<=radius?t:null;
}
export function strokePress(held,line,previous,next,padding=0){
  if(previous===null||next===null||Math.abs(previous-next)<1e-5)return held;
  const lo=Math.min(previous,next)-padding,hi=Math.max(previous,next)+padding;
  const pieces=line.ranges.map(([a,b])=>[Math.max(a,lo),Math.min(b,hi)]).filter(([a,b])=>b>a);
  const pressed=mergeRanges([...(held.pressed||[]),...pieces]);
  // 持久化只接受有限区间数；极端碎点保留已压区间，不生成无界存档。
  if(pressed.length>64)return held;
  return {...held,pressed};
}

// 折角和曲率随总覆盖收紧；局部压过的位置单独显示，避免伪造局部纸面拉伸。
export function pressedShape(item,held){
  if(!held.pressed?.length)return held;
  const progress=pressCoverage(held,pressLine(item,held));
  return {...held,angle:held.angle+(Math.sign(held.angle)*180-held.angle)*progress,curl:held.curl*(1-progress)};
}
