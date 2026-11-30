const assert=require('assert/strict'),E=require('../engine.js')();
let factory;try{factory=require('../guided-low.js');}catch{}assert.equal(typeof factory,'function','需要参考分区约束模块');const G=factory(E);
const m={vertices:[],faces:[]};for(let y=0;y<=10;y++)for(let x=0;x<=10;x++)m.vertices.push([x/10,y/10,0]);for(let y=0;y<10;y++)for(let x=0;x<10;x++){const a=y*11+x;m.faces.push([a,a+1,a+12],[a,a+12,a+11]);}
const profile={id:'test',regions:[{name:'inset',polygon:[[.3,.3],[.7,.3],[.7,.7],[.3,.7]]}]},before=E.fingerprint(m),r=G.reduce(m,120,profile,E.bounds(m));assert.ok(E.audit(r).valid);assert.ok(E.audit(r).triangles<=120);assert.ok(r.faces.some(f=>f.length===4));assert.ok(r.guidedLowReport.constraintEdges>0);assert.equal(E.fingerprint(m),before);assert.throws(()=>G.reduce(m,4,profile,E.bounds(m)),/约束.*面数/);
console.log('PASS 分区约束、四边匹配、预算拒绝、源件只读');

const cube=E.cube(),boundProfile={...profile,sourceFingerprint:E.fingerprint(cube)};
assert.ok(E.processLow(cube,48,()=>{},{guideProfile:boundProfile}).levels[0].mesh.guidedLowReport);
assert.equal(E.processLow(cube,48,()=>{},{guideProfile:{...boundProfile,sourceFingerprint:'unmatched'}}).levels[0].mesh.guidedLowReport,undefined);
console.log('PASS 指纹限定与未匹配模型保持原流程');

assert.equal(r.guidedLowReport.regions,2);
for(const key of r.csiBoundaryKeys){for(const id of key.split(':').map(Number)){const [x,y]=r.vertices[id];assert.ok(Math.min(Math.abs(x-.3),Math.abs(x-.7),Math.abs(y-.3),Math.abs(y-.7))<1e-8,'分区边必须沿原约束矩形，不应消失或漂离');}}
assert.deepEqual(G.labels(r,profile,E.bounds(m)),r.csiPatchGroups);
console.log('PASS 减面后的约束边位置与实际区域一致');
