import {test} from 'node:test';import assert from 'node:assert/strict';
import {parseMixlingualProbe,mixlingualProbeWord} from '../mixlingual_probe_reference.mjs';
test('混语探针重建 52 字母及四种双字母大小写，并拒绝缺失和错误结果',()=>{
  assert.deepEqual([0,25,26,51,52,77,78,2755].map(mixlingualProbeWord),['A','Z','a','z','AA','AZ','Aa','zz']);
  const raw='cases=2\ncase 0 0 2 00010002\ncase 1 1 0 -\nend=2\n';
  assert.deepEqual(parseMixlingualProbe(raw,{expectedCount:2}),[{status:0,ids:[1,2]},{status:1,ids:[]}]);
  for(const broken of [raw.trimEnd(),raw.replace('end=2','end=1'),raw.replace('case 1','case 0'),raw.replace('00010002','00010000'),raw.replace('1 0 -','1 1 0001')])assert.throws(()=>parseMixlingualProbe(broken,{expectedCount:2}));
  for(const index of [-1,2756,1.5])assert.throws(()=>mixlingualProbeWord(index));
});
