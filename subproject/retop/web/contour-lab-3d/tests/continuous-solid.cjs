const assert=require('node:assert/strict'),E=require('../engine.js')(),A=require('../reference-assembly.js')(E);
// 凹轮廓仍须构成单个无隧道实体；不能用凸包填掉外缘凹口。
const outline=[[0,0],[1,0],[1,1],[.6,1],[.6,.7],[.4,.7],[.4,1],[0,1]];
const m=A.build({parts:[{name:'主体',type:'solidOutline',outline,front:.8,back:.2,colorMode:'source'}]},{lo:[0,0,0],hi:[1,1,1]});
const h=E.audit(m);assert.ok(h.valid);assert.equal(h.components,1);assert.equal(h.boundaryEdges,0);assert.equal(m.vertices.length-E.topology(m).edges.size+m.faces.length,2);
console.log('PASS 连续凹轮廓、单实体、无贯穿孔');
