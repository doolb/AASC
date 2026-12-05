import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeCompoundCandidate } from '../native_compound_candidate.mjs';
test('候选保留原词尾缓存和模式优先级，评分每次执行且门限严格',()=>{
  let called=0,scoreCalls=0;
  const candidate=createNativeCompoundCandidate({lookup:word=>{called++;return{status:word==='cat'?0:1};},scores:{lookup:()=>{scoreCalls++;return{status:0,score:scoreCalls===1?0.5:0.97};}},suffixes:[['er'],[]]});
  const first=candidate.check('cater',[0,0,0],1);assert.equal(first.status,1);assert.equal(first.score,0.5);assert.deepEqual(first.after,[1,0,3]);
  assert.equal(candidate.check('cater',first.after,2,0.5).status,0);assert.equal(scoreCalls,1);
  const repeated=candidate.check('cater',first.after,1,0.5);assert.equal(repeated.status,0);assert.equal(repeated.score,0.5);assert.equal(called,2);assert.equal(scoreCalls,2);
  assert.equal(candidate.check('cater',first.after,0).status,0);
});
test('候选区分缓存、排除词、长度限制及查询和评分错误',()=>{
  const candidate=createNativeCompoundCandidate({lookup:()=>{throw new Error('不应查询');},excluded:['cats']});
  assert.deepEqual(candidate.check('CATS').after,[0,0,1]);assert.equal(candidate.check('x'.repeat(17)).queries.length,0);
  assert.equal(candidate.check('',[0,0,0]).status,1);assert.equal(candidate.check('cat',[0,0,2]).status,1);
  assert.equal(candidate.check('cat',[0,0,4]).status,0);
  const error=createNativeCompoundCandidate({lookup:()=>({status:-2147467259}),suffixes:[['s'],['s']]});
  assert.deepEqual(error.check('cats').after,[0,0,1]);assert.equal(error.check('cats').queries.length,1);
  const scoring=createNativeCompoundCandidate({lookup:()=>({status:0}),scores:{lookup:()=>({status:-2147467259})}});
  const result=scoring.check('cat',[0,0,0],0,0.42);assert.equal(result.status,0);assert.deepEqual(result.after,[0,0,2]);assert.equal(result.score,0.42);
  assert.throws(()=>candidate.check('你好'));assert.throws(()=>candidate.check('cat',[0,0,-1]));assert.throws(()=>createNativeCompoundCandidate({lookup:()=>({status:0}),suffixes:[[]]}));
});
