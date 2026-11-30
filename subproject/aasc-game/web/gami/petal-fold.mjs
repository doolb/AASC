import {pointOnFace} from './paper-topology.mjs';
import {materialKey,joinedMaterial} from './crease-graph.mjs';
import {keepFoldSource} from './fold-session.mjs';

const sub=(a,b)=>a.slice(0,3).map((n,i)=>n-b[i]);
const dot=(a,b)=>a.reduce((s,n,i)=>s+n*b[i],0);
const length=v=>Math.hypot(...v);
const near=(a,b)=>length(sub(a,b))<1e-6;
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

// 从真实材料邻接中识别花瓣折的三个自由点。相同空间位置的不同材料角不能合并。
export function petalLayout(item,tipUV){
  if(item.faces.flat().some(p=>Math.abs(p[2])>1e-5))return null;
  const key=materialKey(tipUV),incident=item.faces.filter(f=>f.some(p=>materialKey(p.slice(3))===key));
  if(incident.length<4)return null;
  const neighbors=[...new Map(incident.flat().map(p=>[materialKey(p.slice(3)),p])).values()],B=neighbors.find(p=>materialKey(p.slice(3))===key);
  for(const C of neighbors){
    const direction=sub(B,C),R=length(direction);if(R<1e-4)continue;
    const y=direction.map(n=>n/R),axisPoints=neighbors.filter(p=>!near(p,C)&&Math.abs(dot(sub(p,C),y))<1e-6);
    for(const P of axisPoints){
      const r=length(sub(P,C));if(r>=R*.8||r<R*.05)continue;
      const Q=axisPoints.find(p=>near(sub(C,P),sub(p,C)));if(!Q)continue;
      const x=sub(Q,C).map(n=>n/r),normal=cross(x,y);
      if(normal[2]<0)continue;
      const branch=(pivot,side)=>{
        const sides=incident.filter(f=>f.some(p=>materialKey(p.slice(3))===materialKey(pivot.slice(3))));
        return neighbors.find(L=>{
          if(near(L,pivot)||near(L,B)||near(L,C)||Math.sign(dot(sub(L,C),x))!==side)return false;
          if(!sides.some(f=>f.some(p=>materialKey(p.slice(3))===materialKey(L.slice(3)))))return false;
          const pair=item.faces.find(f=>!f.some(p=>materialKey(p.slice(3))===key)&&f.some(p=>materialKey(p.slice(3))===materialKey(L.slice(3)))&&f.some(p=>materialKey(p.slice(3))===materialKey(pivot.slice(3)))&&f.some(p=>near(p,B)));
          return !!pair;
        });
      };
      const L=branch(P,-1),right=branch(Q,1);if(!L||!right)continue;
      const layout={B,C,P,Q,L,right,x,y,normal,r,R};
      // 解析路径必须精确重建当前起手纸形，避免把相似外观误判成可开的纸袋。
      const points=petalPoints(layout,0,1);
      if(!near(points[1],L)||!near(points[2],right))continue;
      return layout;
    }
  }
  return null;
}
function petalPoints(g,angle,sign){
  const a=angle*Math.PI/180,k=Math.cos(a/2),s=Math.sin(a/2),q=g.r/g.R,den=q*q+k*k;
  const at=(origin,u,v,w)=>origin.slice(0,3).map((n,i)=>n+g.x[i]*u+g.y[i]*v+g.normal[i]*w*sign);
  const tip=at(g.C,0,g.R*Math.cos(a),g.R*Math.sin(a));
  const inward=g.r*(q*q-k*k)/den,along=2*g.r*q*k*k/den,height=2*g.r*q*k*s/den;
  return [tip,at(g.P,inward,along,height),at(g.Q,-inward,along,height)];
}
export function petalFaces(item,state=item.coupledFold){
  const g=petalLayout(item,state.tip);if(!g)throw Error('这里还缺少花瓣折的预折痕，请先折两侧并展开');
  const moved=new Map([g.B,g.L,g.right].map((p,i)=>[materialKey(p.slice(3)),petalPoints(g,state.angle,state.sign)[i]]));
  const fixed=[],active=[];
  for(const f of item.faces){
    const next=f.map(p=>[...(moved.get(materialKey(p.slice(3)))||p.slice(0,3)),...p.slice(3)]);
    for(let i=0;i<f.length;i++)for(let j=i+1;j<f.length;j++)if(Math.abs(length(sub(next[i],next[j]))-length(sub(f[i],f[j])))>1e-6)throw Error('相邻折痕还没准备好，无法保持纸面长度');
    (f.some(p=>moved.has(materialKey(p.slice(3))))?active:fixed).push(next);
  }
  const faces=state.sign>0?[...fixed,...active]:[...active,...fixed];
  if(!joinedMaterial(faces))throw Error('纸袋边界尚未完全分开，请补齐预折痕');
  return faces;
}
export function validPetalFold(item){
  const h=item.coupledFold;if(h===undefined)return true;
  if(!h||h.version!==1||h.kind!=='petal'||item.heldFold||item.baseFold||item.placed||!Array.isArray(h.tip)||h.tip.length!==2||!h.tip.every(Number.isFinite)||!Number.isFinite(h.angle)||h.angle<0||h.angle>180||![1,-1].includes(h.sign))return false;
  try{petalFaces(item,h);return true}catch{return false}
}
export function finishPetal(item){
  if(!item.coupledFold||item.coupledFold.angle<165)throw Error('请继续把上层纸角向外翻到接近平放');
  const faces=petalFaces(item,{...item.coupledFold,angle:180});keepFoldSource(item);
  item.faces=faces.map(f=>f.map(p=>[p[0],p[1],Math.abs(p[2])<1e-8?0:p[2],...p.slice(3)]));
  item.folded=true;delete item.coupledFold;delete item.layers;delete item.layerSpacingVersion;
}
export function petalTip(item,state,angle){
  const g=petalLayout(item,state.tip);return g?petalPoints(g,angle,state.sign)[0]:null;
}
