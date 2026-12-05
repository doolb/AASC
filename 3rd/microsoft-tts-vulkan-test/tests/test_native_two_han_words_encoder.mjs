import {test} from 'node:test';import assert from 'node:assert/strict';
import {createNativeTwoHanWordsEncoder} from '../native_two_han_words_encoder.mjs';
const fixture=({third=false,diverge=false}={})=>{
  const source='\x01\x02\x03',part={ids:[1,2,6,7,4,5],speedRatios:[1,1,1,1,1,1],sourceIds:diverge?[1,2,4]:[1,2,3],backendIds:[11,12]};
  return createNativeTwoHanWordsEncoder({
    pipeline:{runRequest:(text)=>[{source:text,words:[{text:'甲',attribute:null},{text:'乙',attribute:null}],tagged:[{word:'甲',phones:source},{word:'乙',phones:source}]}]},
    single:{prepare:()=>part},multi:{prepare:()=>part},mapPronunciations:()=>[{index:0,ids:[11,12]},{index:1,ids:[11,12]}],
    converter:{entries:[{id:1,name:'B'},{id:2,name:third?'AA_L':'AA_H'},{id:3,name:third?'AA_L':'AA_H'}]},
    phoneTable:new Map([['-bos-',1],['br0',2],['br1',3],['br4',4],['~',5]])
  });
};
test('中文双词校验上下文后连接词间边界',()=>{
  const result=fixture().prepare('甲乙');assert.deepEqual(result.ids,[1,2,6,7,3,6,7,4,5]);assert.equal(result.words.length,2);assert.ok(result.speedRatios.every((value)=>value===1));
});
test('跨词第三声、上下文发音不一致与范围外输入均拒绝',()=>{
  assert.throws(()=>fixture({third:true}).prepare('甲乙'));assert.throws(()=>fixture({diverge:true}).prepare('甲乙'));
  for(const text of ['甲','甲乙。','abc','甲乙丙'])assert.throws(()=>fixture().prepare(text));assert.throws(()=>fixture().prepare('甲乙',{speed:1}));
});
test('白名单上下文必须与单词研究结果保持相同实体属性',()=>{
  const source='\x01\x02\x03',part={ids:[1,2,6,7,4,5],speedRatios:[1,1,1,1,1,1],sourceIds:[1,2,3],backendIds:[11,12]};
  const create=(attribute)=>createNativeTwoHanWordsEncoder({
    pipeline:{runRequest:(text)=>[{source:text,words:[{text:'甲',attribute:null},{text:'乙丙',attribute:'WhiteListNER'}],tagged:[{word:'甲',phones:source},{word:'乙丙',phones:source}]}]},
    single:{prepare:()=>part},multi:{prepare:()=>({...part,attribute})},mapPronunciations:()=>[{index:0,ids:[11,12]},{index:1,ids:[11,12]}],
    converter:{entries:[{id:1,name:'B'},{id:2,name:'AA_H'},{id:3,name:'AA_H'}]},phoneTable:new Map([['-bos-',1],['br0',2],['br1',3],['br4',4],['~',5]])
  });
  assert.equal(create('WhiteListNER').prepare('甲乙丙').words.length,2);
  assert.throws(()=>create(null).prepare('甲乙丙'));
});
test('前词末第三声只允许两个无实体双字词的受限组合',()=>{
  const source='\x01\x02\x03',part={ids:[1,2,6,7,4,5],speedRatios:[1,1,1,1,1,1],sourceIds:[1,2,3],backendIds:[11,12],attribute:null};
  const make=(attribute)=>createNativeTwoHanWordsEncoder({
    pipeline:{runRequest:(text)=>[{source:text,words:[{text:'甲乙',attribute:null},{text:'丙丁',attribute}],tagged:[{word:'甲乙',phones:source},{word:'丙丁',phones:source}]}]},
    single:{prepare:()=>part},multi:{prepare:()=>({...part,attribute})},mapPronunciations:()=>[{index:0,ids:[11,12]},{index:1,ids:[11,12]}],
    converter:{entries:[{id:1,name:'B'},{id:2,name:'AA_L'},{id:3,name:'AA_L'}]},phoneTable:new Map([['-bos-',1],['br0',2],['br1',3],['br4',4],['~',5]])
  });
  assert.equal(make(null).prepare('甲乙丙丁').words.length,2);
  assert.throws(()=>make('WhiteListNER').prepare('甲乙丙丁'));
});
