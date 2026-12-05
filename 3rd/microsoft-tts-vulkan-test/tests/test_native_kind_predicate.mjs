import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyNativeKindPredicate as apply} from '../native_kind_predicate.mjs';
test('原谓词保留包含方向、空串与整数位语义',()=>{
  assert.equal(apply(1,-1,0xffffffff),true);assert.equal(apply(1,-1,0),false);
  assert.equal(apply(9,'foobar','bar'),true);assert.equal(apply(9,'foobar',''),false);
  assert.equal(apply(10,'bar','foobar'),true);assert.equal(apply(10,'','foobar'),false);
  assert.equal(apply(12,'Hello','he'),true);assert.equal(apply(13,'Hello','ELL'),true);
  assert.equal(apply(6,'中文','中文'),true);assert.equal(apply(15,'甲','乙'),true);
});
test('原星号只扫描词内且遇斜线停止',()=>{
  assert.equal(apply(20,'ab/c','a*'),true);assert.equal(apply(20,'x ab/c','a*'),true);
  assert.equal(apply(20,'Ax','a*'),false);assert.equal(apply(20,'','*'),false);
});
test('谓词拒绝未知运算、类型错误和未经验证的非ASCII大小写',()=>{
  assert.equal(apply(11,'中文','中文'),true);assert.equal(apply(11,'中文','甲'),false);assert.equal(apply(11,'甲文','乙文'),false);assert.throws(()=>apply(11,'é','É'));assert.throws(()=>apply(11,'a',3));
  assert.throws(()=>apply(1,0x100000000,0));assert.throws(()=>apply(6,'a\0','a'));assert.throws(()=>apply(99,'a','a'));
});

test('FCS新增谓词保留有符号关系、前后缀和反向包含',()=>{
 assert.equal(apply(5,0xffffffff,0),false);assert.equal(apply(2,0xffffffff,0),true);assert.equal(apply(3,0xffffffff,-1),true);assert.equal(apply(4,0,0xffffffff),true);
 assert.equal(apply(7,'hello','he'),true);assert.equal(apply(7,'he','hello'),false);assert.equal(apply(8,'中文','文'),true);
 assert.equal(apply(14,'ELL','hello'),true);assert.equal(apply(14,'','hello'),false);assert.equal(apply(21,'Hello','LLO'),true);assert.equal(apply(21,'中文','文'),true);
 assert.throws(()=>apply(5,0x100000000,0));
});
