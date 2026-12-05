import test from 'node:test';import assert from 'node:assert/strict';import {parseCompoundCandidate} from '../compound_candidate_reference.mjs';
test('复合词候选追踪校验模式、缓存和片段编码',()=>{
  const raw='status=1 mode=2 before=0,0,0 after=1,0,3 threshold=3ff0000000000000 score=0000000000000000 text=00610062\n';assert.deepEqual(parseCompoundCandidate(raw),{status:1,mode:2,before:[0,0,0],after:[1,0,3],threshold:1,score:0,text:'ab'});
  assert.equal(parseCompoundCandidate('status=1 mode=0 before=0,0,0 after=0,0,2 threshold=3ff0000000000000 score=0000000000000000 text=-\n').text,'');
  for(const bad of [raw.slice(0,-1),raw.replace('mode=2','mode=3'),raw.replace('00610062','00610000'),raw.replace('after=1','after=4294967296')])assert.throws(()=>parseCompoundCandidate(bad));
});
