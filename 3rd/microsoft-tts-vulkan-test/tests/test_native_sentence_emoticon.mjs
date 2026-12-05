import {test} from 'node:test';import assert from 'node:assert/strict';import {matchNativeSentenceEmoticon} from '../native_sentence_emoticon.mjs';
test('受限表情识别支持常用汉字并拒绝其他字符',()=>{
  assert.equal(matchNativeSentenceEmoticon(':)'),2);assert.equal(matchNativeSentenceEmoticon(':-)'),3);
  assert.equal(matchNativeSentenceEmoticon('x:) ',1),2);assert.equal(matchNativeSentenceEmoticon('你好:)',2),2);assert.equal(matchNativeSentenceEmoticon(':)１！'),2);assert.equal(matchNativeSentenceEmoticon(':DＡ甲'),0);assert.equal(matchNativeSentenceEmoticon('://'),0);
  for(const [text,index] of [['',0],['你好😀',0],['a',1],['\0',0]])assert.throws(()=>matchNativeSentenceEmoticon(text,index));
});
