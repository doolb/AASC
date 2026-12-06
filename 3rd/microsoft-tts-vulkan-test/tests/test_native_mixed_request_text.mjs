import{test}from'node:test';import assert from'node:assert/strict';import{isNativeMixedContextText}from'../native_mixed_request_text.mjs';
test('混语单句允许词内缩合、普通标点、数值和横向空白',()=>{
 for(const text of['你好，OpenAI。',"Don't stop, we're testing version 3.5.",'I bought 12 apples for $3.50.','Hello  world，测试。','CPU和GPU完成25%。',"we’re ready，继续。",'Hello\tworld','English １２３。'])assert.equal(isNativeMixedContextText(text),true,text);
});
test('混语入口排除缩写句点、多句、换行、引号和未恢复连字符词',()=>{
 for(const text of['你好','123',null,'Dr. Smith','one. Two','hello。世界','hello!!','hello\nworld',"'hello'",'hello "world"','state-of-the-art','hello 😀','a'.repeat(128)])assert.equal(isNativeMixedContextText(text),false,String(text));
});
