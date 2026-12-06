import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createNativeEnglishWordEncoder} from '../native_english_word_encoder.mjs';
function fixture({phone='\u0001\u0002\u0003\u0004',status=0,backendIds=[5,6,7,8],truncated=false,missing=false,candidates=1,fallback=null,compound=null,spellout=null,mixlingual=()=>null,mixEncoder=null,contextual=null,upperUnknown=null}={}){
  const analyze=(words)=>[{word:words[0],phones:phone}],converter={entries:[{id:1,name:'H'},{id:2,name:'EH'},{id:3,name:'1'},{id:4,name:'L'},{id:5,name:'&'}]};
  const mapping={convert(){return {status,ids:backendIds,truncated};}};
  const phoneTable=new Map([['-bos-',1],['br0',2],['hh',3],['eh1',4],['l',5],['br4',6],['~',7],['-',8]]);
  if(missing)phoneTable.delete('eh1');return createNativeEnglishWordEncoder({analyze,candidateCount:()=>candidates,mixlingual,mixEncoder,fallback,compound,spellout,contextual,upperUnknown,converter,mapping,phoneTable});
}
test('受限英文单词连接词典音素、重音和原后端映射',()=>{
  const result=fixture().prepare('Hello');assert.deepEqual(result.ids,[1,2,3,4,5,6,7]);assert.deepEqual(result.sourceIds,[1,2,3,4]);
  assert.deepEqual(result.backendIds,[5,6,7,8]);assert.ok(result.speedRatios.every((value)=>value===1));
  for(const [word,options] of [['',{}],['IT',{}],['two words',{}],['hello',{speed:1}],['x'.repeat(128),{}]])assert.throws(()=>fixture().prepare(word,options));
  assert.deepEqual(fixture().prepare('ABCDEFGHIJK').ids,result.ids);
  assert.deepEqual(fixture({candidates:0,upperUnknown:()=>({spellout:false,sourceIds:[1,2,3,4]})}).prepare('ABCDEFGHIJK').ids,result.ids);
  assert.deepEqual(fixture({candidates:0,upperUnknown:()=>({spellout:true,sourceIds:[1,5,2,3]})}).prepare('Q'.repeat(40)).ids,[1,2,3,8,4,6,7]);
  assert.deepEqual(fixture().prepare('NASA').ids,result.ids);
  assert.throws(()=>fixture({candidates:0,fallback:()=>[1,2,3,4]}).prepare('NASA'));
  assert.deepEqual(fixture({candidates:0,spellout:()=>[1,5,2,3]}).prepare('AASC').ids,[1,2,3,8,4,6,7]);
  assert.throws(()=>fixture({candidates:0,spellout:()=>[1,5,2,3]}).prepare('OPENAI'));
  assert.throws(()=>fixture({candidates:0,spellout:()=>[1,5,2,3]}).prepare('QZXPL'));
  assert.deepEqual(fixture({candidates:0,upperUnknown:()=>({spellout:false,sourceIds:[1,2,3,4]})}).prepare('OPENAI').ids,result.ids);
  assert.deepEqual(fixture({candidates:0,upperUnknown:()=>({spellout:false,sourceIds:[1,2,3,4]})}).prepare('CHATGPT').ids,result.ids);
  assert.deepEqual(fixture({candidates:0,upperUnknown:()=>({spellout:true,sourceIds:[1,5,2,3]})}).prepare('QZXPL').ids,[1,2,3,8,4,6,7]);
  assert.throws(()=>fixture({candidates:0,upperUnknown:()=>({sourceIds:[1,2,3,4]})}).prepare('OPENAI'));
  assert.throws(()=>fixture({candidates:0,upperUnknown:()=>({spellout:false,sourceIds:[1,5,2,3]})}).prepare('OPENAI'));
  assert.throws(()=>fixture({candidates:2}).prepare('NASA'));
  assert.deepEqual(fixture({candidates:2,contextual:()=>[1,2,3,4]}).prepare('NASA').ids,result.ids);
  assert.deepEqual(fixture({candidates:2,contextual:()=>[1,2,3,4]}).prepare('APPROPRIATE').ids,result.ids);
  for(const word of ['read','Read','iPhone'])assert.deepEqual(fixture({candidates:2,contextual:()=>[1,2,3,4]}).prepare(word).ids,result.ids);
  assert.deepEqual(fixture({candidates:2,contextual:()=>[1,5,2,3]}).prepare('iPhone').ids,[1,2,3,8,4,6,7]);
  assert.deepEqual(fixture({phone:'\x01\x05\x02\x03'}).prepare('brand').ids,[1,2,3,8,4,6,7]);
  assert.throws(()=>fixture({candidates:2,contextual:()=>[1,0]}).prepare('NASA'));
  assert.deepEqual(fixture({candidates:0,fallback:()=>[1,2,3,4]}).prepare('OpenAI').ids,result.ids);
  for(const options of [{candidates:0},{candidates:0,fallback:()=>[1,0]},{phone:''},{phone:'\u0001\u0009'},{phone:'\u0001\u0005'},{candidates:2},{status:1},{backendIds:[5]},{truncated:true},{missing:true}])assert.throws(()=>fixture(options).prepare('hello'));
});
test('原混语词典命中优先委托，失败不回退英文候选或拼读',()=>{
  assert.throws(()=>fixture({mixlingual:()=>[1],spellout:()=>{throw new Error('不可调用');}}).prepare('AI'),/未覆盖/u);
  assert.throws(()=>fixture({mixlingual:()=>[1]}).prepare('hello'),/未覆盖/u);
  const delegated=fixture({mixlingual:()=>[1],mixEncoder:()=>({ids:[1,2,3],speedRatios:[1,1,1],backendIds:[1]})}).prepare('AI');
  assert.deepEqual(delegated.ids,[1,2,3]);assert.deepEqual(delegated.backendIds,[1]);
  for(const word of ['ai','Ai','aI'])assert.deepEqual(fixture({mixlingual:()=>[1],mixEncoder:()=>delegated}).prepare(word).ids,delegated.ids);
  for(const invalid of [{ids:[1],speedRatios:[1],backendIds:[2]},{ids:[192],speedRatios:[1],backendIds:[1]},{ids:[1],speedRatios:[0],backendIds:[1]}])assert.throws(()=>fixture({mixlingual:()=>[1],mixEncoder:()=>invalid}).prepare('AI'));
  assert.throws(()=>fixture({mixlingual:()=>[0],mixEncoder:()=>({ids:[1],speedRatios:[1],backendIds:[0]})}).prepare('AI'));
  const mixed=fixture({mixlingual:(word)=>['W','w','WA','MW','WW'].includes(word)?[1]:null,spellout:()=>[1,5,2,3]});
  for(const word of ['W','w','WA','MW','WW'])assert.throws(()=>mixed.prepare(word));
  for(const word of ['AW','EW','WI'])assert.deepEqual(mixed.prepare(word).ids,[1,2,3,8,4,6,7]);
  assert.throws(()=>fixture({mixlingual:null}));
});
test('单字母及双大写按原覆盖路径拼读，特殊分隔符仅限该路径',()=>{
  const encoder=fixture({candidates:2,spellout:()=>[1,5,2,3]});
  for(const word of ['a','A','IT'])assert.deepEqual(encoder.prepare(word).ids,[1,2,3,8,4,6,7]);
  for(const word of ['NASA','BBC','it','iT'])assert.throws(()=>encoder.prepare(word));
  assert.throws(()=>fixture({spellout:()=>[]}).prepare('A'));
  assert.throws(()=>fixture({spellout:()=>[1,0,2,3]}).prepare('AI'));
});
test('小写未登录复合词优先独立组合，未处理才进入后备并保留分界',()=>{
  const encoder=fixture({candidates:0,compound:()=>[1,5,2,3],fallback:()=>{throw new Error('不应回退');}});
  assert.deepEqual(encoder.prepare('helloworld').ids,[1,2,3,8,4,6,7]);
  assert.deepEqual(encoder.prepare('HELLOWORLD').ids,[1,2,3,8,4,6,7]);
  assert.deepEqual(fixture({candidates:0,compound:()=>null,fallback:()=>[1,2,3,4]}).prepare('helloworld').ids,[1,2,3,4,5,6,7]);
  assert.deepEqual(fixture({candidates:0,compound:()=>{throw new Error('不应查询');},fallback:()=>[1,2,3,4]}).prepare('OpenAI').ids,[1,2,3,4,5,6,7]);
  assert.throws(()=>fixture({candidates:0,compound:()=>[]}).prepare('helloworld'));
  assert.throws(()=>fixture({compound:1}));
});

test('整句POS显式传入多候选选择，不重新求孤立词性；已知缩合词保留词典路径',()=>{
 const calls=[],encoder=fixture({candidates:2,contextual:(word,tag)=>{calls.push({word,tag});return [1,2,3,4];}});
 encoder.prepare('record',{tag:21});encoder.prepare("don't",{tag:1});
 assert.deepEqual(calls,[{word:'record',tag:21},{word:"don't",tag:1}]);
 for(const tag of [-1,65536,1.5,'21'])assert.throws(()=>encoder.prepare('record',{tag}));
 assert.throws(()=>fixture({candidates:0,fallback:()=>[1,2,3,4]}).prepare("unknown'word"));
});

test('单候选重音词与连字符词复用跨语言上下文选择，不再因孤立EnUS词性空输出失败',()=>{
 const calls=[],encoder=fixture({candidates:1,phone:'',contextual:(word,tag)=>{calls.push({word,tag});return [1,2,3,4];}});
 assert.deepEqual(encoder.prepare('café',{tag:80}).sourceIds,[1,2,3,4]);
 assert.deepEqual(calls,[{word:'café',tag:80}]);
});
