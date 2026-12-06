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
  const create=thresholds=>createNativeContextPronunciation({models:new Map([['甲',model]]),rnnThresholds:thresholds,converter,rnnCandidates:()=>[{label:'O',confidence:0.5,text:null}]});
  assert.equal(create(new Map()).prepare(words,[{...entry,source:13}])[0].model,null);
  assert.deepEqual(create(new Map([['甲',0.7]])).prepare(words,[entry])[0].model,{kind:'rnn',status:1,label:'O',confidence:0.5});
  const [result]=create(new Map()).prepare(words,[entry]);assert.equal(result.phones,'\x01');assert.equal(result.source,null);assert.equal(result.model.status,1);
  assert.throws(()=>create(new Map([['甲',NaN]])).prepare(words,[entry]));
});
test('RNN有效候选和缺失预测器拒绝，不把沿用词典音素当作完整结果',()=>{
  const options={models:new Map(),rnnThresholds:new Map([['甲',0.7]]),converter:{convert(){throw Error('不应转换');}}};
  assert.throws(()=>createNativeContextPronunciation(options).prepare(words,[entry]));
  assert.throws(()=>createNativeContextPronunciation({...options,rnnCandidates:()=>[{label:'A%B',confidence:1,text:'A B'}]}).prepare(words,[entry]),{code:'NATIVE_POLYPHONY_WRITEBACK_UNCOVERED'});
});
test('CRF音素转换失败及未知词scope不静默保留或回退',()=>{
  const model={templates:[],labels:['A'],featureIndex:()=>-1,scoreUnigram:()=>0};
  const create=result=>createNativeContextPronunciation({models:new Map([['甲',model]]),rnnThresholds:new Map(),converter:{convert:()=>result}});
  for(const result of [{status:0x80048016,ids:[],truncated:false},{status:0,ids:[1],truncated:true}])assert.throws(()=>create(result).prepare(words,[entry]));
  assert.throws(()=>create({status:0,ids:[1],truncated:false}).prepare([{...words[0],scope:'name'}],[entry]));
});

test('RNN实际回填保留上下文预测与词典选择记录，不再进入普通CRF',()=>{
 const calls=[],options={models:new Map([['甲',{templates:[],labels:['BAD'],featureIndex:()=>-1,scoreUnigram:()=>{throw Error('不应进入CRF');}}]]),rnnThresholds:new Map([['甲',0.7]]),converter:{convert(){throw Error('RNN独立提供器负责转换');}},rnnCandidates:()=>[{label:'A%B',confidence:0.9,text:'A B'}],rnnWriteback(word,text,initial){calls.push([word.text,text,initial]);return {status:0,source:21,ids:[2,3],written:true,candidateIndex:1,fallback:false,modelIds:[2,3],comparisons:[]};}};
 const [r]=createNativeContextPronunciation(options).prepare(words,[entry]);assert.equal(r.source,21);assert.equal(r.phones,'\x02\x03');assert.equal(r.initialPhones,'\x01');assert.equal(r.model.confidence,0.9);assert.equal(r.model.candidateIndex,1);assert.equal(calls.length,1);
 const [unchanged]=createNativeContextPronunciation({...options,rnnWriteback:()=>({status:0,source:1,ids:[1],written:false,candidateIndex:null,fallback:false,modelIds:[2],comparisons:[]})}).prepare(words,[entry]);assert.equal(unchanged.source,null);assert.equal(unchanged.phones,'\x01');
});


test('已分类标点即使资源存在同名模型也不执行普通RNN或CRF',()=>{
 const punctuation={...words[0],text:':',kind:1},initial={...entry,word:':',phones:null};
 const engine=createNativeContextPronunciation({models:new Map([[':',{bad:true}]]),rnnThresholds:new Map([[':',0.7]]),converter:{convert(){throw Error('标点不得转换');}},rnnCandidates(){throw Error('标点不得预测');}});
 const [r]=engine.prepare([punctuation],[initial]);assert.equal(r.model,null);assert.equal(r.phones,null);
});
