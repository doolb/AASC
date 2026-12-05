import test from 'node:test';import assert from 'node:assert/strict';
import{createNativeCompoundFragment}from'../native_compound_fragment.mjs';
const create=result=>createNativeCompoundFragment({lookup:()=>result});
test('复合词模式1只取候选0，按原容量复制并区分空指针与空串',()=>{
  const model=create({status:0,outputs:[{phones:'abcd'},{phones:'different'}]});
  assert.deepEqual(model.prepare('read'),{status:0,phones:'abcd'});
  assert.deepEqual(model.prepare('read',1),{status:0,phones:''});assert.equal(model.prepare('read',4).phones,'abc');
  assert.deepEqual(create({status:1,outputs:[{phones:'abc'}]}).prepare('read'),{status:0,phones:'abc'});
  assert.deepEqual(create({status:0,outputs:[{phones:''}]}).prepare('read'),{status:0,phones:''});
  for(const outputs of [[],[{phones:null}]])assert.deepEqual(create({status:0,outputs}).prepare('read'),{status:1,phones:''});
});
test('复合词模式1只将原MISS转为未处理，其他错误保持并拒绝坏结果',()=>{
  for(const status of [-2147467259,-2147188713])assert.deepEqual(create({status}).prepare('read'),{status:status===-2147188713?1:status,phones:''});
  assert.deepEqual(create({status:0,outputs:[{status:-2147467259}]}).prepare('read'),{status:-2147467259,phones:''});
  for(const result of [null,{status:0},{status:2**32},{status:0,outputs:[{}]},{status:0,outputs:[{phones:'a\0b'}]},{status:0,outputs:[{phones:'a'.repeat(385)}]}])assert.throws(()=>create(result).prepare('read'));
  for(const word of ['','a b','123','a'.repeat(128)])assert.throws(()=>create({status:0,outputs:[]}).prepare(word));
  for(const capacity of [0,385,1.5])assert.throws(()=>create({status:0,outputs:[]}).prepare('read',capacity));
});
