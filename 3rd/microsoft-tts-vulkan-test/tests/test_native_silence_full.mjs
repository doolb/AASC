import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativeSilenceFull as apply } from '../native_silence_full.mjs';
const source={id:0,owner:-1,kind:0,state:4,level:1,duration:0,linked:0,skip:0,pronPointer:1,language:2052,marker:0,text:'7532'};
const event={source:0,hasMarker:false,word:{explicitDuration:0,level:1,overrideFlag:0,hasAttribute:false,parent:'none'},
  config:{durations:[0,250],scalePercent:100,overrideDuration:200},result:250,following:[]};
test('按源词和时长插入关联静音词，输入保持不变',()=>{
  const output=apply([source],[event]);
  assert.deepEqual(output,[{...source,linked:1},{id:-1,owner:0,kind:3,state:4,level:1,duration:250,linked:0,skip:1,pronPointer:1,language:2052,marker:0,text:'0020'}]);
  assert.equal(source.linked,0);
});
test('拒绝既有链接、未匹配源词和原时长不一致',()=>{
  assert.throws(()=>apply([{...source,linked:1}],[event]));
  assert.throws(()=>apply([source],[{...event,source:1}]));
  assert.throws(()=>apply([source],[{...event,result:200}]));
  assert.throws(()=>apply([source],[]));
});
