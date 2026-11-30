import {movingComponent} from './crease-graph.mjs';
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const unit=v=>{const l=Math.hypot(...v);return l>1e-8?v.map(n=>n/l):null};
// 只有落点足够接近既有轴的反射终点才吸附，避免把颈尾的新折轴拉到邻近旧痕。
export function alignCrease(start,dest,edges,face,tolerance=.09){
  const nx=start[0]-dest[0],ny=start[1]-dest[1],normalLength=Math.hypot(nx,ny);
  if(normalLength<1e-6)return null;
  const candidates=edges.filter(edge=>edge.crease&&edge.face===face).flatMap(edge=>{
    const [a,b]=edge.points,dx=b[0]-a[0],dy=b[1]-a[1],den=dx*dx+dy*dy,length=Math.sqrt(den);
    if(length<.08||Math.abs(nx*dx+ny*dy)/normalLength/length>.1)return [];
    const t=((start[0]-a[0])*dx+(start[1]-a[1])*dy)/den,reflected=[2*(a[0]+t*dx)-start[0],2*(a[1]+t*dy)-start[1]],error=Math.hypot(reflected[0]-dest[0],reflected[1]-dest[1]);
    return error<tolerance?[{dest:reflected,error}]:[];
  }).sort((a,b)=>a.error-b.error);
  return candidates[0]?.dest||null;
}
// 两个近邻折轴可能分别控制一个纸瓣和两个相连纸瓣。默认局部抓取优先保留未抓的一片，
// 仅在作用域相同的情况下使用距离吸附；整叠模式仍按用户明确选择处理。
export function localCreaseTarget(faces,start,free,hinge,uv,face,all=false){
  if(!hinge)return free;
  const near=Math.hypot(hinge[0]-free[0],hinge[1]-free[1])<.09;
  if(all)return near?hinge:free;
  try{
    const a=movingComponent(faces,start,free,uv,face),b=movingComponent(faces,start,hinge,uv,face);
    const contained=b.every(i=>a.includes(i));
    return contained&&(b.length<a.length||near)?hinge:free;
  }catch{return free}
}
// 由两条纸边的几何关系求反射轴，而不是把整条边当作只能平移的抓点。
export function alignEdges(a,b,c,d,grab){
  const u=unit(sub(b,a)),v=unit(sub(d,c));if(!u||!v)return null;
  const den=cross(u,v),offset=sub(c,a);
  if(Math.abs(den)<1e-7){
    const distance=cross(u,offset);if(Math.abs(distance)<1e-6)return null;
    return {starts:[grab.slice(0,2)],dest:[grab[0]-u[1]*distance,grab[1]+u[0]*distance]};
  }
  const t=cross(offset,v)/den,pivot=[a[0]+u[0]*t,a[1]+u[1]*t],w=sub(grab,pivot);
  const candidates=[1,-1].flatMap(sign=>{
    const axis=unit(u.map((n,i)=>n+sign*v[i]));if(!axis)return [];
    const along=w[0]*axis[0]+w[1]*axis[1],dest=[pivot[0]+2*along*axis[0]-w[0],pivot[1]+2*along*axis[1]-w[1]];
    const delta=sub(d,c),parameter=((dest[0]-c[0])*delta[0]+(dest[1]-c[1])*delta[1])/(delta[0]**2+delta[1]**2);
    return parameter>=-.05&&parameter<=1.05?[{starts:[grab.slice(0,2)],dest}]:[];
  });
  return candidates.sort((p,q)=>Math.hypot(...sub(p.dest,grab))-Math.hypot(...sub(q.dest,grab)))[0]||null;
}
