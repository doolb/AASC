import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectNativeInitialSilence} from '../native_initial_silence.mjs';
const word=(kind,text,pronPointer,skip=0,language=2052)=>({kind,text,pronPointer,skip,language,specialFlag:0});
const state={ready:0,pending:0};
const config=(value)=>({values:[0,0,0,0,0,0,0,value],start:100});
test('首静音位置受原入口跳过、读音指针、语言及配置约束',()=>{
  const words=[word(1,'"',0),word(0,'你好',1),word(0,'世界',1)];
  assert.equal(selectNativeInitialSilence(words,config(350),0,state),1);
  assert.equal(selectNativeInitialSilence(words,config(0),0,state),null);
  assert.equal(selectNativeInitialSilence([word(0,'甲',1,1),word(0,'乙',1,0,0)],config(350),0,state),null);
});
test('首静音投影拒绝非空辅助链、已有静音及特殊标志',()=>{
  const good=word(0,'甲',1);
  assert.throws(()=>selectNativeInitialSilence([good],config(1),1,state));
  assert.throws(()=>selectNativeInitialSilence([good],config(1),0,{ready:1,pending:0}));
  assert.throws(()=>selectNativeInitialSilence([{...good,kind:3}],config(1),0,state));
  assert.equal(selectNativeInitialSilence([{...good,specialFlag:1}],config(1),0,state),0);
  assert.equal(selectNativeInitialSilence([{...good,specialFlag:1}],{...config(1),start:0},0,state),null);
  assert.equal(selectNativeInitialSilence([good],{...config(1),start:0},0,state),0);
});
