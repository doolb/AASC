import {test} from 'node:test';import assert from 'node:assert/strict';import {parseNativeSpellout,createNativeSpelloutConverter} from '../native_spellout.mjs';
function fixture(){
  const bytes=Buffer.alloc(48);bytes.writeUInt32LE(2,0);
  bytes.writeUInt32LE(65,4);bytes.writeUInt32LE(0,12);bytes.writeUInt32LE(2,16);
  bytes.writeUInt32LE(66,20);bytes.writeUInt32LE(0,28);bytes.writeUInt32LE(8,32);
  for(const [i,value] of [0,2,3,0,4,0].entries())bytes.writeUInt16LE(value,36+i*2);
  return bytes;
}
test('拼读表校验原记录顺序、偏移和终止符并隔离外部修改',()=>{
  const bytes=fixture(),model=parseNativeSpellout(bytes);assert.equal(model.size,2);assert.deepEqual(model.lookup('A'),[2,3]);
  bytes.fill(0);const first=model.lookup('A');first[0]=99;assert.deepEqual(model.lookup('A'),[2,3]);assert.deepEqual(model.lookup('B'),[4]);
  for(const letter of ['C','a','AB','',null])assert.throws(()=>model.lookup(letter));
  const lower=fixture();lower.writeUInt32LE(97,20);assert.deepEqual(parseNativeSpellout(lower).lookup('a'),[4]);
  const badOrder=fixture();badOrder.writeUInt32LE(65,20);assert.throws(()=>parseNativeSpellout(badOrder));
  const badOffset=fixture();badOffset.writeUInt32LE(3,16);assert.throws(()=>parseNativeSpellout(badOffset));
  const noTerminator=fixture();noTerminator.writeUInt16LE(4,46);assert.throws(()=>parseNativeSpellout(noTerminator));
  const badFlags=fixture();badFlags.writeUInt16LE(2,8);assert.throws(()=>parseNativeSpellout(badFlags));
});

test('拼读器跳过未知项并保留容量不足时的分隔符前缀',()=>{
  const model=parseNativeSpellout(fixture()),convert=createNativeSpelloutConverter(model,1);
  assert.deepEqual(convert.convert('AB'),{status:0,ids:[2,3,1,4]});
  assert.deepEqual(convert.convert('AXB'),{status:0,ids:[2,3,1,4]});
  assert.deepEqual(convert.convert('A\0B'),{status:0,ids:[2,3]});
  assert.deepEqual(convert.convert('X',0),{status:0,ids:[]});
  assert.deepEqual(convert.convert('A',0),{status:0x80070057,ids:[]});
  assert.deepEqual(convert.convert('A',2),{status:0,ids:[]});
  assert.deepEqual(convert.convert('AB',4),{status:0,ids:[2,3,1]});
  assert.deepEqual(convert.convert('AB',5),{status:0,ids:[2,3,1,4]});
  const empty=createNativeSpelloutConverter({hasCode:(code)=>code===65,lookupCode:()=>[]},1);
  assert.deepEqual(empty.convert('A',0),{status:0x80070057,ids:[]});
  assert.deepEqual(empty.convert('A',1),{status:0,ids:[]});
  assert.deepEqual(empty.convert('X',0),{status:0,ids:[]});
  for(const capacity of [-1,386,1.5])assert.throws(()=>convert.convert('A',capacity));
});
