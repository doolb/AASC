import test from 'node:test';
import assert from 'node:assert/strict';
import { countNativeSyllables,buildNativeQuoteWords } from '../native_syllable_count.mjs';
test('按资源分隔符统计非空音节，不依赖已有原链计数',()=>{
  assert.equal(countNativeSyllables([],[1,2]),0);
  assert.equal(countNativeSyllables([3,4,2,5,1,6],[1,2]),3);
  assert.equal(buildNativeQuoteWords([{pronCodes:[3,2,4],syllables:99}],[1,2])[0].syllables,2);
  for(const codes of [[2,3],[3,2],[3,2,2,4],[0],[65536]])assert.throws(()=>countNativeSyllables(codes,[1,2]));
});
