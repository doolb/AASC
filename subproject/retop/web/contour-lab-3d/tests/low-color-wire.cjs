const assert=require('node:assert/strict'),E=require('../engine.js')(),F=require('../four-view-renderer.js')(E);
assert.equal(typeof F.packEdges,'function','四视图应支持真实多边形边');
const quad={vertices:[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],faces:[[0,1,2,3]]};
assert.equal(F.packEdges(quad).length,24,'四边形应为4条边，不包含渲染对角线');
const cube=E.cube();assert.equal(F.packEdges(cube).length,72,'共享边仅绘制一次');
const R=require('../low-source-repair.js')(E),bow={vertices:[[0,0,0],[1,0,0],[0,1,0],[-1,0,0],[0,-1,0]],faces:[[0,1,2],[0,3,4]]},before=JSON.stringify(bow);
const fixed=R.repair(bow);assert.equal(E.audit(fixed.mesh).valid,true);assert.equal(fixed.report.splitVertices,1);assert.equal(JSON.stringify(bow),before);
console.log('PASS 真实边与工作副本修复');

// 非可定向带必须受修复面积阈值约束，不能无限删除面凑有效拓扑。
const band={vertices:[],faces:[]},n=12;
for(let i=0;i<n;i++){const a=i*2*Math.PI/n;for(const w of [-.15,.15])band.vertices.push([(1+w*Math.cos(a/2))*Math.cos(a),(1+w*Math.cos(a/2))*Math.sin(a),w*Math.sin(a/2)]);}
for(let i=0;i<n;i++){const a=2*i,b=a+1,c=i===n-1?1:2*(i+1),d=i===n-1?0:2*(i+1)+1;band.faces.push([a,c,d],[a,d,b]);}
const original=JSON.stringify(band);assert.throws(()=>R.repair(band,{maxRemovedArea:0}),/面积损伤/);assert.equal(JSON.stringify(band),original);
const repaired=R.repair(band,{maxRemovedArea:1});assert.ok(repaired.report.removedFaces>0);assert.ok(E.audit(repaired.mesh).valid);
console.log('PASS 定向冲突、面积损伤拒绝、原件不变');
