import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNativeQuoteRanges as build,parseNativeQuotePatterns as parse } from '../native_quote_ranges.mjs';
const p=[{left:34,right:34,flag:0},{left:40,right:41,flag:1},{left:91,right:93,flag:1}];
const words=(text)=>Array.from(text,(char)=>({kind:1,text:char}));
test('成对符号支持嵌套、交叉时丢弃未闭合上层',()=>{
  assert.deepEqual(build(words('"(x)"'),p),[{start:1,end:3},{start:0,end:4}]);
  assert.deepEqual(build(words('([)]'),p),[{start:0,end:2}]);
  assert.deepEqual(build([{kind:3,text:'"'},...words('"x"')],p),[{start:1,end:3}]);
});

test('语言资源表按布局与原匹配约束校验',()=>{
  const bytes=Buffer.alloc(8+16);bytes.writeUInt32LE(2052);bytes.writeUInt32LE(2,4);
  bytes.writeUInt16LE(34,8);bytes.writeUInt16LE(34,10);bytes.writeUInt16LE(40,16);bytes.writeUInt16LE(41,18);bytes.writeUInt32LE(1,20);
  assert.deepEqual(parse(bytes,2052),[{left:34,right:34,flag:0},{left:40,right:41,flag:1}]);
  const invalid=Buffer.from(bytes);invalid.writeUInt16LE(34,18);assert.throws(()=>parse(invalid,2052));
  assert.throws(()=>parse(bytes.subarray(0,-1),2052));assert.throws(()=>parse(bytes,1033));
});
