import * as scene from './scene.mjs';
import {uvKey,selectionKey,selectionUVs,outerEdge,mergeEdges,pickSelection,containsUV} from './material-selection.mjs';

// 选择反馈使用独立 SVG 层；悬停不重建 WebGL 纸面，点击选择也不产生存档或撤销记录。
export function createSelectionControls({getItem,enabled,busy,onPins,isTouch=()=>false}){
  const $=id=>document.getElementById(id),root=$('paperSelection'),bar=$('selectionTools');
  let paperId=null,selection=[],hover=null,cache=null,multiple=false;
  const taps=new Map(),canvas=$('view');
  function toggle(hit){const index=selection.findIndex(s=>selectionKey(s)===selectionKey(hit));if(index>=0)selection.splice(index,1);else selection.push(hit)}
  function cancelTaps(){const ids=[...taps.keys()];taps.clear();for(const id of ids)if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id)}
  function controls(){
    const item=getItem();if(!item)return {points:[],edges:[]};
    if(!cache){
      const faces=scene.displayedFaces(item),all=scene.paperControls(item,faces),keys=new Set(item.faces.flat().map(p=>uvKey(p.slice(3))));
      cache={points:[...new Map(all.points.filter(p=>p.screen.visible&&keys.has(uvKey(p.uv))).map(p=>[uvKey(p.uv),p])).values()],edges:mergeEdges(all.edges.filter(e=>outerEdge(item.faces,e.a,e.b)))};
    }
    return cache;
  }
  function sync(){
    const item=getItem();if(item?.id!==paperId){paperId=item?.id;selection=[];hover=null;cache=null}
    const active=enabled(),uvs=item?selectionUVs(item.faces,selection):[],pins=item?.gripPins||[],locked=new Set(pins.map(p=>uvKey(p.uv)));
    // SVG 不反射 HTMLElement.hidden，必须更新属性，否则选中与固定标记会一直被隐藏。
    bar.hidden=!active;bar.dataset.expanded=String(multiple||selection.length>1||pins.length>0);root.toggleAttribute('hidden',!active);
    $('multiSelect').setAttribute('aria-pressed',String(multiple));
    $('multiSelect').textContent=multiple?'完成选择':'多选 / 固定';
    $('selectionCount').textContent=selection.length?'已选 '+selection.filter(s=>s.kind==='edge').length+' 边 / '+selection.filter(s=>s.kind==='vertex').length+' 点':isTouch()?'点“多选”后逐个轻点纸边和顶点':'Ctrl/⌘ 多选点、边';
    $('selectionCount').dataset.count=selection.length;
    $('pinSelection').disabled=busy()||!uvs.some(uv=>!locked.has(uvKey(uv)));
    $('unpinSelection').disabled=busy()||!uvs.some(uv=>locked.has(uvKey(uv)));
    $('clearSelection').disabled=busy()||!selection.length;$('multiSelect').disabled=busy();
    $('unpinAll').hidden=!pins.length;$('unpinAll').disabled=busy();
    if(!active){root.replaceChildren();return}
    const ns='http://www.w3.org/2000/svg',fragment=document.createDocumentFragment();
    const circle=(uv,kind)=>{const p=scene.projectedMaterialPoint(item,uv);if(!p?.visible)return;const el=document.createElementNS(ns,'circle');el.setAttribute('cx',p.x);el.setAttribute('cy',p.y);el.setAttribute('r',kind==='pinned'?7:8);el.setAttribute('class',kind);fragment.append(el)};
    const draw=(entry,kind)=>{
      if(entry.kind==='vertex'){circle(entry.uv,kind);return}
      for(const edge of controls().edges){
        if(!containsUV(entry,edge.a)||!containsUV(entry,edge.b))continue;
        const [a,b]=edge.screens,el=document.createElementNS(ns,'line');for(const [key,value] of Object.entries({x1:a.x,y1:a.y,x2:b.x,y2:b.y}))el.setAttribute(key,value);el.setAttribute('class',kind);fragment.append(el);
      }
    };
    if(item){selection.forEach(s=>draw(s,'selected'));if(hover&&!selection.some(s=>selectionKey(s)===selectionKey(hover)))draw(hover,'hovered');pins.forEach(p=>circle(p.uv,'pinned'))}
    root.replaceChildren(fragment);
  }
  $('multiSelect').onclick=()=>{cancelTaps();multiple=!multiple;sync()};
  $('clearSelection').onclick=()=>{cancelTaps();selection=[];hover=null;sync()};
  $('pinSelection').onclick=()=>onPins(selection,true);
  $('unpinSelection').onclick=()=>onPins(selection,false);
  $('unpinAll').onclick=()=>onPins(null,false);
  return {
    get entries(){return selection},get uvs(){return getItem()?selectionUVs(getItem().faces,selection):[]},
    clear(){cancelTaps();selection=[];hover=null;cache=null;sync()},
    cancelPending:cancelTaps,
    move(e){const tap=taps.get(e.pointerId);if(!tap)return false;if(Math.hypot(e.clientX-tap.x,e.clientY-tap.y)>8)tap.cancelled=true;return true},
    end(e){const tap=taps.get(e.pointerId);if(!tap)return false;taps.delete(e.pointerId);if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);if(e.type==='pointerup'&&!tap.cancelled&&tap.hit)toggle(tap.hit);sync();return true},
    refresh(){cache=null;sync()},
    pick(e){if(!enabled())return null;return pickSelection(controls(),e)},
    hover(e){if(!enabled()||busy())return;const next=this.pick(e);if(selectionKeySafe(next)!==selectionKeySafe(hover)){hover=next;sync()}},
    prepare(e){
      if(!enabled()||e.button!==0||e.shiftKey||e.altKey)return false;
      const hit=this.pick(e),add=e.ctrlKey||e.metaKey||multiple;
      if(add&&e.pointerType==='touch'){
        if(taps.size)for(const tap of taps.values())tap.cancelled=true;
        taps.set(e.pointerId,{hit,x:e.clientX,y:e.clientY,cancelled:taps.size>0});canvas.setPointerCapture(e.pointerId);return true;
      }
      if(!hit){if(!add){selection=[];hover=null;sync()}return !!add}
      const index=selection.findIndex(s=>selectionKey(s)===selectionKey(hit));
      if(add){toggle(hit);sync();return true}
      if(index<0&&!selection.some(s=>containsUV(s,hit.uv)))selection=[hit];hover=hit;sync();return false;
    },
    group(hit){return hit&&selection.some(s=>containsUV(s,hit.uv))?this.uvs:[]},
    key(e){
      if(e.key==='Escape'){selection=[];hover=null;sync();return false}
      if(e.key.toLowerCase()==='f'&&selection.length&&!busy()){onPins(selection,!e.shiftKey);e.preventDefault();return true}
      return false;
    }
  };
}
const selectionKeySafe=value=>value?selectionKey(value):'';
