import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectNativeKindAttributes,loadNativeKindRequestPipeline,splitNativeKindRequest} from '../native_kind_request.mjs';
test('仅保留文本未变的唯一实体属性，其余情况拒绝',()=>{
  const result={after:[{text:'欢迎',kind:0,tag:65535,start:0,hasAttribute:false},{text:'这里',kind:0,tag:65535,start:2,hasAttribute:true}],
    prosodyWords:['欢迎','这里'],chain:[{type:1,start:2,text:'这里',category:'WhiteListNER'}],
    normalizations:[{text:'这里',scope:'WhiteListNER',status:1,words:[]}]};
  assert.deepEqual(collectNativeKindAttributes(result),[null,'WhiteListNER']);
  assert.deepEqual(collectNativeKindAttributes({...result,normalizations:[{...result.normalizations[0],status:0,words:['这里']}]}),[null,'WhiteListNER']);
  for(const changed of [
    {normalizations:[{...result.normalizations[0],status:0,words:['那边']}]},
    {normalizations:[{...result.normalizations[0],status:0,words:['这','里']}]},
    {normalizations:[]},{chain:[...result.chain,...result.chain]},
    {prosodyWords:['欢迎','那边']},{after:[result.after[0],{...result.after[1],tag:1}]}
  ])assert.throws(()=>collectNativeKindAttributes({...result,...changed}));
  assert.throws(()=>loadNativeKindRequestPipeline('/unused',{}));
});

test('受限中文请求独立拆段并拒绝未知输入',()=>{
  const special={entries:['特殊词'],alternatives:[]};
  assert.deepEqual(splitNativeKindRequest('你好。世界',{special}),['你好。','世界']);
  assert.deepEqual(splitNativeKindRequest('你好！世界',{special}),['你好！','世界']);
  assert.deepEqual(splitNativeKindRequest('你好',{special}),['你好']);
  assert.deepEqual(splitNativeKindRequest('你好。',{special}),['你好。']);
  assert.deepEqual(splitNativeKindRequest('你好。世界。',{special}),['你好。','世界。']);
  for(const text of ['你好。世界。再见','你好，世界','特殊词','你好。特殊词','你好ABC'])assert.throws(()=>splitNativeKindRequest(text,{special}));
});
