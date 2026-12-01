import {sheet} from './fold.mjs';
import {sessionFaces,unfoldLast} from './fold-session.mjs';
import {flattenHeldFold} from './held-fold.mjs';
import {baseFaces,finishBase} from './base-fold.mjs';
import {petalFaces,finishPetal} from './petal-fold.mjs';
import {createReverseModel} from './reverse-fold.mjs';

const clamp=n=>Math.max(0,Math.min(1,n));
const pose=item=>item.standing?[Math.PI/2,item.rot+(item.flipped?Math.PI:0)]:[item.flipped?Math.PI:0,item.rot];
// 缓存只来自本次实际计算；动作文件不携带中间模型，回跳时从最近端点重新执行。
export function createReplay(recipe){
  if(recipe.version!==1||!recipe.actions?.length)throw Error('示例动作格式无效');
  const initial={id:'example-paper',...recipe.paper,faces:sheet(),x:0,y:0,rot:0,placed:false,folded:false};
  const cache=new Map([[0,initial]]);let prepared=null;
  const commits={
    fold:(item,a,h)=>{item.heldFold=h;flattenHeldFold(item,a.keepAngle)},
    reverse:(item,a,h)=>{item.heldFold=h;flattenHeldFold(item,false)},
    base:(item,a)=>{item.baseFold={...a.state,amount:1};finishBase(item)},
    petal:(item,a)=>{item.coupledFold={...a.state,angle:180};finishPetal(item)},
    unfold:item=>unfoldLast(item),flip:item=>{item.flipped=!item.flipped},stand:item=>{item.standing=true}
  };
  function foldFor(source,a){const h=a.fold&&structuredClone(a.fold);if(a.type==='reverse')h.reverseModel=createReverseModel(source,h);return h}
  function remember(n,item){cache.set(n,item);while(cache.size>6)cache.delete([...cache.keys()].find(k=>k!==0&&k!==n))}
  function endpoint(n){
    if(!Number.isInteger(n)||n<0||n>recipe.actions.length)throw Error('无效步骤');
    if(cache.has(n))return cache.get(n);
    const start=Math.max(...[...cache.keys()].filter(k=>k<n));let item=cache.get(start);
    for(let i=start;i<n;i++){
      const a=recipe.actions[i],h=foldFor(item,a),next=structuredClone(item);
      if(!commits[a.type])throw Error('未知折叠动作');
      commits[a.type](next,a,h);item=next;
    }
    remember(n,item);return item;
  }
  function prepare(index){
    if(prepared?.index===index)return prepared;
    const source=endpoint(index),action=recipe.actions[index],h=foldFor(source,action);
    let prior=null;
    if(action.type==='unfold'){
      const a=recipe.actions[index-1];if(a?.type!=='fold')throw Error('展开缺少起手动作');
      const item=endpoint(index-1);prior={item,h:foldFor(item,a)};
    }
    prepared={index,source,action,h,prior};return prepared;
  }
  function sample(index,progress){
    if(!Number.isInteger(index)||index<0||index>=recipe.actions.length||!Number.isFinite(progress))throw Error('无效播放进度');
    const p=clamp(progress),{source,action:a,h,prior}=prepare(index);
    if(p===1){const item=endpoint(index+1);return {item,pose:pose(item),index,progress:p}}
    const samplers={
      fold:()=>sessionFaces(source,h,h.angle*p,0),reverse:()=>sessionFaces(source,h,h.angle*p,0),
      base:()=>baseFaces(source,{...a.state,amount:p}),petal:()=>petalFaces(source,{...a.state,angle:180*p}),
      unfold:()=>sessionFaces(prior.item,prior.h,prior.h.angle*(1-p),0)
    };
    const faces=samplers[a.type]?.()||source.faces;
    if(faces.some(f=>f.some(v=>v.some(n=>!Number.isFinite(n)))))throw Error('折叠求解出现无效坐标');
    const orientation=pose(source);
    if(a.type==='flip')orientation[0]+=(source.flipped?-1:1)*Math.PI*p;
    if(a.type==='stand'){
      const end=pose({...source,standing:true});orientation.forEach((v,i)=>orientation[i]=v+(end[i]-v)*p);
    }
    return {item:{...source,faces},pose:orientation,index,progress:p};
  }
  return {sample,copyEndpoint:n=>structuredClone(endpoint(n)),get cacheSize(){return cache.size}};
}
