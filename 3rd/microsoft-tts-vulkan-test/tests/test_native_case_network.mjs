import {test} from 'node:test';import assert from 'node:assert/strict';
import {parseNativeCaseNetwork} from '../native_case_network.mjs';
test('大小写网络拒绝截断和未知布局，避免猜测资源格式',()=>{
  for(const bytes of [null,Buffer.alloc(0),Buffer.alloc(128),Buffer.from('invalid')])assert.throws(()=>parseNativeCaseNetwork(bytes));
});
