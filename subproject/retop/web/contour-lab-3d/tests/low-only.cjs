const assert=require('node:assert/strict');
const E=require('../engine.js')();
const source=E.cube(),before=E.fingerprint(source),messages=[];
assert.equal(typeof E.processLow,'function');
for(const budget of [0,NaN,12,48.5,65537])assert.throws(()=>E.processLow(source,budget),/面数/);
for(const budget of [48,65536])assert.ok(E.processLow(source,budget).levels[0].audit.triangles<=budget);
const result=E.processLow(source,4000,message=>messages.push(message));
assert.equal(result.levels.length,1);
assert.equal(result.levels[0].audit.valid,true);
assert.ok(result.levels[0].audit.triangles<=4000);
assert.equal(E.fingerprint(source),before);
assert.ok(!messages.some(m=>/解析体|近档|校验 近/.test(m)));
assert.ok(E.parseOBJ(E.obj(result.levels[0])).faces.length>0);
console.log('PASS 单档生成、预算校验、源件只读、几何导出');
// 模拟展开器失败，证明不会让已经生成的几何随UV一起丢失。
const unwrapPath=require.resolve('../uv-unwrap.js'),originalUnwrap=require(unwrapPath);
try{
  require.cache[unwrapPath].exports=()=>({atlas(){throw Error('测试UV退化');}});
  const partial=E.processLow(source,4000);
  assert.equal(partial.stages.uv.status,'failed');
  assert.equal(partial.levels.length,1);
  assert.equal(partial.levels[0].audit.valid,true);
  assert.ok(E.parseOBJ(E.obj(partial.levels[0])).faces.length>0);
}finally{require.cache[unwrapPath].exports=originalUnwrap;}
console.log('PASS UV失败保留单档几何并可导出');
