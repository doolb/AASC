'use strict';
// Relative to the calibrated stocking solver. Warp follows the length of a panel.
const Fabrics=[
 // name mass warp weft bend friction damping spring matte sheen IOR direction denier roughness
 ['丝袜',1,1,1,1,1,1,1,0,38,1.52,72,20,.50],
 ['丝绸',.65,1.8,1.5,.45,.42,.7,.75,8,47,1.54,96,82,.34],
 ['棉布',1.1,2.2,2,1.2,1.4,1.2,.9,81,65,1.53,26,100,.84],
 ['毛线',1.5,1.1,.6,.8,1.6,1.25,1.1,63,81,1.55,48,100,.78],
 ['毛绒',1.35,1.6,1.2,.6,1.9,1.45,.85,57,98,1.54,38,100,.86],
 ['皮革',1.8,3,2.6,2.7,1.3,1.35,.65,12,9,1.5,14,100,.40],
 ['乳胶',1.15,.7,.6,.5,1.8,1.15,1.45,0,0,1.51,0,100,.17]
].map(([name,mass,warp,weft,bend,friction,damping,spring,sockMatte,fiberSheen,fiberIOR,fiberDirection,sockThickness,roughness],id)=>
 ({id,name,mass,warp,weft,bend,friction,damping,spring,sockMatte,fiberSheen,fiberIOR,fiberDirection,sockThickness,roughness}));
// Integrate real spherical harmonics through band 2. The factors fold in
// clamped-cosine convolution divided by pi and the squared basis constants.
function diffuseProbe(data,w,h){
 const sh=Array.from({length:9},()=>new THREE.Vector3()),rgb=new THREE.Vector3();
 const stride=Math.max(1,Math.ceil(w/512));
 let weight=0;
 for(let j=0;j<h;j+=stride){
  const lat=((j+.5*Math.min(stride,h-j))/h-.5)*Math.PI;
  const y=Math.sin(lat),cos=Math.cos(lat),row=cos*Math.min(stride,h-j);
  for(let i=0;i<w;i+=stride){
   const lon=((i+.5*Math.min(stride,w-i))/w-.5)*2*Math.PI;
   const x=Math.cos(lon)*cos,z=Math.sin(lon)*cos,f=row*Math.min(stride,w-i);
   const pixel=4*((j+Math.floor(Math.min(stride,h-j)/2))*w+i+Math.floor(Math.min(stride,w-i)/2));
   rgb.set(THREE.DataUtils.fromHalfFloat(data[pixel]),THREE.DataUtils.fromHalfFloat(data[pixel+1]),THREE.DataUtils.fromHalfFloat(data[pixel+2]));
   const b=[1,2*x,2*y,2*z,3.75*x*y,3.75*y*z,3.75*z*x,.9375*(x*x-z*z),.3125*(3*y*y-1)];
   for(let k=0;k<9;k++)sh[k].addScaledVector(rgb,b[k]*f);
   weight+=f;
  }
 }
 return sh.map(c=>c.multiplyScalar(1/weight));
}
function readEnvironment(buffer){
 const b=new Uint8Array(buffer);
 let offset=0;
 function line(){
  let start=offset;
  while(offset<b.length&&b[offset]!==10)offset++;
  if(offset===b.length||offset>16384)throw Error('HDR 文件头无效');
  return new TextDecoder().decode(b.subarray(start,offset++)).trim();
 }
 if(!/^#\?(RADIANCE|RGBE)$/.test(line()))throw Error('请选择 Radiance HDR');
 while(line()){}
 const size=/^-Y (\d+) \+X (\d+)$/.exec(line());
 if(!size)throw Error('需要 -Y +X 经纬图');
 const w=+size[2],h=+size[1];
 if(!w||!h||w*h>8388608)throw Error('请使用 4096 × 2048 以内的 HDR');
 const rgba=new Uint16Array(w*h*4),scan=new Uint8Array(4*w);
 for(let y=0;y<h;y++){
  if(w>=8&&b[offset]===2&&b[offset+1]===2&&((b[offset+2]<<8)|b[offset+3])===w){
   offset+=4;
   for(let c=0;c<4;c++)for(let x=0;x<w;){
    const n=b[offset++],run=n>128,len=run?n-128:n;
    if(!len||len>w-x)throw Error('HDR 行数据无效');
    for(let k=0;k<len;k++)scan[4*(x++)+c]=b[run?offset:offset++];
    if(run)offset++;
   }
  }else{scan.set(b.subarray(offset,offset+w*4));offset+=w*4;}
  if(offset>b.length)throw Error('HDR 文件不完整');
  for(let x=0;x<w;x++){
   const dst=((h-1-y)*w+x)*4,s=4*x,e=scan[s+3],f=e?2**(e-136):0;
   for(let c=0;c<3;c++)rgba[dst+c]=THREE.DataUtils.toHalfFloat(Math.min(65504,scan[s+c]*f));
   rgba[dst+3]=0x3c00;
  }
 }
 const t=new THREE.DataTexture(rgba,w,h,THREE.RGBAFormat,THREE.HalfFloatType);
 t.userData.diffuse=diffuseProbe(rgba,w,h);
 t.wrapS=THREE.RepeatWrapping;t.generateMipmaps=true;t.minFilter=THREE.LinearMipmapLinearFilter;t.magFilter=THREE.LinearFilter;t.needsUpdate=true;
 return t;
}
function installPresets(panel){
 const el=id=>panel.querySelector('#'+id);
 for(const key of ['stockPreset','dressPreset']){
  const select=el(key);
  for(const p of Fabrics)select.add(new Option(p.name,p.id));
  select.onchange=()=>{
   const p=Fabrics[select.value];
   if(key==='dressPreset'){
    FabricLiquid.config.dress=p;
    if(!p){skirtUniforms.dressFinish.value.set(-1,.8,0,0);return;}
    skirtUniforms.dressFinish.value.set(p.id,p.roughness,p.fiberSheen/100,p.fiberDirection/100);
    return;
   }
   optics.textile.value=p.id;optics.baseRoughness.value=p.roughness;
   for(const [id,value] of Object.entries(p)){
    const input=panel.querySelector('[data-param="'+id+'"]')||(['sockMatte','fiberSheen','fiberIOR','fiberDirection','sockThickness'].includes(id)&&el(id));
    if(input){input.value=value;input.dispatchEvent(new Event('input'));}
   }
  };
 }
 el('screenScatter').oninput=e=>{optics.scatterAmount.value=e.target.value/100;e.target.previousElementSibling.value=e.target.value+'%';};
 let epoch=0;
 function setMap(t,msg){
  optics.probe.value?.dispose();optics.probe.value=t;
  if(t)optics.probeSH.value=t.userData.diffuse;
  optics.probeLevels.value=t?Math.log2(Math.max(t.image.width,t.image.height)):0;
  el('hdrStatus').textContent=msg;
 }
 el('environmentFile').onchange=async e=>{
  const f=e.target.files[0],id=++epoch;if(!f)return;
  try{const buffer=await f.arrayBuffer();if(id===epoch)setMap(readEnvironment(buffer),f.name);}
  catch(error){el('hdrStatus').textContent=error.message;}
 };
 el('resetEnvironment').onclick=()=>{epoch++;el('environmentFile').value='';setMap(null,'摄影棚');};
}
// Pile fibres follow the deformed garment. Each pair of endpoints shares a
// strand root, a wetness sample, and (for hosiery) an integrity sample.
function pileLayer(mesh,leg){
 const count=leg?18000:19000,src=mesh.geometry.attributes,g=new THREE.BufferGeometry();
 const roots=new Uint32Array(count*3),weights=new Float32Array(count*3),xyz=new Float32Array(count*6),uv=new Float32Array(count*4);
 const attr=new THREE.BufferAttribute(xyz,3);
 g.setAttribute('position',attr);g.setAttribute('uv',new THREE.BufferAttribute(uv,2));
 // Stable barycentric roots avoid rows of parallel bristles on the UV grid.
 const tris=mesh.geometry.index.array;
 let seed=137;
 function random(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;}
 for(let i=0;i<count;i++){
  const k=3*Math.floor(random()*tris.length/3),a=Math.sqrt(random()),b=random();
  weights.set([1-a,a*(1-b),a*b],3*i);
  for(let j=0;j<3;j++){
   const v=roots[3*i+j]=tris[k+j],w=weights[3*i+j];
   uv[i*4]+=w*src.uv.getX(v);uv[i*4+1]+=w*src.uv.getY(v);
  }
  uv[i*4+2]=uv[i*4];uv[i*4+3]=uv[i*4+1];
 }
 const m=new THREE.ShaderMaterial({
  uniforms:{tint:leg?leg.uniforms.dyeColor:skirtUniforms.skirtSolid,wet:leg?leg.uniforms.liquidMap:skirtUniforms.skirtWet,
   intact:leg?leg.uniforms.integrity:{value:null},top:leg?leg.uniforms.cuffV:{value:1},alpha:leg?leg.uniforms.sockAlpha:{value:1}},
  transparent:true,depthWrite:false,
  vertexShader:`uniform sampler2D wet;varying vec2 st;varying float brightness;
   void main(){
    st=uv;float tip=mod(float(gl_VertexID),2.);
    float seed=fract(sin(floor(float(gl_VertexID)*.5)*.013)*1943.);
    float water=texture2D(wet,uv).r;
    float len=(.007+.021*seed)*(1.-.69*water)*${leg?'smoothstep(.47,.64,position.y)':'1.'};
    vec3 p=position+(normal+.33*vec3(sin(seed*69.),cos(seed*93.),sin(seed*120.)))*tip*len;
    p.y-=tip*len*(.38+water*.71);
    brightness=(.48+.43*tip+.18*seed)*(1.-.45*water);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
   }`,
  fragmentShader:`uniform sampler2D intact;uniform vec3 tint;uniform float top,alpha;
   varying vec2 st;varying float brightness;
   void main(){
    if(st.y>top${leg?'||texture2D(intact,st).r<.5':''})discard;
    gl_FragColor=vec4((tint*tint+.034)*brightness,.62*(alpha<0.?1.:alpha));
   }`
 });
 const normals=new THREE.BufferAttribute(new Float32Array(count*6),3);
 g.setAttribute('normal',normals);
 const lines=new THREE.LineSegments(g,m);lines.renderOrder=4;lines.frustumCulled=false;body.add(lines);
 let revision=-1;
 return ()=>{
  lines.visible=mesh.visible&&(leg?optics.textile.value:skirtUniforms.dressFinish.value.x)===4;
  if(!lines.visible||revision===src.position.version)return;
  revision=src.position.version;
  for(let i=0;i<count;i++){
   const k=i*3,a=3*roots[k],b=3*roots[k+1],c=3*roots[k+2];
   const u=weights[k],v=weights[k+1],w=weights[k+2],p=src.position.array,n=src.normal.array;
   for(let j=0;j<3;j++){
    const dst=6*i+j;
    xyz[dst]=xyz[dst+3]=u*p[a+j]+v*p[b+j]+w*p[c+j];
    normals.array[dst]=normals.array[dst+3]=u*n[a+j]+v*n[b+j]+w*n[c+j];
   }
  }
  attr.needsUpdate=normals.needsUpdate=true;
 };
}
