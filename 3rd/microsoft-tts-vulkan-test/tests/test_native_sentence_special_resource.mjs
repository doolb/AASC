import {test} from 'node:test';import assert from 'node:assert/strict';import {parseNativeSentenceSpecialResource,hashNativeSentenceSpecialEntries} from '../native_sentence_special_resource.mjs';
function fixture(groups){
  const words=groups.flat(),strings=words.map((word)=>Buffer.from(`${word}\0`,'utf16le')),header=Buffer.alloc(52+words.length*4);header.writeUInt32LE(12,0);
  for(let i=0;i<12;i++)header.writeUInt32LE(groups[i].length,4+i*4);
  let offset=0;strings.forEach((value,i)=>{header.writeUInt32LE(offset,52+i*4);offset+=value.length;});return Buffer.concat([header,...strings]);
}
test('句子特殊词资源校验组、偏移、终止符及排序',()=>{
  const groups=Array.from({length:12},()=>[]);groups[9]=['A','Ab','甲'];groups[11]=['x','yz'];const bytes=fixture(groups),result=parseNativeSentenceSpecialResource(bytes);
  assert.equal(hashNativeSentenceSpecialEntries(['A']),'abd5cc8cd5077ba4');assert.throws(()=>hashNativeSentenceSpecialEntries(['\ud800']));
  assert.deepEqual(result.entries,groups[9]);assert.deepEqual(result.alternatives,groups[11]);
  const odd=Buffer.from(bytes);odd.writeUInt32LE(1,52);assert.throws(()=>parseNativeSentenceSpecialResource(odd));
  const huge=Buffer.from(bytes);huge.writeUInt32LE(0xffffffff,40);assert.throws(()=>parseNativeSentenceSpecialResource(huge));
  assert.throws(()=>parseNativeSentenceSpecialResource(bytes.subarray(0,-2)));
  const unsorted=Array.from({length:12},()=>[]);unsorted[9]=['B','A'];assert.throws(()=>parseNativeSentenceSpecialResource(fixture(unsorted)));
  const surrogate=Array.from({length:12},()=>[]);surrogate[9]=['\ud800'];assert.throws(()=>parseNativeSentenceSpecialResource(fixture(surrogate)));
});
