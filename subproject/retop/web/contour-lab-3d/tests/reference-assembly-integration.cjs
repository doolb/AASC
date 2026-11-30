const assert=require('node:assert/strict'),E=require('../engine.js')(),P=require('../lingpai-guide-profile.js');
const source=E.cube(),before=E.fingerprint(source),profile={...P,sourceFingerprint:before};
const result=E.processLow(source,500,()=>{},{guideProfile:profile}),level=result.levels[0];
assert.equal(level.mesh.assemblyReport.parts.length,1);assert.equal(level.audit.boundaryEdges,0);assert.ok(level.audit.triangles>500);assert.equal(E.fingerprint(source),before);assert.equal(result.stages.uv.status,'ready');
assert.equal(E.processLow(source,500,()=>{},{guideProfile:P}).levels[0].mesh.assemblyReport,undefined);
console.log('PASS 参考构面入口、结构预算、UV、源件只读与指纹隔离');
