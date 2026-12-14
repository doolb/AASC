'use strict';
window.FabricLiquid=(()=>{
 const W=96,H=144,N=W*H;
 const config={bend:1,friction:1,warp:1,weft:1,spacing:.008,pressure:1,mode:'auto',cuffV:1,rain:false,worn:true,sound:true,pose:[0,0],mass:1,spring:1,damping:1,volume:20,radius:16,viscosity:2,tension:.8,absorption:1,drying:.15,stayWet:false,color:'#a4d8ee',opacity:.25};
 let input=()=>{},resetWeather=()=>{},skirtField;
 const layers=[];let tint,opacity,totalInjected=0,runoff=0,evaporated=0,lastTick=0,ui;
 function layer(){
  const canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;const ctx=canvas.getContext('2d');
  const texture=new THREE.CanvasTexture(canvas);texture.wrapS=THREE.RepeatWrapping;texture.minFilter=THREE.LinearFilter;texture.magFilter=THREE.LinearFilter;
  const value={foam:new Float32Array(N),slime:new Float32Array(N),surface:new Float32Array(N),soaked:new Float32Array(N),next:new Float32Array(N),canvas,ctx,texture,image:ctx.createImageData(W,H),active:false};layers.push(value);paint(value);return value;
 }
 function uniforms(){const field=layer();tint??=new THREE.Color(config.color);opacity??={value:config.opacity};return {liquidMap:{value:field.texture},liquidColor:{value:tint},liquidOpacity:opacity};}
 function shader(source){
  return 'uniform sampler2D liquidMap;uniform vec3 liquidColor;uniform float liquidOpacity;\n'+source.replace('// LIQUID_FINISH',`

   float foam=max(0.,wetField.b*2.-1.);
   float gel=max(0.,1.-wetField.b*2.);
   vec2 cell=vUv*vec2(83.,173.);
   cell+=.17*sin(cell.yx*1.32);
   float bubble=length(fract(cell)-.5);
   float foamRim=1.-smoothstep(.018,.082,abs(bubble-.34));
   float rainSpeck=beads(vUv*vec2(42.,96.));
   C+=vec3(.68,.82,1.)*rainSpeck*clamp(pool+soaked*.62+.44*rainMist,0.,1.);
   C*=1.-.62*soaked;
   C=mix(C,liquidColor,liquidOpacity*(.18*soaked+.78*pool));
   float silk=0.;
   if(pool+gel>.005){
    float water=yarnBRDF(softbox,V,frame,vec2(.16),.0204);
    silk=water/(.065+water);
    float film=schlick(facing,.0204);

    vec3 filmLight=3.14159*water*keyFlux()+film*envLight(reflect(-V,Nlight),.18);
    C=C*(1.-pool*film)+pool*filmLight;
   }
   density=mix(density,density*.78,soaked);
   density=max(density,pool*liquidOpacity*.8);
   C=mix(C,vec3(.73,.84,.92)+foamRim*.21,foam*(.63+.37*foamRim));
   C=mix(C,vec3(.13,.59,.47)+silk*.36+vec3(.22)*pow(gel,6.),gel*.81);
   density=max(density,max(foam*.95,gel*.82));
   `);
 }
 function paint(f){
  const p=f.image.data;for(let i=0;i<N;i++){p[i*4]=Math.min(255,f.soaked[i]*155);p[i*4+1]=Math.min(255,f.surface[i]*145);p[i*4+2]=128+Math.round(127*Math.tanh((f.foam[i]-f.slime[i])*1.6));p[i*4+3]=255;}
  f.ctx.putImageData(f.image,0,0);f.texture.needsUpdate=true;
 }
 function splash(index,u,v,kind="surface",scale=1,radius=config.radius){
  const f=layers[index];if(!f)return;
  const x=u*W,y=(1-v)*H,r=Math.max(1.5,radius*.30),amount=scale*config.volume/20;
  // Normalize the footprint so increasing radius does not create extra liquid.
  let sum=0;const samples=[];
  for(let j=Math.max(0,Math.floor(y-r*3));j<Math.min(H,Math.ceil(y+r*3));j++)for(let dx=-Math.ceil(r*3);dx<=Math.ceil(r*3);dx++){
   const col=(Math.floor(x)+dx+W)%W,weight=Math.exp(-(dx*dx+(j-y)**2)/(2*r*r));samples.push([j*W+col,weight]);sum+=weight;
  }
  for(const [k,w] of samples){
   const dose=amount*90*w/sum;
   if(kind==='dry'){
    for(const a of [f.surface,f.soaked,f.foam,f.slime]){
     const loss=Math.min(a[k],dose*3);a[k]-=loss;evaporated+=loss;
    }
   }else f[kind][k]+=dose;
  }
  if(kind==='dry'){paint(f);return;}
  totalInjected+=amount*90;f.active=true;f.dirty=true;
 }
 // Downhill transport uses separate reservoirs so changing tools never
 // changes the mobility of liquid already on the mesh.
 const fluids=[['surface',46,1],['foam',1.3,.42],['slime',5,.13]];
 function simulate(f,dt,index){
  const skin=index<2?layers[index+3]:null;
  for(const [kind,speed,diffusion] of fluids){
   const a=f[kind],b=f.next;b.set(a);
   const mobility=dt/config.viscosity,spread=1.2*mobility*diffusion/config.tension;
   for(let i=0;i<N;i++){
    const value=a[i];if(value<1e-8)continue;
    const x=i%W;
    const absorb=Math.min(value*.5,value*dt*config.absorption*diffusion*(skin?.48:.32)/(1+config.viscosity*.12)/(1+f.soaked[i]));
    b[i]-=absorb;f.soaked[i]+=absorb;
    let left=value-absorb;
    for(const n of [x===0?i+W-1:i-1,x===W-1?i-W+1:i+1]){
     const d=Math.min(left*.15,Math.max(0,value-a[n])*spread);
     b[i]-=d;b[n]+=d;left-=d;
    }
    const down=left*Math.min(.94,speed*mobility*(.74+Math.min(1,left)));
    b[i]-=down;
    // Above an exposed cuff the skin drains onto the stocking. Leave
    // a fraction on the inside, without re-injecting the same mass.
    if(index>=3&&config.worn&&config.cuffV<1&&Math.floor(i/W)+1===Math.ceil((1-config.cuffV)*H)){
     const sock=layers[index-3];
     sock[kind][i+W]+=down*.78;sock.active=true;b[i+W]+=down*.22;
    }else if(i<N-W)b[i+W]+=down;
    else if(f===skirtField){
     // The skirt chart begins at the front, the leg charts at the back.
     const angle=x/W*2*Math.PI+.13;
     const leg=Math.sin(angle)<0?0:1;
     const covered=config.worn&&config.cuffV>=.68;
     const dest=layers[leg+(covered?0:3)];
     const cell=Math.floor(H*.32)*W+Math.floor((angle/(2*Math.PI)+.5)%1*W);
     // Approximate the opening beneath the hem as a split boundary.
     const inside=covered&&kind==='surface'?down*.22:0;
     if(inside){layers[leg+3].surface[cell]+=inside;layers[leg+3].active=true;}
     dest[kind][cell]+=down-inside;
     dest.active=true;
    }else runoff+=down;
   }
   a.set(b);
  }
  const dry=config.stayWet?0:dt*config.drying*.027;
  let active=false;const reservoirs=[f.surface,f.soaked,f.foam,f.slime];
  for(let i=0;i<N;i++){
   if(skin&&f.soaked[i]>.08){
    const leak=(f.soaked[i]-.08)*dt*.48;
    skin.surface[i]+=leak;skin.active=true;f.soaked[i]-=leak;
   }
   for(const a of reservoirs){
    if(!a[i])continue;
    const loss=Math.min(Math.max(0,a[i]),a===f.soaked?dry*.45:dry);
    evaporated+=loss;a[i]=Math.max(0,a[i]-loss);if(a[i]>0)active=true;
   }
  }
  f.active=active;f.dirty=true;
 }
 function step(now){
  if(now-lastTick<50)return;
  const dt=Math.min(.2,lastTick?(now-lastTick)/1000:.06);lastTick=now;
  input(dt);
  const count=Math.ceil(dt/.04);
  for(let j=0;j<count;j++)layers.forEach((f,i)=>{if(f.active)simulate(f,dt/count,i);});
  for(const f of layers)if(f.dirty){paint(f);f.dirty=false;}
  updateStatus();
 }
 function wetness(index,id,U,V){
  const i=Math.floor((1-Math.floor(id/(U+1))/V)*(H-1))*W+Math.floor(id%(U+1)/U*W)%W;
  const f=layers[index];return Math.min(1,f.surface[i]+f.soaked[i]+f.slime[i]+f.foam[i]);
 }
 function clear(){resetWeather();for(const f of layers){f.surface.fill(0);f.foam.fill(0);f.slime.fill(0);f.soaked.fill(0);f.active=false;paint(f);}totalInjected=runoff=evaporated=0;updateStatus();}
 function stats(){let surface=0,soaked=0;for(const f of layers)for(let i=0;i<N;i++){surface+=f.surface[i]+f.foam[i]+f.slime[i];soaked+=f.soaked[i];}return {surface,soaked,injected:totalInjected,runoff,evaporated};}
 function updateStatus(){if(!ui||!ui.parentNode.open)return;const s=stats();ui.textContent=`表面 ${(s.surface/4.5).toFixed(1)} · 浸润 ${(s.soaked/4.5).toFixed(1)} · 落地 ${(s.runoff/4.5).toFixed(1)} mL`;}
 function addSkirt(){skirtField=layer();return skirtField.texture;}
 function install(canvas,legs,camera,skirt){
  addSkirt();skirt.material.uniforms.skirtWet={value:skirtField.texture};
  optics.leftFilm.value=layer().texture;
  optics.rightFilm.value=layer().texture;
  const panel=document.createElement('details');panel.id='liquidControls';panel.style.cssText='position:fixed;top:58px;left:12px;z-index:100;width:235px;max-height:65vh;overflow:auto;border-radius:12px;padding:10px;background:#24212bea;color:#fff;font:13px/1.6 sans-serif;box-sizing:border-box';
  panel.innerHTML=`<summary>布料与天气</summary>
   <a href="rig.html" style="color:#a9d9ff">角色工作台 · PMX / VMD ↗</a>
   <div class="tools"><label>袜面 <select id="stockPreset"></select></label><label>裙摆 <select id="dressPreset"><option value="-1" selected>原版</option></select></label></div>
   <div class="tools"><select id="liquidMode" aria-label="操作">
    <option value="auto">智能拖动</option><option value="pull">仅拉扯</option><option value="water">连续浇水</option>
    <option value="foam">泡沫</option><option value="slime">黏液</option><option value="dry">吹干</option></select>
    <button id="wear">脱袜</button></div>
   <small id="toolInfo">竖拖调袜高，横拖拉扯。下拉至脚踝脱袜，上推穿回。</small>
   <div class="tools"><label><input type="checkbox" id="rain"> 下雨</label><label><input type="checkbox" id="recordings" checked> 实录音效</label></div>
   <div class="tools"><select id="stance" aria-label="姿势"><option>自然站立</option><option>双膝前屈</option><option>左膝前屈</option><option>右膝前屈</option><option>舒展</option></select>
   <button id="daily">今日限定</button></div>
   <div class="tools"><label for="sockCut">袜型</label><select id="sockCut">
    <option value="1">连裤袜</option><option value=".72">大腿袜</option><option value=".64">过膝袜</option>
    <option value=".39">膝下袜</option><option value=".29">中筒袜</option><option value=".2">短袜</option>
    <option value="custom">自定义</option></select></div>
   <label>袜口高度 <output id="heightValue"></output><input type="range" id="sockHeight" min="18" max="76" value="76"></label>
   <div class="tools"><small id="sockNow"></small><label><input id="removeAll" type="checkbox"> 完全脱下</label></div>
   <label>厚度 <output id="thickValue"></output><input type="range" id="sockThickness" min="8" max="100" value="20"></label>
   <label>袜面不透明度 <output id="opacityValue"></output><input type="range" id="sockOpacity" min="0" max="100"></label>
   <div class="tools"><label><input type="checkbox" id="autoOpacity" checked> 随厚度</label><button id="opaque">100% 不透</button></div>
   <details id="transmissionPanel"><summary>贴肤与拉伸透光</summary>
    <label>离肤变化 <output>+55%</output><input id="liftGain" type="range" min="-100" max="100" value="55"></label>
    <small>负值越拉离越透，正值越拉离越深</small>
    <label>拉伸变透 <output>100%</output><input id="strainGain" type="range" min="0" max="200" value="100"></label>
    <label><input id="dynamicManual" type="checkbox"> 手动不透明度也随拉扯变化</label>
    <small style="display:block">随厚度时自动生效，100% 不透始终锁定</small>
   </details>
   <div class="tools"><button id="pearlLook" type="button">白色尼龙 · PBR</button><small>64D · 半哑光</small></div>
   <label>柔光补光比例 <output>0%</output><input id="diffuseFill" type="range" min="0" max="100" value="0"></label>
   <label>丝袜哑光度 <output id="matteValue" for="sockMatte">0%</output>
    <input type="range" id="sockMatte" min="0" max="100" value="0"></label>
   <details id="opticalPanel"><summary>光学材质 · PBR</summary>
    <label>屏幕空间散射 <output>45%</output><input id="screenScatter" type="range" min="0" max="100" value="45"></label>
    <label>环境光 · Radiance HDR<input type="file" id="environmentFile" accept=".hdr"></label>
    <div class="tools"><small id="hdrStatus" style="overflow-wrap:anywhere">摄影棚</small><button id="resetEnvironment">重置</button></div>
    <label>环境补光 <output>100%</output><input id="skyStrength" type="range" min="0" max="180" value="100"></label>
    <label>纤维散射 <output>38%</output><input id="fiberSheen" type="range" min="0" max="100" value="38"></label>
    <label>纤维折射率 <output>1.52</output><input type="range" id="fiberIOR" min="1.1" max="2" step=".01" value="1.52"></label>
    <label>织线方向性 <output>72%</output><input type="range" id="fiberDirection" min="0" max="100" value="72"></label>
    <label>皮肤次表面散射 <output>80%</output><input type="range" id="skinDiffusion" min="0" max="100" value="80"></label>
    <label>复合贴图 · R 粗糙度 / G 方向性 / B 反光<input id="finishFile" type="file" accept="image/png,image/jpeg,image/webp"></label>
    <button type="button" id="clearFinish">移除贴图</button><small id="finishInfo"></small>
   </details>
   <label>动态褶皱 <output id="foldAmount">100%</output>
    <input type="range" id="foldGain" min="0" max="180" step="5" value="100" style="width:100%"></label>
   <details id="tune"><summary>力学与液体参数</summary></details>`;
  const tune=panel.querySelector('#tune');
  const controls=[['bend','弯曲刚度',.3,3,.05,'×'],['friction','贴肤摩擦',.25,2,.01,'×'],['warp','经向刚度',.3,3,.1,'×'],['weft','纬向刚度',.3,3,.1,'×'],['spacing','自碰撞间距',0,.015,.001,''],['pressure','皮肤形变强度',0,1.5,.05,''],['mass','相对质量',.5,2,.05,''],['spring','弹力',.5,1.5,.05,''],['damping','阻尼',.6,1.6,.05,''],['volume','单次水量',1,100,1,'mL'],['radius','落点范围',4,60,1,''],['viscosity','黏度',1,8,.1,''],['tension','表面张力',.3,1.5,.05,''],['absorption','浸透速度',0,3,.1,''],['drying','干燥速度',0,1.5,.05,''],['opacity','液体不透明度',0,1,.05,'']];
  for(const [key,label,min,max,step,unit] of controls){const line=document.createElement('label');line.style.display='block';line.innerHTML=`${label} <output>${config[key]}${unit}</output><input type="range" min="${min}" max="${max}" step="${step}" value="${config[key]}" style="width:100%">`;line.querySelector('input').dataset.param=key;line.querySelector('input').addEventListener('input',e=>{config[key]=+e.target.value;line.querySelector('output').textContent=config[key]+unit;if(key==='opacity')opacity.value=config[key];});tune.append(line);}
  const color=document.createElement('label');color.innerHTML='液体颜色 <input type="color" value="'+config.color+'">';color.querySelector('input').addEventListener('input',e=>{config.color=e.target.value;tint.set(config.color);});tune.append(color);
  const stay=document.createElement('label');stay.style.display='block';stay.innerHTML='<input type="checkbox"> 保持湿润';stay.querySelector('input').addEventListener('change',e=>config.stayWet=e.target.checked);tune.append(stay);
  const clean=document.createElement('button');clean.textContent='清除水分';clean.type='button';clean.addEventListener('click',clear);panel.append(clean);ui=document.createElement('p');ui.style.margin='6px 0';panel.append(ui);document.body.append(panel);
  const driver=weather.bind(panel,canvas,legs,camera,skirt,splash,config);
  input=driver.input;resetWeather=driver.reset;updateStatus();
 }
 return {addSkirt,uniforms,shader,step,splash,clear,stats,install,config,wetness,get runoff(){return runoff;}};
})();
