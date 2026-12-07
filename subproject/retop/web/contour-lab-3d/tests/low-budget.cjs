const assert=require('node:assert/strict'),E=require('../engine.js')(),B=require('../low-budget.js')(E);
// 稠密圆盘的边界原先全被锁定，即使平面内部简单也无法降到预算。
function disk(n,r=1,z=0){const vertices=[[0,0,z]],faces=[];for(let i=0;i<n;i++)vertices.push([r*Math.cos(i*2*Math.PI/n),r*Math.sin(i*2*Math.PI/n),z]);for(let i=0;i<n;i++)faces.push([0,i+1,(i+1)%n+1]);return {vertices,faces};}
const source=disk(600),before=E.fingerprint(source),result=B.generate(source,source,80);
assert.ok(result.faces.some(f=>f.length===4),'平坦区域应合并为真实四边面');assert.ok(E.audit(result).valid);assert.ok(E.audit(result).triangles<=80);assert.equal(E.audit(result).boundaryLoops,1);assert.equal(E.fingerprint(source),before);
// 环形面中明显的孔洞必须保留，不能靠封孔凑面数。
const torus=E.triangulate(E.torus()),hole=B.generate(torus,torus,500);
assert.ok(E.audit(hole).valid);assert.equal(E.audit(hole).euler[0],0);assert.ok(E.audit(hole).triangles<=500);
console.log('PASS 稠密开边界简化、500面、明显孔洞与源件只读');
// 强制结构补面“不支持”，覆盖真实的混合减面超预算入口。
const surfacePath=require.resolve('../csi-surface.js'),surfaceFactory=require(surfacePath);
try{
 require.cache[surfacePath].exports=()=>({generate:()=>({supported:false,reason:'测试混合回退'})});
 const single=require('../engine.js')().processLow(disk(60),48,()=>{},{mode:'legacy-csi'});
 assert.equal(single.levels.length,1);assert.ok(single.levels[0].audit.triangles<=48);
 assert.ok(single.levels[0].mesh.lowBudgetReport);
}finally{require.cache[surfacePath].exports=surfaceFactory;}
console.log('PASS 单档预算不足自动进入细节归并');
function annulus(inner){
 const vertices=[],faces=[],n=80;
 for(const radius of [1,inner])for(let i=0;i<n;i++)vertices.push([radius*Math.cos(i*2*Math.PI/n),radius*Math.sin(i*2*Math.PI/n),0]);
 for(let i=0;i<n;i++){const j=(i+1)%n;faces.push([i,j,n+j],[i,n+j,n+i]);}return {vertices,faces};
}
const smallHole=annulus(.002),closed=B.generate(smallHole,smallHole,150);
assert.equal(E.audit(closed).boundaryLoops,1);assert.equal(closed.lowBudgetReport.closedLoops,1);
const largeHole=annulus(.25),open=B.generate(largeHole,largeHole,150);
assert.equal(E.audit(open).boundaryLoops,2);
const tiny=disk(12,.001,.0001),base=disk(80),fragmented={vertices:[...base.vertices,...tiny.vertices],faces:[...base.faces,...tiny.faces.map(f=>f.map(i=>i+base.vertices.length))]};
const cleaned=B.generate(fragmented,fragmented,80);assert.equal(cleaned.lowBudgetReport.removedComponents,1);assert.equal(E.audit(cleaned).components,1);
console.log('PASS 小开口归并、大开口保留、微小独立片筛选');
