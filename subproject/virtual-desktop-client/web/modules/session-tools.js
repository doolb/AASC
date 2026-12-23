function setupSessionTools(){
  const area=byId('picture'),button=byId('sessionHandle'),mode=byId('handleMode'),guide=byId('sessionGuide');
  let drag=null,settings={right:true,height:.36,mode:0,done:false},active=true;
  const clamp=(v,max)=>Math.min(max,Math.max(0,v));
  const limits=()=>[Math.max(0,area.clientWidth-button.offsetWidth),Math.max(0,area.clientHeight-button.offsetHeight)];
  try{
    const saved=JSON.parse(localStorage.getItem('vd.sessionTools')||'{}');
    if(typeof saved.right==='boolean')settings.right=saved.right;
    if(Number.isFinite(saved.height))settings.height=clamp(saved.height,1);
    if([0,1,2].includes(saved.mode))settings.mode=saved.mode;
    settings.done=saved.done===true;
  }catch{}
  document.body.append(guide);
  function save(){
    try{localStorage.setItem('vd.sessionTools',JSON.stringify(settings));}
    catch{byId('handleHint').textContent='本次会话有效，偏好未能保存';}
  }
  function place(x,y){button.style.transform='translate('+x+'px,'+y+'px)';}
  function render(){
    const hidden=!ready||!active||document.hidden||byId('workspacePanel').hidden||nativePlayerActive||mapping?.editing()||
      settings.mode===2||(settings.mode===1&&byId('mappingEnabled').checked);
    button.hidden=!!hidden;
    if(button.hidden){drag=null;return;}
    if(drag)return;
    const [w,h]=limits();
    button.textContent=settings.done?'☰':'引导';
    button.setAttribute('aria-label',settings.done?'浮动控制中心，可拖动吸边':'首次操作引导，可拖动吸边');
    place(settings.right?w:0,settings.height*h);
  }
  function showGuide(){
    release();
    if(!guide.open)guide.showModal();
  }
  function open(){
    if(!settings.done){showGuide();return;}
    tools(true);
  }
  function finish(go){
    settings.done=true;save();guide.close();render();
    if(go)tools(true);
  }
  mode.value=String(settings.mode);
  mode.addEventListener('change',()=>{release();settings.mode=Number(mode.value);save();render();});
  byId('guideShow').addEventListener('click',showGuide);
  byId('guideSkip').addEventListener('click',()=>finish(false));
  byId('guideDone').addEventListener('click',()=>finish(true));
  guide.addEventListener('cancel',()=>finish(false));
  button.addEventListener('pointerdown',event=>{
    if(event.button!==0||drag)return;
    event.preventDefault();event.stopPropagation();release();
    const [w,h]=limits();
    button.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,fromX:settings.right?w:0,fromY:settings.height*h,moved:false};
  });
  function shift(event){
    if(!drag||drag.id!==event.pointerId)return;
    const [w,h]=limits(),dx=event.clientX-drag.x,dy=event.clientY-drag.y;
    drag.moved||=Math.hypot(dx,dy)>=6;
    drag.left=clamp(drag.fromX+dx,w);drag.top=clamp(drag.fromY+dy,h);
    if(drag.moved)place(drag.left,drag.top);
  }
  button.addEventListener('pointermove',shift);
  button.addEventListener('pointerup',event=>{
    if(!drag||event.pointerId!==drag.id)return;
    shift(event);
    const current=drag;drag=null;
    const [w,h]=limits();
    if(!current.moved){open();return;}
    if(w)settings.right=current.left>=w/2;
    if(h)settings.height=current.top/h;
    save();render();
  });
  button.addEventListener('click',event=>{if(!event.detail)open();});
  const reset=()=>{drag=null;render();};
  for(const action of ['lostpointercapture','pointercancel'])button.addEventListener(action,reset);
  window.addEventListener('blur',()=>{active=false;reset();});
  window.addEventListener('focus',()=>{active=true;render();});
  document.addEventListener('visibilitychange',reset);
  new ResizeObserver(reset).observe(area);
  const observer=new MutationObserver(render);
  for(const id of ['workspacePanel','mappingEditor','mappingManager'])observer.observe(byId(id),{attributes:true,attributeFilter:['hidden']});
  byId('toolInput').addEventListener('change',()=>queueMicrotask(render));
  byId('toolInput').addEventListener('click',()=>queueMicrotask(render));
  render();
  return {render,stop:()=>{if(guide.open)guide.close();reset();}};
}
