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
  assert.equal(edge(24),0);
  assert.throws(()=>edge(27),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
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

test('属性9只取后词首音素名称的首码元，21保留全部名称及顺序；空指针和空串不同',()=>{
  const items=words.slice(0,2).map(word=>({...word,phones:'\x01\x02'}));
  const names=new Map([[0,'ZERO'],[1,'EL_L'],[2,'A_H'],[32,'GA']]);
  const provider=createNativePronunciationAttributes(items,0,definitions,names);
  assert.equal(provider(9),'E');assert.equal(provider(21),'EL_L A_H');
  // 属性9只读取首编号，后面未定义的音素不得令首音素读取失败。
  items[1].phones='\x01\uffff';assert.equal(provider(9),'E');
  assert.throws(()=>provider(21),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
  items[1].phones=null;assert.equal(provider(9),'G');assert.equal(provider(21),'');
  items[1].phones='';assert.equal(provider(9),'Z');assert.equal(provider(21),'');
  items[1].phones='\0\x02';assert.equal(provider(9),'Z');assert.equal(provider(21),'');
  items[1].phones='\x02\0\uffff';assert.equal(provider(9),'A');assert.equal(provider(21),'A_H');
  const edge=createNativePronunciationAttributes([items[0]],0,definitions,names);
  assert.equal(edge(9),'G');assert.equal(edge(21),'');
  items[1].english=true;items[1].englishSourceReady=false;
  for(const id of [9,21])assert.throws(()=>provider(id),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
  items[1].englishSourceReady=true;assert.equal(provider(21),'A_H');
  delete items[1].phones;
  for(const id of [9,21])assert.throws(()=>provider(id),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
});

test('属性14/15/16按当前/前/后词的精确源发音首候选展开全部属性组，保留重复及尾空格',()=>{
  const defs={...definitions,attributes:[...definitions.entries,{id:3,name:'extra'},{id:4,name:'root'}]};
  const items=words.slice(0,3).map((word,index)=>({...word,phones:String.fromCharCode(index+1),pronunciations:[
    {phones:'\x09',groups:[[4]]},
    {phones:String.fromCharCode(index+1),groups:[[index+1,4],[index+1]]},
    {phones:String.fromCharCode(index+1),groups:[[0]]}
  ]}));
  const provider=createNativePronunciationAttributes(items,1,defs);
  assert.equal(provider(14),'verb root verb ');
  assert.equal(provider(15),'noun root noun ');
  assert.equal(provider(16),'extra root extra ');
  items[1].tag=0;assert.equal(provider(14),'verb root verb ');
  items[1].phones='\x08';assert.equal(provider(14),'');
  items[1].phones=null;assert.equal(provider(14),'');
  items[1].phones='\x02';items[1].pronunciations[1].groups=[];assert.equal(provider(14),'');
  items[1].pronunciations[1].groups=[[65535]];
  assert.throws(()=>provider(14),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
  items[1].pronunciations=null;assert.equal(provider(14),'');
  items[1].pronunciations=[];assert.equal(provider(14),'');
  const edge=createNativePronunciationAttributes([items[1]],0,defs);
  for(const id of [15,16])assert.throws(()=>edge(id),/无效/u);
  delete items[1].pronunciations;
  assert.throws(()=>provider(14),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
});

test('属性14–16使用当前语言完整属性定义，候选提供器按需调用并读取最新源发音',()=>{
  const defs={...definitions,attributes:[{id:99,name:'custom'}]};
  const items=words.slice(0,3).map(word=>({...word,phones:'\x01'})),calls=[];
  const provider=createNativePronunciationAttributes(items,1,defs,null,text=>{
    calls.push(text);return [{phones:'\x01',groups:[[99]]},{phones:'\x02',groups:[[99,99]]}];
  });
  assert.equal(provider(0),'乙');assert.deepEqual(calls,[]);
  assert.equal(provider(14),'custom ');assert.equal(provider(15),'custom ');assert.equal(provider(16),'custom ');
  assert.deepEqual(calls,['乙','甲','丙']);
  items[1].phones='\x02';assert.equal(provider(14),'custom custom ');
  items[1].english=true;items[1].englishSourceReady=false;
  assert.throws(()=>provider(14),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
});

test('属性22/23/24独立读取前/当前/后词的原0x384字段，以非零转1并处理链边界',()=>{
  const items=words.slice(0,3).map(word=>({...word,fcsFlag:0}));
  const provider=createNativePronunciationAttributes(items,1,definitions);
  for(const [id,at] of [[22,0],[23,1],[24,2]]){
    assert.equal(provider(id),0);
    for(const value of [1,2,-1,0x80000000,0xffffffff]){
      items[at].fcsFlag=value;assert.equal(provider(id),1);
    }
    items[at].fcsFlag=0;
  }
  items[0].kind=1;items[0].normalSkip=1;items[0].phones='\x01';assert.equal(provider(22),0);
  const edge=createNativePronunciationAttributes([{...items[1],fcsFlag:7}],0,definitions);
  assert.equal(edge(22),0);assert.equal(edge(23),1);assert.equal(edge(24),0);
  for(const value of ['1',NaN,0.5,0x100000000]){
    items[1].fcsFlag=value;assert.throws(()=>provider(23),{code:'NATIVE_PRONUNCIATION_ATTRIBUTE_UNCOVERED'});
  }
});

test('新属性贯通FCS执行器：前词规则写回后按新发音找组，后词音素与标志保留原序',()=>{
  const items=words.slice(0,3).map((word,index)=>({...word,fcsFlag:index===2?5:0}));
  const tagged=items.map(word=>({word:word.text,tag:word.tag,phones:'\x01'}));
  const table={attributeCount:27,lookup:text=>text==='丙'?-1:0,pronunciations:()=>[
    {phones:'\x01',groups:[[1]]},{phones:'\x02',groups:[[2]]}
  ],findRule(key,provider){
    if(provider(0)==='甲')return {index:0,value:'A'};
    for(const [id,value] of [[9,'E'],[14,'noun '],[15,'verb '],[16,'noun '],[21,'EL_L'],[22,0],[23,0],[24,1]])assert.equal(provider(id),value);
    return {index:1,value:'B'};
  }};
  const converter={entries:[{id:1,name:'EL_L'},{id:2,name:'A_H'}],convert:value=>({status:0,truncated:false,ids:[value==='A'?2:1]})};
  const result=createNativePronunciationRuleEngine({table,definitions,converter}).prepare(items,tagged);
  assert.equal(result[0].phones,'\x02');assert.equal(result[1].source,13);
  assert.deepEqual(result[1].attributes.map(({attribute})=>attribute),[0,9,14,15,16,21,22,23,24]);
  assert.equal(tagged[0].phones,'\x01');
});
