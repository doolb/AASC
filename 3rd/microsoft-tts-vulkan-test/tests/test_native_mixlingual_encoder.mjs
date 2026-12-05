import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativeBackendNameMapping,createNativeMixlingualEncoder} from '../native_mixlingual_encoder.mjs';
test('混语编码器只接受唯一反查名称并按原语义处理重音和未知变体',()=>{
  const mapping=createNativeBackendNameMapping([{entries:[{id:1,name:'X'},{id:2,name:'1'},{id:3,name:'&'},{id:4,name:'2'}],pairs:[[1,10],[2,11],[3,12],[4,13]]}]);
  const table=new Map([['-bos-',0],['br0',1],['x1',2],['-',3],['br4',4],['~',5]]);
  const encoder=createNativeMixlingualEncoder({lexicon:{lookup:()=>[10,11,12,10,13]},mapping,phoneTable:table});
  assert.deepEqual(encoder.prepare('AB').ids,[0,1,2,3,4,5]);
  for(const word of ['','A B','123','A'.repeat(128)])assert.throws(()=>encoder.prepare(word));
  for(const word of ['abc','ABC','A'.repeat(127)])assert.deepEqual(encoder.prepare(word).ids,[0,1,2,3,4,5]);
  for(const word of ['ab','Ab','aB'])assert.deepEqual(encoder.prepare(word).ids,[0,1,2,3,4,5]);
  assert.throws(()=>encoder.prepare('AB',{speed:1}));
  assert.throws(()=>createNativeMixlingualEncoder({lexicon:{lookup:()=>[10,12,11]},mapping,phoneTable:table}).prepare('A'));
  const ambiguous=createNativeBackendNameMapping([{entries:[{id:1,name:'X'},{id:2,name:'Y'}],pairs:[[1,10],[2,10]]}]);
  assert.equal(ambiguous.resolve(10),null);assert.throws(()=>createNativeMixlingualEncoder({lexicon:{lookup:()=>[10]},mapping:ambiguous,phoneTable:table}).prepare('A'));
  const english=createNativeBackendNameMapping([{language:'en-US',entries:[{id:1,name:'T'},{id:2,name:'1'}],pairs:[[1,10],[2,11]]}]);
  assert.equal(english.resolve(10),'tt');assert.equal(english.resolve(11),'1');
});
