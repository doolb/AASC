// 触摸捕获挂在稳定的画面容器上，重绘叠层不会丢失抬起事件。原视频永远只收到未命中映射的操作。
function createMappingRuntime({read,editing,selected,pick,drag,enabled,keyboard}) {
  const schema=mappingSchema,box=byId('picture'),layer=byId('mappingLayer');
  const pointers=new Map(),persistent=new Map();
  const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
  const contains=(a,x,y)=>Math.hypot(a.x-x,a.y-y)<=a.radius;
  let folder='',hidden=false,scale=1,frame=0,observedLock=false,unlocked=false;
  const activeKind=kind=>Array.from(pointers.values()).some(s=>s.c?.Kind===kind);
  const right=()=>activeKind('right');
  const live=()=>enabled()&&!unlocked&&ready&&canControl()&&!document.hidden&&picture.videoWidth>0&&picture.style.display!=='none';
  function areas(width,height) {
    const data=read(),unit=Math.min(width,height),zoom=data.Scale;
    const result=data.Controls.filter(c=>editing()||(!c.Group&&(!hidden||c.Kind==='show')))
      .map(c=>({c,x:c.X*width,y:c.Y*height,radius:c.Radius*unit*zoom}));
    if(editing()||hidden||!folder)return result;
    const root=result.find(a=>a.c.Id===folder);
    if(!root)return result;
    const items=data.Controls.filter(c=>c.Group===folder),n=items.length,ring=root.c.Kind==='radial';
    const radius=unit*Math.min(.066*zoom,ring?.085:.46/Math.max(1,n)),offset=ring?3.2*radius:0;
    let x=clamp(root.x,offset+radius,width-offset-radius);
    const half=ring?offset+radius:n*radius*1.05,y=clamp(root.y,half,height-half);
    if(!ring)x=clamp(x+(x>width/2?-1:1)*(root.radius+radius*1.2),radius,width-radius);
    items.forEach((c,i)=>{
      const angle=Math.PI*2*i/n;
      result.push({c,x:x+Math.cos(angle)*offset,y:y+(ring?Math.sin(angle)*offset:(i-(n-1)*.5)*radius*2.1),radius});
    });
    return result;
  }
  function paint() {
    frame=0;
    layer.hidden=!live()&&!editing();
    if(layer.hidden){layer.replaceChildren();return;}
    const content=document.createDocumentFragment();
    const current=Array.from(pointers.values());
    const {width,height}=box.getBoundingClientRect();
    for(const a of areas(width,height)){
      const {c,radius}=a,button=document.createElement('span');
      button.dataset.control=c.Id;
      button.textContent=schema.describe(c);
      const active=current.find(s=>s.c===c);
      const pos=c.Kind==='freeStick'&&active&&!editing()?active.area:a;
      button.classList.toggle('chosen',editing()?selected()===c.Id:!!active||persistent.has(c.Id)||folder===c.Id);
      Object.assign(button.style,{width:radius*2+'px',height:radius*2+'px',left:pos.x+'px',top:pos.y+'px',
        fontSize:clamp(radius*.43,9,18)+'px',opacity:editing()?1:read().Opacity*c.Opacity});
      if(active&&schema.stick(c)&&!editing()){
        const dx=active.x-pos.x,dy=active.y-pos.y;
        const ratio=Math.min(1,radius*.68/Math.max(.01,Math.hypot(dx,dy)));
        const dot=document.createElement('i');dot.className='stickThumb';
        dot.style.left=(radius+dx*ratio)+'px';dot.style.top=(radius+dy*ratio)+'px';button.append(dot);
      }
      content.append(button);
    }
    layer.replaceChildren(content);
  }
  function redraw() { if(!frame)frame=requestAnimationFrame(paint); }
  function zoom() {
    const value=activeKind('zoom')?Math.max(scale,2):scale;
    picture.style.transform=value===1?'':'scale('+value+')';
  }
  function apply(state,keys) {
    const next=new Set(keys.map(k=>k.VirtualKey===257&&right()?258:k.VirtualKey));
    const key=(vk,down)=>{
      if(vk>=262){if(down)input('Scroll',{x:0,y:vk===262?15:-15});return;}
      const mouse=vk>=257;
      heldInput(state,mouse?'Mouse':'Key',mouse?vk-256:vk,down);
    };
    for(const vk of [...state.held].reverse())if(!next.has(vk))key(vk,false);
    for(const vk of next)if(!state.held.has(vk))key(vk,true);
    state.held=next;
  }
  function stop(state) {
    clearTimeout(state.timer);
    apply(state,[]);
    persistent.delete(state.c.Id);
    redraw();
  }
  function schedule(c,steps) {
    const previous=persistent.get(c.Id);
    if(previous){stop(previous);return;}
    const state={c,held:new Set()};
    persistent.set(c.Id,state);
    if(!steps.length){apply(state,c.Keys);return;}
    // 每一步均有配对释放。再次按键、取消、隐藏及断线都销毁原定时器和身份。
    function run(i) {
      if(persistent.get(c.Id)!==state)return;
      if(!live()||i===steps.length){stop(state);return;}
      const step=steps[i];
      apply(state,step.Keys);
      state.timer=setTimeout(()=>{
        if(persistent.get(c.Id)!==state)return;
        apply(state,[]);
        if(i+1===steps.length)stop(state);
        else state.timer=setTimeout(()=>run(i+1),step.PauseMs);
      },step.HoldMs);
    }
    run(0);
  }
  function move(state,x,y) {
    const {c,area}=state;
    if(!c)return;
    if(schema.stick(c)){
      state.x=x;state.y=y;redraw();
      const dx=(x-area.x)/area.radius,dy=(y-area.y)/area.radius;
      apply(state,c.Keys.filter((_,i)=>[dy<-.3,dx<-.3,dy>.3,dx>.3][i]));
      return;
    }
    const dx=x-state.x,dy=y-state.y,inside=contains(area,x,y)&&contains(area,state.x,state.y);
    state.x=x;state.y=y;
    if(c.Kind==='wheel'){
      state.remY-=dy*c.SensitivityY/Math.max(4,area.radius*.36);
      const count=clamp(Math.trunc(state.remY),-12,12);state.remY%=1;
      for(let i=0;i<Math.abs(count);i++)input('Scroll',{x:0,y:Math.sign(count)*15});
      return;
    }
    if(c.Kind==='view'?!inside:c.Mode!=='drag')return;
    state.remX+=dx*c.SensitivityX*(c.Kind==='view'?read().ViewX:1);
    state.remY+=dy*c.SensitivityY*(c.Kind==='view'?read().ViewY:1);
    const whole=value=>clamp(Math.trunc(value),-2048,2048);
    const mx=whole(state.remX),my=whole(state.remY);
    state.remX%=1;state.remY%=1;
    if(mx||my)input('MouseRelative',{x:mx,y:my});
  }
  function up(id,cancel=false) {
    const state=pointers.get(id);
    if(!state)return;
    pointers.delete(id);
    if(state.c){
      apply(state,[]);
      if(cancel&&persistent.has(state.c.Id))stop(persistent.get(state.c.Id));
      if(state.c.Kind==='zoom')zoom();
    }
    if(box.hasPointerCapture(id))box.releasePointerCapture(id);
    redraw();
  }
  function reset() {
    for(const id of [...pointers.keys()])up(id);
    for(const state of [...persistent.values()])stop(state);
    folder='';hidden=false;scale=1;zoom();redraw();
  }
  function own(event,state={}) {
    event.preventDefault();event.stopImmediatePropagation();
    pointers.set(event.pointerId,state);
    try {box.setPointerCapture(event.pointerId);} catch { /* 合成事件可能没有系统触点。 */ }
    redraw();
  }
  box.addEventListener('pointerdown',event=>{
    if(!editing()&&!live())return;
    const rect=box.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    const x=event.clientX-rect.left,y=event.clientY-rect.top;
    const layout=areas(rect.width,rect.height);
    // 自由摇杆只在左侧空白区触发。编辑时仍能按图标选择并拖动。
    const edit=editing();
    let area=layout.slice().reverse().find(a=>(edit||a.c.Kind!=='freeStick')&&contains(a,x,y));
    if(edit){
      own(event,{edit:area?.c.Id});
      if(area)pick(area.c.Id);
      return;
    }
    if(!area&&!hidden&&x<rect.width/2)area=layout.find(a=>a.c.Kind==='freeStick');
    if(!area){
      if(folder){folder='';own(event);return;}
      if(!hidden&&read().BlockOutside){own(event);return;}
      return;
    }
    const {c}=area;
    if(read().Haptic)navigator.vibrate?.(12);
    if(schema.folder(c)){folder=folder===c.Id?'':c.Id;own(event);return;}
    if(c.Kind==='show'){const hide=!hidden;reset();releaseVideoPointer();hidden=hide;own(event);return;}
    if(c.Kind==='keyboard'){own(event);keyboard();return;}
    if((schema.stick(c)||['view','wheel'].includes(c.Kind))&&Array.from(pointers.values()).some(s=>s.c===c)){
      own(event);return;
    }
    if(c.Kind==='freeStick')area={...area,x,y};
    const state={area,c,x,y,held:new Set(),remX:0,remY:0};
    own(event,state);
    switch(c.Kind){
      case 'stick':case 'freeStick':move(state,x,y);break;
      case 'zoom':zoom();break;
      case 'macro':schedule(c,c.Steps);break;
      case 'button':
        if(c.Mode==='toggle'){schedule(c,[]);break;}
        if(c.Mode==='tap'){schedule(c,[{Keys:c.Keys,HoldMs:55,PauseMs:0}]);break;}
        apply(state,c.Keys);break;
    }
  },true);
  box.addEventListener('pointermove',event=>{
    const id=event.pointerId,state=pointers.get(id),rect=box.getBoundingClientRect();
    const x=event.clientX-rect.left,y=event.clientY-rect.top;
    if(!state&&!editing()&&!(live()&&read().BlockOutside&&!hidden))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(!state)return;
    if(state.edit&&editing()){
      drag(state.edit,clamp(x/rect.width,0,1),clamp(y/rect.height,0,1));redraw();return;
    }
    if(!editing()&&live())move(state,x,y);
  },true);
  for(const name of ['pointerup','pointercancel','lostpointercapture'])box.addEventListener(name,event=>{
    if(name==='lostpointercapture'&&event.target!==box)return;
    if(!pointers.has(event.pointerId))return;
    event.preventDefault();event.stopImmediatePropagation();up(event.pointerId,name!=='pointerup');
  },true);
  box.addEventListener('wheel',event=>{
    if(editing()||(live()&&!hidden&&read().BlockOutside)){event.preventDefault();event.stopImmediatePropagation();}
  },{capture:true,passive:false});
  document.addEventListener('pointerlockchange',()=>{
    const locked=document.pointerLockElement===picture;
    if(locked)observedLock=true;
    unlocked=observedLock&&!locked&&byId('mappingHideUnlocked').checked;
    if(!locked)reset();else redraw();
  });
  byId('mappingHideUnlocked').addEventListener('change',()=>{observedLock=false;unlocked=false;reset();});
  function restore() {observedLock=false;unlocked=false;reset();}
  new ResizeObserver(redraw).observe(box);
  picture.addEventListener('resize',redraw);
  picture.addEventListener('playing',redraw);
  return {reset,redraw,right,restore,
    zoomValue:()=>scale,pinchEnabled:()=>!enabled()||read().PinchZoom,
    pinch:value=>{scale=clamp(value,1,4);zoom();}};
}
