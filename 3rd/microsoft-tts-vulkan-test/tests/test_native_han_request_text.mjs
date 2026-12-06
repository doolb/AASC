import{test}from'node:test';import assert from'node:assert/strict';
import{isNativeHanContextText,isNativeNormalizedHanText}from'../native_han_request_text.mjs';
test('普通中文和数字入口区分文本类别，保留小数及全角数字',()=>{
 for(const text of['你好','你好，世界。','很难，行不行？'])assert.equal(isNativeHanContextText(text),true);
 for(const text of['123','价格是12.5元。','第123次测试。','现在是12:30。','完成25%。','温度-3.5度。','１２３','3/4'])assert.equal(isNativeNormalizedHanText(text),true,text);
 assert.equal(isNativeNormalizedHanText('你好'),false);assert.equal(isNativeHanContextText('123'),false);
});
test('数字入口不把多句、坏小数和结构化内容当单段处理',()=>{
 for(const text of['','1。2','1.你好','你好1.世界','1..2','1!!','<speak>123</speak>','123 OpenAI','1😀',null,'1'.repeat(128)])assert.equal(isNativeNormalizedHanText(text),false,String(text));
});
