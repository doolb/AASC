import {test} from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';
import {NativeHanFrontendClient} from '../native_han_frontend_client.mjs';
class FakeWorker extends EventEmitter{
  constructor(){super();this.sent=[];this.terminations=0;}
  ref(){}unref(){}
  postMessage(message){this.sent.push(message);}
  terminate(){this.terminations++;return Promise.resolve(0);}
  reply(ids=[1,2]){this.emit('message',{id:this.sent.at(-1).id,ids,unitSpeed:true});}
}
function fixture(options={}){
 const workers=[],client=new NativeHanFrontendClient('/local-model',{...options,createWorker(){const worker=new FakeWorker();workers.push(worker);return worker;}});
 return {workers,client};
}
test('串行复用同一模型线程并按请求id交付，不共享可变输出',async()=>{
 const {workers,client}=fixture();try{
  const a=client.prepare('甲'),b=client.prepare('乙');assert.equal(workers.length,1);assert.equal(workers[0].sent.length,1);
  const ids=[1,2];workers[0].reply(ids);assert.deepEqual(await a,[1,2]);ids[0]=9;
  assert.equal(workers[0].sent.length,2);assert.notEqual(workers[0].sent[0].id,workers[0].sent[1].id);
  workers[0].reply([3]);assert.deepEqual(await b,[3]);
 }finally{await client.close();}
});
test('取消排队请求不影响活跃任务，队列满和已取消输入有明确状态',async()=>{
 const {workers,client}=fixture({maxQueue:1});try{
  const a=client.prepare('甲'),controller=new AbortController(),b=client.prepare('乙',{signal:controller.signal});
  const rejected=assert.rejects(b,/已取消/u);await assert.rejects(client.prepare('丙'),{status:503});controller.abort();await rejected;
  workers[0].reply();await a;assert.equal(workers[0].sent.length,1);assert.equal(workers[0].terminations,0);
  await assert.rejects(client.prepare('丁',{signal:controller.signal}),/已取消/u);
 }finally{await client.close();}
});
test('取消活跃请求销毁线程，下一请求重建且忽略旧线程尾包',async()=>{
 const {workers,client}=fixture();try{
  const controller=new AbortController(),a=client.prepare('甲',{signal:controller.signal}),b=client.prepare('乙'),rejected=assert.rejects(a,/已取消/u);
  controller.abort();await rejected;assert.equal(workers[0].terminations,1);assert.equal(workers.length,2);
  workers[0].reply([9]);workers[1].reply([3]);assert.deepEqual(await b,[3]);
 }finally{await client.close();}
});
test('活跃超时销毁线程并恢复下一请求，底层错误不泄漏',async()=>{
 const {workers,client}=fixture({timeoutMs:20});try{
  const a=client.prepare('甲'),rejected=assert.rejects(a,/超时/u);await rejected;assert.equal(workers[0].terminations,1);
  const b=client.prepare('乙');workers[1].emit('error',new Error('private runtime diagnostic'));await assert.rejects(b,error=>error.status===503&&!error.message.includes('private'));
  const c=client.prepare('丙');workers[2].reply([3]);assert.deepEqual(await c,[3]);
 }finally{await client.close();}
});
test('输入未覆盖保持线程可复用，损坏或错id回包重建',async()=>{
 const {workers,client}=fixture();try{
  const a=client.prepare('甲');workers[0].emit('message',{id:workers[0].sent[0].id,error:true});await assert.rejects(a,{status:422});
  const b=client.prepare('乙');assert.equal(workers.length,1);workers[0].emit('message',{id:999,ids:[1],unitSpeed:true});await assert.rejects(b,{status:503});
  const c=client.prepare('丙');workers[1].reply([192]);await assert.rejects(c,{status:503});
  const d=client.prepare('丁');workers[2].reply([1]);assert.deepEqual(await d,[1]);
 }finally{await client.close();}
});
test('关闭回收活跃和排队请求，不再接受输入',async()=>{
 const {workers,client}=fixture(),a=client.prepare('甲'),b=client.prepare('乙');
 const checks=[assert.rejects(a,{status:503}),assert.rejects(b,{status:503})];await client.close();await Promise.all(checks);
 assert.equal(workers.length,1);assert.equal(workers[0].terminations,1);await assert.rejects(client.prepare('丙'),{status:503});
});

test('中英文普通单句共用同一串行线程和取消协议',async()=>{
 const {workers,client}=fixture();try{
  const first=client.prepare('hello, world.'),second=client.prepare('你好，世界。');
  workers[0].reply([1]);assert.deepEqual(await first,[1]);assert.equal(workers.length,1);
  assert.equal(workers[0].sent[1].text,'你好，世界。');workers[0].reply([2]);assert.deepEqual(await second,[2]);
  const third=client.prepare("Don't stop，继续测试。");workers[0].reply([3]);assert.deepEqual(await third,[3]);assert.equal(workers.length,1);
  await assert.rejects(client.prepare('hello. world'),{status:422});
 }finally{await client.close();}
});

test('多段与单段共用队列，支持超1024字符与最高16384总音素，后段损坏或超限重建线程',async()=>{
 const {workers,client}=fixture();try{
  const a=client.prepareChunks('甲。\n乙。'),b=client.prepare('丙');
  assert.equal(workers[0].sent[0].chunks,true);const chunks=[[1,2],[3,4]];
  workers[0].emit('message',{id:workers[0].sent[0].id,chunks,unitSpeed:true});assert.deepEqual(await a,[[1,2],[3,4]]);chunks[0][0]=9;
  workers[0].reply([5]);assert.deepEqual(await b,[5]);
  const longText='Hello world. '.repeat(90);assert.ok(longText.length>1024);
  const longReq=client.prepareChunks(longText);
  workers[0].emit('message',{id:workers[0].sent.at(-1).id,chunks:[Array(4096).fill(1),Array(4096).fill(2)],unitSpeed:true});
  assert.equal((await longReq).length,2);
  const overTotal=client.prepareChunks('甲。乙。');workers[0].emit('message',{id:workers[0].sent.at(-1).id,chunks:Array.from({length:5},()=>Array(4096).fill(1)),unitSpeed:true});await assert.rejects(overTotal,{status:503});
  const c=client.prepareChunks('甲。乙。');workers[1].emit('message',{id:workers[1].sent.at(-1).id,chunks:[[1],[192]],unitSpeed:true});await assert.rejects(c,{status:503});
  const d=client.prepareChunks('甲。乙。');workers[2].emit('message',{id:workers[2].sent[0].id,chunks:[[1],[2]],unitSpeed:true});assert.deepEqual(await d,[[1],[2]]);
 }finally{await client.close();}
});

test('取消多段活跃请求销毁整个线程，下一多段请求不接收旧尾包',async()=>{
 const {workers,client}=fixture();try{
  const controller=new AbortController(),first=client.prepareChunks('甲。乙。',{signal:controller.signal}),rejected=assert.rejects(first,/已取消/u),second=client.prepareChunks('丙。丁。');
  controller.abort();await rejected;assert.equal(workers[0].terminations,1);
  workers[0].emit('message',{id:workers[0].sent[0].id,chunks:[[9]],unitSpeed:true});
  workers[1].emit('message',{id:workers[1].sent[0].id,chunks:[[1],[2]],unitSpeed:true});assert.deepEqual(await second,[[1],[2]]);
 }finally{await client.close();}
});
