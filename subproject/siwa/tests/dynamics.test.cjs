const test=require('node:test'),assert=require('node:assert/strict');
const Dynamics=require('../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/dynamics.js');
test('strand stays attached and respects distance constraints',()=>{
 const p=new Float32Array([0,0,0,1,0,0,2,0,0]);
 const d=new Dynamics(p,[0,1,1]).connect(0,1).connect(1,2);
 for(let i=0;i<120;i++)d.step(1/90);
 assert.deepEqual(Array.from(p.slice(0,3)),[0,0,0]);
 assert.ok(Math.abs(Math.hypot(p[3],p[4])-1)<.001);
 assert.ok(p[7]<0);
});
test('collision projection supports a plane',()=>{
 const d=new Dynamics([0,1,0],[1]);
 for(let i=0;i<120;i++)d.step(1/90,{project(p,i){p[i+1]=Math.max(0,p[i+1]);}});
 assert.equal(d.position[1],0);
});
test('signed section distance interpolates the pose and resolves both sides of the seam',()=>{
 const a=new Float32Array(129).fill(1),b=new Float32Array(129).fill(2),n=[];
 for(const angle of [.1,Math.PI,-Math.PI+.001,1.43]){
  const x=Math.sin(angle),z=Math.cos(angle);
  for(const r of [.9,1.5]){
   const d=Dynamics.sectionDistance(x*r,z*r,a,b,.25,n);
   assert.ok(Math.abs(d-(r-1.25))<.0005);
   assert.ok(x*n[0]+z*n[1]>.999);
  }
 }
});
test('a compliant moving patch resists extension and accepts changes of rest pose',()=>{
 const owner={rest:[0,0,0,1,0,0],U:128};
 const nodes=[0,1].map(index=>({index,weight:1,row:0,nb:[1-index],dx:0,dy:0,dz:0,vx:0,vy:0,vz:0}));
 const sheet=Dynamics.patch(nodes,owner);
 nodes[1].vx=5;sheet.predict(1/90,1,1);
 assert.ok(nodes[1].vx<5&&nodes[0].vx>0);
 nodes[0].vx=nodes[1].vx=0;
 owner.rest[4]=1;
 sheet.predict(1/90,1,1);
 assert.ok(Math.abs(nodes[1].vy)<1e-8);
});
test('XPBD restores triangle area while keeping pinned vertices fixed',()=>{
 const p=new Float64Array([0,0,0,1,0,0,0,1,0]);
 const sheet=new Dynamics(p,[0,0,1]).triangle(0,1,2);
 p[7]=.3;
 sheet.solve(1/90);
 assert.deepEqual([...p],[0,0,0,1,0,0,0,1,0]);
 assert.throws(()=>sheet.triangle(0,1,1),RangeError);
});
test('nonlocal contacts separate even at coincidence, ignoring adjacent stitches',()=>{
 const p=new Float64Array(9),rest=new Float64Array([0,0,0,.001,0,0,.45,0,0]);
 const sheet=new Dynamics(p,[0,0,1]);
 assert.equal(sheet.separate(rest,0),0);
 assert.equal(sheet.separate(rest,.01),1);
 assert.equal(p[6],.01);
 assert.equal(p[3],0);
});
test('cuff compression redistributes displaced volume across changing radii',()=>{
 const radii=Float64Array.from({length:257},(_,i)=>.15+i*.0006);
 const p=new Float64Array(257);
 for(const center of [41,86.36,123,193]){
  Dynamics.cuffProfile(p,radii,center,5,.018);
  const delta=p.reduce((sum,x,i)=>sum+x*(2*radii[i]+x),0);
  assert.ok(Math.abs(delta)<1e-9);
  assert.ok(p[Math.round(center)]<-.017&&p[Math.round(center)+8]>0);
 }
 Dynamics.cuffProfile(p,radii,109,4,0);
 assert.ok(p.every(x=>x===0));
});
test('3D query follows a sloped leg, handles its seam and reports penetration',()=>{
 global.window=global;
 require('../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/three.min.js');
 const query=Dynamics.makeSurfaceQuery(THREE);
 const rows=Array.from({length:6},(_,j)=>({y:j*.02,cx:0,cz:0,radial:new Float32Array(129).fill(.2+j*.01)}));
 for(const sign of [-1,1])for(const gap of [-.004,.004]){
  const hit=query(rows,2,sign===1?64:0,0,.05,sign*(.225+gap));
  assert.ok(Math.abs(hit.distance-gap/Math.sqrt(1.25))<.00001);
  assert.ok(hit.normal.y<-.43&&hit.normal.y>-.46);
  assert.ok(sign*hit.normal.z>.88);
 }
});

test('signed tetrahedral projection restores volume after inversion and respects pinned face',()=>{
 const solver=new Dynamics([0,0,0, 1,0,0, 0,1,0, 0,0,1],[0,0,0,1]);
 solver.tetrahedron(0,1,2,3);
 solver.position[11]=-.4;
 solver.solve(1/90);
 assert.ok(Math.abs(solver.volume(solver.cells[0])-1)<1e-9);
 assert.deepEqual(solver.position.slice(0,9),[0,0,0,1,0,0,0,1,0]);
 assert.throws(()=>solver.tetrahedron(0,1,2,2));
});
