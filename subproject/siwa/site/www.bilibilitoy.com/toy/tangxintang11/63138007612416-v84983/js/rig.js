'use strict';
const rig=(()=>{
 const el=id=>document.getElementById(id),canvas=document.querySelector('canvas'),status=t=>el('status').textContent=t;
 const T=THREE,V=T.Vector3,Q=T.Quaternion,renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true});
 const scene=new T.Scene(),camera=new T.PerspectiveCamera(32,1,.01,1000),target=new V();
 renderer.setPixelRatio(Math.min(devicePixelRatio,2));
 const key=new T.DirectionalLight(0xffede2,1.95),rim=new T.DirectionalLight(0xb4d5ff,2);
 key.position.set(-4,6,5);rim.position.set(2,3,-3);
 scene.add(key,rim,new T.HemisphereLight(0xfff9fa,0xb7c5e2,1.65));
 const marker=new T.Mesh(new T.SphereGeometry(1,16,12),new T.MeshBasicMaterial({color:0x87ffe0,depthTest:false,transparent:true}));
 marker.renderOrder=20;scene.add(marker);
 let sample,loop=0,lastSample=0;
 let model,mesh,shell,helper,grid,bones,rest,height,yaw=0,pitch=0,distance,drag,edit=false,playing=false,frame=0,end=0,tracks=[],version=0;
 const active=()=>bones[+el('joint').value];
 function draw(){
  if(!mesh)return;
  const w=canvas.clientWidth,h=canvas.clientHeight;
  if(!w||!h)return;
  if(canvas.width!==Math.floor(w*renderer.getPixelRatio())||canvas.height!==Math.floor(h*renderer.getPixelRatio()))renderer.setSize(w,h,false);
  camera.aspect=w/h;camera.updateProjectionMatrix();
  camera.position.setFromSphericalCoords(distance,Math.PI/2-pitch,yaw).add(target);camera.lookAt(target);
  marker.visible=edit;
  if(edit)active().getWorldPosition(marker.position);
  renderer.render(scene,camera);
 }
 new ResizeObserver(draw).observe(canvas);
 function dispose(obj){
  if(!obj)return;
  scene.remove(obj);obj.geometry.dispose();
  for(const m of [].concat(obj.material)){m.map?.dispose();m.dispose();}
 }
 function removeShell(){dispose(shell);shell=null;}
 function fit(){
  removeShell();
  const p=Fabrics[+el('profile').value],part=model.materials[+el('region').value];
  const g=new T.BufferGeometry(),pos=mesh.geometry.attributes.position.clone(),n=mesh.geometry.attributes.normal;
  const gap=height*+el('gap').value/10000;
  for(let i=0;i<pos.count;i++)pos.setXYZ(i,pos.getX(i)+gap*n.getX(i),pos.getY(i)+gap*n.getY(i),pos.getZ(i)+gap*n.getZ(i));
  g.setAttribute('position',pos);
  for(const key of ['normal','uv','skinWeight','skinIndex'])g.setAttribute(key,mesh.geometry.attributes[key].clone());
  g.setIndex(new T.BufferAttribute(model.indices.slice(part.start,part.start+part.length),1));
  const m=new T.MeshPhysicalMaterial({color:el('tint').value,roughness:p.roughness,ior:p.fiberIOR,sheen:p.fiberSheen/100,
   sheenColor:0xa4a9ba,sheenRoughness:.6,anisotropy:p.fiberDirection/100,transparent:p.sockThickness<100,
   opacity:Math.min(1,p.sockThickness*.009+.25),side:T.FrontSide});
  shell=new T.SkinnedMesh(g,m);shell.frustumCulled=false;shell.bind(mesh.skeleton,mesh.bindMatrix);shell.renderOrder=2;scene.add(shell);draw();
 }
 function rebuildSample(){
  if(!mesh)return;
  if(sample)dispose(sample.mesh);
  sample=null;
  if(el('sample').value){
   sample=attachSample(el('sample').value,active(),height,grid.position.y,Fabrics[+el('profile').value],el('tint').value);
   scene.add(sample.mesh);
   lastSample=performance.now();schedule();
  }
  draw();
 }
 el('sample').onchange=rebuildSample;
 function pause(){playing=false;el('play').textContent='播放';}
 function sliders(){
  ['rx','ry','rz'].forEach((id,i)=>el(id).value=active().rotation['xyz'[i]]*180/Math.PI);
 }
 function neutral(){
  bones.forEach((b,i)=>{b.position.copy(rest[i]);b.quaternion.identity();});
 }
 function setTime(f){
  frame=f;el('timeline').value=f;el('frame').value=Math.floor(f)+' / '+end;
 }
 const a=new V(),b=new V(),q=new Q(),goal=new V();
 function solve(effector,links,world,steps=10,limit=.38){
  if(!effector)return;
  for(let j=0;j<Math.min(steps,24);j++){
   if(effector.getWorldPosition(a).distanceToSquared(world)<height*height*1e-9)break;
   for(const link of links){
    const bone=bones[link.index];if(!bone)continue;
    bone.worldToLocal(effector.getWorldPosition(a));bone.worldToLocal(b.copy(world));
    if(a.lengthSq()<1e-10||b.lengthSq()<1e-10)continue;
    q.setFromUnitVectors(a.normalize(),b.normalize());
    const angle=2*Math.acos(Math.min(1,q.w));
    if(angle>limit)q.slerp(new Q(),1-limit/angle);
    bone.quaternion.multiply(q).normalize();
    if(link.min)for(let k=0;k<3;k++){
     const axis='xyz'[k];
     bone.rotation[axis]=T.MathUtils.clamp(bone.rotation[axis],link.min[k],link.max[k]);
    }
   }
  }
 }
 function seek(f){
  neutral();setTime(f);
  for(const {index,keys} of tracks){
   let l=0,r=keys.length;
   while(l<r){const m=(l+r)>>1;if(keys[m].frame<=f)l=m+1;else r=m;}
   const x=keys[Math.max(0,l-1)],y=keys[Math.min(l,keys.length-1)],t=x===y?0:(f-x.frame)/(y.frame-x.frame);
   const joint=bones[index];
   for(let k=0;k<3;k++)joint.position.setComponent(k,rest[index].getComponent(k)+T.MathUtils.lerp(x.pos[k],y.pos[k],MotionReader.ease(y.curve,k,t)));
   joint.quaternion.fromArray(x.rot).normalize().slerp(q.fromArray(y.rot).normalize(),MotionReader.ease(y.curve,3,t));
  }
  for(const {index} of tracks){
   const ik=model.bones[index].ik;
   if(ik)solve(bones[ik.target],ik.links,bones[index].getWorldPosition(goal),ik.steps,ik.limit);
  }
  sliders();if(!playing)draw();
 }
 function loadMotion(buffer){
  const byName=new MotionReader(buffer).motion(),next=[];
  model.bones.forEach(({name,alias},index)=>{
   const keys=byName.get(name)||byName.get(alias);
   if(keys)next.push({index,keys});
  });
  if(!next.length)throw Error('未找到同名骨骼，请检查动作和模型');
  pause();tracks=next;end=Math.max(...tracks.map(t=>t.keys.at(-1).frame));
  el('timeline').max=end;el('play').disabled=end===0;
  status('已匹配 '+tracks.length+' 条骨骼轨道 · 30 fps');seek(0);
 }
 function mount(data,files){
  const g=new T.BufferGeometry();
  for(const [key,attr,size] of [['position',data.position,3],['normal',data.normal,3],['uv',data.uv,2],['skinWeight',data.weights,4],['skinIndex',data.joints,4]])g.setAttribute(key,new T.BufferAttribute(attr,size));
  g.setIndex(new T.BufferAttribute(data.indices,1));g.computeBoundingBox();
  const box=g.boundingBox,h=box.max.y-box.min.y;
  if(!(h>0)||!data.materials.length)throw Error('模型没有可用表面');
  const loader=new T.TextureLoader(),textures=new Map(),base=s=>s.split(/[\\/]/).at(-1).toLowerCase();
  const mats=data.materials.map((part,i)=>{
   g.addGroup(part.start,part.length,i);
   const m=new T.MeshStandardMaterial({color:new T.Color(...part.color),roughness:.73,side:part.flags&1?T.DoubleSide:T.FrontSide,
    transparent:part.opacity<1,opacity:part.opacity,alphaTest:.35*part.opacity});
   if(part.texture){
    const name=base(part.texture),file=files?.find(f=>base(f.name)===name);
    const url=files?(file&&URL.createObjectURL(file)):'models/rio/portrait/'+name.replace('_base_color.png','').replace('hairbackuv','HairBackUV').replace('hairfrontuv','HairFrontUV').replace('faceuv','FaceUV').replace('clothuv','ClothUV').replace('body','Body')+'.webp';
    if(url){
     const done=()=>{if(file)URL.revokeObjectURL(url);draw();};
     if(!textures.has(name)){
      const t=loader.load(url,done,undefined,()=>{done();status('有贴图无法读取');});
      t.flipY=false;t.colorSpace=T.SRGBColorSpace;textures.set(name,t);
     }else if(file)URL.revokeObjectURL(url);
     m.map=textures.get(name);
    }
   }
   return m;
  });
  pause();removeShell();dispose(grid);dispose(helper);mesh?.skeleton.dispose();dispose(mesh);
  model=data;height=h;tracks=[];end=0;el('timeline').max=0;el('play').disabled=true;setTime(0);
  mesh=new T.SkinnedMesh(g,mats);mesh.frustumCulled=false;
  bones=data.bones.map(d=>{const bone=new T.Bone();bone.name=d.name;return bone;});
  rest=data.bones.map((d,i)=>{
   const parent=bones[d.parent],p=bones[i].position.fromArray(d.pos);
   if(parent)p.sub(a.fromArray(data.bones[d.parent].pos));
   (parent||mesh).add(bones[i]);return p.clone();
  });
  mesh.updateMatrixWorld(true);mesh.bind(new T.Skeleton(bones));mesh.normalizeSkinWeights();scene.add(mesh);
  helper=new T.SkeletonHelper(mesh);helper.material.depthTest=false;helper.renderOrder=15;helper.visible=el('bones').checked;
  grid=new T.GridHelper(h*2,40,0x718398,0x425362);grid.position.y=box.min.y;scene.add(helper,grid);
  marker.scale.setScalar(h*.012);camera.near=h*.002;camera.far=h*20;
  box.getCenter(target);distance=h*2.05;yaw=pitch=0;
  for(const [id,list,re] of [['region',data.materials,/stocking|タイツ|靴下|丝袜|肌|body/i],['joint',bones,/左手首|wrist/i]]){
   const select=el(id);select.replaceChildren(...list.map((p,i)=>new Option(p.name||'#'+i,i)));
   const preferred=id==='region'?list.findIndex(p=>/stocking|タイツ|靴下|丝袜/i.test(p.name)):-1;
   select.selectedIndex=preferred>=0?preferred:Math.max(0,list.findIndex(p=>re.test(p.name)));
  }
  el('summary').textContent=data.name+' · '+bones.length+' 骨骼 · '+data.position.length/3+' 顶点';
  status('已读入 '+textures.size+' 张贴图'+(data.special?' · SDEF / QDEF 采用线性蒙皮':''));
  sliders();rebuildSample();
 }
 async function open(files){
  const id=++version;
  try{
   const pmx=files?.find(f=>/\.pmx$/i.test(f.name));
   if(files&&!pmx)throw Error('请同时选择 .pmx 和贴图');
   const buffer=await(pmx?pmx.arrayBuffer():fetch('models/rio/Rio_Uniform_Free_v1.0.pmx').then(r=>r.arrayBuffer()));
   if(id===version)mount(new MotionReader(buffer).model(),files);
  }catch(e){status(e.message);}
 }
 el('files').onchange=e=>open([...e.target.files]);
 el('motion').onchange=async e=>{
  try{if(!model)throw Error('请先载入模型');loadMotion(await e.target.files[0].arrayBuffer());}catch(e){status(e.message);}
 };
 for(const p of Fabrics)el('profile').add(new Option(p.name,p.id));
 el('fit').onclick=()=>{if(mesh)fit();};el('clear').onclick=()=>{removeShell();draw();};
 for(const id of ['tint','profile','gap','region'])el(id).oninput=()=>{if(shell)fit();};
 el('bones').onchange=e=>{if(helper)helper.visible=e.target.checked;draw();};
 el('joint').onchange=()=>{sliders();rebuildSample();};
 for(const id of ['profile','tint'])el(id).addEventListener('change',rebuildSample);
 el('ik').onclick=()=>{
  pause();edit=!edit;el('ik').classList.toggle('active',edit);
  el('legend').textContent=edit?'拖动画面移动选中关节 · 右键平移':'拖动旋转 · 滚轮缩放 · 右键平移';draw();
 };
 el('reset').onclick=()=>{if(mesh){pause();neutral();setTime(0);sliders();draw();}};
 for(const id of ['rx','ry','rz'])el(id).oninput=e=>{if(mesh){pause();active().rotation[id[1]]=+e.target.value*Math.PI/180;draw();}};
 el('timeline').oninput=e=>{if(mesh){pause();seek(+e.target.value);}};
 let last=0;
 function schedule(){if(!loop)loop=requestAnimationFrame(tick);}
 function tick(now){
  loop=0;
  if(!playing&&!sample)return;
  if(playing){seek((frame+(now-last)*.03)%(end+1));last=now;}
  if(sample){sample.update(Math.max(0,now-lastSample)*.001,now*.001);lastSample=now;}
  draw();schedule();
 }
 el('play').onclick=()=>{
  if(playing){pause();return;}
  playing=true;last=performance.now();el('play').textContent='暂停';schedule();
 };
 canvas.oncontextmenu=e=>e.preventDefault();
 canvas.onpointerdown=e=>{
  if(!mesh)return;
  canvas.setPointerCapture(e.pointerId);
  const pan=e.button===2||e.shiftKey;
  drag={x:e.clientX,y:e.clientY,pan,ik:edit&&!pan};
  if(drag.ik){pause();active().getWorldPosition(goal);}
 };
 canvas.onlostpointercapture=()=>drag=null;
 canvas.onpointermove=e=>{
  if(!drag)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  drag.x=e.clientX;drag.y=e.clientY;
  const d=new V(dx,-dy,0).applyQuaternion(camera.quaternion).multiplyScalar(.57*distance/canvas.clientHeight);
  if(drag.pan)target.sub(d);
  else if(drag.ik){
   goal.add(d);
   const joint=active(),links=[],ik=model.bones[+el('joint').value].ik;
   if(ik||!joint.parent.isBone){
    joint.position.copy(joint.parent.worldToLocal(a.copy(goal)));
    if(ik)solve(bones[ik.target],ik.links,goal,ik.steps,ik.limit);
   }else{
    for(let p=joint.parent;p.isBone&&links.length<3;p=p.parent)links.push({index:bones.indexOf(p)});
    solve(joint,links,goal);
   }
   sliders();
  }else{yaw-=dx*.009;pitch=T.MathUtils.clamp(pitch+dy*.007,-1.4,1.4);}
  draw();
 };
 canvas.onwheel=e=>{e.preventDefault();distance=T.MathUtils.clamp(distance*Math.exp(e.deltaY*.001),height*.08,height*6);draw();};
 open();
 return {get sample(){return sample;},get mesh(){return mesh;},get shell(){return shell;},get tracks(){return tracks;}};
})();
