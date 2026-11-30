import {baseFaces,baseLayout,hasMiCreases,solveBaseAmount} from './base-fold.mjs';
import {pointOnFace} from './paper-topology.mjs';

// 由抓取位置判定现有折线图的收拢分支；需要用户先留下折痕并明确扶住一处。
export function collapseStart(item,uv,support){
  if(!support||!hasMiCreases(item))return null;
  const layout=baseLayout(item),p=item.faces.map(f=>pointOnFace(f,uv)).find(Boolean);
  if(!p)return null;
  const x=Math.abs(p[0]-layout.x)/layout.half,y=Math.abs(p[1]-layout.y)/layout.half;
  const corner=Math.abs(x-1)<1e-5&&Math.abs(y-1)<1e-5;
  const edge=Math.abs(Math.max(x,y)-1)<1e-5&&Math.min(x,y)<1e-5;
  if(!corner&&!edge)return null;
  return {version:1,type:corner?'square':'triangle',amount:0,support:support.slice()};
}
export function collapseProgress(item,state,uv,target,project){
  const at=amount=>{
    const faces=baseFaces(item,{...state,amount}),p=faces.map(f=>pointOnFace(f,uv)).find(Boolean);
    if(!p)throw Error('抓取点不在当前纸张上');return [project(p)];
  };
  return {...state,amount:solveBaseAmount(at,[target],state.amount)};
}
