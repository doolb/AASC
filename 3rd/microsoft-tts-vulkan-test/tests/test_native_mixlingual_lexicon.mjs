import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativeMixlingualLexicon,loadNativeMixlingualLexicon} from '../native_mixlingual_lexicon.mjs';
test('混语查询只选择属性 80，未命中不回退其他候选',()=>{
  const l=createNativeMixlingualLexicon({language:2052,pronunciations(word){
    return word==='none'?[]:[{phones:'\u0001\u0002',groups:[[7]]},{phones:'\u0003\u0004',groups:[[80]]}];
  }});
  assert.deepEqual(l.lookup('W'),[3,4]);assert.equal(l.lookup('none'),null);
  for(const word of ['',null,'a'.repeat(128),'a\0'])assert.throws(()=>l.lookup(word));
  assert.throws(()=>createNativeMixlingualLexicon({language:1033,pronunciations(){return [];}}));
  assert.throws(()=>createNativeMixlingualLexicon({language:2052,pronunciations(){return [{phones:'',groups:[[80]]}];}}).lookup('x'));
  assert.equal(loadNativeMixlingualLexicon('/path/that/does/not/exist'),null);
});
