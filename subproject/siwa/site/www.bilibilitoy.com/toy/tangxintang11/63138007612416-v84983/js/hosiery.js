'use strict';
// Heights are fractions of the rest chart, shared by rendering, picking and water.
const Hosiery=(()=>{
 const ankle=.16;
 const cuts=[.20,.29,.39,.64,.72];
 // A small dead zone keeps taps from starting a pull or moving the cuff.
 function direction(dx,dy){
  if(Math.hypot(dx,dy)<5)return 'wait';
  return Math.abs(dy)>1.25*Math.abs(dx)?'height':'pull';
 }
 function landing(v){
  if(v<=.175)return ankle;
  if(v>=.79)return 1;
  const preset=cuts.find(h=>Math.abs(h-v)<=.012);
  return preset??Math.min(.76,Math.max(.18,Math.round(v*100)/100));
 }
 // Invert a projected line of mesh vertices. Keep tracking the same leg
 // and longitude when the pointer strays off the silhouette.
 function heightAt(rows,y,V){
  if(y>=rows[0])return 0;
  for(let j=1;j<rows.length;j++){
   if(y<=rows[j-1]&&y>=rows[j]){
    const f=(rows[j-1]-y)/Math.max(1e-6,rows[j-1]-rows[j]);
    return (j-1+f)/V;
   }
  }
  return 1;
 }
 // Integrate a smooth resistance peak around the knee and ankle.
 function travel(h,knee){
  return h+.034*Math.atan((h-knee)/.043)+.023*Math.atan((h-.19)/.025);
 }
 function transition(from,to,amount,rolled,start,knee){
  // About 3.5 s for a thigh-high, with shorter trips for low socks.
  const duration=Math.max(420,Math.abs(to-from)*7000);
  return now=>{
   const t=Math.min(1,Math.max(0,(now-start)/duration));
   const eased=t*t*(3-2*t);
   let height=from+(to-from)*eased;
   if(knee&&t>0&&t<1&&from!==to){
    const distance=travel(from,knee)*(1-eased)+travel(to,knee)*eased;
    let a=Math.min(from,to),b=Math.max(from,to);
    for(let j=0;j<20;j++){
     const mid=(a+b)/2;
     if(travel(mid,knee)<distance)a=mid;else b=mid;
    }
    height=(a+b)/2;
   }
   const progress=from===to?eased:(height-from)/(to-from);
   return {height,roll:amount+(Number(rolled)-amount)*progress,done:t===1};
  };
 }
 // Archimedean spiral. The first stitch is seated on the leg, and
 // the free edge winds inward. Adjacent turns have positive clearance.
 function rollSection(t,turns){
  const angle=Math.PI+2*Math.PI*t*turns;
  const r=1-.72*t;
  return [1+r*Math.cos(angle),r*Math.sin(angle)];
 }
 function ring(leg){
  const U=leg.U,K=48,stride=K+1;
  const geometry=new THREE.BufferGeometry(),idx=[];
  const count=(U+1)*stride;
  const pos=new THREE.BufferAttribute(new Float32Array(count*3),3);
  const uv=new THREE.BufferAttribute(new Float32Array(count*2),2);
  // Draw the innermost windings first for alpha blending.
  for(let j=K-1;j>=0;j--)for(let i=0;i<U;i++){
   const a=i*stride+j,b=a+stride;
   idx.push(a,b,b+1,a,b+1,a+1);
  }
  geometry.setAttribute('position',pos);geometry.setAttribute('uv',uv);geometry.setIndex(idx);
  for(const name of ['compression','stretch','lift','restWale','riseWeave']){
   const size=leg.cloth.geometry.attributes[name].itemSize;
   geometry.setAttribute(name,new THREE.BufferAttribute(new Float32Array(count*size),size));
  }
  const winding={value:1};
  const material=new THREE.ShaderMaterial({
   uniforms:{...leg.cloth.material.uniforms,winding},
   vertexShader:leg.cloth.material.vertexShader,fragmentShader:leg.cloth.material.fragmentShader,
   side:THREE.FrontSide,transparent:true,depthWrite:false
  });
  const mesh=new THREE.Mesh(geometry,material);
  leg.cuffMesh=mesh;mesh.name='Rolled cuff';mesh.visible=false;mesh.frustumCulled=false;mesh.renderOrder=4;
  leg.cloth.parent.add(mesh);
  const p=new THREE.Vector3(),q=new THREE.Vector3(),across=new THREE.Vector3();
  function sample(i,row,target){
   const a=Math.floor(row),id=a*(U+1)+i;
   const v=leg.cloth.geometry.attributes.position;
   return target.fromBufferAttribute(v,id).lerp(q.fromBufferAttribute(v,id+U+1),row-a);
  }
  let last='';
  return (height,amount,thickness,length)=>{
   mesh.visible=amount>.0001&&height<.77&&leg.cloth.visible;
   if(!mesh.visible){last='';return;}
   amount*=clamp((.77-height)/.045,0,1)*clamp((height-.098)/.062,0,1);
   const key=[height,amount,thickness,length,pressureMap.version,leg.cloth.geometry.attributes.position.version].join('/');
   if(last===key)return;
   last=key;
   const stored=amount*Math.sqrt(Math.max(.03,length)/.84);
   const turns=winding.value=1.05+2.15*stored;
   const size=(.008+Math.sqrt(stored*(.00052+.00065*thickness)))*Math.min(1,amount*15);
   const section=Array.from({length:K+1},(_,j)=>rollSection(j/K,turns));
   const row=height*leg.V,phase=height*36;
   for(let i=0;i<=U;i++){
    const a=2*Math.PI*i/U;
    const radius=size*(1+.09*Math.sin(5*a+phase)+.058*Math.cos(9*a));
    const flatten=.67+.10*Math.sin(4*a+phase)+.06*Math.cos(7*a+leg.side);
    const pleat=.14*Math.sin(3*a+phase)+.09*Math.cos(8*a-phase);
    const waviness=.24*radius*Math.sin(3*a+leg.side+height*9);
    for(let j=0;j<=K;j++){
     const [radial,vertical]=section[j];
     const sy=radius*((1+.65*stored)*vertical+pleat*radial)+waviness*(j/K);
     const course=clamp(row+sy*leg.V/torsoHeight,0,leg.V-.001);
     sample(i,course,p);sample((i+U/2)%U,course,across);
     const dx=p.x-across.x,dz=p.z-across.z,len=Math.hypot(dx,dz)||1;
     const h=course/leg.V*256,lo=Math.floor(h);
     const pressure=pressureRows[lo]+(pressureRows[lo+1]-pressureRows[lo])*(h-lo);
     const offset=pressure+radius*radial*flatten*(1+.12*Math.cos(7*vertical+3*a+phase));
     pos.setXYZ(i*stride+j,p.x+dx/len*offset,p.y,p.z+dz/len*offset);
     uv.setXY(i*stride+j,i/U,height-.000001-(j/K)*size*turns*3.8/torsoHeight);
    }
   }
   uv.needsUpdate=true;pos.needsUpdate=true;
   geometry.computeVertexNormals();
   const normals=geometry.attributes.normal,v=new THREE.Vector3();
   for(let j=0;j<=K;j++){
    const other=U*stride+j;
    v.fromBufferAttribute(normals,j).add(q.fromBufferAttribute(normals,other)).normalize();
    normals.setXYZ(j,v.x,v.y,v.z);normals.setXYZ(other,v.x,v.y,v.z);
   }
   geometry.computeBoundingSphere();
  };
 }
 function bind(panel,legs,cfg){
  const el=id=>panel.querySelector('#'+id);
  const rings=legs.map(ring),cut=el('sockCut'),slider=el('sockHeight'),button=el('wear');
  let selected=1,current=1,roll=0,down=false,motion=null,lastRow=-1;
  const destination=()=>el('removeAll').checked?.098:ankle;
  const moveTo=target=>transition(current,target,roll,down,performance.now(),kneeHeight/torsoHeight);
  function show(){
   const visible=cfg.worn=!(down&&!motion&&el('removeAll').checked);
   cfg.cuffV=current;
   const rows=Math.ceil(current*legs[0].V);
   for(let i=0;i<legs.length;i++){
    const leg=legs[i],g=leg.cloth.geometry;
    leg.cloth.visible=visible;leg.uniforms.cuffVisible.value=Number(visible);
    leg.uniforms.cuffV.value=current;leg.uniforms.rolled.value=roll;
    if(lastRow!==rows){
     // The rise has extra bridge faces. Keep them while above the skirt.
     g.setDrawRange(0,current>.78?Infinity:rows*leg.U*6);
     // The coverage pass watches drawRange; no damage texture upload needed.
    }
    rings[i](current,roll,fabric.denier/100,selected-ankle);
   }
   lastRow=rows;
   button.textContent=down?'穿袜':'脱袜';
   if(down)hint.classList.add('gone');
   el('sockNow').textContent=!visible?'已脱下':down&&!motion?'已卷至脚踝':current===1?'连裤袜':'当前高度 '+Math.round(current*100)+'%';
  }
  const badge=document.createElement('output');
  badge.id='cuffReadout';badge.hidden=true;document.body.append(badge);
  function syncHeight(v){
   const option=Array.from(cut.options).find(o=>Number(o.value)===v);
   cut.value=option?option.value:'custom';
   slider.value=Math.round(Math.min(.76,v)*100);
   el('heightValue').textContent=v===1?'连裤袜':Math.round(v*100)+'%';
  }
  function begin(e,hit){
   if(cfg.mode!=='auto'||e.button!==0||e.shiftKey||e.altKey||e.ctrlKey||hit?.blocked||hit?.object===skirt)return null;
   // Pick bare skin as well as fabric. The skin proxy retains its UVs
   // even after the garment has been completely removed.
   const candidates=legs.flatMap(l=>l.cuffMesh.visible?[l.skin,l.cuffMesh]:[l.skin]);
   const bare=ray.intersectObjects(candidates,false)[0];
   const surface=bare&&(!hit||bare.distance<hit.distance)?bare:hit;
   if(!surface)return null;
   const leg=legs.find(l=>[l.cloth,l.skin,l.cuffMesh].includes(surface.object));
   if(!leg)return null;
   const {U,V}=leg,attr=leg.skin.geometry.attributes.position;
   const column=Math.round(surface.uv.x*U);
   const line=new Float32Array(Math.ceil(.81*V)+1);
   const vertex=new THREE.Vector3();
   const x0=e.clientX,y0=e.clientY;
   const cuff=surface.object===leg.cuffMesh||current<1&&Math.abs(surface.uv.y-current)<.035;
   let started=false,last=0,original;
   function move(event){
    const dx=event.clientX-x0,dy=event.clientY-y0;
    if(!started){
     const action=direction(dx,dy);
     if(action==='wait')return true;
     if(action==='pull'&&!cuff&&surface===hit)return false;
     if(Math.abs(dy)<4)return true;
     started=true;
     original={selected,current,roll,down,motion};
     motion=null;parkPatch();interacted=true;hint.classList.add('gone');
     canvas.style.cursor='ns-resize';badge.hidden=false;
    }
    const rect=canvas.getBoundingClientRect();
    for(let j=0;j<line.length;j++){
     vertex.fromBufferAttribute(attr,j*(U+1)+column).applyMatrix4(leg.skin.matrixWorld).project(camera);
     line[j]=rect.top+(1-vertex.y)*rect.height*.5;
    }
    last=heightAt(line,event.clientY,V);
    const snap=landing(last);
    current=clamp(last,ankle,.76);
    const origin=original.down?original.selected:original.current;
    roll=clamp((origin-current)/Math.max(.02,origin-ankle),0,1);
    down=false;
    show();syncHeight(current);
    badge.textContent=snap===ankle?(el('removeAll').checked?'完全脱下':'卷至脚踝'):
     snap===1?'连裤袜':Math.round(snap*100)+'%';
    badge.style.left=clamp(event.clientX+18,6,innerWidth-100)+'px';
    badge.style.top=clamp(event.clientY-38,6,innerHeight-42)+'px';
    return true;
   }
   function finish(cancel){
    if(!started)return;
    badge.hidden=true;
    if(cancel){
     ({selected,current,roll,down,motion}=original);
    }else{
     const target=landing(last);
     down=target===ankle;
     if(!down)selected=target;
     motion=moveTo(down?destination():target);
    }
    syncHeight(selected);show();
   }
   return {move,finish};
  }
  function stopGrab(){if(grab){release();parkPatch();}}
  function select(height){
   stopGrab();motion=null;down=false;roll=0;selected=current=height;
   slider.value=Math.round(Math.min(.76,height)*100);
   el('heightValue').textContent=height===1?'连裤袜':Math.round(height*100)+'%';
   show();
  }
  cut.onchange=()=>select(cut.value==='custom'?Number(slider.value)/100:Number(cut.value));
  slider.oninput=()=>{cut.value='custom';select(Number(slider.value)/100);};
  el('removeAll').onchange=()=>{
   if(down)motion=moveTo(destination());
   show();
  };
  button.onclick=()=>{
   stopGrab();down=!down;
   motion=moveTo(down?destination():selected);
   show();
  };
  for(const key of ['fiberIOR','fiberDirection','skinDiffusion','skyStrength','fiberSheen','diffuseFill']){
   el(key).oninput=({target})=>{
    const percent=key!=='fiberIOR';
    optics[key].value=Number(target.value)/(percent?100:1);
    target.previousElementSibling.textContent=percent?target.value+'%':Number(target.value).toFixed(2);
   };
  }
  let revision=0;
  function setFinish(texture,status){
   optics.finishMap.value?.dispose();
   optics.finishMap.value=texture;
   optics.hasFinish.value=texture?1:0;
   el('finishInfo').textContent=status;
  }
  el('clearFinish').onclick=()=>{
   revision++;el('finishFile').value='';setFinish(null,'');
  };
  el('finishFile').onchange=({target})=>{
   const file=target.files[0];
   if(!file)return;
   const url=URL.createObjectURL(file),id=++revision;
   new THREE.TextureLoader().load(url,t=>{
    URL.revokeObjectURL(url);
    if(id!==revision){t.dispose();return;}
    setFinish(t,'已应用');
   },undefined,()=>{
    URL.revokeObjectURL(url);
    if(id===revision)el('finishInfo').textContent='图片读取失败';
   });
  };
  el('sockMatte').oninput=e=>{
   const percent=Number(e.target.value);
   el('matteValue').textContent=percent+'%';
   for(const leg of legs)leg.uniforms.sockMatte.value=percent/100;
  };
  for(const key of ['liftGain','strainGain','dynamicManual']){
   el(key).oninput=({target})=>{
    const toggle=target.type==='checkbox';
    transparency[key].value=toggle?Number(target.checked):Number(target.value)/100;
    if(!toggle)target.previousElementSibling.textContent=(key==='liftGain'&&target.value>0?'+':'')+target.value+'%';
    for(const leg of legs)leg.texture.needsUpdate=true;
   };
  }
  const opacity=el('sockOpacity'),auto=el('autoOpacity'),thick=el('sockThickness');
  function updateOpacity(){
   const value=auto.checked?-1:Number(opacity.value)/100;
   el('opacityValue').textContent=value<0?'随厚度':opacity.value+'%';
   for(const leg of legs)leg.uniforms.sockAlpha.value=value;
  }
  opacity.oninput=()=>{auto.checked=false;updateOpacity();};
  auto.onchange=()=>updateThickness();
  const denier=document.getElementById('denier');
  function updateThickness(){
   thick.value=denier.value;
   el('thickValue').textContent=denier.value+' D';
   if(auto.checked){
    const blend=Math.max(0,(fabric.denier-60)/40),base=.218+.0063*fabric.denier;
    opacity.value=String(Math.round(100*(base+(1-base)*blend*blend*(3-2*blend))));
   }
   updateOpacity();
  }
  denier.addEventListener('input',updateThickness);
  thick.oninput=()=>{denier.value=thick.value;denier.dispatchEvent(new Event('input'));};
  el('opaque').onclick=()=>{
   auto.checked=false;opacity.value='100';thick.value=thick.max;thick.oninput();
  };
  updateThickness();select(1);
  el('pearlLook').onclick=()=>{
   fabric.color=1;
   auto.checked=true;
   thick.value=64;thick.oninput();
   for(const [id,value] of Object.entries({diffuseFill:70,sockMatte:64,fiberIOR:1.52,fiberDirection:72,fiberSheen:58})){
    el(id).value=value;el(id).dispatchEvent(new Event('input'));
   }
  };
  const query=new URLSearchParams(location.search);
  if(query.get('look')==='pearl'){
   el('pearlLook').click();
   if(query.get('light')==='window'){
    el('diffuseFill').value=0;
    el('diffuseFill').dispatchEvent(new Event('input'));
   }
  }
  function step(now){
   if(motion){
    const state=motion(now);
    current=state.height;roll=state.roll;
    if(state.done){motion=null;current=down?destination():selected;roll=Number(down);}
    show();
   }else if(roll>0)rings.forEach(fn=>fn(current,roll,fabric.denier/100,selected-ankle));
  }
  return {step,begin};
 }
 return {bind,transition,ankle,direction,landing,heightAt,rollSection};
})();
if(typeof module!=='undefined')module.exports=Hosiery;
