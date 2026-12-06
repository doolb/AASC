import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeCrossWordPronouncer} from '../native_cross_word_pronunciation.mjs';

const fixture=(overrides={})=>createNativeCrossWordPronouncer({
  lexicon:{pronunciations:()=>[{phones:'\x01\x02',groups:[[1,3]]},{phones:'\x03\x04',groups:[[6,21]]}]},
  mixlingual:{lookup:()=>null},mapping:{convert:(ids)=>({status:0,ids:ids.map((id)=>id+100),truncated:false})},...overrides
});

test('跨语言候选保留首项，精确词性匹配时覆盖',()=>{
  const pronouncer=fixture();
  assert.deepEqual(pronouncer.prepare('record',21).sourceIds,[3,4]);
  assert.deepEqual(pronouncer.prepare('record',32).sourceIds,[1,2]);
  assert.deepEqual(pronouncer.prepare('record',21).backendIds,[103,104]);
  assert.deepEqual(pronouncer.prepare('café',80).sourceIds,[1,2]);
  assert.deepEqual(pronouncer.prepare('well-known',1).sourceIds,[1,2]);
});

test('混语、拼读、空候选和不完整映射均明确拒绝',()=>{
  const pronouncer=fixture();
  for(const word of ['a','AI','not_a_word','-bad','bad-',''])assert.throws(()=>pronouncer.prepare(word,1));
  for(const tag of [-1,65536,1.5,'1'])assert.throws(()=>pronouncer.prepare('read',tag));
  assert.throws(()=>fixture({mixlingual:{lookup:()=>[5]}}).prepare('live',1));
  assert.throws(()=>fixture({lexicon:{pronunciations:()=>[]}}).prepare('unknown',1));
  assert.throws(()=>fixture({mapping:{convert:()=>({status:0,ids:[1],truncated:true})}}).prepare('read',1));
});

test('有界大写词使用独立上下文选择且不能跳过混语',()=>{
  const single={pronunciations:()=>[{phones:'\x01\x02',groups:[[1,3]]}]};
  assert.deepEqual(fixture({lexicon:single}).prepare('NASA',3).sourceIds,[1,2]);
  assert.deepEqual(fixture().prepare('READ',21).sourceIds,[3,4]);
  assert.deepEqual(fixture({lexicon:single}).prepare('ABCDEFG',3).sourceIds,[1,2]);
  assert.deepEqual(fixture({lexicon:single}).prepare('ABCDEFGHIJK',3).sourceIds,[1,2]);
  assert.deepEqual(fixture().prepare('A'.repeat(127),21).sourceIds,[3,4]);
  assert.throws(()=>fixture().prepare('A'.repeat(128),21));
  assert.throws(()=>fixture({lexicon:single,mixlingual:{lookup:()=>[1]}}).prepare('NASA',3));
});
