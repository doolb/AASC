/** 句界专项输入和双生命周期参考的完整性边界。 */
import test from 'node:test';import assert from 'node:assert/strict';
import {buildSentenceScannerSamples} from '../sentence_scanner_samples.mjs';
import {parseSentenceScannerReference} from '../sentence_scanner_reference.mjs';
test('句界人工集合包含全BMP上下文、复杂符号及超500边界',()=>{
 const samples=buildSentenceScannerSamples();assert.equal(samples.length,214061);
 assert.ok(samples.includes('甲！\ud800'));assert.ok(samples.includes('\uffff . A'));assert.ok(samples.some(text=>text.length>1000));
 assert.ok(samples.every(text=>text.length<=1024&&!text.includes('\0')));
});
test('句界双路参考拒绝缺失变体、错序、越界和缺尾部',()=>{
 const raw='cases=1 variants=2\n0 0 1 0 0 0 0 0\n1 0 1 0 0 0 0 0\n';assert.equal(parseSentenceScannerReference(raw,1).length,2);
 for(const text of [raw.slice(0,-1),raw.replace('1 0 1 0 0 0 0 0','0 0 1 0 0 0 0 0'),raw.replace('0 0 1 0','0 0 1 501'),raw.replace('1 0 1 0 0 0 0 0\n','')])assert.throws(()=>parseSentenceScannerReference(text,1));
});
