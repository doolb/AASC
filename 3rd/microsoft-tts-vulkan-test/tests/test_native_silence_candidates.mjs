import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSilenceCandidates } from '../native_silence_candidates.mjs';
test('前置候选使用读音指针是否存在而非词面文本',()=>{
  const words=[{skip:1,pronPointer:1,language:2052},{skip:0,pronPointer:0,language:2052},
    {skip:0,pronPointer:1,language:0},{skip:0,pronPointer:1,language:2052}];
  assert.deepEqual(nativeSilenceCandidates(words),[3]);
  assert.throws(()=>nativeSilenceCandidates([{skip:0,pronPointer:1,language:65536}]));
});
