import {test} from 'node:test';import assert from 'node:assert/strict';import {matchNativeSentenceEmoticon} from '../native_sentence_emoticon.mjs';
test('表情识别按旧字符类支持汉字和Unicode边界，拒绝错误位置',()=>{
  assert.equal(matchNativeSentenceEmoticon(':)'),2);assert.equal(matchNativeSentenceEmoticon(':-)'),3);
  assert.equal(matchNativeSentenceEmoticon('x:) ',1),2);assert.equal(matchNativeSentenceEmoticon('你好:)',2),2);assert.equal(matchNativeSentenceEmoticon(':)１！'),2);assert.equal(matchNativeSentenceEmoticon(':DＡ甲'),0);assert.equal(matchNativeSentenceEmoticon('://'),0);
  assert.equal(matchNativeSentenceEmoticon('你好😀'),0);assert.equal(matchNativeSentenceEmoticon(':Déa'),0);assert.equal(matchNativeSentenceEmoticon(':D\u0220a'),2);
  for(const [text,index] of [['',0],['a',1],['\0',0]])assert.throws(()=>matchNativeSentenceEmoticon(text,index));
});
