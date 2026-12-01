import {baseLayout,baseFaces,hasMiCreases} from './base-fold.mjs';
import {collapseDrag,screenFoldDrag} from './coupled-fold.mjs';
import {petalTip} from './petal-fold.mjs';
import {pointOnFace} from './paper-topology.mjs';

export function collapseHint(state,active=false){
  if(!state)return '抓标记纸角，沿箭头拖到圆环；反向拖动可展开';
  const progress=Math.round(state.amount*100);
  if(state.amount>=.94)return '收拢 '+progress+'% · '+(active?'松手后点击“压实底形”':'已到位，点击“压实底形”');
  return '收拢 '+progress+'% · 还未到位，继续抓纸角沿箭头拖到圆环';
}

export function petalHint(state,active=false){
  const angle=Math.round(state.angle);
  if(state.angle>=165)return '纸袋已打开 '+angle+'° · '+(active?'松手后点击“压实纸瓣”':'点击“压实纸瓣”');
  return '掀起 '+angle+'° · 继续沿箭头拖到圆环，反向拖可合回';
}

// 覆盖层只显示鼠标操作目标，不捕获输入、不修改纸形。操作手柄与实际纸角
// 之间的虚线表达辅助控制关系，避免将鼠标的位置伪装成材料点的位置。
export function createCollapseGuidance(){
  const root=document.getElementById('collapseGuide'),status=document.getElementById('collapseStatus'),hint=document.getElementById('hint');
  root.innerHTML='<defs><marker id="collapseArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z"/></marker></defs><line class="route"/><line class="tether"/><circle id="collapseGrab" r="17"/><circle id="collapseTarget" r="21"/><circle class="handle" r="7"/><text class="grabLabel">抓角</text><text class="targetLabel">拖到圆环</text>';
  const $=selector=>root.querySelector(selector),grab=$('#collapseGrab'),target=$('#collapseTarget');
  const set=(node,values)=>{for(const [key,value] of Object.entries(values))node.setAttribute(key,String(value))};
  const point=(node,p)=>set(node,{cx:p.x,cy:p.y});
  const line=(node,a,b)=>set(node,{x1:a.x,y1:a.y,x2:b.x,y2:b.y});
  function hide(){root.setAttribute('hidden','');status.hidden=true;hint.hidden=false}
  function paint(actual,drag,pointer,complete){
      root.removeAttribute('hidden');line($('.route'),drag.start,drag.target);line($('.tether'),actual,pointer);
      point(grab,actual);point(target,drag.target);point($('.handle'),pointer);
      set($('.grabLabel'),{x:actual.x+22,y:actual.y+5});
      set($('.targetLabel'),{x:drag.target.x,y:drag.target.y-29});
      root.classList.toggle('complete',complete);
  }
  return {hide,refresh({item,state,petal,support,gesture,project,enabled,error=''}){
    hide();if(!enabled||!item)return;
    try{
      const active=['collapse','petal'].includes(gesture?.action),current=state;
      if(petal){
        status.hidden=false;hint.hidden=true;status.textContent=error||petalHint(petal,active);
        if(petal.angle>=165&&!active)return;
        const actual=project(petalTip(item,petal,petal.angle)),drag=active?gesture.drag:screenFoldDrag(actual,project(petalTip(item,petal,0)),project(petalTip(item,petal,180)),petal.angle/180);
        paint(actual,drag,active?gesture.pointer||drag.start:drag.start,petal.angle>=165);return;
      }
      if(!current&&(!support||!hasMiCreases(item)))return;
      status.hidden=false;hint.hidden=true;status.textContent=error||collapseHint(current,active);
      if(current?.amount>=.94&&!active)return;
      const layout=baseLayout(item),base=current||{version:1,type:'square',amount:0,support};
      const faces=baseFaces(item,base),at=uv=>faces.map(f=>pointOnFace(f,uv)).find(Boolean);
      let uv=active?gesture.uv:null,drag=active?gesture.drag:null;
      if(!drag){
        const r=layout.half,candidates=[[-r,-r],[r,-r],[r,r],[-r,r]].map(([x,y])=>layout.material([layout.x+x,layout.y+y]));
        const choices=candidates.map(key=>{
          try{return {uv:key,drag:collapseDrag(item,base,key,null,project),screen:project(at(key))}}catch{return null}
        }).filter(Boolean).sort((a,b)=>b.screen.y-a.screen.y||b.screen.x-a.screen.x);
        if(!choices.length){status.textContent='请换一个离扶点更远的纸角，或取消弯折后调整视角';return}
        ({uv,drag}=choices[0]);
      }
      const actual=project(at(uv)),pointer=active?gesture.pointer||drag.start:drag.start;
      paint(actual,drag,pointer,base.amount>=.94);
    }catch(error){status.hidden=false;hint.hidden=true;status.textContent=error.message}
  }};
}
