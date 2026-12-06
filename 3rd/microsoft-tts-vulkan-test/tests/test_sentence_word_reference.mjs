/** 真实词内参考完整性与人工容量边界，测试不依赖本机模型。 */
import test from 'node:test';import assert from 'node:assert/strict';
import {buildSentenceWordSamples} from '../sentence_word_samples.mjs';
import {parseSentenceWordReference} from '../sentence_word_reference.mjs';
test('词内人工样本覆盖所有既有缩写输入和容量边界',()=>{
 const words=buildSentenceWordSamples();assert.equal(words.length,184080);assert.ok(words.includes("don't"));assert.ok(words.some(text=>text.length===500));
 assert.ok(words.every(text=>text.length<=500&&!text.includes('\0')));
});
test('词内参考严格核验顺序、字段、范围及尾部',()=>{
 assert.deepEqual(parseSentenceWordReference('cases=1\n0 0 3 0 1 1 0 1 1 0\n',1),[{status:0,type:3,start:0,length:1,attribute:1,flags:0,end:1,upper:1,lower:0}]);
 for(const raw of ['cases=1\n','cases=1\n1 0 3 0 1 1 0 1 1 0\n','cases=1\n0 0 3 0 1 1 0 1 2 0\n','cases=1\n0 0 3 0 1 1 0 501 1 0\n','cases=1\n0 0 3 0 1 1 0 1 1 0'])assert.throws(()=>parseSentenceWordReference(raw,1));
});
