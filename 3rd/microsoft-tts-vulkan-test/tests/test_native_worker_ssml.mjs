import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeWorkerSsmlTextOffset,nativeWorkerSsmlSegmentOffsets} from '../native_worker_ssml.mjs';
test('按原工作者标签、音色转义和语速格式计算UTF-16起点',()=>{
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';
  assert.equal(nativeWorkerSsmlTextOffset(voice,0),178);
  assert.equal(nativeWorkerSsmlTextOffset(voice,-0),178);
  assert.equal(nativeWorkerSsmlTextOffset(voice,1),179);
  assert.equal(nativeWorkerSsmlTextOffset(voice,-10),180);
  assert.equal(nativeWorkerSsmlTextOffset('甲&乙',0),nativeWorkerSsmlTextOffset('甲aaaaa乙',0));
  for(const [name,speed] of [['',0],[voice,11],[voice,0.5],[voice,-11],['\0',0]])assert.throws(()=>nativeWorkerSsmlTextOffset(name,speed));
});

test('连续原段按UTF-16长度累计来源位置',()=>{
  const voice='Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)';
  assert.deepEqual(nativeWorkerSsmlSegmentOffsets(['你好！','世界。'],voice,0),[178,181]);
  assert.deepEqual(nativeWorkerSsmlSegmentOffsets(['🙂','世界'],voice,0),[178,180]);
  for(const segments of [[],[''],['甲',null],['甲'.repeat(1025)]])assert.throws(()=>nativeWorkerSsmlSegmentOffsets(segments,voice,0));
});
