import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNativeSilenceEvents } from '../native_silence_events.mjs';
const input={explicitDuration:0,overrideFlag:0,hasAttribute:false,parent:'none',pronNonempty:true,special:false};
test('从入口状态构造事件，跳过无读音普通词并保留第一个有效后续词',()=>{
  const words=[{kind:0,skip:0,pronPointer:1,language:2052,level:1,linked:0,input},
    {kind:0,skip:0,pronPointer:0,language:2052,level:0,linked:0,input:{...input,pronNonempty:false}},
    {kind:1,skip:0,pronPointer:0,language:2052,level:0,linked:0,input:{...input,pronNonempty:false,special:true}}];
  const events=buildNativeSilenceEvents(words,{durations:[0,250],scalePercent:100,overrideDuration:200});
  assert.equal(events.length,1);assert.equal(events[0].result,250);
  assert.deepEqual(events[0].following,[{kind:1,hasPron:false,special:true}]);
  assert.throws(()=>buildNativeSilenceEvents([{...words[0],linked:1}],null));
});
