import {pointOnFace} from './paper-topology.mjs';

const EPS=1e-7;
export const materialKey=p=>p.map(n=>Math.round(n/EPS)).join(',');
// 面身份来自材料边界，面在空间中的翻转、平移和显示层序均不改变身份。
export const faceIdentity=face=>face.map(p=>materialKey(p.slice(3))).sort().join('|');
export function axisDistance(start,target){
  const dx=start[0]-target[0],dy=start[1]-target[1],length=Math.hypot(dx,dy);
  if(length<EPS)throw Error('把抓住的位置拖到另一点');
  return p=>((p[0]-(start[0]+target[0])/2)*dx+(p[1]-(start[1]+target[1])/2)*dy)/length;
}

// 活动半面之间共享的材料点必须同时移动。检测边上的细分点，兼容折线交叉产生的 T 形接缝。
export function movingComponent(faces,start,target,uv,faceIndex){
  const distance=axisDistance(start,target),active=faces.map(f=>f.some(p=>distance(p)>EPS));
  const links=faces.map(()=>[]);
  for(let i=0;i<faces.length;i++)for(let j=i+1;j<faces.length;j++){
    if(!active[i]||!active[j])continue;
    const shared=(a,b)=>a.some(p=>{
      if(distance(p)<=EPS)return false;
      const q=pointOnFace(b,p.slice(3));
      return q&&Math.hypot(...q.map((n,k)=>n-p[k]))<EPS;
    });
    if(shared(faces[i],faces[j])||shared(faces[j],faces[i])){links[i].push(j);links[j].push(i)}
  }
  const seed=active[faceIndex]&&pointOnFace(faces[faceIndex],uv)?faceIndex:
    faces.findLastIndex((f,i)=>active[i]&&pointOnFace(f,uv));
  if(seed<0)throw Error('请抓住折线一侧的角或边');
  const selected=new Set([seed]),queue=[seed];
  for(const i of queue)for(const j of links[i])if(!selected.has(j)){selected.add(j);queue.push(j)}
  return [...selected].sort((a,b)=>a-b);
}

// 不同材料面的公共边不能被局部选择撕开；新顶点可能位于另一面边内而不是它的顶点上。
export function joinedMaterial(faces,tolerance=1e-5){
  for(let i=0;i<faces.length;i++)for(let j=i+1;j<faces.length;j++){
    for(const [a,b] of [[faces[i],faces[j]],[faces[j],faces[i]]])for(const p of a){
      const q=pointOnFace(b,p.slice(3));
      if(q&&Math.hypot(...q.map((n,k)=>n-p[k]))>tolerance)return false;
    }
  }
  return true;
}
