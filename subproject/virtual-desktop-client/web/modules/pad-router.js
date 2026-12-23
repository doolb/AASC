// 浏览器只暴露一个远程手柄。物理设备被移除后必须重新选择，不能让其他人接管。
function setupPadRouter(){
  const source=byId('padSource'),desktop=byId('padDesktop'),rumble=byId('padVibrate');
  const speed=byId('padSpeed'),mirror=byId('padMirror'),notice=byId('padNotice');
  const bridged=!!(window.chrome?.webview||window.AascPlatform);
  const zero=()=>({buttons:0,leftTrigger:0,rightTrigger:0,leftX:0,leftY:0,rightX:0,rightY:0});
  let hardware=zero(),last=zero(),selected=null,layout='',dx=0,dy=0,wheel=0,tick=0,scanned=-1000;
  const bits=[4096,8192,16384,32768,256,512,0,0,32,16,64,128,1,2,4,8];
  const keys=[[1,38],[2,40],[4,37],[8,39],[16,27],[32,9],[256,33],[512,34],[4096,1],[8192,2],[16384,13],[32768,32]];
  const limit=(v,min,max)=>Number.isFinite(v)?Math.round(Math.min(max,Math.max(min,v))):0;
  function render(){
    byId('gamepad').disabled=!ready||!hostInput||byId('viewOnly').checked||nativePlayerActive||(!hostPad&&!desktop.checked);
    byId('gamepad').classList.toggle('mirror',mirror.checked);
    byId('padHelp').hidden=!desktop.checked;
    byId('padSpeedLabel').textContent=speed.value+'×';
  }
  try{
    const value=JSON.parse(localStorage.getItem('vd.pad')||'{}');
    if(typeof value.mirror==='boolean')mirror.checked=value.mirror;
    if(typeof value.rumble==='boolean')rumble.checked=value.rumble;
    if(Number.isFinite(value.speed))speed.value=value.speed;
  }catch{}
  render();
  function save(){
    render();
    try{localStorage.setItem('vd.pad',JSON.stringify({speed:Number(speed.value),mirror:mirror.checked,rumble:rumble.checked}));}
    catch{notice.textContent='无法保存本机偏好';}
  }
  desktop.addEventListener('change',()=>{release();render();});
  speed.addEventListener('input',render);speed.addEventListener('change',save);
  mirror.addEventListener('change',()=>{release();save();});
  rumble.addEventListener('change',()=>{stopRumble();save();});
  source.addEventListener('change',()=>{
    release();physicalPad=null;selected=null;layout='';scanned=-1000;
  });
  function update(){
    if(!ready||!canControl()||document.hidden)return;
    const left=gamepad.leftX||gamepad.leftY?gamepad:hardware;
    const right=gamepad.rightX||gamepad.rightY?gamepad:hardware;
    const value={buttons:hardware.buttons|gamepad.buttons,leftTrigger:Math.max(hardware.leftTrigger,gamepad.leftTrigger),
      rightTrigger:Math.max(hardware.rightTrigger,gamepad.rightTrigger),leftX:left.leftX,leftY:left.leftY,rightX:right.rightX,rightY:right.rightY};
    if(Object.keys(value).every(k=>value[k]===last[k]))return;
    const changed=last.buttons^value.buttons;last=value;
    if(!desktop.checked){if(hostPad)input('Gamepad',value);return;}
    for(const [mask,code] of keys)if(changed&mask)heldInput('padDesktop',code<3?'Mouse':'Key',code,!!(value.buttons&mask));
  }
  function physical(value){
    for(const key of Object.keys(hardware)){
      const [min,max]=key==='buttons'?[0,65535]:key.endsWith('Trigger')?[0,255]:[-32768,32767];
      hardware[key]=limit(value?.[key],min,max);
    }
    update();
  }
  function move(now){
    const dt=tick?Math.min(now-tick,50)/1000:0;tick=now;
    if(!desktop.checked)return;
    const axis=v=>Math.sign(v)*Math.max(0,Math.abs(v)-5000)/27768;
    const scale=900*Number(speed.value)*dt;
    const mx=axis(last.leftX),my=axis(last.leftY),scroll=axis(last.rightY);
    dx=mx?dx+mx*scale:0;dy=my?dy-my*scale:0;wheel=scroll?wheel+scroll*dt*8:0;
    const x=Math.trunc(dx),y=Math.trunc(dy),z=Math.trunc(wheel);
    dx-=x;dy-=y;wheel-=z;
    if(x||y)input('MouseRelative',{x,y});
    if(z)input('Scroll',{x:0,y:z*15});
  }
  function forget(){
    stopRumble();physicalPad=null;selected=null;layout='';source.value='none';physical(null);
    notice.textContent='设备已移除，仅使用虚拟手柄。请手动重新选择。';
  }
  function scan(pads){
    const next=JSON.stringify(pads.map(p=>[p.index,p.id]));
    if(next===layout)return;
    const previous=source.value;
    layout=next;
    while(source.options.length>2)source.remove(2);
    for(const p of pads)source.add(new Option('手柄 '+(p.index+1)+' · '+p.id,p.index));
    source.value=previous;
    if(!source.value)source.value='none';
    if(source.value!=='none')notice.textContent=pads.length?'仅当前选择可控制远端':'未发现手柄，请按下手柄按键';
  }
  if(bridged||!navigator.getGamepads){
    source.disabled=true;notice.textContent=bridged?'使用原生端所选手柄':'浏览器未开放手柄接口，可使用虚拟手柄';
  }
  window.addEventListener('gamepaddisconnected',event=>{if(event.gamepad.index===selected?.index)forget();});
  setInterval(()=>{
    if(!ready||!canControl()||document.hidden||!document.hasFocus())return;
    const now=performance.now();
    if(!source.disabled){
      try{
        const pads=Array.from(navigator.getGamepads()).filter(p=>p?.connected);
        if(selected&&!pads.some(p=>p.index===selected.index&&p.id===selected.id))forget();
        if(now-scanned>=500){scanned=now;scan(pads);}
        const active=source.value==='auto'?pads.find(p=>p.buttons.some(b=>b.pressed)||p.axes.some(a=>Math.abs(a)>.25)):
          pads.find(p=>String(p.index)===source.value);
        if(active){
          if(!selected){
            selected={index:active.index,id:active.id};scan(pads);source.value=String(active.index);
            notice.textContent='手柄 '+(active.index+1)+' 已选择 · 远端单槽位'+(active.vibrationActuator?'':' · 不支持振动');
          }
          physicalPad=active;
          const axis=i=>Math.abs(active.axes[i])>.12?Math.round(active.axes[i]*32767):0;
          physical({buttons:active.buttons.reduce((b,v,i)=>v.pressed?b|(bits[i]||0):b,0),
            leftTrigger:(active.buttons[6]?.value||0)*255,rightTrigger:(active.buttons[7]?.value||0)*255,
            leftX:axis(0),leftY:-axis(1),rightX:axis(2),rightY:-axis(3)});
        }
      }catch{
        if(selected)forget();source.disabled=true;notice.textContent='浏览器不允许读取手柄，仍可使用虚拟手柄';
      }
    }
    move(now);
  },25);
  shortcutResets.add(()=>{hardware=zero();last=zero();dx=dy=wheel=tick=0;});
  return {render,update,physical,vibrate:()=>hostPad&&canControl()&&ready&&!document.hidden&&document.hasFocus()&&rumble.checked&&!desktop.checked};
}
