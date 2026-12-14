'use strict';
// Sample coordinates are normalized by character height. Pins follow the
// selected bone even when the VMD or the camera is being scrubbed.
function attachSample(kind,bone,scale,floor,profile,tint){
 const p=[],weights=[],faces=[],links=[],pins=[];
 const center=bone.getWorldPosition(new THREE.Vector3()).divideScalar(scale);
 function node(x,y,z,pin){
  if(pin)pins.push([weights.length,new THREE.Vector3(x,y,z)]);
  p.push(x+center.x,y+center.y,z+center.z);weights.push(pin?0:1/profile.mass);return weights.length-1;
 }
 const strand=kind==='hair',volume=kind==='volume';
 if(volume){
  node(0,0,0,true);node(-.054,-.09,.041);node(.054,-.09,.041);node(0,-.09,-.055);
  faces.push(0,1,2,0,2,3,0,3,1,1,3,2);
  for(let i=0;i<4;i++)for(let j=0;j<i;j++)links.push([i,j,.0012/profile.spring]);
 }else{
  const w=strand?22:13,h=21;
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
   const x=i/(w-1)-.5,t=j/(h-1);
   const k=node(x*(strand?.024:.14),-t*(strand?.22+.032*Math.sin(i):.19),.006*Math.cos(i*2.3)+.015*t,!j);
   if(j)links.push([k-w,k,.000025/profile.warp]);
   if(j>1)links.push([k-2*w,k,.00021/profile.bend]);
   if(strand){if(j)faces.push(k-w,k);continue;}
   if(i)links.push([k-1,k,.000025/profile.weft]);
   if(i>1)links.push([k-2,k,.0002/profile.bend]);
   if(i&&j){
    faces.push(k-w-1,k-1,k,k-w-1,k,k-w);
    links.push([k-w-1,k,.00015],[k-w,k-1,.00015]);
   }
  }
 }
 const xyz=new Float32Array(p),solver=new FabricDynamics(xyz,weights);
 for(const link of links)solver.connect(...link);
 if(volume)solver.tetrahedron(0,1,2,3,1e-10);
 else if(!strand)for(let i=0;i<faces.length;i+=3)solver.triangle(faces[i],faces[i+1],faces[i+2],.0001);
 const g=new THREE.BufferGeometry(),attr=new THREE.BufferAttribute(xyz,3);
 g.setAttribute('position',attr);g.setIndex(faces);
 const mesh=strand?new THREE.LineSegments(g,new THREE.LineBasicMaterial({color:tint})):
  new THREE.Mesh(g,new THREE.MeshPhysicalMaterial({color:tint,side:THREE.DoubleSide,flatShading:volume,roughness:profile.roughness,
   sheen:profile.fiberSheen/100,sheenColor:0xaabbd9}));
 mesh.scale.setScalar(scale);mesh.frustumCulled=false;
 let acc=0;
 const rotation=new THREE.Quaternion(),v=new THREE.Vector3();
 function update(dt,time){
  const prev=v.copy(center);
  bone.getWorldPosition(center).divideScalar(scale);
  prev.sub(center);
  if(prev.lengthSq()>.04){
   for(const arr of [xyz,solver.previous])for(let i=0;i<arr.length;i+=3){
    arr[i]-=prev.x;arr[i+1]-=prev.y;arr[i+2]-=prev.z;
   }
  }
  bone.getWorldQuaternion(rotation);
  for(const [id,offset] of pins)v.copy(offset).applyQuaternion(rotation).add(center).toArray(xyz,id*3);
  acc+=Math.min(.065,dt);
  while(acc>=1/90){
   solver.step(1/90,{acceleration:[.38*Math.sin(time*2.6)/profile.mass,-5.5,1.1+.6*Math.sin(time*3.3)],
    damping:profile.damping*3,iterations:6,project:(p,k)=>{p[k+1]=Math.max(floor/scale,p[k+1]);}});
   if(!volume)solver.separate(p,strand?.001:.004);
   acc-=1/90;
  }
  attr.needsUpdate=true;if(!strand)g.computeVertexNormals();
 }
 update(1/90,0);
 return {mesh,update,solver};
}
