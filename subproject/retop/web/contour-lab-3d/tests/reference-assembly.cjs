const assert=require('node:assert/strict'),E=require('../engine.js')();
let factory;try{factory=require('../reference-assembly.js');}catch{}
assert.equal(typeof factory,'function','需要参考图拆件构面器');
const P=require('../lingpai-guide-profile.js'),A=factory(E),b={lo:[0,0,0],hi:[1,1,.2]},m=A.build(P.assembly,b),h=E.audit(m);
assert.ok(h.valid,JSON.stringify(h));assert.equal(h.boundaryEdges,0);assert.equal(h.components,1);assert.equal(m.vertices.length-E.topology(m).edges.size+m.faces.length,2);
assert.equal(m.assemblyReport.textGeometry,false);assert.equal(m.assemblyReport.budgetPolicy,'structure');
const scaled=A.build(P.assembly,{lo:[1,2,3],hi:[3,4,3.4]});assert.equal(scaled.faces.length,m.faces.length);assert.ok(E.audit(scaled).valid);
console.log('PASS 拆件闭合、连续四边面、平板文字、尺度转换');
