'use strict';
window.PMXCharacter=(()=>{
 const params=new URLSearchParams(location.search);
 const enabled=params.get('model')!=='procedural';
 const full=enabled&&params.get('view')==='full';
 if(!enabled)return {enabled:false,full:false};
 const data=window.PMX_MODEL_DATA;
 function decode(value,Type){const bytes=Uint8Array.from(atob(value),c=>c.charCodeAt(0));return new Type(bytes.buffer);}
 const chart=decode(data.charts,Float32Array),centers=decode(data.centers,Float32Array),envelopes=decode(data.envelopes,Float32Array);
 const positions=decode(data.position,Float32Array),uvs=decode(data.uv,Float32Array),indices=decode(data.index,Uint32Array);
 // Apply the same tapered shape correction to skin and garment samples.
 function contour(x,y,z){
  if(y<.32||y>2.95)return [x,z];
  const c=center(y,Math.sign(x)),bell=(m,r)=>Math.exp(-((y-m)**2)/(r*r));
  const scale=1+(.048*bell(1.12,.36)-.026*bell(1.65,.21)+.028*bell(2.32,.4))*Math.sin(Math.PI*(y-.32)/2.63);
  return [c.x+(x-c.x)*scale,c.z+(z-c.z)*scale];
 }
 const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
 function row(y){const f=clamp((y-.009)/(3.92-.009),0,1)*(data.rows-1);return [Math.min(data.rows-2,Math.floor(f)),f-Math.min(data.rows-2,Math.floor(f))];}
 function center(y,side){const [r,t]=row(y),s=side<0?0:1,k=(r*2+s)*2,n=k+4;return {x:centers[k]*(1-t)+centers[n]*t,z:centers[k+1]*(1-t)+centers[n+1]*t};}
 function point(u,y,side,gap=0){
  const [r,t]=row(y),s=side<0?0:1,c=((u%1+1)%1)*data.columns,i=Math.floor(c),f=c-i;
  const p=new THREE.Vector3();
  for(let axis=0;axis<3;axis++){
   const get=(j,k)=>chart[((j*2+s)*data.columns+(k%data.columns))*3+axis];
   p.setComponent(axis,(get(r,i)*(1-f)+get(r,i+1)*f)*(1-t)+(get(r+1,i)*(1-f)+get(r+1,i+1)*f)*t);
  }
  p.y=y;[p.x,p.z]=contour(p.x,y,p.z);
  // Keep the stocking close to the instep inside the original shoe.
  gap*=.18+.82*clamp((y-.47)/.18,0,1);
  if(gap){const c=center(y,side),dx=p.x-c.x,dz=p.z-c.z,n=Math.hypot(dx,dz)||1;p.x+=gap*dx/n;p.z+=gap*dz/n;}
  return p;
 }
 function section(y){const [r,t]=row(y);const a=r*3,b=a+3;return {width:envelopes[a]*(1-t)+envelopes[b]*t,front:envelopes[a+1]*(1-t)+envelopes[b+1]*t,back:envelopes[a+2]*(1-t)+envelopes[b+2]*t};}
 let geometry,mesh,base,shoes;
 function mount(body,scene,legMaterial){
  const restLeg=new Float32Array(positions.length);
  const lower=data.materials.find(m=>m.name==='Stockings');
  for(const id of new Set(indices.subarray(lower.start,lower.start+lower.count))){
   const k=id*3,side=positions[k]<0?-1:1,c=center(positions[k+1],side);
   restLeg[k]=positions[k]-c.x;restLeg[k+1]=positions[k+2]-c.z;restLeg[k+2]=side;
   [positions[k],positions[k+2]]=contour(positions[k],positions[k+1],positions[k+2]);
  }
  geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions.slice(),3));geometry.setAttribute('uv',new THREE.BufferAttribute(uvs,2));
  geometry.setAttribute('restLeg',new THREE.BufferAttribute(restLeg,3));
  const materials=[],selected=[];
  const loader=new THREE.TextureLoader();const textureNames={Face:'FaceUV',EyebrowUp:'FaceUV',Eyebrow2:'FaceUV',Eyebrow:'FaceUV',Teeth:'FaceUV',Eyewhite:'FaceUV',Eye:'FaceUV',Tongue:'FaceUV',Circle:'HairFrontUV',HeadDec:'HairFrontUV',HairFront:'HairFrontUV',HairBack:'HairBackUV',Body:'Body',Cloth:'ClothUV',ClothDec_Card:'ClothUV'};
  for(const item of data.materials){
   const lower=item.name==='Stockings';
   if(item.name==='Shoes'){
    // Keep rigid footwear separate from the pose and the stocking toggle.
    const geo=new THREE.BufferGeometry(),ids=[],lookup=new Map(),xyz=[],uv=[];
    for(const id of indices.subarray(item.start,item.start+item.count)){
     if(!lookup.has(id)){
      lookup.set(id,lookup.size);
      xyz.push(...positions.subarray(id*3,id*3+3));
      uv.push(...uvs.subarray(id*2,id*2+2));
     }
     ids.push(lookup.get(id));
    }
    geo.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
    geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    geo.setIndex(ids);geo.computeVertexNormals();
    const map=loader.load('models/rio/'+item.texture);
    map.flipY=false;map.colorSpace=THREE.SRGBColorSpace;
    shoes=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({map,roughness:.38,side:THREE.DoubleSide}));
    shoes.name='PMX Shoes';body.add(shoes);
    continue;
   }
   if(!full&&!lower)continue;
   const opts={side:THREE.DoubleSide,color:lower?0xf1c9bb:0xffffff,roughness:lower?.67:.78,metalness:0};
   if(!lower&&item.texture){opts.map=loader.load('models/rio/portrait/'+textureNames[item.name]+'.webp');opts.map.colorSpace=THREE.SRGBColorSpace;opts.map.flipY=false;opts.alphaTest=.4;}
   const material=lower&&legMaterial?legMaterial:new THREE.MeshStandardMaterial(opts),start=selected.length;
   selected.push(...indices.subarray(item.start,item.start+item.count));
   geometry.addGroup(start,selected.length-start,materials.length);materials.push(material);
  }
  geometry.setIndex(selected);geometry.computeVertexNormals();geometry.computeBoundingSphere();
  mesh=new THREE.Mesh(geometry,materials);mesh.name='PMX Tsukatsuki Rio — QingJiao';mesh.frustumCulled=false;body.add(mesh);base=positions.slice();
  scene.add(new THREE.HemisphereLight(0xfff3eb,0x566077,2.1));const key=new THREE.DirectionalLight(0xffeee4,2.0);key.position.set(-3,6,5);scene.add(key);
  const rim=new THREE.DirectionalLight(0x9fb8ff,.9);rim.position.set(3,4,-3);scene.add(rim);
 }
 function pose(leg,value){
  const p=geometry.attributes.position;
  if(!leg.poseBindings){
   leg.poseBindings=[];
   const m=data.materials.find(m=>m.name==='Stockings');
   for(const id of new Set(indices.subarray(m.start,m.start+m.count))){
    const k=id*3;
    if(Math.sign(base[k])!==leg.side||base[k+1]>3.1)continue;
    const row=base[k+1]*leg.V/3.92,j=Math.floor(row);
    leg.poseBindings.push({id,j,t:row-j});
   }
  }
  for(const {id,j,t} of leg.poseBindings){
   const a=leg.poseRows[j],b=leg.poseRows[j+1];
   p.setX(id,base[id*3]+(a[0]+(b[0]-a[0])*t)*value);
   p.setZ(id,base[id*3+2]+(a[1]+(b[1]-a[1])*t)*value);
  }
  p.needsUpdate=true;
 }
 function normals(){geometry.computeVertexNormals();}
 return {enabled,full,get shoes(){return shoes;},point,center,section,mount,pose,normals};
})();
