import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNativePunctuationSilence as apply } from '../native_punctuation_silence.mjs';
const p=(kind,subtype,hasPron)=>({kind,subtype,skip:0,special:0,attributeType:kind===0?0:-1,guardA:0,guardB:0,hasPron,state:2,level:0,marker:0,stateLocked:0});
const common={explicitDuration:0,overrideFlag:0,hasAttribute:false,parent:'none',special:false,boundaryLocked:0};
const word=(id,kind,state,level,marker,boundary,strength)=>({id,owner:-1,kind,state,level,duration:0,linked:0,skip:0,pronPointer:kind===0?1:0,language:2052,marker,text:kind===0?'7532':'002c',input:{...common,pronNonempty:kind===0,boundary,strength}});
test('组合标点、句尾和边界生成静音词，拒绝中间状态不一致',()=>{
  const punctuation=[p(0,-1,1),p(1,1,0),p(0,-1,1),p(1,4,0)];
  const end=[{kind:0,skip:0,pronPointer:1,state:4,level:6,boundary:0,boundaryLocked:0,stateLocked:0},
    {kind:1,skip:0,pronPointer:0,state:2,level:0,boundary:0,boundaryLocked:0,stateLocked:0},
    {kind:0,skip:0,pronPointer:1,state:5,level:7,boundary:0,boundaryLocked:0,stateLocked:0},
    {kind:1,skip:0,pronPointer:0,state:2,level:0,boundary:0,boundaryLocked:0,stateLocked:0}];
  const quote=end.map((w,i)=>({kind:w.kind,pronNonempty:w.pronPointer,syllables:w.pronPointer?2:0,state:w.state,level:w.level,marker:[0,1,0,7][i],stateLocked:0,guardB:0,pronCodes:w.pronPointer?[3,2,4]:[]}));
  const boundary=end.map((w,i)=>({kind:w.kind,pronNonempty:w.pronPointer,marker:[0,1,0,7][i],boundary:i===2?1002:0,boundaryLocked:0,strength:0}));
  const before=[word(0,0,4,6,0,1002,5),word(1,1,2,0,1,0,0),word(2,0,5,7,0,1002,10),word(3,1,2,0,7,0,0)];
  const options={tableCount:0,sentenceType:0,endMode:0},config={durations:[0,0,0,0,0,0,250,350],scalePercent:100,overrideDuration:200};
  const result=apply(punctuation,options,quote,[],10000,[1,2],end,0,boundary,2052,before,config);
  assert.equal(result.events.length,2);assert.deepEqual(result.words.filter((w)=>w.id===-1).map((w)=>w.duration),[250,350]);
  assert.throws(()=>apply(punctuation,options,quote,[],10000,[1,2],end,0,boundary,2052,[{...before[0],level:0},...before.slice(1)],config));
});
