/** 人工输入与完整参考格式的边界验证。 */
import test from 'node:test';import assert from 'node:assert/strict';
import {buildSentenceAbbreviationSamples,encodeSentenceAbbreviationSamples} from '../sentence_abbreviation_samples.mjs';
import {parseSentenceAbbreviationReference} from '../sentence_abbreviation_reference.mjs';
test('共享缩写人工输入包含完整BMP双上下文及容量边界',()=>{
 const words=buildSentenceAbbreviationSamples();assert.equal(words.length,150692);
 assert.equal(words.at(-1).length,500);assert.equal(words[0],'');assert.ok(words.includes('B.\uffff.'));assert.ok(words.includes('\ud800.A.'));
 assert.equal(encodeSentenceAbbreviationSamples(['','A.']),'2\n-\n0041002e\n');
 for(const words of [[],['\0'],['a'.repeat(501)]])assert.throws(()=>encodeSentenceAbbreviationSamples(words));
});
test('真实缩写参考拒绝缺行、顺序和非法标志',()=>{
 assert.deepEqual(parseSentenceAbbreviationReference('cases=2\n0 0 0\n1 1 0\n',2),[{matched:false,caps:false},{matched:true,caps:false}]);
 for(const raw of ['cases=2\n0 0 0\n','cases=2\n0 0 0\n2 1 0\n','cases=2\n0 0 0\n1 2 0\n','cases=2\n0 0 0\n1 1 0'])assert.throws(()=>parseSentenceAbbreviationReference(raw,2));
});
