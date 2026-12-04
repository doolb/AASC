import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isNativeSentenceSpace} from '../native_sentence_space.mjs';
test('句子扫描空白覆盖原控制符及特殊空格，拒绝非法码元',()=>{
  for(const code of [1,31,32,127,159,160,0x200b,0x2060,0x2420,0x2422,0x2424,0x3000])assert.equal(isNativeSentenceSpace(code),true);
  for(const code of [0,65,0x4e00,0x2421,0xfeff])assert.equal(isNativeSentenceSpace(code),false);
  for(const code of [-1,65536,1.5,null])assert.throws(()=>isNativeSentenceSpace(code));
});
