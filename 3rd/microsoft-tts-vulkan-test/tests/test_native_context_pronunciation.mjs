import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativeContextPronunciation} from '../native_context_pronunciation.mjs';
const words=[{text:'甲',tag:1,kind:0,language:2052,normalSkip:0,sourceSpanNodes:0}];
const entry={word:'甲',tag:1,phones:'\x01',initialPhones:'\x01',source:null,ruleIndex:null,attributes:[]};
test('CRF独立模型输出经转换写回，保留初始POS与FCS记录',()=>{
  const model={templates:[],labels:['B%A'],featureIndex:()=>-1,scoreUnigram:()=>0},calls=[];
  const engine=createNativeContextPronunciation({models:new Map([['甲',model]]),rnnThresholds:new Map(),converter:{convert(text,capacity){calls.push([text,capacity]);return {status:0,ids:[2,3],truncated:false};}}});
  const [result]=engine.prepare(words,[entry]);assert.equal(result.phones,'\x02\x03');assert.equal(result.source,22);assert.equal(result.initialPhones,'\x01');assert.equal(result.tag,1);assert.equal(result.model.confidence,1);assert.deepEqual(calls,[['B A',385]]);assert.equal(entry.phones,'\x01');
});
test('FCS及RNN正阈值优先阻止普通CRF，低置信度保留原音素',()=>{
  const model={templates:[],labels:['A','B'],featureIndex:()=>-1,scoreUnigram:()=>0},converter={convert(){throw Error('不应转换');}};
  const create=thresholds=>createNativeContextPronunciation({models:new Map([['甲',model]]),rnnThresholds:thresholds,converter,rnnCandidates:()=>[null]});
  assert.equal(create(new Map()).prepare(words,[{...entry,source:13}])[0].model,null);
  assert.deepEqual(create(new Map([['甲',0.7]])).prepare(words,[entry])[0].model,{kind:'rnn',status:1});
  const [result]=create(new Map()).prepare(words,[entry]);assert.equal(result.phones,'\x01');assert.equal(result.source,null);assert.equal(result.model.status,1);
  assert.throws(()=>create(new Map([['甲',NaN]])).prepare(words,[entry]));
});
test('RNN有效候选和缺失预测器拒绝，不把沿用词典音素当作完整结果',()=>{
  const options={models:new Map(),rnnThresholds:new Map([['甲',0.7]]),converter:{convert(){throw Error('不应转换');}}};
  assert.throws(()=>createNativeContextPronunciation(options).prepare(words,[entry]));
  assert.throws(()=>createNativeContextPronunciation({...options,rnnCandidates:()=>['A B']}).prepare(words,[entry]),{code:'NATIVE_POLYPHONY_WRITEBACK_UNCOVERED'});
});
test('CRF音素转换失败及未知词scope不静默保留或回退',()=>{
  const model={templates:[],labels:['A'],featureIndex:()=>-1,scoreUnigram:()=>0};
  const create=result=>createNativeContextPronunciation({models:new Map([['甲',model]]),rnnThresholds:new Map(),converter:{convert:()=>result}});
  for(const result of [{status:0x80048016,ids:[],truncated:false},{status:0,ids:[1],truncated:true}])assert.throws(()=>create(result).prepare(words,[entry]));
  assert.throws(()=>create({status:0,ids:[1],truncated:false}).prepare([{...words[0],scope:'name'}],[entry]));
});
