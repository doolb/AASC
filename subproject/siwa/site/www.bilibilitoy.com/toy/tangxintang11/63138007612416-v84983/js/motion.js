'use strict';
// Read only the geometry, materials and skeleton sections. No URLs or scripts
// in the model are executed. Position and winding are converted together.
class MotionReader{
 constructor(buffer){
  this.data=new DataView(buffer);this.cursor=0;
 }
 take(n){
  const i=this.cursor;
  if(n<0||i+n>this.data.byteLength)throw Error('模型或动作文件不完整');
  this.cursor+=n;return i;
 }
 byte(){return this.data.getUint8(this.take(1));}
 int(n=4,unsigned=false){
  return this.data[(unsigned?'getUint':'getInt')+n*8](this.take(n),true);
 }
 float(){
  const f=this.data.getFloat32(this.take(4),true);
  if(!Number.isFinite(f))throw Error('文件含无效数值');
  return f;
 }
 text(n=this.int()){
  return this.decoder.decode(new Uint8Array(this.data.buffer,this.take(n),n)).split('\0')[0];
 }
 vec(){return [this.float(),this.float(),-this.float()];}
 count(max){
  const n=this.int();if(n<0||n>max)throw Error('文件计数异常或超出浏览器容量');return n;
 }
 model(){
  this.decoder=new TextDecoder();
  if(this.text(4)!=='PMX '||Math.abs(this.float()-2.05)>.051||this.byte()!==8)throw Error('需要 PMX 2.0 / 2.1');
  this.decoder=new TextDecoder(this.byte()?'utf-8':'utf-16le');
  const extra=this.byte(),vi=this.byte(),ti=this.byte(),mi=this.byte(),bi=this.byte();
  if(extra>4||![vi,ti,mi,bi].every(n=>[1,2,4].includes(n)))throw Error('PMX 索引宽度异常');
  this.take(2);
  const name=this.text();this.text();this.text();this.text();
  const count=this.count(1500000),position=new Float32Array(count*3),normal=position.slice(),uv=new Float32Array(count*2);
  const joints=new Uint16Array(count*4),weights=new Float32Array(count*4);
  let special=0;
  for(let i=0;i<count;i++){
   position.set(this.vec(),3*i);normal.set(this.vec(),3*i);
   uv[i*2]=this.float();uv[i*2+1]=this.float();this.take(extra*16);
   const mode=this.byte(),n=[1,2,4,2,4][mode];
   if(!n)throw Error('未知蒙皮类型');
   if(mode>=3)special++;
   for(let j=0;j<n;j++)joints[4*i+j]=Math.max(0,this.int(bi));
   if(n===1)weights[4*i]=1;
   if(n===2){weights[4*i]=this.float();weights[4*i+1]=1-weights[4*i];}
   if(n===4)for(let j=0;j<4;j++)weights[4*i+j]=this.float();
   this.take(mode===3?40:4);
  }
  const indices=new Uint32Array(this.count(9000000));
  if(indices.length%3)throw Error('面索引不完整');
  for(let i=0;i<indices.length;i++){
   const id=this.int(vi,true);if(id>=count)throw Error('面索引越界');
   indices[i+2-2*(i%3)]=id;
  }
  const textures=Array.from({length:this.count(65536)},()=>this.text());
  let start=0;
  const materials=Array.from({length:this.count(65536)},()=>{
   const name=this.text();this.text();
   const color=[this.float(),this.float(),this.float()],opacity=this.float();
   this.take(28);const flags=this.byte();this.take(20);
   const texture=textures[this.int(ti)];this.take(ti+1);
   this.take(this.byte()?1:ti);this.text();
   const length=this.count(indices.length),slot={name,color,opacity,flags,texture,start,length};
   start+=length;return slot;
  });
  if(start!==indices.length)throw Error('材质分组与三角形数量不一致');
  const bones=Array.from({length:this.count(16384)},()=>{
   const name=this.text(),alias=this.text(),pos=this.vec(),parent=this.int(bi);
   this.take(4);const flags=this.int(2,true);
   this.take(flags&1?bi:12);
   if(flags&0x300)this.take(bi+4);
   if(flags&0x400)this.take(12);
   if(flags&0x800)this.take(24);
   if(flags&0x2000)this.take(4);
   let ik;
   if(flags&32){
    const target=this.int(bi),steps=this.int(),limit=this.float();
    const links=Array.from({length:this.count(1000)},()=>{
     const index=this.int(bi);
     if(!this.byte())return {index};
     const lo=this.vec(),hi=this.vec();
     return {index,min:[-hi[0],-hi[1],-lo[2]],max:[-lo[0],-lo[1],-hi[2]]};
    });
    ik={target,steps,limit,links};
   }
   return {name,alias,pos,parent,ik};
  });
  for(const b of bones){
   let p=b.parent,depth=0;
   while(p>=0){
    if(!bones[p]||++depth>512)throw Error('骨骼层级无效');
    p=bones[p].parent;
   }
  }
  if(!bones.length)bones.push({name:'Root',parent:-1,pos:[0,0,0]});
  for(let i=0;i<joints.length;i++)if(joints[i]>=bones.length)joints[i]=0;
  return {name,position,normal,uv,joints,weights,indices,materials,bones,special};
 }
 motion(){
  this.decoder=new TextDecoder('shift_jis');
  if(this.text(30)!=='Vocaloid Motion Data 0002')throw Error('需要 VMD 0002 骨骼动作');
  this.take(20);
  const tracks=new Map(),n=this.count(500000);
  for(let i=0;i<n;i++){
   const name=this.text(15),frame=this.int(4,true),pos=this.vec();
   const rot=[-this.float(),-this.float(),this.float(),this.float()];
   const curve=new Uint8Array(this.data.buffer,this.take(64),16);
   if(!tracks.has(name))tracks.set(name,[]);
   tracks.get(name).push({frame,pos,rot,curve});
  }
  for(const t of tracks.values())t.sort((a,b)=>a.frame-b.frame);
  return tracks;
 }
 static ease(curve,axis,t){
  const x=curve[axis]/127,y=curve[axis+4]/127,u=curve[axis+8]/127,v=curve[axis+12]/127;
  if(x===y&&u===v||t<=0||t>=1)return t;
  const cubic=(s,a,b)=>3*(1-s)*s*((1-s)*a+s*b)+s*s*s;
  let lo=0,hi=1;
  for(let k=0;k<12;k++){
   const s=(lo+hi)/2;
   if(cubic(s,x,u)<t)lo=s;else hi=s;
  }
  return cubic((lo+hi)/2,y,v);
 }
}
if(typeof module!=='undefined')module.exports=MotionReader;
