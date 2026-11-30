import {pointOnFace} from './paper-topology.mjs';

// 选择身份使用材料坐标，不使用会随折叠、换视角改变的屏幕坐标或面片序号。
export const uvKey=uv=>uv.map(v=>Math.round(v*1e8)).join(',');
export const selectionKey=s=>s.kind==='vertex'?'v:'+uvKey(s.uv):'e:'+[uvKey(s.a),uvKey(s.b)].sort().join('|');
export function onSegment(uv,a,b){
  const x=b[0]-a[0],y=b[1]-a[1],u=uv[0]-a[0],v=uv[1]-a[1],length=x*x+y*y;
  return length>1e-16&&Math.abs(x*v-y*u)<1e-8*Math.sqrt(length)&&u*x+v*y>=-1e-8&&u*x+v*y<=length+1e-8;
}
export const containsUV=(s,uv)=>s.kind==='vertex'?uvKey(s.uv)===uvKey(uv):onSegment(uv,s.a,s.b);
export function selectionUVs(faces,selection){
  const points=new Map();
  for(const p of faces.flat())if(selection.some(s=>containsUV(s,p.slice(3))))points.set(uvKey(p.slice(3)),p.slice(3));
  return [...points.values()];
}
export function outerEdge(faces,a,b){
  const mid=a.map((v,k)=>(v+b[k])/2);
  // 相邻材料面的公共边属于内部折痕，只有单侧材料面的线段才是外边界。
  return faces.filter(face=>face.some((p,i)=>onSegment(mid,p.slice(3),face[(i+1)%face.length].slice(3)))).length===1;
}
export function validPins(pins){
  return pins===undefined||(Array.isArray(pins)&&pins.length<=160&&pins.every(p=>p&&Array.isArray(p.uv)&&p.uv.length===2&&p.uv.every(v=>Number.isFinite(v)&&Math.abs(v)<10000)&&Array.isArray(p.position)&&p.position.length===3&&p.position.every(v=>Number.isFinite(v)&&Math.abs(v)<10000))&&new Set(pins.map(p=>uvKey(p.uv))).size===pins.length);
}
export function pinsMatch(faces,pins=[],tolerance=1e-6){
  if(!validPins(pins))return false;
  return pins.every(pin=>{
    const p=faces.map(f=>pointOnFace(f,pin.uv)).find(Boolean);
    return p&&Math.hypot(...p.slice(0,3).map((v,k)=>v-pin.position[k]))<=tolerance;
  });
}
export function changePins(item,faces,selection,fix){
  const uvs=selectionUVs(item.faces,selection),keys=new Set(uvs.map(uvKey));
  const pins=(item.gripPins||[]).filter(p=>!keys.has(uvKey(p.uv)));
  if(fix)for(const uv of uvs){const p=faces.map(f=>pointOnFace(f,uv)).find(Boolean);if(p)pins.push({uv,position:p.slice(0,3)})}
  if(!validPins(pins))throw Error('固定点过多，请减少选择');
  return pins;
}

// 将同一条可见直边的碎段并为候选；折起后的拐角保留为两个可独立选中的边。
export function mergeEdges(edges){
  const result=[...new Map(edges.map(e=>[selectionKey({...e,kind:'edge'}),{...e,kind:'edge'}])).values()];
  let changed=true;
  while(changed){
    changed=false;
    outer:for(let i=0;i<result.length;i++)for(let j=i+1;j<result.length;j++){
      const a=result[i],b=result[j],shared=[a.a,a.b].find(uv=>uvKey(uv)===uvKey(b.a)||uvKey(uv)===uvKey(b.b));if(!shared)continue;
      const ai=uvKey(a.a)===uvKey(shared)?1:0,bi=uvKey(b.a)===uvKey(shared)?1:0;
      const first=[a.a,a.b][ai],last=[b.a,b.b][bi];if(!onSegment(shared,first,last))continue;
      const x=a.points[ai],y=b.points[bi],middle=a.points[1-ai],distance=(p,q)=>Math.hypot(...p.map((v,k)=>v-q[k]));
      if(Math.abs(distance(x,middle)+distance(middle,y)-distance(x,y))>1e-6)continue;
      result[i]={...a,a:first,b:last,points:[x,y],screens:[a.screens[ai],b.screens[bi]]};result.splice(j,1);changed=true;break outer;
    }
  }
  return result;
}

export function pickSelection(controls,e){
  const radius=e.pointerType==='touch'?22:10;
  const points=controls.points.map(p=>({kind:'vertex',uv:p.uv,point:p.point,screen:p.screen,distance:Math.hypot(p.screen.x-e.clientX,p.screen.y-e.clientY)})).sort((a,b)=>a.distance-b.distance);
  if(points[0]?.distance<=radius)return points[0];
  const edges=controls.edges.map(edge=>{
    const [a,b]=edge.screens,dx=b.x-a.x,dy=b.y-a.y,den=dx*dx+dy*dy,t=den?Math.max(0,Math.min(1,((e.clientX-a.x)*dx+(e.clientY-a.y)*dy)/den)):0;
    const mt=t*a.depth/((1-t)*b.depth+t*a.depth);
    return {...edge,kind:'edge',uv:edge.a.map((v,k)=>v+(edge.b[k]-v)*mt),distance:Math.hypot(e.clientX-a.x-dx*t,e.clientY-a.y-dy*t)};
  }).sort((a,b)=>a.distance-b.distance);
  return edges[0]?.distance<=(e.pointerType==='touch'?24:12)?edges[0]:null;
}
