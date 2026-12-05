import {test} from 'node:test';import assert from 'node:assert/strict';import {parseNativeSpellout} from '../native_spellout.mjs';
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
  const badOrder=fixture();badOrder.writeUInt32LE(65,20);assert.throws(()=>parseNativeSpellout(badOrder));
  const badOffset=fixture();badOffset.writeUInt32LE(3,16);assert.throws(()=>parseNativeSpellout(badOffset));
  const noTerminator=fixture();noTerminator.writeUInt16LE(4,46);assert.throws(()=>parseNativeSpellout(noTerminator));
  const badFlags=fixture();badFlags.writeUInt16LE(2,8);assert.throws(()=>parseNativeSpellout(badFlags));
});
