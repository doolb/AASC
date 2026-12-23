// 只在当前视频矩形内换算坐标。桌面画面与笔迹分开渲染，永远不把画笔事件转成远端鼠标。
function setupAnnotations(){
  const panel=byId('inkTools'),canvas=byId('inkLayer'),video=byId('video'),context=canvas.getContext('2d');
  const note=s=>byId('inkNote').textContent=s;
  const errors={annotation_rate:'操作太快，请稍后再试',annotation_unknown:'组码无效或小组已关闭',
    annotation_full:'批注组已满（最多四人）',annotation_stale:'成员已过期，请重新加入',access_denied:'没有批注权限'};
  const colors=['#47efff','#ffd653','#ff82a3','#a9f269'];
  let pen=0,pending='',request=0,drawing=false,hold=null,lines=[],timer=0,attempt=0,abandoned=false;
  function area(){
    if(!video.videoWidth||!video.videoHeight||!video.getClientRects().length)return;
    const rect=video.getBoundingClientRect(),base=canvas.getBoundingClientRect();
    const ratio=Math.min(rect.width/video.videoWidth,rect.height/video.videoHeight);
    if(!(ratio>0&&base.width&&base.height))return;
    const w=video.videoWidth*ratio,h=video.videoHeight*ratio;
    return {x:rect.left-base.left+(rect.width-w)/2,y:rect.top-base.top+(rect.height-h)/2,w,h,base};
  }
  function draw(){
    clearTimeout(timer);
    const now=performance.now();
    lines=lines.filter(line=>line.until>now);
    const r=area(),bounds=canvas.getBoundingClientRect();
    if(!bounds.width||!bounds.height)return;
    const pixel=Math.min(2,window.devicePixelRatio||1,4096/Math.max(bounds.width,bounds.height));
    const w=Math.round(bounds.width*pixel),h=Math.round(bounds.height*pixel);
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    context.setTransform(pixel,0,0,pixel,0,0);
    context.clearRect(0,0,bounds.width,bounds.height);
    if(!r||!lines.length)return;
    context.lineCap=context.lineJoin='round';
    for(const line of lines){
      context.beginPath();
      const p=line.points;
      for(let i=0;i<p.length;i+=2){
        const x=r.x+p[i]*r.w/10000,y=r.y+p[i+1]*r.h/10000;
        if(i)context.lineTo(x,y);
        else {context.moveTo(x,y);context.lineTo(x+.01,y);}
      }
      context.strokeStyle='#142337bf';context.lineWidth=6;context.stroke();
      context.strokeStyle=colors[line.author%4];context.lineWidth=3.5;context.stroke();
    }
    timer=setTimeout(draw,Math.max(10,Math.ceil(lines[0].until-now)));
  }
  function stopStroke(){
    const id=hold?.id;hold=null;
    if(id!=null&&canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
  }
  function paint(){
    byId('inkWelcome').hidden=!!pen;byId('inkSession').hidden=!pen;
    byId('inkOpen').disabled=byId('inkJoin').disabled=!!pending;
    byId('inkDraw').setAttribute('aria-pressed',String(drawing));
    byId('inkDraw').textContent=drawing?'收起画笔':'开启画笔';
    canvas.hidden=!pen;canvas.classList.toggle('drawing',drawing);byId('inkExit').hidden=!drawing;
  }
  function pause(){
    stopStroke();
    if(drawing){drawing=false;release();}
    paint();
  }
  function drop(){
    pause();pen=0;pending='';clearTimeout(attempt);clearTimeout(timer);lines=[];
    byId('inkCode').value=byId('inkRoom').textContent='';
    canvas.width=canvas.height=1;paint();
  }
  function reset(){
    abandoned=false;drop();note('');panel.hidden=true;panel.open=false;
  }
  function leave(){
    if(pending)abandoned=true;
    if(pen&&ready)send({type:'annotation.leave',inkPen:pen});
    drop();note('已退出本次批注');
  }
  function bind(message){
    if(message.annotations!==true){reset();return;}
    panel.hidden=false;paint();
  }
  function join(create){
    if(!ready||panel.hidden||pending||pen||sessionWindow.active())return;
    const code=byId('inkCode').value.trim().toUpperCase();
    if(!create&&!/^[A-F0-9]{12}$/.test(code)){note('请填写 12 位批注组码');return;}
    pending='ink-'+(++request);abandoned=false;paint();note('等待加入…');
    send({type:create?'annotation.open':'annotation.join',id:pending,inkRoom:create?undefined:code});
    attempt=setTimeout(()=>{if(pending){leave();note('批注请求超时，请重试');}},8000);
  }
  function receive(m){
    if(m.type==='operation.error'&&String(m.id||'').startsWith('ink-')){
      if(m.id===pending){pending='';clearTimeout(attempt);paint();}
      if(m.error==='annotation_stale'||m.error==='access_denied')drop();
      note(errors[m.error]||'批注操作未通过');return true;
    }
    if(!m.type?.startsWith('annotation.'))return false;
    if(m.type==='annotation.joined'){
      if(!Number.isSafeInteger(m.inkPen)||m.inkPen<1||!/^[A-F0-9]{12}$/.test(m.inkRoom))return true;
      if(m.id!==pending||abandoned||document.hidden||sessionWindow.active()){
        send({type:'annotation.leave',inkPen:m.inkPen});return true;
      }
      clearTimeout(attempt);pending='';pen=m.inkPen;
      byId('inkRoom').textContent=m.inkRoom;byId('inkCode').value='';
      paint();note('已加入，开启画笔可标记当前画面');draw();return true;
    }
    if(!pen||m.inkFor!==pen||!Number.isSafeInteger(m.inkPen)||m.inkPen<1)return true;
    if(m.type==='annotation.clear')lines=lines.filter(line=>line.author!==m.inkPen);
    if(m.type==='annotation.stroke'){
      const values=m.ink;
      if(!Array.isArray(values)||!values.length||values.length>32||values.length%2||
        !values.every(v=>Number.isInteger(v)&&v>=0&&v<=10000))return true;
      if(lines.length>=256)lines.shift();
      lines.push({points:values,author:m.inkPen,until:performance.now()+5000});
    }
    draw();return true;
  }
  function add(event,finish){
    if(!hold||event.pointerId!==hold.id||!pen||!drawing)return;
    event.preventDefault();
    const r=area();
    if(!r||!document.hasFocus()||sessionWindow.active()||mapping?.editing()){pause();return;}
    const x=(event.clientX-r.x-r.base.left)/r.w,y=(event.clientY-r.y-r.base.top)/r.h;
    if(x<0||y<0||x>1||y>1){stopStroke();return;}
    const pt=[Math.round(x*10000),Math.round(y*10000)],now=performance.now();
    if(!finish&&hold.last&&now-hold.stamp<55)return;
    if(hold.last?.[0]!==pt[0]||hold.last?.[1]!==pt[1]){
      send({type:'annotation.stroke',id:'ink-'+(++request),inkPen:pen,ink:[...(hold.last||[]),...pt]});
      hold.last=pt;hold.stamp=now;
    }
    if(finish)stopStroke();
  }
  canvas.onpointerdown=e=>{
    if(!drawing||hold||e.button!==0)return;
    hold={id:e.pointerId};canvas.setPointerCapture(e.pointerId);add(e,false);
  };
  canvas.onpointermove=e=>add(e,false);
  canvas.onpointerup=e=>add(e,true);
  canvas.onlostpointercapture=canvas.onpointercancel=e=>{if(hold?.id===e.pointerId)stopStroke();};
  canvas.oncontextmenu=e=>e.preventDefault();
  byId('inkJoin').onclick=()=>join(false);byId('inkOpen').onclick=()=>join(true);
  byId('inkLeave').onclick=leave;byId('inkExit').onclick=pause;
  byId('inkClear').onclick=()=>{if(pen)send({type:'annotation.clear',id:'ink-'+(++request),inkPen:pen});};
  byId('inkDraw').onclick=()=>{
    if(drawing){pause();return;}
    if(!pen||!area()||mapping?.editing()||sessionWindow.active()||document.pointerLockElement){
      note('先打开视频，退出小窗、映射编辑和指针锁定');return;
    }
    release();drawing=true;paint();note('正在批注，远端输入已暂停');
  };
  video.addEventListener('enterpictureinpicture',leave);
  video.addEventListener('emptied',()=>{if(pen){pause();lines=[];draw();}});
  video.addEventListener('resize',()=>{if(pen){stopStroke();draw();}});
  new ResizeObserver(()=>{if(pen){stopStroke();draw();}}).observe(byId('picture'));
  window.addEventListener('blur',()=>{if(drawing)pause();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&(pen||pending))leave();});
  return {bind,reset,receive,drawing:()=>drawing};
}
