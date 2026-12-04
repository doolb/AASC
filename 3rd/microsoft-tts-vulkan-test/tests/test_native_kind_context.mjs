import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindNeighbors} from '../native_kind_context.mjs';
import {classifyNativeKindCurrent} from '../native_kind_current.mjs';
test('直接邻词属性按当前词索引和边界返回文本',()=>{
  const words=[{text:'甲'},{text:'“'},{text:'乙'}];
  assert.deepEqual(getNativeKindNeighbors(words,0),{12:'',13:'“'});
  assert.deepEqual(getNativeKindNeighbors(words,1),{12:'甲',13:'乙'});
  assert.deepEqual(getNativeKindNeighbors(words,2),{12:'“',13:''});
  assert.throws(()=>getNativeKindNeighbors(words,3));assert.throws(()=>getNativeKindNeighbors([{text:''}],0));
});
test('当前词类别写回遵守未命中、子类8和普通结果',()=>{
  const word={text:'甲',kind:0,subtype:4},provider=()=>'';
  assert.deepEqual(classifyNativeKindCurrent({lookup:()=>-1,findRule:()=>{throw Error('unexpected');}},word,provider),{status:1,kind:0,subtype:4});
  assert.deepEqual(classifyNativeKindCurrent({lookup:()=>0,findRule:()=>null},word,provider),{status:0,kind:0,subtype:8});
  assert.deepEqual(classifyNativeKindCurrent({lookup:()=>0,findRule:()=>({value:8})},word,provider),{status:0,kind:0,subtype:8});
  assert.deepEqual(classifyNativeKindCurrent({lookup:()=>0,findRule:()=>({value:2})},word,provider),{status:0,kind:1,subtype:2});
});
