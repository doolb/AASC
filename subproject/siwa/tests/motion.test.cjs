const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const dir=__dirname+'/../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/';
const Reader=require(dir+'js/motion.js');
test('PMX native sections cover every face, weight and IK target',()=>{
 const data=fs.readFileSync(dir+'models/rio/Rio_Uniform_Free_v1.0.pmx');
 const m=new Reader(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)).model();
 assert.equal(m.bones.length,417);
 assert.equal(m.materials.reduce((n,v)=>n+v.length,0),m.indices.length);
 for(let i=0;i<m.weights.length;i+=4){
  assert.ok(Math.abs(m.weights[i]+m.weights[i+1]+m.weights[i+2]+m.weights[i+3]-1)<.001);
 }
 for(const b of m.bones.filter(b=>b.ik)){
  assert.ok(m.bones[b.ik.target]);
  for(const link of b.ik.links)assert.ok(m.bones[link.index]);
 }
});
test('motion reader rejects invalid and truncated input',()=>{
 assert.throws(()=>new Reader(new ArrayBuffer(1)).motion());
 assert.throws(()=>new Reader(new ArrayBuffer(150)).model());
});
test('VMD inverts a nonlinear cubic for each channel',()=>{
 const curve=new Uint8Array(16);
 curve[0]=100;curve[8]=110;curve[12]=127;
 assert.equal(Reader.ease(curve,1,.5),.5);
 assert.ok(Reader.ease(curve,0,.5)<.3);
 assert.equal(Reader.ease(curve,0,0),0);
 assert.equal(Reader.ease(curve,0,1),1);
});
