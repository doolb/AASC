import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeWorkerSsmlTextOffset} from '../native_worker_ssml.mjs';
test('按原工作者标签、音色转义和语速格式计算UTF-16起点',()=>{
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';
  assert.equal(nativeWorkerSsmlTextOffset(voice,0),178);
  assert.equal(nativeWorkerSsmlTextOffset(voice,-0),178);
  assert.equal(nativeWorkerSsmlTextOffset(voice,1),179);
  assert.equal(nativeWorkerSsmlTextOffset(voice,-10),180);
  assert.equal(nativeWorkerSsmlTextOffset('甲&乙',0),nativeWorkerSsmlTextOffset('甲aaaaa乙',0));
  for(const [name,speed] of [['',0],[voice,11],[voice,0.5],[voice,-11],['\0',0]])assert.throws(()=>nativeWorkerSsmlTextOffset(name,speed));
});
