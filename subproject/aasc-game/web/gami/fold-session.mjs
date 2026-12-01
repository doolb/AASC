import {reverseFaces,reverseModelMatches} from './reverse-fold.mjs';
import {fold} from './fold.mjs';
import {recordCreases,validPaperTopology,splitRecordedCreases,pointOnFace,layerDisplacements,paperThickness} from './paper-topology.mjs';
import {joinedMaterial,movingComponent,axisDistance} from './crease-graph.mjs';

export function foldScope(item,start,target,uv,face,all=false){
  return all?item.faces.map((_,i)=>i):movingComponent(item.faces,start,target,uv,face);
}
export function validScope(faces,scope){
  return scope===undefined||Array.isArray(scope)&&scope.length>0&&scope.length<=faces.length&&new Set(scope).size===scope.length&&scope.every(i=>Number.isInteger(i)&&i>=0&&i<faces.length);
}
// scope 索引不可变的起手纸形；预览条带和提交面片不反过来改变抓取身份。
export function sessionFaces(item,h,degrees=h.angle,curl=h.curl){
  if(h.inward&&h.reverseModel)return reverseFaces(h.reverseModel,Math.abs(degrees)/180);
  if(!validScope(item.faces,h.scope))throw Error('纸层选择已失效，请重新抓取');
  if(!h.scope)return fold(item.faces,h.starts,h.dest,degrees,curl);
  const selected=new Set(h.scope),active=item.faces.filter((_,i)=>selected.has(i));
  const rest=item.faces.filter((_,i)=>!selected.has(i));
  const changed=fold(active,h.starts,h.dest,degrees,curl,rest.length>0);
  let result=degrees<0?[...changed,...rest]:[...rest,...changed];
  if(h.inward){
    const distance=axisDistance(h.starts[0],h.dest),moving=[],fixed=[];
    for(const face of changed){const uv=face.reduce((s,p)=>s.map((v,i)=>v+p[i+3]/face.length),[0,0]),source=active.map(f=>pointOnFace(f,uv)).find(Boolean);(source&&distance(source)>1e-7?moving:fixed).push(face)}
    if(fixed.length<2)throw Error('这一处没有可折入的两侧纸层');
    const middle=Math.ceil(fixed.length/2);
    result=[...rest,...fixed.slice(0,middle),...moving,...fixed.slice(middle)];
  }
  if(!joinedMaterial(result))throw Error('这些纸层连在一起，请连同相邻纸瓣折叠');
  return result;
}
// 新反折直接按材料位置分层；后面的显示让位仅为读取旧版夹层预览保留，旧预览不能直接提交。
export function sessionLayers(item,h,faces){
  const offsets=layerDisplacements(faces,paperThickness(item));if(h?.reverseModel||!h?.inward||!h.scope)return offsets;
  const distance=axisDistance(h.starts[0],h.dest),active=h.scope.map(i=>item.faces[i]);
  const kinds=faces.map(face=>{const uv=face.reduce((s,p)=>s.map((v,i)=>v+p[i+3]/face.length),[0,0]),source=active.map(f=>pointOnFace(f,uv)).find(Boolean);return source?(distance(source)>1e-7?'moving':'fixed'):'rest'});
  const moving=kinds.map((v,i)=>v==='moving'?i:-1).filter(i=>i>=0),sign=Math.sign(h.angle)||1;
  const gap=Math.max(0,...faces.filter((_,i)=>kinds[i]==='moving').flat().map(p=>Math.abs(p[2])))+paperThickness(item)*2*Math.sin(Math.abs(h.angle)*Math.PI/180);
  kinds.forEach((kind,i)=>{if(kind==='fixed'&&(sign>0?i>Math.max(...moving):i<Math.min(...moving)))offsets[i][2]+=sign*gap});
  return offsets;
}
export function recordSessionCreases(item,h){
  const partial={faces:h.scope?item.faces.filter((_,i)=>h.scope.includes(i)):item.faces,creases:item.creases};
  recordCreases(partial,h.starts,h.dest);item.creases=partial.creases;
}
const storedVertices=h=>h.faces.reduce((s,f)=>s+f.length,0)+(h.reverseModel?.source.reduce((s,f)=>s+f.length,0)||0);
export function keepFoldSource(item){
  const history=[...(item.foldHistory||[]),{faces:structuredClone(item.faces),...(reverseModelMatches(item)?{reverseModel:structuredClone(item.reverseModel)}:{}),...(item.layers?{layers:structuredClone(item.layers),layerSpacingVersion:item.layerSpacingVersion}:{})}];
  const count=()=>history.reduce((s,h)=>s+storedVertices(h),0);
  while(history.length>24||count()>32768)history.shift();
  item.foldHistory=history;
}
export function unfoldLast(item){
  if(item.heldFold||item.baseFold||item.coupledFold)throw Error('请先压实或取消当前折叠');
  const previous=item.foldHistory?.at(-1);if(!previous)throw Error('没有可直接展开的上一折，请使用分开工具');
  const source=structuredClone(previous.faces);
  item.faces=previous.reverseModel?source:splitRecordedCreases(source,item.creases);delete item.reverseModel;
  if(previous.reverseModel)item.reverseModel=structuredClone(previous.reverseModel);
  delete item.layers;delete item.layerSpacingVersion;
  if(previous.layers){
    // 旧层位移跟随材料面裁分继承，不用新显示顺序推断原位移。
    item.layers=item.faces.map(face=>{const uv=face.reduce((a,p)=>a.map((v,k)=>v+p[k+3]/face.length),[0,0]);return previous.layers[source.findIndex(f=>pointOnFace(f,uv))].slice()});item.layerSpacingVersion=previous.layerSpacingVersion;
  }
  item.foldHistory=item.foldHistory.slice(0,-1);item.folded=!!item.foldHistory.length;
  return true;
}
export function validFoldHistory(item){
  if(item.flipped!==undefined&&typeof item.flipped!=='boolean')return false;
  if(item.standing!==undefined&&typeof item.standing!=='boolean')return false;
  if(item.foldHistory===undefined)return true;
  const hs=item.foldHistory;
  if(!Array.isArray(hs)||hs.length>24)return false;
  let count=0;
  return hs.every(h=>h&&Array.isArray(h.faces)&&h.faces.length>0&&h.faces.every(f=>Array.isArray(f)&&f.length>=3&&f.length<=128&&f.every(p=>Array.isArray(p)&&p.length===5&&p.every(n=>Number.isFinite(n)&&Math.abs(n)<10000)))&&validPaperTopology(h)&&(h.reverseModel===undefined||reverseModelMatches(h))&&(count+=storedVertices(h))<=32768);
}
