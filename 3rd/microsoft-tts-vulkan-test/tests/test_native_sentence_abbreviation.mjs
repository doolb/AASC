import {test} from 'node:test';import assert from 'node:assert/strict';import {createNativeSentenceAbbreviation as create} from '../native_sentence_abbreviation.mjs';
const options={otherListsAbsent:true,language:2052,unicodeVowel:null};
test('原点号缩写保持大写标记、数值前缀和混合小写无元音肯定分支',()=>{
 const encoder=create(options);for(const text of ['A.B.','1A.B.','12.34A.B.'])assert.deepEqual(encoder.prepare(text),{matched:true,caps:true});
 for(const text of ['a.b.','b.c.','B.a.','B.c.','BBb'])assert.deepEqual(encoder.prepare(text),{matched:true,caps:false});
 for(const text of ['A.','ABC.','12A.'])assert.deepEqual(encoder.prepare(text),{matched:false,caps:false});
 assert.equal(encoder.prepare('A.'.repeat(64)).matched,false);
});
test('Unicode元音必须显式提供，未知语言或额外词表不能默认为已覆盖',()=>{
 assert.throws(()=>create({otherListsAbsent:true,language:2052}));assert.throws(()=>create({...options,language:1033}));assert.throws(()=>create({...options,otherListsAbsent:false}));
 assert.equal(create(options).prepare('B.é.').matched,true);
 assert.equal(create(options).prepare('Bāb').matched,true);
 const calls=[];assert.equal(create({...options,unicodeVowel:code=>{calls.push(code);return true;}}).prepare('Bāb').matched,false);assert.deepEqual(calls,[0x101]);
 assert.throws(()=>create({...options,unicodeVowel:()=>1}).prepare('Bāb'));
});
