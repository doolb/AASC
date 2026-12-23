// 平板模式只接收当前视频上的触摸。使用独立编号并发送完整触点集合，不合成兼容鼠标事件。
function setupTabletInput(bounds,enabled,locked,note){
  const button=byId('tabletTouch'),contacts=new Map();
  let stream=null,active=false,timer=null;
  const usable=()=>stream&&enabled()&&!locked()&&!mapping?.editing()&&!byId('mappingEnabled').checked;
  const paint=()=>{
    button.hidden=!stream;
    button.setAttribute('aria-pressed',String(active));
    button.textContent=active?'退出平板多点触控':'开启平板多点触控';
  };
  const emit=kind=>send({type:'input.touch',kind,tabletStream:stream,id:'tablet-'+stream,
    contacts:[...contacts.values()].flatMap(p=>[p.slot,p.x,p.y])});
  function cancel(){
    clearInterval(timer);timer=null;
    if(!contacts.size)return;
    const ids=[...contacts.keys()];contacts.clear();
    if(ready&&stream)emit('cancel');
    for(const id of ids)try{if(picture.hasPointerCapture(id))picture.releasePointerCapture(id);}catch{}
  }
  function reset(detach){
    cancel();active=false;
    if(detach)stream=null;
    paint();
  }
  function receive(message){
    if(message.type==='video.ready'&&nativeVideo&&(!rtc||message.id===rtcId)){
      reset(true);
      if(message.tabletTouch===true&&/^[0-9a-f]{32}$/.test(message.tabletStream||'')&&granted('input.touch')){
        stream=message.tabletStream;paint();
      }
    }
    if(message.type!=='operation.error'||!String(message.id||'').startsWith('tablet-'))return false;
    if(stream&&message.id==='tablet-'+stream){
      reset(true);note('平板触控已停止，请检查权限和当前桌面。');
    }
    return true;
  }
  button.addEventListener('click',()=>{
    const next=!active;
    release();
    if(!next){note('已退出平板触控。');return;}
    if(!usable()){note('请关闭映射、仅观看或画笔，再在授权画面使用平板触控。');return;}
    // 工具收起会自动释放输入，必须在开启新模式之前完成。
    tools(false);
    if(!usable())return;
    active=true;paint();note('最多十指。重开控制中心或离开页面可退出平板模式。');
    status('平板多点触控已开启，重开控制中心退出。');
  });
  function pointer(event){
    if(!active)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(!usable()){reset(false);return;}
    if(event.pointerType!=='touch')return;
    const id=event.pointerId,kind=event.type,point=contacts.get(id);
    if(kind==='pointercancel'||kind==='lostpointercapture'){
      if(point)cancel();
      return;
    }
    const rect=bounds();
    if(!rect){cancel();return;}
    const u=(event.clientX-rect.left)/rect.width,v=(event.clientY-rect.top)/rect.height;
    if(!Number.isFinite(u)||!Number.isFinite(v))return;
    const value=n=>Math.round(Math.max(0,Math.min(1,n))*65535);
    const x=value(u),y=value(v);
    if(kind==='pointerdown'){
      if(point||contacts.size>=10||u<0||u>1||v<0||v>1)return;
      let slot=1;
      while([...contacts.values()].some(p=>p.slot===slot))slot++;
      try{picture.setPointerCapture(id);}catch{return;}
      contacts.set(id,{slot,x,y});
      const first=contacts.size===1;
      emit(first?'start':'frame');
      if(first)timer=setInterval(()=>{if(usable())emit('frame');else reset(false);},400);
      return;
    }
    if(!point)return;
    if(point.x!==x||point.y!==y){point.x=x;point.y=y;emit('frame');}
    if(kind==='pointerup'){
      contacts.delete(id);
      emit(contacts.size?'frame':'end');
      if(!contacts.size){clearInterval(timer);timer=null;}
    }
  }
  for(const name of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])
    picture.addEventListener(name,pointer,{capture:true,passive:false});
  paint();
  return {reset,receive,active:()=>active};
}

// 只处理映射层没有消费的画面事件。系统捕获需要单独的前台动作，普通相对拖动不自动锁定。
function setupVideoInput(){
  const mode=byId('pointerStyle'),speed=byId('pointerSpeed'),hint=byId('pointerHint');
  const lock=byId('pointerLock'),cursor=byId('virtualCursor'),box=byId('picture');
  const touches=new Map(),buttons=new Set();
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const locked=()=>document.pointerLockElement===picture;
  const kind=()=>locked()?'relative':mode.value;
  const enabled=()=>ready&&canControl()&&picture.style.display!=='none'&&!!picture.videoWidth;
  const note=text=>hint.textContent=text;
  let mouse=null,gesture=null,hold=null,x=.5,y=.5,wasLocked=false,requested=false;
  const motion=()=>({x:0,y:0});
  let physical=motion(),finger=motion(),padMotion=motion();
  try{
    const saved=Number(localStorage.getItem('vd.pointerSpeed'));
    if(Number.isInteger(saved)&&saved>=25&&saved<=300)speed.value=String(saved);
  }catch{}
  const rate=()=>byId('pointerRate').textContent=speed.value+'%';
  rate();
  speed.addEventListener('input',rate);
  speed.addEventListener('change',()=>{
    release();
    try{localStorage.setItem('vd.pointerSpeed',speed.value);}catch{note('当前窗口有效，未能保存速度');}
  });
  function scale(source,dx,dy){
    const factor=Number(speed.value)/100;
    function step(value,axis){
      if(!Number.isFinite(value))return 0;
      const amount=clamp(value*factor+source[axis],-4096,4096),whole=Math.trunc(amount);
      source[axis]=amount-whole;return whole;
    }
    return {x:step(dx,'x'),y:step(dy,'y')};
  }
  function relative(source,dx,dy){
    const point=scale(source,dx,dy);
    if(point.x||point.y)input('MouseRelative',point);
  }
  function bounds(){
    const b=picture.getBoundingClientRect();
    if(!b.width||!b.height||!picture.videoWidth||!picture.videoHeight)return null;
    const ratio=Math.min(b.width/picture.videoWidth,b.height/picture.videoHeight);
    const width=picture.videoWidth*ratio,height=picture.videoHeight*ratio;
    return {width,height,left:b.x+(b.width-width)/2,top:b.y+(b.height-height)/2};
  }
  // 仿真光标的位置以画面为准，缩放时夹在可见的那一部分，避免落在黑边和不可见区域。
  function virtual(dx,dy,source,sendPoint=true){
    const b=bounds();
    if(!b)return;
    const area=box.getBoundingClientRect(),delta=scale(source,dx,dy);
    x=clamp(x+delta.x/b.width,Math.max(0,(area.left-b.left)/b.width),Math.min(1,(area.right-b.left)/b.width));
    y=clamp(y+delta.y/b.height,Math.max(0,(area.top-b.top)/b.height),Math.min(1,(area.bottom-b.top)/b.height));
    cursor.style.left=b.left-area.left+b.width*x+'px';
    cursor.style.top=b.top-area.top+b.height*y+'px';
    cursor.hidden=false;picture.classList.add('pointer-emulated');
    if(sendPoint)input('MouseMove',{x,y});
  }
  function position(event,drag=false){
    if(kind()==='relative')return true;
    if(kind()==='virtual'){virtual(0,0,physical);return true;}
    const b=bounds();if(!b)return false;
    const u=(event.clientX-b.left)/b.width,v=(event.clientY-b.top)/b.height;
    if(!drag&&(u<0||u>1||v<0||v>1))return false;
    input('MouseMove',{x:clamp(u,0,1),y:clamp(v,0,1)});return true;
  }
  function unbind(id){
    if(id===null)return;
    try{if(picture.hasPointerCapture(id))picture.releasePointerCapture(id);}catch{}
  }
  function endGesture(){
    clearTimeout(hold);hold=null;
    if(gesture?.pressed)heldInput('finger','Mouse',gesture.button,false);
    gesture=null;
  }
  const exit=()=>{if(locked())try{document.exitPointerLock();}catch{}};
  const tablet=setupTabletInput(bounds,enabled,locked,note);
  function reset(center=false){
    tablet.reset(center);
    requested=false;exit();endGesture();
    for(const code of buttons)heldInput('video','Mouse',code,false);
    buttons.clear();
    const ids=[...touches.keys(),mouse];touches.clear();mouse=null;
    ids.forEach(unbind);physical=motion();finger=motion();padMotion=motion();
    if(center)x=y=.5;
    cursor.hidden=true;picture.classList.remove('pointer-emulated');
  }
  mode.addEventListener('change',()=>{
    release();mapping?.restore();
    byId('absolutePointerMode').disabled=!ready||!hostInput||!granted('settings')||mode.value==='relative';
    note(mode.value==='direct'?'直接点按画面。Ctrl+Alt+Enter 切换沉浸，Esc 退出。':
      '单指滑动、轻点单击、长按拖动，双指滚动或缩放。Esc 退出沉浸。');
    if(mode.value==='virtual'&&enabled())virtual(0,0,physical,false);
  });
  byId('absolutePointerMode').addEventListener('change',()=>{
    if(!ready||!hostInput||!granted('settings'))return;
    release();
    send({type:'config.set',scope:'input.pointerMode',id:'pointer-mode-'+Date.now().toString(36),absolutePointerMode:byId('absolutePointerMode').value});
  });
  function denied(){requested=false;note('未获得系统鼠标捕获，请确认画面可见且允许控制。仍可使用普通鼠标。');}
  async function toggle(){
    if(locked()||requested){release();return;}
    if(!enabled()||!picture.requestPointerLock){denied();return;}
    release();requested=true;
    try{
      picture.focus({preventScroll:true});
      await picture.requestPointerLock();
    }catch{denied();}
  }
  lock.addEventListener('click',toggle);
  document.addEventListener('pointerlockerror',denied);
  document.addEventListener('pointerlockchange',()=>{
    const active=locked();
    if(active&&(!requested||!enabled())){exit();return;}
    requested=false;
    if(!active&&wasLocked)release();
    wasLocked=active;
    lock.textContent=active?'退出沉浸鼠标':'进入沉浸鼠标';lock.setAttribute('aria-pressed',String(active));
    note(active?'已锁定鼠标，按 Esc 立即释放。':'已归还鼠标。画面内 Ctrl+Alt+Enter 可以再次启动。');
  });
  document.addEventListener('keydown',event=>{
    const quit=event.key==='Escape'&&(locked()||requested);
    const change=event.ctrlKey&&event.altKey&&event.key==='Enter'&&
      (locked()||event.target===picture||event.target===lock);
    if(!quit&&!change)return;
    event.stopImmediatePropagation();event.preventDefault();
    if(!event.repeat)toggle();
  },true);
  function downTouch(event){
    const pt={x:event.clientX,y:event.clientY};
    if(!touches.size){
      if(mouse!==null||locked()||(kind()==='direct'&&!position(event)))return;
      finger=motion();
      const state={button:mapping?.right()?2:1,start:pt,pressed:false,moved:false,pair:false};
      gesture=state;
      function press(){
        if(gesture!==state||state.moved||state.pair||!enabled())return;
        if(kind()==='virtual')virtual(0,0,finger);
        heldInput('finger','Mouse',state.button,true);state.pressed=true;
      }
      if(kind()==='direct')press();else hold=setTimeout(press,380);
    }
    touches.set(event.pointerId,pt);
    if(touches.size===2&&gesture&&!gesture.pair){
      clearTimeout(hold);
      if(gesture.pressed)heldInput('finger','Mouse',gesture.button,false);
      const [a,b]=touches.values();
      gesture={pair:true,zoom:mapping?.zoomValue()||1,span:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),
        center:(a.y+b.y)/2,last:(a.y+b.y)/2,scroll:0};
    }
    if(touches.size>2)endGesture();
    try{picture.setPointerCapture(event.pointerId);}catch{}
  }
  function moveTouch(event){
    const from=touches.get(event.pointerId);
    if(!from||!gesture)return;
    const pt={x:event.clientX,y:event.clientY},g=gesture;
    if(!g.pair){
      if(kind()==='direct')position(event,true);
      else{
        if(!g.pressed&&!g.moved&&Math.abs(pt.x-g.start.x)+Math.abs(pt.y-g.start.y)<5)return;
        g.moved=true;clearTimeout(hold);
        if(kind()==='virtual')virtual(pt.x-from.x,pt.y-from.y,finger);
        else relative(finger,pt.x-from.x,pt.y-from.y);
      }
      touches.set(event.pointerId,pt);return;
    }
    touches.set(event.pointerId,pt);
    if(touches.size!==2)return;
    const [a,b]=touches.values(),d=Math.hypot(a.x-b.x,a.y-b.y),center=(a.y+b.y)/2;
    if(!g.purpose){
      const span=Math.abs(g.span-d),dy=Math.abs(center-g.center);
      if(mapping?.pinchEnabled()&&span>9&&span>dy)g.purpose='zoom';
      else if(dy>7)g.purpose='scroll';
      else return;
    }
    if(g.purpose==='zoom'){
      mapping.pinch(g.zoom*d/g.span);
      if(kind()==='virtual')virtual(0,0,finger,false);
      return;
    }
    g.scroll=clamp(g.scroll+(center-g.last)/16,-8,8);g.last=center;
    const count=Math.trunc(g.scroll);g.scroll-=count;
    if(count)input('Scroll',{y:count*15});
  }
  function finish(event){
    const id=event.pointerId,up=event.type==='pointerup';
    if(touches.delete(id)){
      if(up&&gesture&&!gesture.pair&&enabled()){
        if(kind()==='direct')position(event,true);
        else if(!gesture.moved&&!gesture.pressed){
          if(kind()==='virtual')virtual(0,0,finger);
          pulseInput('Mouse',gesture.button,65);
        }
      }
      endGesture();unbind(id);return;
    }
    if(mouse!==id)return;
    if(up&&enabled()&&kind()==='direct')position(event,true);
    for(const code of buttons)heldInput('video','Mouse',code,false);
    mouse=null;buttons.clear();unbind(id);
  }
  picture.addEventListener('pointerdown',event=>{
    if(!enabled())return;
    event.preventDefault();
    if(byId('keyboard').checked&&byId('imeLive').checked&&textInputSupported)focusImeSink();else picture.focus({preventScroll:true});
    if(event.pointerType!=='mouse'){downTouch(event);return;}
    if(touches.size||mouse!==null||!position(event))return;
    const code=mouseCode(event.button);if(!code)return;
    if(!locked())try{picture.setPointerCapture(event.pointerId);}catch{return;}
    mouse=event.pointerId;buttons.add(code);heldInput('video','Mouse',code,true);
  });
  picture.addEventListener('pointermove',event=>{
    if(!enabled())return;
    if(event.pointerType!=='mouse'){moveTouch(event);return;}
    if(touches.size)return;
    if(kind()==='direct'){position(event,mouse!==null);return;}
    if(kind()==='virtual'){virtual(event.movementX,event.movementY,physical);return;}
    if(locked()||mouse===event.pointerId)relative(physical,event.movementX,event.movementY);
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])picture.addEventListener(name,finish);
  picture.addEventListener('contextmenu',event=>event.preventDefault());
  picture.addEventListener('wheel',event=>{
    if(tablet.active()||!enabled()||!position(event))return;
    event.preventDefault();input('Scroll',{x:Math.sign(event.deltaX)*15,y:Math.sign(-event.deltaY)*15});
  },{passive:false});
  return {reset,receive:tablet.receive,pad:event=>{if(ready&&canControl())relative(padMotion,event.movementX,event.movementY);}};
}
