import {test} from 'node:test';import assert from 'node:assert/strict';
import {parseNativeFcsTable,parseNativeKindTable} from '../native_kind_table.mjs';
import {createNativePronunciationAttributes,createNativePronunciationRuleEngine} from '../native_pronunciation_rules.mjs';
const definitions={defaultTag:0,entries:[{id:0,name:'unknown'},{id:1,name:'noun'},{id:2,name:'verb'}]};
const words=['甲','乙','丙','丁','戊'].map((text,index)=>({text,tag:index===2?2:1,language:2052,kind:0,normalSkip:0,sourceSpanNodes:0}));
test('FCS上下文按原相邻词、词性、0x19c2c8大小写类别及带空格范围提供，未知属性拒绝',()=>{
  const p=createNativePronunciationAttributes(words,2,definitions);
  for(const [id,value] of [[0,'丙'],[1,5],[2,'verb'],[3,'乙'],[4,5],[5,'noun'],[6,'丁'],[7,5],[8,'noun'],[10,' 甲 乙 丙 丁 戊 '],[11,1],[12,' 甲 乙 '],[13,' 丁 戊 '],[25,'甲'],[26,'戊']])assert.equal(p(id),value);
  const edge=createNativePronunciationAttributes([words[0]],0,definitions);
  for(const id of [3,6,25,26])assert.equal(edge(id),'');
  assert.equal(edge(4),0xffffffff);assert.equal(edge(7),0xffffffff);
  assert.equal(edge(5),'unknown');assert.equal(edge(12),' ');assert.equal(edge(13),' ');assert.equal(edge(10),' 甲 ');
  assert.equal(edge(17),0);assert.equal(edge(18),0);
  assert.throws(()=>edge(24),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
  const cases=[['USA',120],['USa',110],['USaB',90],['McDonald',90],['Hello',70],['hello',50],['iPhone',30],['丙',5]];
  for(const [text,expected] of cases)assert.equal(createNativePronunciationAttributes([{...words[0],text}],0,definitions)(1),expected,text);
});
test('发音属性读取前词已写回的音素，来源间隙与未知scope分别校验',()=>{
  const items=words.slice(0,2).map((word,index)=>({...word,start:index===0?10:14,length:1,phones:index===0?'\x01\x02':'\x03'})),names=new Map([[1,'B'],[2,'A_L'],[3,'Y']]);
  let p=createNativePronunciationAttributes(items,1,definitions,names);assert.equal(p(17),1);assert.equal(p(20),'B A_L');assert.equal(p(19),'A_L');
  items[0].phones='\x03';assert.equal(p(20),'Y');assert.equal(p(19),'Y');
  assert.equal(createNativePronunciationAttributes(items,0,definitions,names)(18),1);
  items[0].scope='name';assert.throws(()=>p(17),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
  delete items[0].phones;assert.throws(()=>p(20),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
});
test('FCS字符串输出表与数字类别表保持不同契约，且拒绝损坏偏移',()=>{
  const bytes=Buffer.alloc(100);[100,1,1,20,24].forEach((value,index)=>bytes.writeUInt32LE(value,index*4));bytes.writeUInt32LE(1,20);
  [1,40,1,48].forEach((value,index)=>bytes.writeUInt32LE(value,24+index*4));bytes.writeUInt16LE(1,40);bytes.writeUInt16LE(0x7532,42);
  bytes.writeUInt32LE(1,48);bytes.writeUInt32LE(68,52);bytes.writeUInt16LE(3,68);bytes.write('A B',70,'utf16le');
  const table=parseNativeFcsTable(bytes,{resultType:1});assert.equal(table.lookup('甲'),0);assert.deepEqual(table.findRule(0,()=>{throw Error('不应读取属性');}),{index:0,value:'A B'});
  assert.throws(()=>parseNativeKindTable(bytes));bytes.writeUInt32LE(99,52);assert.throws(()=>parseNativeFcsTable(bytes,{resultType:1}));
});
test('发音覆盖保留初始POS，未命中保持原音素，失败不默选首候选',()=>{
  const table={attributeCount:27,lookup:text=>text==='乙'?0:-1,findRule(index,provider){assert.equal(provider(3),'甲');assert.equal(provider(6),'丙');return {index:3,value:'B'};}};
  const converter={convert(value,capacity){assert.equal(value,'B');assert.equal(capacity,384);return {status:0,truncated:false,ids:[7,8]};}};
  const tagged=words.map(word=>({word:word.text,tag:word.tag,phones:'\x01'}));
  const engine=createNativePronunciationRuleEngine({table,definitions,converter}),result=engine.prepare(words,tagged);
  assert.equal(result[0].phones,'\x01');assert.equal(result[0].source,null);assert.equal(result[1].phones,'\x07\x08');assert.equal(result[1].initialPhones,'\x01');assert.equal(result[1].tag,1);assert.equal(result[1].source,13);assert.equal(result[1].ruleIndex,3);
  assert.deepEqual(result[1].attributes,[{attribute:3,value:'甲'},{attribute:6,value:'丙'}]);assert.equal(tagged[1].phones,'\x01');
  for(const converted of [{status:1,ids:[],truncated:false},{status:0,ids:[1],truncated:true},{status:0,ids:[],truncated:false}])assert.throws(()=>createNativePronunciationRuleEngine({table,definitions,converter:{convert:()=>converted}}).prepare(words,tagged));
  assert.throws(()=>engine.prepare(words,tagged.map((word,index)=>index===1?{...word,tag:99}:word)));
});

test('FCS之前读取source16回退，保留原始POS空值和未覆盖来源',()=>{
 const subset=words.slice(0,2),fallback={status:0,complete:true,ids:[2]},initial=[{word:'甲',tag:1,phones:'\x02',initialPhones:null,source:16,fallback},{word:'乙',tag:1,phones:'\x03'}];
 const table={attributeCount:27,lookup:text=>text==='乙'?0:-1,findRule(index,provider){assert.equal(provider(19),'A_L');return null;}};
 const result=createNativePronunciationRuleEngine({table,definitions,converter:{entries:[{id:2,name:'A_L'}],convert(){throw Error('不应转换');}}}).prepare(subset,initial);
 assert.equal(result[0].initialPhones,null);assert.equal(result[0].source,16);assert.equal(result[0].fallback,fallback);assert.equal(result[1].source,null);
});

test('英文前词的真实源编号仍按当前语言定义查询属性，未就绪不当空发音',()=>{
 const items=[{...words[0],text:'request',english:true,englishSourceReady:true,phones:'\x01\x02'},words[1]],names=new Map([[1,'H'],[2,'EL_L']]);
 const attributes=createNativePronunciationAttributes(items,1,definitions,names);assert.equal(attributes(20),'H EL_L');assert.equal(attributes(19),'EL_L');
 items[0].englishSourceReady=false;assert.throws(()=>attributes(20),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
});


test('已分类标点跳过普通FCS查询，但在相邻词上下文中保留位置',()=>{
 const items=[{...words[0],text:':',kind:1}],tagged=[{word:':',tag:items[0].tag,phones:null}];
 const engine=createNativePronunciationRuleEngine({table:{attributeCount:27,lookup(){throw Error('标点不得查普通FCS');},findRule(){throw Error('标点不得求值');}},definitions,converter:{convert(){throw Error('不得转换');}}});
 const [r]=engine.prepare(items,tagged);assert.equal(r.phones,null);assert.deepEqual(r.attributes,[]);
});
