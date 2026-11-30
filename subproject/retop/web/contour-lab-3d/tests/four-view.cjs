const assert=require('node:assert/strict'),E=require('../engine.js')(),F=require('../four-view-renderer.js')(E);
const mesh=E.parseOBJ('v -1 -2 0\nv 1 -2 0\nv 1 2 0\nv -1 2 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nf 1/1 2/2 3/3 4/4\n'),before=E.fingerprint(mesh),packed=F.pack(mesh);
assert.equal(packed.triangles,2);assert.equal(packed.data.length,48);assert.equal(packed.hasUV,true);assert.equal(E.fingerprint(mesh),before);
assert.equal(F.views.length,4);assert.equal(F.views[3].yaw,Math.PI/4);assert.equal(F.views[3].pitch,Math.PI/4);
const cameras=F.views.map(view=>F.camera(view,packed.bounds));
assert.ok(cameras.every(c=>c.halfExtent===cameras[0].halfExtent));
const approx=(a,b)=>assert.ok(a.every((v,i)=>Math.abs(v-b[i])<1e-9));
approx(cameras[0].forward,[0,0,1]);approx(cameras[1].forward,[1,0,0]);approx(cameras[2].forward,[0,0,-1]);approx(cameras[3].forward,[.5,Math.SQRT1_2,.5]);
for(const camera of cameras)for(const corner of F.corners(packed.bounds)){
 assert.ok(Math.abs(E.dot(camera.right,corner))/camera.halfExtent<1);assert.ok(Math.abs(E.dot(camera.up,corner))/camera.halfExtent<1);
}
console.log('PASS 原几何/UV打包、四视角方向、45度、统一正交比例与留白');
