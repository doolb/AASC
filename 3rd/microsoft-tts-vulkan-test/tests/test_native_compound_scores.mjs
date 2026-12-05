import test from 'node:test';import assert from 'node:assert/strict';import {createNativeCompoundScoreLookup,parseNativeCompoundScores,passesNativeCompoundScore} from '../native_compound_scores.mjs';
test('复合词评分核验完整查询、索引、数值及缓冲隔离',()=>{
  const bytes=Buffer.alloc(16);bytes.writeDoubleLE(1.25,0);bytes.writeDoubleLE(2.5,8);
  const trie={count:2,lookup:(text)=>text==='word'?{index:1,matched:4}:text==='bad'?{index:2,matched:3}:{index:0,matched:0}},scores=createNativeCompoundScoreLookup(trie,bytes);
  bytes.writeDoubleLE(99,8);assert.deepEqual(scores.lookup('word'),{status:0,score:2.5});assert.deepEqual(scores.lookup('none'),{status:1,score:null});
  assert.throws(()=>scores.lookup('bad'));assert.throws(()=>scores.lookup('Word'));assert.throws(()=>createNativeCompoundScoreLookup(trie,Buffer.alloc(1)));
  const nonfinite=Buffer.alloc(16);nonfinite.writeDoubleLE(Infinity,8);assert.throws(()=>createNativeCompoundScoreLookup(trie,nonfinite).lookup('word'));
  assert.throws(()=>parseNativeCompoundScores(Buffer.alloc(64)));
});
test('已评分候选只在查询成功且严格低于阈值时通过',()=>{
  assert.equal(passesNativeCompoundScore({status:0,score:1},2),true);assert.equal(passesNativeCompoundScore({status:0,score:2},2),false);
  assert.equal(passesNativeCompoundScore({status:1,score:null},2),false);assert.throws(()=>passesNativeCompoundScore({status:0,score:Infinity},2));assert.throws(()=>passesNativeCompoundScore({status:1,score:0},2));
});
