import test from 'node:test';import assert from 'node:assert/strict';import {parseCompoundScore} from '../compound_score_reference.mjs';
test('复合词评分参考校验调用点、浮点与文本',()=>{
  const raw=`status=0 caller=${0x21d635} count=42 maximum=41 score=3ff0000000000000 text=00610062\n`;
  assert.deepEqual(parseCompoundScore(raw),{status:0,caller:0x21d635,count:42,maximum:41,score:1,text:'ab'});
  assert.equal(parseCompoundScore(raw.replace('status=0','status=1').replace('3ff0000000000000','0000000000000000')).score,null);
  for(const bad of [raw.slice(0,-1),raw.replace(`caller=${0x21d635}`,'caller=1'),raw.replace('3ff0000000000000','7ff0000000000000'),raw.replace('00610062','00610000')])assert.throws(()=>parseCompoundScore(bad));
});
