'use strict';
// Surface coordinates are shared with FabricLiquid. The droplets are visual
// tracers, so splitting them never injects a second dose into the wetness map.
function createSpray(legs,skirt,cfg){
 const V=THREE.Vector3,rand=Math.random,up=new V(0,1,0),matrix=new THREE.Object3D();
 const grids=[...legs.map(l=>[l.cloth,l.U,l.V]),[skirt,skirtColumns,skirtRows],...legs.map(l=>[l.skin,l.U,l.V])];
 const points=[],threads=[],air=new V(),normal=new V(),tmp=new V();
 const sphere=new THREE.SphereGeometry(1,10,7);
 function batch(color,opacity,n,geometry=sphere){
  const mat=new THREE.MeshPhongMaterial({color,specular:0xffffff,shininess:90,emissive:new THREE.Color(color).multiplyScalar(.32),transparent:true,opacity,depthWrite:false});
  const mesh=new THREE.InstancedMesh(geometry,mat,n);
  mesh.renderOrder=5;mesh.frustumCulled=false;mesh.count=0;body.add(mesh);return mesh;
 }
 const water=batch(0x93cef6,.66,300),foam=batch(0xe9faff,.77,300),gel=batch(0x52d6b2,.74,300);
 const lines=batch(0x4ab99f,.84,200,new THREE.CylinderGeometry(1,1,1,7));
 function put(mesh,p,r,height=r,dir){
  if(mesh.count>=mesh.instanceMatrix.count)return;
  matrix.position.copy(p);matrix.scale.set(r,height,r);
  if(dir)matrix.quaternion.setFromUnitVectors(up,dir);else matrix.quaternion.identity();
  matrix.updateMatrix();mesh.setMatrixAt(mesh.count++,matrix.matrix);
 }
 function layer(i,v){
  if(i===2)return 2;
  return i%3+(cfg.worn&&v<=cfg.cuffV?0:3);
 }
 function sample(a,out,pad=0){
  const [mesh,U,R]=grids[layer(a.index,a.v)],{position,normal:n}=mesh.geometry.attributes;
  const x=(a.u-Math.floor(a.u))*U,y=clamp(a.v,0,.999999)*R,i=Math.floor(x),j=Math.floor(y),lo=i+(U+1)*j;
  out.set(0,0,0);normal.set(0,0,0);
  for(let k=0;k<4;k++){
   const m=lo+(k&1)+(k>>1)*(U+1),w=(k&1?x-i:1-x+i)*(k>1?y-j:1-y+j);
   out.addScaledVector(tmp.fromBufferAttribute(position,m),w);
   normal.addScaledVector(tmp.fromBufferAttribute(n,m),w);
  }
  return out.addScaledVector(normal.normalize(),pad);
 }
 function spawn(a,type,r){
  if(points.length>=280)return;
  const d={index:a.index,u:a.u,v:a.v,r,type,pos:new V(),vel:new V(),age:0,life:type==='foam'?1.4+rand()*3:5,offset:0};
  sample(d,d.pos,r);
  if(type==='foam')for(const b of points){
   if(b.type==='foam'&&d.pos.distanceToSquared(b.pos)<(r+b.r)**2)d.offset=Math.min(.095,Math.max(d.offset,b.offset+b.r));
  }
  points.push(d);return d;
 }
 function splashAt(pos){
  for(let i=0;i<5&&points.length<280;i++){
   points.push({pos:pos.clone(),age:0,r:.007+rand()*.009,life:.52,free:true,type:'surface',
    vel:new V(rand()-.5,.32+.9*rand(),rand()-.5),splash:true});
  }
 }
 let last,wind=0,airIndex=-1;
 function emit(a,type,scale){
  if(type==='dry'){
   sample(a,air);wind=1;airIndex=a.index;
   for(const p of points)if(p.pos.distanceTo(air)<.42){p.free=true;p.vel.copy(normal).multiplyScalar(1.25);p.vel.y+=.5;p.life=p.age+.17;}
   for(const t of threads)if(t.a.pos.distanceTo(air)<.46||t.b.pos.distanceTo(air)<.46)t.cut=true;
   return;
  }
  const foamMode=type==='foam',count=Math.min(24,Math.ceil((foamMode?14:4)*scale*Math.sqrt(cfg.volume/20)));
  for(let i=0;i<count;i++){
   const spread=cfg.radius/500;
   const d=spawn({...a,u:a.u+(rand()-.5)*spread,v:clamp(a.v+(rand()-.5)*spread,.001,.999)},type,(foamMode?.012:.006)+rand()*(foamMode?.017:.009));
   if(!d)return;
   if(type==='slime'){
    if(last&&threads.length<16&&last.pos.distanceTo(d.pos)<1.4)threads.push({a:last,b:d,age:0,shrink:1});
    last=d;break;
   }
  }
 }
 function bridges(dt){
  const a=new V(),b=new V(),dir=new V(),mid=new V();
  for(let i=threads.length-1;i>=0;i--){
   const t=threads[i],start=t.a.pos,end=t.b.pos,len=start.distanceTo(end);
   t.age+=dt;
   if(len>.56+.09*cfg.viscosity||t.age>1.6+cfg.viscosity*.22||t.a.free||t.b.free)t.cut=true;
   if(t.cut)t.shrink-=dt*3.6;
   if(t.shrink<=0){threads.splice(i,1);continue;}
   const radius=.016/Math.sqrt(1+len*5);
   for(let side=0;side<2;side++){
    a.copy(side?end:start);
    for(let k=1;k<=6;k++){
     const u=side?1-k*t.shrink/12:k*t.shrink/12;
     b.lerpVectors(start,end,u);
     b.y-=Math.sin(Math.PI*u)*Math.min(.19,.016+len*.28)*Math.min(1,t.age*4);
     dir.subVectors(b,a);
     put(lines,mid.lerpVectors(a,b,.5),radius,dir.length()*.57,dir.normalize());a.copy(b);
    }
   }
  }
 }
 // Orthographic rain exposure map. Store the topmost sample of each
 // projected column, so covered legs receive runoff through the skirt field.
 const roof=new Map();
 let refresh=0,cells=[];
 function rainInput(dt,splash){
  refresh-=dt;
  if(refresh<=0){
   refresh=.24;roof.clear();
   for(let index=0;index<3;index++){
    const [,U,R]=grids[index];
    for(let j=0;j<=R;j+=index===2?1:2){
     const v=j/R,idx=layer(index,v),pos=grids[idx][0].geometry.attributes.position;
     for(let i=0;i<U;i+=index===2?4:2){
      const k=i+(U+1)*j,x=pos.getX(k),y=pos.getY(k),z=pos.getZ(k);
      const key=Math.round((x+.125*y)*22)*2048+Math.round(z*22);
      if((roof.get(key)?.y??-Infinity)<y)roof.set(key,{index:idx,u:i/U,v,y});
     }
    }
   }
   cells=[...roof.values()];
  }
  for(let k=0;k<6;k++){
   const p=cells[Math.floor(rand()*cells.length)],idx=layer(p.index,p.v);
   splash(idx,p.u,p.v,'surface',dt*.87,10);
   if(rand()<.14)spawn(p,'surface',.016);
  }
  if(rand()<dt*6)splashAt(new V((rand()-.5)*3,.008,(rand()-.5)*2));
 }
 function update(dt){
  for(const m of [water,foam,gel,lines])m.count=0;
  wind*=Math.exp(-dt*8);
  cfg.blower=wind>.03?{at:air,strength:wind}:null;
  for(let i=0;i<2;i++)legs[i].uniforms.jet.value.set(air.x,air.y,air.z,airIndex%3===i?wind:0);
  for(let i=points.length-1;i>=0;i--){
   const d=points[i];d.age+=dt;
   if(d.age>d.life||d.pos.y<0){
    if(d.pos.y<0&&!d.splash)splashAt(d.pos.setY(.005));
    points.splice(i,1);continue;
   }
   if(d.free){
    d.vel.y-=dt*9.8;d.pos.addScaledVector(d.vel,dt);
   }else{
    const speed=d.type==='surface'?(.13+5*d.r)/cfg.viscosity:d.type==='foam'?.003:.019/cfg.viscosity;
    d.v-=dt*speed*(d.index===2?2.7:1);
    if(d.v<=.008){d.free=true;d.vel.set(0,-.4,0);}
    sample(d,d.pos,d.r*.75+d.offset);
    if(d.free)d.vel.addScaledVector(normal,.17);
    if(d.type==='surface'){
     for(let k=i-1;k>=0;k--){
      const other=points[k];
      if(other.free||other.type!==d.type||other.index!==d.index||d.pos.distanceToSquared(other.pos)>(d.r+other.r)**2)continue;
      other.r=Math.cbrt(other.r**3+d.r**3);points.splice(i,1);break;
     }
     if(points[i]!==d)continue;
     if(d.r>.023&&points.length<275){
      d.r*=Math.cbrt(.5);
      spawn({...d,u:d.u+.057,v:d.v+.012},d.type,d.r);
     }
    }
   }
   const r=d.r*(d.type==='foam'?Math.min(1,d.age*8)*Math.min(1,(d.life-d.age)*14):1);
   put(d.type==='foam'?foam:d.type==='slime'?gel:water,d.pos,r,r*(d.type==='surface'?1.34:1));
  }
  bridges(dt);
  for(const m of [water,foam,gel,lines])if(m.count)m.instanceMatrix.needsUpdate=true;
 }
 return {emit,update,rainInput,release(){last=null;},reset(){last=null;points.length=threads.length=wind=refresh=0;update(0);},
 stats:()=>({water:water.count,foam:foam.count,gel:gel.count,threads:lines.count,columns:cells.length})};
}
