import * as scene from './scene.mjs';

// 示例直接显示到工作台场景，临时纸形不进入应用桌面或存档。
export function createExampleView(canvas){
  scene.mode(false);
  scene.resetView(7);
  scene.reframe();
  function show(frame){
    const {item}=frame;
    scene.show({items:[item]},item.id,item.faces,[],null,'example',null,null,null,null,{pose:frame.pose});
    canvas.dataset.step=String(frame.index);
    canvas.dataset.progress=String(frame.progress);
  }
  const pointers=new Map(),events=[];
  function on(type,fn,options){canvas.addEventListener(type,fn,options);events.push([type,fn,options])}
  on('pointerdown',e=>{canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,[e.clientX,e.clientY]);canvas.focus()});
  on('pointermove',e=>{
    const before=pointers.get(e.pointerId);if(!before)return;
    const next=[e.clientX,e.clientY],other=[...pointers.entries()].find(([id])=>id!==e.pointerId)?.[1];
    if(other){const old=Math.hypot(before[0]-other[0],before[1]-other[1]),now=Math.hypot(next[0]-other[0],next[1]-other[1]);if(now>4)scene.zoom(old/now)}
    else scene.orbit(next[0]-before[0],next[1]-before[1]);
    pointers.set(e.pointerId,next);
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])on(type,e=>pointers.delete(e.pointerId));
  on('wheel',e=>{e.preventDefault();scene.zoom(Math.exp(e.deltaY*.001))},{passive:false});
  on('contextmenu',e=>e.preventDefault());
  on('keydown',e=>{
    const actions={ArrowLeft:()=>scene.orbit(20,0),ArrowRight:()=>scene.orbit(-20,0),ArrowUp:()=>scene.orbit(0,20),ArrowDown:()=>scene.orbit(0,-20),'+':()=>scene.zoom(.92),'-':()=>scene.zoom(1.08)};
    if(actions[e.key]){e.preventDefault();actions[e.key]()}
  });
  return {
    show,
    reset:()=>scene.resetView(7),
    dispose(){
      events.forEach(args=>canvas.removeEventListener(...args));
      pointers.clear();
    }
  };
}
