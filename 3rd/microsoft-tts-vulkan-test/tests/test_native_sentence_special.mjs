import {test} from 'node:test';import assert from 'node:assert/strict';import {matchNativeSentenceSpecial} from '../native_sentence_special.mjs';
test('特殊词表尊重词边界、精确命中和括号扩展',()=>{
  const options={entries:['A','AB','A_B','Ab','B','Ba','Z','a','ab'],alternatives:['x','xy','z']};
  assert.equal(matchNativeSentenceSpecial('AB!',options),2);assert.equal(matchNativeSentenceSpecial('ABx',options),0);
  assert.equal(matchNativeSentenceSpecial('A(x)!',options),4);assert.equal(matchNativeSentenceSpecial('A(xyz)',options),1);
  assert.equal(matchNativeSentenceSpecial('A',{...options,minPrefix:5}),1);
  assert.equal(matchNativeSentenceSpecial('A.A',{entries:['A','A!','A.'],minPrefix:0}),0);
  assert.equal(matchNativeSentenceSpecial('A.',{entries:['A','甲']}),1);
  assert.throws(()=>matchNativeSentenceSpecial('A',{entries:['B','A']}));assert.equal(matchNativeSentenceSpecial('中文',options),0);
  assert.equal(matchNativeSentenceSpecial('Aé',options),0);assert.equal(matchNativeSentenceSpecial('A\u0220',options),1);assert.equal(matchNativeSentenceSpecial('A😀',options),1);
});
