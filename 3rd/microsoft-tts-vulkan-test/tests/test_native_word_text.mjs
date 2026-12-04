import {test} from 'node:test';
import assert from 'node:assert/strict';
import {transformNativeWordText} from '../native_word_text.mjs';
import {buildNativePostOrigin} from '../native_post_origin.mjs';

test('原普通词按限定表合成字母、展开连字并转换引号',()=>{
  assert.equal(transformNativeWordText('“A\u0301 ﬃ ’\u00ad”'),'"Á ffi \'"');
  assert.equal(transformNativeWordText('O\u0301 X\u0301'),'O\u0301 X\u0301');
});

test('原普通词变换保留来源跨度并拒绝未验证分支',()=>{
  const make=(text,type=0)=>[{type,text,category:type?'scope':'',tag:65535,start:0,length:text.length}];
  assert.deepEqual(buildNativePostOrigin('“',make('“')),[{text:'"',kind:0,tag:65535,start:0,sourceLength:1,hasAttribute:false}]);
  assert.throws(()=>buildNativePostOrigin('“',make('“',1)));
  assert.throws(()=>buildNativePostOrigin('1“',make('1“')));
  assert.throws(()=>buildNativePostOrigin('\u00ad',make('\u00ad')));
});
