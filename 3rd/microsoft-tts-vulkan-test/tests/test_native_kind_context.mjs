import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getNativeKindNeighbors,getNativeKindNeighborPos} from '../native_kind_context.mjs';
import {classifyNativeKindCurrent,classifyNativeKindChain} from '../native_kind_current.mjs';
test('直接邻词属性按当前词索引和边界返回文本',()=>{
  const words=[{text:'甲'},{text:'“'},{text:'乙'}];
  assert.deepEqual(getNativeKindNeighbors(words,0),{12:'',13:'“'});
  assert.deepEqual(getNativeKindNeighbors(words,1),{12:'甲',13:'乙'});
  assert.deepEqual(getNativeKindNeighbors(words,2),{12:'“',13:''});
  assert.throws(()=>getNativeKindNeighbors(words,3));assert.throws(()=>getNativeKindNeighbors([{text:''}],0));
});
test('当前词类别写回遵守未命中、子类8和普通结果',()=>{
  const word={text:'甲',kind:0,subtype:4},provider=()=>'';
  assert.deepEqual(classifyNativeKindCurrent({attributeCount:20,lookup:()=>-1,findRule:()=>{throw Error('unexpected');}},word,provider),{status:1,kind:0,subtype:4});
  assert.deepEqual(classifyNativeKindCurrent({attributeCount:20,lookup:()=>0,findRule:()=>null},word,provider),{status:0,kind:0,subtype:8});
  assert.deepEqual(classifyNativeKindCurrent({attributeCount:20,lookup:()=>0,findRule:()=>({value:8})},word,provider),{status:0,kind:0,subtype:8});
  assert.deepEqual(classifyNativeKindCurrent({attributeCount:20,lookup:()=>0,findRule:()=>({value:2})},word,provider),{status:0,kind:1,subtype:2});
});

test('邻词性名称使用原编号与边界默认值，未知编号拒绝',()=>{
  const definitions={defaultTag:2,attributes:[{name:'A'},{name:'B'},{name:'unknown'}]},words=[{text:'甲',tag:0},{text:'乙',tag:1}];
  assert.deepEqual(getNativeKindNeighborPos(words,0,definitions),{16:'unknown',17:'B'});
  assert.deepEqual(getNativeKindNeighborPos(words,1,definitions),{16:'A',17:'unknown'});
  assert.throws(()=>getNativeKindNeighborPos([{text:'甲',tag:9},{text:'乙',tag:1}],1,definitions));
  assert.throws(()=>getNativeKindNeighborPos([{text:'甲'},{text:'乙',tag:1}],1,definitions));
});

test('分类规则最后槽位使用原固定值，不读取同编号上下文',()=>{
  const word={text:'甲',kind:0,subtype:8},seen=[];
  const table={attributeCount:20,lookup:()=>0,findRule:(_key,provider)=>{seen.push(provider(19),provider(18));return null;}};
  classifyNativeKindCurrent(table,word,(id)=>{assert.equal(id,18);return '上下文';});
  assert.deepEqual(seen,['W','上下文']);
  assert.throws(()=>classifyNativeKindCurrent({...table,attributeCount:0},word,()=>''));
});

test('非默认子类仅联动类别0直接前词，输入保持不变',()=>{
  const words=[{text:'甲',kind:0,subtype:8},{text:'，',kind:0,subtype:8},{text:'乙',kind:0,subtype:8}],provider=()=>'';
  const table={attributeCount:20,lookup:()=>0,findRule:()=>({value:2})};
  assert.deepEqual(classifyNativeKindChain(table,words,1,provider),{status:0,words:[{kind:0,subtype:2},{kind:1,subtype:2},{kind:0,subtype:8}]});
  assert.equal(words[0].subtype,8);
  assert.equal(classifyNativeKindChain({...table,findRule:()=>null},[{...words[1],kind:4}],0,provider).words[0].kind,4);
  assert.equal(classifyNativeKindChain(table,[{...words[1],kind:4}],0,provider).words[0].kind,1);
  assert.equal(classifyNativeKindChain(table,[{...words[0],kind:1},words[1]],1,provider).words[0].subtype,8);
  assert.equal(classifyNativeKindChain({...table,findRule:()=>null},words,1,provider).words[0].subtype,8);
  assert.deepEqual(classifyNativeKindChain({...table,lookup:()=>-1},words,1,provider).words,words.map(({kind,subtype})=>({kind,subtype})));
});
