import {baseFaces,baseHandles,baseLayout,baseVertices,hasMiCreases,solveBaseAmount} from './base-fold.mjs';
import * as scene from './scene.mjs';

// 专门处理联动底形的抓取事务，普通相机手势仍交给工作台。
export function createBaseControls({getItem,getType,onPreview,onCommit,onCancel,onStatus}){
  const canvas=document.getElementById('view');let active=null;
  const release=id=>{if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id)};
  const clear=()=>{const ids=active?[...active.pointers.keys()]:[];active=null;ids.forEach(release)};
  const reject=message=>{onStatus(message);return true};
  const position=(a,uv,amount)=>{
    const index=a.uvs.findIndex(p=>Math.hypot(p[0]-uv[0],p[1]-uv[1])<1e-7),p=baseVertices(a.type,amount)[index];
    return [a.layout.x+p[0]*a.layout.half,a.layout.y+p[1]*a.layout.half,p[2]*a.layout.half];
  };
  const projected=(a,uv,amount)=>scene.projectPaperPosition(a.item,position(a,uv,amount));
  return {
    get busy(){return !!active},
    cancel(){if(!active)return;clear();onCancel()},
    down(e){
      const item=getItem();if(!item||item.placed)return false;
      if(item.heldFold)return reject('请先完成或取消当前弯折');
      let handles,type=item.baseFold?.type||getType();
      try{handles=baseHandles(item,type)}catch(error){return reject(error.message)}
      const hit=handles.map(uv=>({uv,screen:scene.projectedMaterialPoint(item,uv)})).filter(p=>p.screen?.visible).sort((a,b)=>Math.hypot(a.screen.x-e.clientX,a.screen.y-e.clientY)-Math.hypot(b.screen.x-e.clientX,b.screen.y-e.clientY))[0];
      if(!hit||Math.hypot(hit.screen.x-e.clientX,hit.screen.y-e.clientY)>(e.pointerType==='touch'?32:22))return !!active;
      if(!hasMiCreases(item))return reject('先点「压出米字折痕」，再抓高亮点向内收拢');
      if(active&&[...active.pointers.values()].some(p=>p.uv.every((v,i)=>Math.abs(v-hit.uv[i])<1e-7)))return true;
      if(!active){
        const layout=baseLayout(item),uvs=baseVertices(type,0).map(p=>layout.material([layout.x+p[0]*layout.half,layout.y+p[1]*layout.half]));
        active={item,type,layout,uvs,amount:item.baseFold?.amount||0,pointers:new Map(),changed:false};
      }
      if(active.pointers.size>=2)return true;
      const start=projected(active,hit.uv,active.amount);
      active.pointers.set(e.pointerId,{uv:hit.uv,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,start});
      canvas.setPointerCapture(e.pointerId);onStatus('捏住高亮点向内收拢 · 向外拉可展开');return true;
    },
    move(e){
      if(!active)return false;
      const pointer=active.pointers.get(e.pointerId);if(!pointer)return true;
      pointer.lastX=e.clientX;pointer.lastY=e.clientY;
      const a=active,pointers=[...a.pointers.values()];
      if(!a.changed&&pointers.every(p=>Math.hypot(p.lastX-p.x,p.lastY-p.y)<4))return true;
      try{
        const targets=pointers.map(p=>({x:p.start.x+p.lastX-p.x,y:p.start.y+p.lastY-p.y}));
        a.amount=solveBaseAmount(amount=>pointers.map(p=>projected(a,p.uv,amount)),targets,a.amount);
        const state={version:1,type:a.type,amount:a.amount};
        a.changed=true;onPreview(baseFaces(a.item,state),state);
      }catch(error){onStatus(error.message)}
      return true;
    },
    end(e){
      if(!active||!active.pointers.has(e.pointerId))return false;
      if(e.type!=='pointerup'){clear();onCancel();return true}
      active.pointers.delete(e.pointerId);release(e.pointerId);
      if(active.pointers.size){
        for(const p of active.pointers.values()){p.x=p.lastX;p.y=p.lastY;p.start=projected(active,p.uv,active.amount)}
        return true;
      }
      const a=active;clear();
      if(a.changed)onCommit({version:1,type:a.type,amount:a.amount});else onCancel();
      return true;
    }
  };
}
