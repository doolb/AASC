import {test} from 'node:test';import assert from 'node:assert/strict';import {parseSentenceUnicodeReference as parse} from '../sentence_unicode_reference.mjs';
const raw=()=>`records=2 hash=0123456789abcdef guid=${'a'.repeat(32)} cases=65536\n1${'0'.repeat(65534)}3\n`;
test('全码元Unicode参考保持存在与元音位，并拒绝缺记录或矛盾值',()=>{
 const value=parse(raw());assert.equal(value.count,2);assert.equal(value.valueAt(0),1);assert.equal(value.valueAt(65535),3);assert.throws(()=>value.valueAt(65536));
 for(const r of [raw().slice(0,-1),raw().replace('records=2','records=65537'),raw().replace('cases=65536','cases=65535'),raw().replace(/\n1/u,'\n2'),raw()+'\n'])assert.throws(()=>parse(r));
});
