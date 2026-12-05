import test from 'node:test';import assert from 'node:assert/strict';import {parseCompoundSegment} from '../compound_segment_reference.mjs';
test('复合词片段追踪校验状态、数量和编码',()=>{
  const raw='status=0 count=2 text=00610062\npart=0061\npart=0062\n';assert.deepEqual(parseCompoundSegment(raw),{status:0,text:'ab',parts:['a','b']});
  assert.deepEqual(parseCompoundSegment('status=1 count=0 text=0061\n'),{status:1,text:'a',parts:[]});
  for(const bad of [raw.slice(0,-1),raw.replace('count=2','count=1'),raw.replace('part=0062','part=0000'),raw.replace('status=0','status=1')])assert.throws(()=>parseCompoundSegment(bad));
});
