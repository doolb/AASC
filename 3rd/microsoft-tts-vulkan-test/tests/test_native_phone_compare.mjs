import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativePhoneComparator} from '../native_phone_compare.mjs';
const comparator=()=>createNativePhoneComparator(new Map([[1,0],[2,0],[3,0x10000000],[4,0x20000000],[5,0x40000000],[6,0x40000000],[7,0x80000000]]));
test('原音素比较独立跳过两种重音且保留任意音节边界等价',()=>{
 const c=comparator();assert.equal(c.matches([3,1,4,5,2,3],[1,6,2]),true);assert.equal(c.matches([1,5,2],[1,6,2],true),true);
 assert.equal(c.matches([3,1],[1],true),false);assert.equal(c.matches([7,1],[1]),false);assert.equal(c.matches([1,2],[2,1]),false);
 assert.equal(c.matches([1,5],[1]),false);assert.equal(c.matches([1],[1,6]),false);
});
test('音素比较正确处理空串、只含重音和无效输入，并隔离属性表',()=>{
 const c=comparator();assert.equal(c.matches([],[]),true);assert.equal(c.matches([3,4],[]),true);assert.equal(c.matches([],[3,4]),true);assert.equal(c.matches([3],[],true),false);
 for(const ids of [[0],[8],[-1],Array(385).fill(1)])assert.throws(()=>c.matches(ids,[]));assert.throws(()=>c.matches([],[],1));
 const flags=new Map([[1,0]]),copy=createNativePhoneComparator(flags);flags.delete(1);assert.equal(copy.matches([1],[1]),true);
});
