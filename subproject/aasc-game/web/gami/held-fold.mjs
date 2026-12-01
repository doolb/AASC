import {validReverseModel,reverseSourceMatches} from './reverse-fold.mjs';
import {petalFaces} from './petal-fold.mjs';
import {corners,fold} from './fold.mjs';
import {recordCreases,validPaperTopology} from './paper-topology.mjs';
import {baseFaces} from './base-fold.mjs';
import {isContinuous,pressedShape} from './hand-fold.mjs';
import {sessionFaces,validScope,recordSessionCreases,keepFoldSource} from './fold-session.mjs';

// 待压平状态只保存重建参数；原始面片始终保持不变，避免反复拖动造成几何误差。
export function heldFaces(item){
  if(item.baseFold)return baseFaces(item);
  if(item.coupledFold)return petalFaces(item);
  const h=item.heldFold?pressedShape(item,item.heldFold):null;
  return h?sessionFaces(item,h):item.faces;
}

// 继续拖动时从已保存的弯曲量起算，向回拖也能减小弯曲，避免每次松手后只增不减。
export function adjustedCurl(held,target){
  // 从吸附形状重新拖开时，以目标的相对位移抬起纸瓣，而非继续保持零弯曲。
  if(held.snapped)return Math.min(.14,Math.hypot(target[0]-held.dest[0],target[1]-held.dest[1])*.16);
  const [start]=held.starts;
  const distance=p=>Math.hypot(p[0]-start[0],p[1]-start[1]);
  return Math.max(0,Math.min(held.curl>.14?.42:.14,held.curl+(distance(target)-distance(held.dest))*.16));
}

export function validHeldFold(item){
  const h=item.heldFold;
  if(item.reverseModel!==undefined&&!validReverseModel(item.reverseModel))return false;
  if(h===undefined)return true;
  if(!validScope(item.faces,h?.scope))return false;
  if(h?.inward!==undefined&&typeof h.inward!=='boolean')return false;
  const point=p=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&Math.abs(n)<10000);
  if(!h||!Array.isArray(h.starts)||h.starts.length!==1||!h.starts.every(point)||!point(h.dest))return false;
  if(!['corner','edge'].includes(h.kind)||!Number.isInteger(h.index)||h.index<0||h.index>=corners(item.faces).length)return false;
  if(h.mode!==undefined&&!['fold','precrease'].includes(h.mode))return false;
  if(h.pick!==undefined&&!point(h.pick))return false;
  if(h.other!==undefined&&!point(h.other))return false;
  if(h.material!==undefined&&!point(h.material))return false;
  if(h.snapped!==undefined&&h.snapped!==true)return false;
  if(h.snapTarget!==undefined&&(!h.snapped||!point(h.snapTarget)))return false;
  if(h.handVersion!==undefined&&!isContinuous(h))return false;
  if(h.foldSign!==undefined&&(!isContinuous(h)||![1,-1].includes(h.foldSign)))return false;
  if(h.foldSign!==undefined&&h.angle!==0&&Math.sign(h.angle)!==h.foldSign)return false;
  if(isContinuous(h)?!Number.isFinite(h.angle)||Math.abs(h.angle)>180:![180,-180].includes(h.angle))return false;
  if(!Number.isFinite(h.curl)||h.curl<0||h.curl>.42)return false;
  if(h.pressed!==undefined&&(!isContinuous(h)||!Array.isArray(h.pressed)||h.pressed.length>64||h.pressed.some((p,i)=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||p[0]<0||p[1]>1||p[0]>=p[1]||(i>0&&p[0]<=h.pressed[i-1][1]))||Math.abs(h.angle)<150))return false;
  if(h.reverseModel!==undefined&&(!h.inward||h.curl!==0||h.pressed?.length||!reverseSourceMatches(item,h)))return false;
  try{heldFaces(item);return true}catch{return false}
}

export function flattenHeldFold(item,keepAngle=false){
  const h=item.heldFold;
  if(!h)return false;
  if(h.inward&&!h.reverseModel)throw Error('这是旧版夹层预览，请重新选择内反折或取消');
  if(h.reverseModel&&(keepAngle||Math.abs(h.angle)<179))throw Error('请把反折进度拖到100%，完全合拢后确认');
  const faces=sessionFaces(item,h,keepAngle?h.angle:(h.foldSign||Math.sign(h.angle)||1)*180,0);
  recordSessionCreases(item,h);keepFoldSource(item);
  item.faces=faces;delete item.reverseModel;if(h.reverseModel)item.reverseModel=structuredClone(h.reverseModel);item.folded=true;delete item.heldFold;delete item.layers;delete item.layerSpacingVersion;
  return true;
}

// 预折痕只改变材料分区。逐个原面裁分并继承该面层位移，不用折后面片顺序推断原层次。
export function precreaseFold(item,starts,dest,scope){
  sessionFaces(item,{starts,dest,scope,angle:180,curl:0}); // 复用公共平面、有效折线及多角互不重叠校验。
  const next=structuredClone(item),pieces=[];
  recordSessionCreases(next,{starts,dest,scope});
  const clip=(face,distance)=>{
    const out=[];
    face.forEach((a,i)=>{
      const b=face[(i+1)%face.length],da=distance(a),db=distance(b);
      if(da>=-1e-9)out.push(a.slice());
      if(da*db<0&&Math.min(Math.abs(da),Math.abs(db))>1e-9)out.push(a.map((v,k)=>v+(b[k]-v)*da/(da-db)));
    });
    const area=Math.abs(out.reduce((sum,a,i)=>{const b=out[(i+1)%out.length];return sum+a[3]*b[4]-a[4]*b[3]},0));
    return area>1e-10?out:null;
  };
  item.faces.forEach((face,index)=>{
    let parts=[face];
    if(scope&&!scope.includes(index)){pieces.push({face,index});return}
    for(const start of starts){
      const dx=start[0]-dest[0],dy=start[1]-dest[1],x=(start[0]+dest[0])/2,y=(start[1]+dest[1])/2;
      const distance=p=>(p[0]-x)*dx+(p[1]-y)*dy;
      parts=parts.flatMap(part=>{
        const ds=part.map(distance);
        if(Math.min(...ds)>=-1e-9||Math.max(...ds)<=1e-9)return [part.map(p=>p.slice())];
        return [clip(part,distance),clip(part,p=>-distance(p))].filter(Boolean);
      });
    }
    for(const face of parts)pieces.push({face,index});
  });
  next.faces=pieces.map(p=>p.face);
  if(item.layers)next.layers=pieces.map(p=>item.layers[p.index].slice());
  delete next.heldFold;
  if(!validPaperTopology(next))throw Error('折痕分区过多，请减少此纸的折叠次数');
  Object.assign(item,next);delete item.heldFold;
  return true;
}
// 原面片一直保留，取消整轮弯折不会删除之前已确认的折痕。
export function cancelHeldFold(item){
  if(!item.heldFold)return false;
  delete item.heldFold;return true;
}
