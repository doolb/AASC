import * as scene from './scene.mjs';
import {faceIdentity,materialKey} from './crease-graph.mjs';

// 选择器只锁定材料身份，不修改纸形；下一次拖动仍由统一折叠事务负责。
export function createFlapSelection({getItem,enabled,onStatus}){
  const $=id=>document.getElementById(id),button=$('chooseLayer'),menu=$('layerChoices'),mark=$('layerMark');
  let armed=false,locked=null,stamp=null;
  const clear=()=>{locked=null;menu.hidden=true;mark.replaceChildren()};
  button.onclick=()=>{armed=!armed;button.setAttribute('aria-pressed',String(armed));clear();onStatus(armed?'点一下重叠的纸角，再选择需要的一层':'已回到直接拖折')};
  function paint(item,face){
    const polygon=document.createElementNS('http://www.w3.org/2000/svg','polygon');
    polygon.setAttribute('points',item.faces[face].map(p=>{const q=scene.projectedFacePoint(item,face,p);return q.x+','+q.y}).join(' '));mark.replaceChildren(polygon);
  }
  function controls(item){return scene.paperControls(item,item.faces,true)}
  return {
    clear(){armed=false;button.setAttribute('aria-pressed','false');clear()},
    refresh(){
      const item=getItem(),next=item?JSON.stringify([item.id,item.faces,item.flipped]):null;
      if(next!==stamp){stamp=next;clear()}
      const active=enabled();button.disabled=!active;mark.toggleAttribute('hidden',!active);
      if(!active)menu.hidden=true;
      if(active&&locked&&item){const index=item.faces.findIndex(f=>faceIdentity(f)===locked.face);if(index>=0)paint(item,index)}
    },
    down(e){
      if(!enabled()||!armed||e.button!==0)return false;
      const item=getItem();if(!item)return false;
      const all=controls(item);
      const edgePicks=all.edges.map(edge=>edgePick(edge,e)).filter(p=>p.distance<24).map(p=>({uv:p.edge.grabUV,point:p.point,screen:p.edge.midScreen,face:p.edge.face}));
      const nearby=[...all.points.filter(p=>Math.hypot(p.screen.x-e.clientX,p.screen.y-e.clientY)<28),...edgePicks].sort((a,b)=>a.screen.distance-b.screen.distance);
      const unique=[...new Map(nearby.map(p=>[faceIdentity(item.faces[p.face]),p])).values()];
      if(!unique.length){onStatus('请点纸角或折痕交点');return true}
      menu.replaceChildren();menu.hidden=false;
      menu.style.left=Math.max(8,Math.min(innerWidth-190,e.clientX+20))+'px';menu.style.top=Math.max(70,Math.min(innerHeight-230,e.clientY-20))+'px';
      const title=document.createElement('span');title.textContent='选择这一处的纸层';menu.append(title);
      unique.forEach((p,i)=>{
        const b=document.createElement('button');b.textContent='第 '+(i+1)+' 层'+(i===0?' · 最靠近你':'');b.dataset.face=p.face;
        b.onpointerenter=()=>paint(item,p.face);
        b.onclick=()=>{locked={face:faceIdentity(item.faces[p.face]),uv:p.uv};armed=false;button.setAttribute('aria-pressed','false');menu.hidden=true;paint(item,p.face);onStatus('已选纸层，拖高亮纸瓣的角或边')};menu.append(b);
      });
      paint(item,unique[0].face);return true;
    },
    pick(e){
      if(!locked)return null;
      const item=getItem(),index=item.faces.findIndex(f=>faceIdentity(f)===locked.face);if(index<0)return null;
      const all=controls(item),points=all.points.filter(p=>p.face===index).sort((a,b)=>Math.hypot(a.screen.x-e.clientX,a.screen.y-e.clientY)-Math.hypot(b.screen.x-e.clientX,b.screen.y-e.clientY));
      const p=points[0];if(p&&Math.hypot(p.screen.x-e.clientX,p.screen.y-e.clientY)<18)return {point:p,edge:null,controls:all,distance:0};
      const edges=all.edges.filter(edge=>edge.face===index).map(edge=>edgePick(edge,e)).sort((a,b)=>a.distance-b.distance);
      const hit=edges[0];return hit?.distance<24?{point:null,edge:hit.edge,controls:all,distance:hit.distance}:null;
    }
  };
}

function edgePick(edge,e){
  const [a,b]=edge.screens,dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((e.clientX-a.x)*dx+(e.clientY-a.y)*dy)/(dx*dx+dy*dy||1)));
  const materialT=t*a.depth/((1-t)*b.depth+t*a.depth);
  return {edge:{...edge,grabUV:edge.a.map((v,i)=>v+(edge.b[i]-v)*materialT)},point:edge.points[0].map((v,i)=>v+(edge.points[1][i]-v)*materialT),distance:Math.hypot(e.clientX-a.x-t*dx,e.clientY-a.y-t*dy)};
}
