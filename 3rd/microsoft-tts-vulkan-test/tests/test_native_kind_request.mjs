import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectNativeKindAttributes,loadNativeKindRequestPipeline,splitNativeKindRequest,splitNativeEnglishKindRequest,mapNativeKindPronunciations} from '../native_kind_request.mjs';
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
  assert.deepEqual(splitNativeKindRequest('你好，世界',{special}),['你好，世界']);
  for(const text of ['你好。世界。再见','特殊词','你好。特殊词','你好ABC'])assert.throws(()=>splitNativeKindRequest(text,{special}));
});

test('受限词链只映射有词典候选的汉字词并拒绝缺失结果',()=>{
  const mapping={convert(codes){return {status:0,ids:codes.map((x)=>x+10),truncated:false};}};
  const result={post:{after:[{text:'你好'},{text:'。'}]},tagged:[{word:'你好',phones:String.fromCharCode(1,2)},{word:'。',phones:null}]};
  assert.deepEqual(mapNativeKindPronunciations(result,mapping),[{index:0,ids:[11,12]}]);
  assert.deepEqual(mapNativeKindPronunciations({post:{after:[{text:'你好'},{text:'!'}]},tagged:[result.tagged[0],{word:'!',phones:null}]},mapping),[{index:0,ids:[11,12]}]);
  assert.throws(()=>mapNativeKindPronunciations({...result,tagged:[{word:'你好',phones:null},result.tagged[1]]},mapping));
  assert.throws(()=>mapNativeKindPronunciations(result,{convert(){return {status:1,ids:[],truncated:false};}}));
  assert.throws(()=>mapNativeKindPronunciations({...result,post:{after:[{text:'你好'},{text:'？'}]}},mapping));
});

test('受限英文请求独立扫描大小写单词和 EOF，拒绝多词和特殊词',()=>{
  const special={entries:['special'],alternatives:[]};
  assert.deepEqual(splitNativeEnglishKindRequest('hello',{special}),['hello']);
  assert.deepEqual(splitNativeEnglishKindRequest('Hello',{special}),['Hello']);
  for(const text of ['', 'hello world', 'hello!', 'special', 'a'.repeat(128)])assert.throws(()=>splitNativeEnglishKindRequest(text,{special}));
});

test('后端映射读取最终发音且严格核验初始POS身份',()=>{
 const mapping={convert:codes=>({status:0,ids:codes,truncated:false})},result={post:{after:[{text:'甲'}]},tagged:[{word:'甲',tag:1,phones:'\x01'}],pronunciations:[{word:'甲',tag:1,initialPhones:'\x01',phones:'\x02',source:22}]};
 assert.deepEqual(mapNativeKindPronunciations(result,mapping),[{index:0,ids:[2]}]);
 for(const changed of [{pronunciations:[]},{pronunciations:[null]},{pronunciations:[{...result.pronunciations[0],initialPhones:'bad'}]},{pronunciations:[{...result.pronunciations[0],word:'乙'}]}])assert.throws(()=>mapNativeKindPronunciations({...result,...changed},mapping));
});
