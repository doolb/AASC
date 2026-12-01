import {baseFaces,baseLayout,hasMiCreases} from './base-fold.mjs';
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
// 鼠标控制收拢量，材料仍沿原解析折痕运动。方向与起手进度在一次拖动中固定，
// 避免纸角抬起后投影绕弯，导致用户朝扶点拖动却永远无法到位。
export function collapseDrag(item,state,uv,origin,project){
  const faces=baseFaces(item,state),at=key=>faces.map(f=>pointOnFace(f,key)).find(Boolean);
  const layout=baseLayout(item),grab=at(uv),support=at(state.support||layout.material([layout.x,layout.y]));
  if(!grab||!support)throw Error('请抓住离扶点更远的纸角');
  const a=project(grab),b=project(support);
  return screenFoldDrag(origin||a,a,b,state.amount);
}

// 收拢与掀纸袋共用单调的屏幕操作量，几何计算仍由各自的材料模型完成。
export function screenFoldDrag(origin,a,b,amount){
  const distance=Math.hypot(b.x-a.x,b.y-a.y);
  if(!Number.isFinite(distance)||distance<24)throw Error('当前画面中抓取点与目标太近，请调整视角或改抓较远的纸角');
  const direction={x:(b.x-a.x)/distance,y:(b.y-a.y)/distance},travel=Math.max(48,distance);
  const start={x:origin.x,y:origin.y};
  return {start,amount,direction,travel,
    target:{x:start.x+direction.x*travel*(1-amount),y:start.y+direction.y*travel*(1-amount)}};
}

export function screenFoldProgress(drag,target){
  const distance=(target.x-drag.start.x)*drag.direction.x+(target.y-drag.start.y)*drag.direction.y;
  if(!Number.isFinite(distance))throw Error('拖动位置无效，请重新抓取纸角');
  return Math.max(0,Math.min(1,drag.amount+distance/drag.travel));
}
export function collapseProgress(state,drag,target){
  return {...state,amount:screenFoldProgress(drag,target)};
}
