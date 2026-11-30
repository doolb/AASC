import * as scene from './scene.mjs';
import {heldFaces} from './held-fold.mjs';
import {gripModel,materialGrip,gripPoint,moveGrips,carryFaces,supportPoint,materialPoint} from './grip-paper.mjs';
import {uvKey} from './material-selection.mjs';

// 鼠标只操纵一只手，另一只手自动扶住；触控第二指替换自动扶点，两个目标独立求解。
export function createHandsControls({getItem,getSelection=()=>null,getAction=()=>({kind:'move',whole:false}),enabled,onPreview,onCommit,onCancel,onStatus,showHands}){
  const canvas=document.getElementById('view');let active=null,pin=null,frame=0;
  const release=id=>{if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id)};
  const clear=()=>{const ids=active?[...active.pointers.keys()]:[];active=null;cancelAnimationFrame(frame);frame=0;ids.forEach(release);showHands([])};
  const point=(a,p)=>materialPoint(a.faces,p.uv);
  const pick=e=>{
    const selected=getSelection()?.pick(e),selectedItem=getItem();
    if(selected&&selectedItem)return {...selected,id:selectedItem.id,point:materialPoint(heldFaces(selectedItem),selected.uv)};
    const surface=scene.gripHit(e);if(surface)return surface;
    const item=getItem();if(!item)return null;
    const points=scene.paperControls(item,heldFaces(item)).points.filter(p=>p.screen.visible).sort((a,b)=>Math.hypot(a.screen.x-e.clientX,a.screen.y-e.clientY)-Math.hypot(b.screen.x-e.clientX,b.screen.y-e.clientY));
    const p=points[0];return p&&Math.hypot(p.screen.x-e.clientX,p.screen.y-e.clientY)<22?{id:item.id,uv:p.uv,point:p.point}:null;
  };
  function refresh(){
    if(!active)return;
    const a=active,all=[...a.pointers.values()],points=all.length===2?[all[0],all[1]]:[{uv:a.support},all[0]];
    showHands(points.map(p=>({...scene.projectPaperPosition(a.item,point(a,p)),press:a.pressing&&p===all[0],label:p===all[0]&&all.length===1?(a.pressing?'压':'抓'):undefined})));
  }
  function update(){
    frame=0;if(!active)return;const a=active,all=[...a.pointers.values()];
    try{
      let result;
      if(a.whole){
        const p=all[0],target=scene.gripTarget(a.item,p.origin,p.lastX-p.x,p.lastY-p.y,p.height),delta=target.map((v,k)=>v-p.origin[k]);
        a.pose={delta,angle:a.angle,center:p.origin};
        result={faces:carryFaces(a.source,delta,a.angle,p.origin),blocked:false};
      }else{
        const grips=[],targets=[];
        for(const p of all){
          const target=scene.gripTarget(a.item,p.origin,p.lastX-p.x,p.lastY-p.y,p.height),delta=target.map((v,k)=>v-p.origin[k]);
          for(const member of p.members){grips.push(member.grip);targets.push(member.origin.map((v,k)=>v+delta[k]))}
        }
        if(all.length===1&&!a.model.fixed.size&&a.supportGrip){grips.unshift(a.supportGrip);targets.unshift(a.supportPosition)}
        result=moveGrips(a.model,grips,targets);
      }
      a.faces=result.faces;a.changed=JSON.stringify(a.faces)!==JSON.stringify(a.source);onPreview(a.faces);
      const hint=a.touch?(a.kind==='lift'?'上下拖动抬放 · 松手保持':a.kind==='rotate'?'左右拖动转纸 · 松手保持':'拖动操纸 · 可切换抬放手势'):(a.whole?'双手拿起 · 滚轮抬高 · Q/E 旋转 · 松手保持':'另一只手已扶住 · 滚轮抬起/放下 · 松手保持');
      onStatus(result.blocked?'纸层接触或已拉紧 · 换方向或抬起':a.pressing?'另一只手扶住 · 沿折痕轻压 · 松手保持':hint);refresh();
    }catch(error){onStatus(error.message)}
  }
  const queue=()=>{if(!frame)frame=requestAnimationFrame(update)};
  return {
    get busy(){return !!active},get support(){return pin},
    reset(){pin=null;this.cancel()},
    cancel(){if(!active)return;clear();onCancel()},
    refresh,
    setSupport(uv){const item=getItem();if(!item||active)return;pin={id:item.id,uv};showHands([{...scene.projectPaperPosition(item,materialPoint(heldFaces(item),uv)),label:'按住'}]);onStatus('已换扶纸位置 · 拖动另一侧')},
    down(e){
      if(!enabled())return false;
      const action=getAction(e);if(['support','open'].includes(action.kind))return false;
      const hit=pick(e),item=getItem();
      if(!hit||hit.id!==item?.id)return false;
      if(e.button===2){
        if(active)return true;
        pin={id:item.id,uv:hit.uv};showHands([{...scene.projectPaperPosition(item,materialPoint(heldFaces(item),hit.uv)),label:'按住'}]);onStatus('已换扶纸位置 · 左键拖另一侧');return true;
      }
      if(e.button!==0)return false;
      if(active){
        if(e.pointerType!=='touch'||active.pointers.size>=2||active.whole||!['move','free'].includes(active.kind))return true;
        const a=active,grip=materialGrip(a.model,hit.uv),origin=gripPoint(a.model,grip);
        if(a.model.fixed.size&&grip.ids.some((id,i)=>grip.weights[i]>.001&&a.model.fixed.has(id))){onStatus('这个位置已固定，请先解除固定');return true}
        a.pointers.set(e.pointerId,{uv:hit.uv,grip,origin,members:[{grip,origin}],x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,height:0});
        canvas.setPointerCapture(e.pointerId);refresh();return true;
      }
      // 首次找折线和已锁定单轴的翻动由原手工几何完成；Shift 整体拿起仍须遵守固定点限制。
      if(!e.shiftKey&&!action.whole&&!item.placed&&(item.heldFold||!item.creases?.length||action.kind==='move'&&(getSelection()?.entries.length||0)<=1))return false;
      const source=heldFaces(item),whole=e.shiftKey||action.whole||!!item.placed;
      if(whole&&item.gripPins?.length){onStatus('纸上有固定点，请先解除固定再拿起整纸');return true}
      try{
        const model=whole?null:gripModel({...item,faces:source}),grip=model?materialGrip(model,hit.uv):null;
        const group=getSelection()?.group(hit)||[],uvs=group.length?group:[hit.uv],keys=new Set(uvs.map(uvKey));
        if(!whole&&item.gripPins?.some(p=>keys.has(uvKey(p.uv)))){onStatus('选区包含固定点，请先解除固定或选择其他位置');return true}
        const origin=materialPoint(source,hit.uv);let support=item.gripPins?.[0]?.uv||(pin?.id===item.id?pin.uv:supportPoint(source,hit.uv));
        // 整组抓取时自动扶点不能落在正在移动的组内；全纸被选中则不另加扶点。
        if(group.length&&keys.has(uvKey(support))&&!item.gripPins?.length)support=source.flat().filter(p=>!keys.has(uvKey(p.slice(3)))).sort((a,b)=>Math.hypot(...b.slice(3).map((v,k)=>v-hit.uv[k]))-Math.hypot(...a.slice(3).map((v,k)=>v-hit.uv[k])))[0]?.slice(3)||hit.uv;
        const supportGrip=model&&!keys.has(uvKey(support))?materialGrip(model,support):null;
        if(!whole&&!group.length&&Math.hypot(...support.map((v,k)=>v-hit.uv[k]))<.03){onStatus('请抓扶纸点的另一侧，或按 Shift 拿起整纸');return true}
        const members=model?uvs.map(uv=>{const grip=materialGrip(model,uv);return {grip,origin:gripPoint(model,grip)}}):[];
        const pressing=e.altKey||action.kind==='press';
        active={item,source,faces:source,whole,model,kind:action.kind,touch:e.pointerType==='touch',pressing,support,supportGrip,supportPosition:materialPoint(source,support),angle:0,changed:false,pointers:new Map([[e.pointerId,{uv:hit.uv,grip,origin,members,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,height:pressing?-.06:0}]])};
        canvas.setPointerCapture(e.pointerId);onPreview(source);onStatus(whole?'双手拿起 · 拖动移动 · 滚轮抬高 · Q/E 旋转':'捏住纸面 · 另一只手自动扶住');refresh();return true;
      }catch(error){onStatus(error.message);return true}
    },
    move(e){
      if(!active)return false;const p=active.pointers.get(e.pointerId);if(!p)return true;
      const dx=e.clientX-p.x,dy=e.clientY-p.y;
      if(active.kind==='lift')p.height=Math.max(-2,Math.min(2,-dy*.006));
      if(active.kind==='rotate')active.angle=dx*.01;
      if(!['lift','rotate'].includes(active.kind)){p.lastX=e.clientX;p.lastY=e.clientY}
      if(Math.hypot(dx,dy)>2)queue();return true;
    },
    wheel(e){
      if(!active)return false;e.preventDefault();
      const p=[...active.pointers.values()].at(-1);p.height=Math.max(-2,Math.min(2,p.height-e.deltaY*.002));queue();return true;
    },
    key(e){
      if(e.key==='Escape'){if(active){this.cancel();return true}pin=null;showHands([]);return false}
      if(!active?.whole||!['q','e','Q','E'].includes(e.key))return false;
      active.angle+=(e.key.toLowerCase()==='q'?1:-1)*Math.PI/36;queue();return true;
    },
    end(e){
      if(!active?.pointers.has(e.pointerId))return false;
      if(e.type!=='pointerup'){clear();onCancel();return true}
      if(frame){cancelAnimationFrame(frame);update()}
      const a=active;a.pointers.delete(e.pointerId);release(e.pointerId);
      if(a.pointers.size){
        const p=[...a.pointers.values()][0];a.support=supportPoint(a.faces,p.uv);a.supportGrip=materialGrip(a.model,a.support);a.supportPosition=gripPoint(a.model,a.supportGrip);
        p.origin=gripPoint(a.model,p.grip);p.members.forEach(m=>{m.origin=gripPoint(a.model,m.grip)});p.x=p.lastX;p.y=p.lastY;p.height=0;refresh();return true;
      }
      clear();if(a.changed)onCommit(a.faces,a.whole,a.model?.metric,a.pose);else onCancel();return true;
    }
  };
}
