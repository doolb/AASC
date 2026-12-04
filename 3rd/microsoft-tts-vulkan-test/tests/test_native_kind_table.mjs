import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseNativeKindTable} from '../native_kind_table.mjs';
function fixture(){
  const b=Buffer.alloc(96);b.writeUInt32LE(96,0);b.writeUInt32LE(1,4);b.writeUInt32LE(2,8);b.writeUInt32LE(20,12);b.writeUInt32LE(24,16);
  b.writeUInt32LE(1,24);b.writeUInt32LE(56,28);b.writeUInt32LE(1,32);b.writeUInt32LE(64,36);
  b.writeUInt32LE(1,40);b.writeUInt32LE(60,44);b.writeUInt32LE(1,48);b.writeUInt32LE(80,52);
  b.writeUInt16LE(1,56);b.writeUInt16LE(65,58);b.writeUInt16LE(1,60);b.writeUInt16LE(97,62);return b;
}
test('一级键按UTF16码元和长度查找，且隔离资源缓冲区',()=>{
  const b=fixture(),t=parseNativeKindTable(b);b.fill(0);
  assert.equal(t.count,2);assert.equal(t.lookup('A'),0);assert.equal(t.lookup('a'),1);
  for(const word of ['', 'AA', 'aa', 'b', '\uffff'])assert.equal(t.lookup(word),-1);
  assert.throws(()=>t.lookup('A\0'));assert.throws(()=>t.keyAt(2));
});
test('一级键拒绝损坏长度、区段、顺序和空码元',()=>{
  for(const change of [b=>b.writeUInt32LE(95,0),b=>b.writeUInt32LE(200,28),b=>b.writeUInt32LE(90,36),
    b=>b.writeUInt16LE(98,58),b=>b.writeUInt16LE(0,58),b=>b.writeUInt32LE(0,32)]){
    const b=fixture();change(b);assert.throws(()=>parseNativeKindTable(b));
  }
});
function rulesFixture(){
  const b=Buffer.alloc(120);b.writeUInt32LE(120,0);b.writeUInt32LE(1,4);b.writeUInt32LE(1,8);b.writeUInt32LE(20,12);b.writeUInt32LE(24,16);b.writeUInt32LE(1,20);
  b.writeUInt32LE(1,24);b.writeUInt32LE(40,28);b.writeUInt32LE(2,32);b.writeUInt32LE(48,36);b.writeUInt16LE(1,40);b.writeUInt16LE(63,42);
  b.writeUInt32LE(5,52);b.writeUInt32LE(2,56);b.writeUInt32LE(80,60);b.writeUInt32LE(8,68);
  b.writeUInt32LE(6,84);b.writeUInt32LE(1,88);b.writeUInt32LE(112,92);b.writeUInt32LE(15,100);b.writeUInt32LE(1,104);b.writeUInt32LE(116,108);
  b.writeUInt16LE(1,112);b.writeUInt16LE(97,114);b.writeUInt16LE(1,116);b.writeUInt16LE(98,118);return b;
}
test('候选规则按顺序短路，同一属性只读取一次',()=>{
  const table=parseNativeKindTable(rulesFixture());let reads=0;
  assert.deepEqual(table.findRule(0,()=>{reads++;return 'a';}),{index:0,value:5});assert.equal(reads,1);
  assert.deepEqual(table.findRule(0,()=> 'b'),{index:1,value:8});
  const bad=rulesFixture();bad.writeUInt32LE(2,80);assert.throws(()=>parseNativeKindTable(bad));
});
