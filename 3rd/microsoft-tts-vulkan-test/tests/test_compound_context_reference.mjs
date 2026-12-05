import test from 'node:test';import assert from 'node:assert/strict';import {parseCompoundContext} from '../compound_context_reference.mjs';
test('复合词参考核验方法地址、文本和完整性',()=>{
  const raw='status=1 text=00610062\nmethods 1 2 3 4 5 6 7 8 9 10 11 12 -1\n';
  assert.deepEqual(parseCompoundContext(raw),{status:1,text:'ab',methods:[1,2,3,4,5,6,7,8,9,10,11,12,-1]});
  for(const bad of [raw.slice(0,-1),raw.replace('00610062','00610000'),raw.replace(' 12 -1',' 12'),raw.replace(' 12 -1',' 12 99999999')])assert.throws(()=>parseCompoundContext(bad));
});
