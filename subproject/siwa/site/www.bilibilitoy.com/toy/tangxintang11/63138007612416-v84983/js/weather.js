'use strict';
const weather=(()=>{
 let socks,spray,pile;
 let rain,puddle,mirror,held,lastMirror=-Infinity,previous=0,level=0,impact=0;
 const cfg=FabricLiquid.config;
 const shoeWater={value:0};
 function attachShoeRain(material){
  material.onBeforeCompile=shader=>{
   shader.uniforms.shoeWater=shoeWater;shader.uniforms.beadTime=beadTime;
   shader.vertexShader='varying vec3 shoeCoord;\n'+shader.vertexShader.replace('#include <begin_vertex>',
    '#include <begin_vertex>\nshoeCoord=position;');
   shader.fragmentShader=rainBeads+'varying vec3 shoeCoord;uniform float shoeWater;\n'+shader.fragmentShader.replace('#include <opaque_fragment>',`
    vec3 slope=abs(cross(dFdx(shoeCoord),dFdy(shoeCoord)));
    vec3 blend=slope/max(dot(slope,vec3(1.)),1.e-10);
    vec3 projected=vec3(beads(shoeCoord.zy*21.),beads(shoeCoord.xz*21.),beads(shoeCoord.xy*21.));
    float dropLight=dot(projected,blend);
    outgoingLight=outgoingLight*(1.-.16*shoeWater)+vec3(.38,.46,.57)*shoeWater*dropLight;
    #include <opaque_fragment>`);
  };
 }
 function makeScene(){
  const drops=new Float32Array(6*950);
  for(let i=0;i<drops.length;i+=6){
   drops[i]=drops[i+3]=Math.random()*10-5;
   drops[i+1]=Math.random()*8;
   drops[i+2]=drops[i+5]=Math.random()*5-2.5;
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(drops,3));
  rain=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color:0xc6e3ff,transparent:true,opacity:.43,depthWrite:false}));
  rain.frustumCulled=false;rain.renderOrder=6;scene.add(rain);
  mirror=new THREE.WebGLRenderTarget(384,384);
  puddle=new THREE.Mesh(new THREE.PlaneGeometry(7,5),new THREE.ShaderMaterial({
   transparent:true,depthWrite:false,side:THREE.DoubleSide,
   uniforms:{reflection:{value:mirror.texture},time:{value:0},depth:{value:0},force:{value:0},projection:{value:new THREE.Matrix4()}},
   vertexShader:`varying vec3 world;
    void main(){world=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);}`,
   fragmentShader:`uniform sampler2D reflection;
    uniform float time,depth,force;
    uniform mat4 projection;
    varying vec3 world;
    void main(){
     vec2 p=world.xz;
     float d=length(p*vec2(.6,1.))+.05*sin(p.x*8.)*cos(p.y*9.)+.034*sin(p.x*13.+p.y*7.);
     float coast=1.-smoothstep(depth-.07,depth,d);
     if(coast<.01)discard;
     vec2 q=p*1.9;
     float seed=fract(sin(dot(floor(q),vec2(17.13,43.3)))*4375.3);
     float age=fract(time*.94+seed);
     float r=length(fract(q)-.5);
     float wave=sin((r-age*.43)*94.)*exp(-38.*abs(r-age*.43))*(1.-age)*force;
     vec4 clip=projection*vec4(world,1.);
     vec2 coord=clip.xy/clip.w*.5+.5;
     coord.y+=wave*.018+.002*sin(p.y*67.+time*4.);
     vec4 reflected=texture2D(reflection,clamp(coord,0.,1.));
     vec3 c=mix(vec3(.064,.126,.224),reflected.rgb,.68*reflected.a);
     gl_FragColor=vec4(c+wave*.42+.09*(1.-coast),coast*(.45+.33*reflected.a));
    }`
  }));
  puddle.rotation.x=-Math.PI/2;puddle.position.y=usePMX?-.017:-.008;puddle.frustumCulled=false;
  scene.add(puddle);
 }
 function update(now,dt){
  spray.update(dt);for(const sync of pile)sync();
  beadTime.value=now*.001;
  rainMist.value=shoeWater.value=clamp(shoeWater.value+dt*(cfg.rain?.74:cfg.stayWet?0:-.15),0,1);
  rain.visible=cfg.rain;
  if(cfg.rain){
   const attr=rain.geometry.attributes.position,p=attr.array;
   for(let i=0;i<p.length;i+=6){
    p[i+1]=(p[i+1]+8-dt*(6+i%5))%8;
    p[i+4]=p[i+1]+.11+i%7*.013;p[i+3]=p[i]+.014;
   }
   attr.needsUpdate=true;
  }
  const flow=Math.max(0,FabricLiquid.runoff-previous);previous=FabricLiquid.runoff;
  impact=cfg.rain?1:Math.min(1,impact*Math.exp(-dt*3)+flow*.1);
  level=clamp(level+flow*.003+dt*(cfg.rain?.43:cfg.stayWet?0:-.016),0,1.92);
  puddle.visible=level>.03;
  if(!puddle.visible)return;
  const u=puddle.material.uniforms;
  u.time.value=now*.001;u.depth.value=level;u.force.value=impact;
  if(now-lastMirror<145)return;
  lastMirror=now;
  // Reflect the camera across the horizontal floor. Reproject with the
  // same matrix used for this capture, even between throttled frames.
  const eye=camera.clone();
  eye.position.y=2*puddle.position.y-camera.position.y;
  eye.lookAt(cameraFocus.x,2*puddle.position.y-cameraFocus.y,cameraFocus.z);
  eye.updateMatrixWorld();
  u.projection.value.multiplyMatrices(eye.projectionMatrix,eye.matrixWorldInverse);
  puddle.visible=rain.visible=false;
  renderer.setRenderTarget(mirror);renderer.render(scene,eye);renderer.setRenderTarget(null);
  puddle.visible=true;rain.visible=cfg.rain;
 }
 function bind(panel,canvas,legs,camera,skirt,splash){
  makeScene();spray=createSpray(legs,skirt,cfg);pile=[pileLayer(skirt),...legs.map(l=>pileLayer(l.cloth,l))];
  for(const shoe of footwear)attachShoeRain(shoe.material);
  const el=id=>panel.querySelector('#'+id);
  const sounds=['rain','run','hit'].map(name=>{
   const a=new Audio('audio/'+name+'.mp3');a.loop=true;a.volume=name==='hit'?.19:.36;return a;
  });
  function audio(){
   sounds.forEach((a,i)=>{
    const playing=cfg.sound&&!document.hidden&&(i?held?.hit&&cfg.mode!=='dry':cfg.rain);
    if(!playing)a.pause();else if(a.paused)a.play().catch(()=>{});
   });
  }
  el('foldGain').oninput=e=>{
   const gain=Number(e.target.value);
   el('foldAmount').textContent=gain+'%';
   for(const leg of legs)leg.uniforms.wrinkleGain.value=gain/100;
  };
  socks=Hosiery.bind(panel,legs,cfg);installPresets(panel);
  el('rain').onchange=e=>{
   cfg.rain=e.target.checked;
   if(cfg.rain)goalPitch=.16;
   audio();
  };
  el('recordings').onchange=e=>{cfg.sound=e.target.checked;audio();};
  el('stance').onchange=e=>cfg.pose=[[0,0],[.86,.86],[1,0],[0,1],[-.62,-.62]][e.target.selectedIndex];
  const today=new Date();
  const hue=(Math.floor(Date.UTC(today.getFullYear(),today.getMonth(),today.getDate())/86400000)*137)%360;
  el('daily').style.borderBottom='3px solid hsl('+hue+',65%,68%)';
  el('daily').onclick=()=>{
   const c=new THREE.Color().setHSL(hue/360,.47,.28);
   for(const l of legs)l.uniforms.dyeColor.value.set(c.r,c.g,c.b);
  };
  const file=document.createElement('input');file.type='file';file.accept='image/png,image/jpeg,image/webp';
  const label=document.createElement('label');label.textContent='自定义织纹 · 灰度控制覆盖率';label.append(file);el('tune').append(label);
  let previousTile;
  file.onchange=()=>{
   if(!file.files.length)return;
   const url=URL.createObjectURL(file.files[0]);
   new THREE.TextureLoader().load(url,t=>{
    URL.revokeObjectURL(url);previousTile?.dispose();previousTile=t;
    for(const l of legs){
     l.texture.needsUpdate=true;l.uniforms.yarnTile.value=t;l.uniforms.yarnRepeat.value.set(1,1);l.uniforms.patterned.value=1;
    }
   },undefined,()=>{URL.revokeObjectURL(url);el('toolInfo').textContent='图片无法读取，请重新选择';});
  };
  const autoHint=el('toolInfo').textContent;
  const isFabric=()=>cfg.mode==='auto'||cfg.mode==='pull';
  el('liquidMode').onchange=e=>{
   cfg.mode=e.target.value;
   canvas.style.cursor=isFabric()?'':'crosshair';
   el('toolInfo').textContent=cfg.mode==='auto'?autoHint:cfg.mode==='pull'?'拖动袜面或裙摆，松手回弹':'按住并滑动涂抹，松开停止';
   hint.classList.add('gone');
  };
  const pick=new THREE.Raycaster(),point=new THREE.Vector2();
  function locate(e){
   const rect=canvas.getBoundingClientRect();
   point.set((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2);
   pick.setFromCamera(point,camera);
   const hit=pick.intersectObjects([...footwear,skirt,...legs.flatMap(l=>!cfg.worn?[l.skin]:cfg.cuffV<1?[l.cloth,l.skin]:[l.cloth])],false)[0];
   if(!hit||footwear.includes(hit.object))return null;
   const index=hit.object===skirt?2:legs.findIndex(l=>l.cloth===hit.object||l.skin===hit.object)+(cfg.worn&&hit.uv.y<=cfg.cuffV?0:3);
   return {index,u:hit.uv.x,v:hit.uv.y};
  }
  function apply(scale){
   if(!held?.hit)return;
   const {index,u,v}=held.hit;
   const kind=cfg.mode==='water'?'surface':cfg.mode;
   spray.emit(held.hit,kind,scale);
   splash(index,u,v,kind,scale);
   if(kind==='dry'&&index<2)splash(index+3,u,v,kind,scale);
  }
  canvas.addEventListener('pointerdown',e=>{
   if(isFabric()||!e.isPrimary||e.button!==0)return;
   const hit=locate(e);if(!hit)return;
   held={id:e.pointerId,hit};canvas.setPointerCapture(e.pointerId);
   e.stopImmediatePropagation();e.preventDefault();apply(1);audio();
  },true);
  canvas.addEventListener('pointermove',e=>{
   if(held?.id!==e.pointerId)return;
   e.stopImmediatePropagation();e.preventDefault();
   const hit=locate(e),changed=!!held.hit!==!!hit;
   held.hit=hit;if(changed)audio();
  },true);
  function stop(){spray.release();held=null;audio();}
  for(const type of ['pointerup','pointercancel','lostpointercapture']){
   canvas.addEventListener(type,e=>{if(held?.id===e.pointerId){stop();e.stopImmediatePropagation();}},true);
  }
  window.addEventListener('blur',stop);document.addEventListener('visibilitychange',stop);
  function input(dt){
   apply(dt*7);
   if(cfg.rain)spray.rainInput(dt,splash);
  }
  return {input,reset(){spray.reset();rainMist.value=shoeWater.value=previous=impact=level=0;}};
 }
 return {bind,update,stats:()=>spray.stats(),stepSocks:now=>socks.step(now),beginSocks:(e,hit)=>socks.begin(e,hit)};
})();
