import {test} from 'node:test';import assert from 'node:assert/strict';import {matchNativeSentenceEmoticon} from '../native_sentence_emoticon.mjs';
test('ASCII表情识别返回原长度并拒绝非ASCII入口',()=>{
  assert.equal(matchNativeSentenceEmoticon(':)'),2);assert.equal(matchNativeSentenceEmoticon(':-)'),3);
  assert.equal(matchNativeSentenceEmoticon('x:) ',1),2);assert.equal(matchNativeSentenceEmoticon('://'),0);
  for(const [text,index] of [['',0],['你好',0],['a',1],['\0',0]])assert.throws(()=>matchNativeSentenceEmoticon(text,index));
});
