import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildNativeQuoteWordsFromText} from '../native_quote_text.mjs';
import {buildNativeQuoteRanges} from '../native_quote_ranges.mjs';

test('独立文本构造与原普通词及标点类别对范围生成等效',()=>{
  const patterns=[{left:40,right:41,flag:1},{left:34,right:34,flag:0}];
  const text=['(','你','好',')','"','世界','"'];
  const independent=buildNativeQuoteWordsFromText(text);
  const original=independent.map((word,index)=>index===0?word:{...word,kind:index%2});
  assert.deepEqual(buildNativeQuoteRanges(independent,patterns),buildNativeQuoteRanges(original,patterns));
  assert.deepEqual(buildNativeQuoteRanges(independent,patterns),[{start:1,end:4},{start:5,end:7}]);
});

test('独立范围文本拒绝空词、空链与零码元',()=>{
  for(const input of [[],[''],['a\0b'],[null],new Array(1024).fill('a')])assert.throws(()=>buildNativeQuoteWordsFromText(input));
});
